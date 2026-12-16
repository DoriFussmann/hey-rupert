import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_LIVE_SETTINGS, type LiveSettings } from "./live.ts";
import {
  cleanEmailEdit,
  EMAIL_BODY_MAX,
  adminEmail,
  clientEmailDueAtApproval,
  clientEmailValues,
  commitment,
  daysAtPace,
  EMPTY_REVIEW,
  emailsDue,
  gateChecks,
  goLiveFrom,
  goLiveUndo,
  recommend,
  releasePlan,
  sendsCell,
  softLaunchBounceCell,
  softLaunchProgress,
  softLaunchResults,
  summaryEffect,
  summaryUndoable,
  pushRanFor,
  todayDone,
  type GateCheck,
  type SoftLaunchResults,
  type SoftLaunchReview,
} from "./soft-launch.ts";
import { emailTemplate, renderEmail, SOFT_LAUNCH_SUMMARY_KEY } from "../email-templates.ts";
import type { Cell } from "./war-room.ts";

// The Soft Launch gate (CEO, 2026-12-10). A client whose first sending day is Mon 30 Nov 2026, so
// day 9 is Thu 10 Dec, day 10 Fri 11 Dec, day 11 Mon 14 Dec.

const S: LiveSettings = { ...DEFAULT_LIVE_SETTINGS };
const START = "2026-11-30";
const et = (day: string, hhmm: string) => Date.parse(`${day}T${hhmm}:00-05:00`); // Eastern (EST) clock time

const ok: Cell = { state: "ok", value: "ok", detail: "Fine." };
const watch = (value: string): Cell => ({ state: "watch", value, detail: "Look." });
const problem = (value: string): Cell => ({ state: "problem", value, detail: "Bad." });
const checks = (over: Partial<Record<GateCheck["id"], Cell>> = {}) => gateChecks({ sends: ok, bounce: ok, inbox: ok, running: ok, copy: ok, replies: ok, ...over });

test("progress: today counts as done only once its sending window has closed", () => {
  const before = softLaunchProgress({ start: START, today: "2026-12-10", todayDone: false, settings: S });
  assert.deepEqual([before.days, before.today, before.completed, before.lastDay, before.clientEmailUntil, before.inSoftLaunch], [10, 9, 8, "2026-12-11", "2026-12-18", true]);
  assert.equal(softLaunchProgress({ start: START, today: "2026-12-10", todayDone: true, settings: S }).completed, 9);
  const end = softLaunchProgress({ start: START, today: "2026-12-11", todayDone: true, settings: S });
  assert.deepEqual([end.completed, end.inSoftLaunch], [10, false]);
  assert.equal(softLaunchProgress({ start: START, today: "2026-12-12", todayDone: false, settings: S }).completed, 10, "the weekend after");
  assert.equal(softLaunchProgress({ start: START, today: "2026-12-10", todayDone: false, settings: { ...S, ramp: [] } }).days, 0);
  // The window's close ends the day (17:00 ET); the Soft Launch run at 22:15 UTC is 17:15 EST.
  assert.equal(todayDone({ now: et("2026-12-10", "13:00"), settings: S }), false);
  assert.equal(todayDone({ now: et("2026-12-10", "16:59"), settings: S }), false);
  assert.equal(todayDone({ now: Date.parse("2026-12-10T22:15:00Z"), settings: S }), true);
  assert.equal(todayDone({ now: et("2026-12-10", "17:05"), settings: S }), true);
});

test("commitment: 15 per sending day done", () => {
  assert.equal(commitment(S, START, 9), 135);
  assert.equal(commitment(S, START, 10), 150);
  // Held after day 10 without Go Live: still 15 a day.
  assert.equal(commitment(S, START, 12), 180);
  assert.equal(commitment({ ...S, full_pace_from: "2026-12-14" }, START, 12), 210);
});

test("sends: at the commitment ok, from 80% a watch, below a problem (the Daily Check's line)", () => {
  assert.equal(sendsCell({ sent: 135, committed: 135, completed: 9 }).state, "ok");
  assert.equal(sendsCell({ sent: 120, committed: 135, completed: 9 }).state, "watch");
  assert.equal(sendsCell({ sent: 90, committed: 135, completed: 9 }).state, "problem");
  assert.equal(sendsCell({ sent: 0, committed: 0, completed: 0 }).state, "na");
  // The bounce line is the War Room's, over the whole Soft Launch.
  assert.equal(softLaunchBounceCell({ sent: 135, bounced: 5 }).state, "watch");
  assert.equal(softLaunchBounceCell({ sent: 135, bounced: 7 }).state, "problem");
  assert.match(softLaunchBounceCell({ sent: 135, bounced: 2 }).detail, /since the first sending day/);
});

test("recommendation: all ok → Go Live; any problem → hold at 15, naming it; watches only → Go Live with the note", () => {
  assert.deepEqual(recommend(checks()), { kind: "go_live", label: "Go Live", text: "Go Live: every check is fine." });
  const held = recommend(checks({ bounce: problem("5.9%"), replies: watch("2 waiting") }));
  assert.equal(held.kind, "hold");
  assert.equal(held.label, "Hold at 15");
  assert.equal(held.text, "Hold at 15 a day: Bounce rate (5.9%).");
  const noted = recommend(checks({ replies: watch("2 waiting") }));
  assert.equal(noted.kind, "go_live_with_note");
  assert.equal(noted.text, "Go Live, with a note: Replies to review (2 waiting).");
  // "Not due" and a holiday pause never count against it.
  assert.equal(recommend(checks({ bounce: { state: "na", value: "n/a", detail: "" }, running: { state: "pending", value: "Holiday", detail: "" } })).kind, "go_live");
});

test("emails due: the gate once day 10's sending is done (catching up a missed run), the client summary only when released, up to 5 sending days after day 10", () => {
  const p = (completed: number, today = completed) => ({ days: 10, today, completed, lastDay: "2026-12-11", clientEmailUntil: "2026-12-18", inSoftLaunch: completed < 10 });
  const r = (over: Partial<SoftLaunchReview> = {}): SoftLaunchReview => ({ ...EMPTY_REVIEW, ...over });
  // No day-5 check, no day-9 gate any more.
  for (const n of [4, 5, 6, 9]) assert.deepEqual(emailsDue({ progress: p(n), review: r(), goLiveApproved: false }), { gate: false, client: false }, `day ${n}`);
  // Day 10 under way (its window open): not yet.
  assert.equal(emailsDue({ progress: p(9, 10), review: r(), goLiveApproved: false }).gate, false);
  // Day 10's window closed: the gate.
  assert.deepEqual(emailsDue({ progress: p(10), review: r(), goLiveApproved: false }), { gate: true, client: false });
  assert.equal(emailsDue({ progress: p(10), review: r({ gateSentAt: "x" }), goLiveApproved: false }).gate, false, "once");
  // Released before day 10 ended: the gate still goes on day 10.
  assert.equal(emailsDue({ progress: p(10), review: r(), goLiveApproved: true }).gate, true);
  // Catch-up: day 10's run missed, Go Live not approved: the next run sends it; approved meanwhile: not.
  assert.equal(emailsDue({ progress: p(11, 11), review: r(), goLiveApproved: false }).gate, true);
  assert.equal(emailsDue({ progress: p(13, 13), review: r(), goLiveApproved: false }).gate, true);
  assert.equal(emailsDue({ progress: p(11, 11), review: r(), goLiveApproved: true }).gate, false);
  // The client's summary: day 10 done and released; never without the release; once.
  assert.equal(emailsDue({ progress: p(10), review: r({ gateSentAt: "x" }), goLiveApproved: true }).client, false);
  assert.equal(emailsDue({ progress: p(10), review: r({ gateSentAt: "x", summaryApprovedAt: "y" }), goLiveApproved: true }).client, true);
  assert.equal(emailsDue({ progress: p(10), review: r({ summaryApprovedAt: "y", clientEmailSentAt: "z" }), goLiveApproved: true }).client, false);
  assert.equal(emailsDue({ progress: p(9), review: r({ summaryApprovedAt: "y" }), goLiveApproved: true }).client, false, "not before day 10's sending is done");
  // Held (paused emails, switch off): each run tries again up to day 15; after that only a release sends it.
  assert.equal(emailsDue({ progress: p(12, 12), review: r({ summaryApprovedAt: "y" }), goLiveApproved: true }).client, true);
  assert.equal(emailsDue({ progress: p(15, 15), review: r({ summaryApprovedAt: "y" }), goLiveApproved: true }).client, true);
  assert.equal(emailsDue({ progress: p(16, 16), review: r({ summaryApprovedAt: "y" }), goLiveApproved: true }).client, false);
  // Released later: the release sends it once day 10 is done.
  assert.equal(clientEmailDueAtApproval(p(9), r()), false);
  assert.equal(clientEmailDueAtApproval(p(14), r()), true);
  assert.equal(clientEmailDueAtApproval(p(14), r({ clientEmailSentAt: "z" })), false);
  // No Soft Launch: nothing.
  assert.deepEqual(emailsDue({ progress: { ...p(10), days: 0 }, review: r(), goLiveApproved: false }), { gate: false, client: false });
});

test("one action, Release summary + Go Live: both; whatever is left; Go Live only for a Test Pilot", () => {
  const r = (over: Partial<SoftLaunchReview> = {}): SoftLaunchReview => ({ ...EMPTY_REVIEW, ...over });
  assert.deepEqual(releasePlan({ fullPaceFrom: null, review: r(), testPilot: false }), { ok: true, goLive: true, summary: true });
  assert.deepEqual(releasePlan({ fullPaceFrom: null, review: r(), testPilot: true }), { ok: true, goLive: true, summary: false });
  // Summary undone (Go Live stays): releasing again only releases the summary.
  assert.deepEqual(releasePlan({ fullPaceFrom: "2026-12-14", review: r(), testPilot: false }), { ok: true, goLive: false, summary: true });
  // An older "continuing at 15" email already went: Go Live only.
  assert.deepEqual(releasePlan({ fullPaceFrom: null, review: r({ clientEmailSentAt: "x", clientEmailVariant: "continuing" }), testPilot: false }), { ok: true, goLive: true, summary: false });
  assert.equal(releasePlan({ fullPaceFrom: "2026-12-14", review: r({ summaryApprovedAt: "x" }), testPilot: false }).ok, false);
  assert.equal(releasePlan({ fullPaceFrom: "2026-12-14", review: r(), testPilot: true }).ok, false);
});

test("the tab says what the client summary will do, in every state", () => {
  const p = (completed: number, today = completed) => ({ days: 10, today, completed, lastDay: "2026-12-11", clientEmailUntil: "2026-12-18", inSoftLaunch: completed < 10 });
  const on = { enabled: true, paused: false };
  assert.equal(summaryEffect({ review: EMPTY_REVIEW, progress: p(8), ...on }), "Releasing emails the client after the sending of Fri, Dec 11 (day 10) is done.");
  assert.equal(summaryEffect({ review: EMPTY_REVIEW, progress: p(8), enabled: false, paused: false }), "Releasing emails the client after the sending of Fri, Dec 11 (day 10) is done. Not while the email is off (Forms → Emails, Soft Launch Summary).");
  assert.equal(summaryEffect({ review: EMPTY_REVIEW, progress: p(12), ...on }), "Releasing emails the client now.");
  assert.equal(summaryEffect({ review: EMPTY_REVIEW, progress: p(12), enabled: true, paused: true }), "Releasing sends nothing now: the client's automatic emails are paused.");
  const approved = { ...EMPTY_REVIEW, summaryApprovedAt: "x" };
  assert.equal(summaryEffect({ review: approved, progress: p(8), ...on }), "Released: the client is emailed after the sending of Fri, Dec 11 (day 10) is done.");
  assert.equal(summaryEffect({ review: approved, progress: p(12), ...on }), "Released, not sent yet: it goes at the next 5 pm run (until Fri, Dec 18).");
  assert.equal(summaryEffect({ review: approved, progress: p(12), enabled: true, paused: true }), "Released, not sent: the client's automatic emails are paused. It goes at the next 5 pm run once that changes, until Fri, Dec 18; after that, Undo the summary and Release again to send it.");
  assert.equal(summaryEffect({ review: approved, progress: p(16), ...on }), "Released, not sent. Too late to send automatically. Undo the summary and Release again to send it now.");
  assert.equal(summaryEffect({ review: { ...approved, clientEmailSentAt: "y", clientEmailVariant: "live" }, progress: p(12), ...on }), "Sent (Live at full pace).");
  assert.equal(summaryEffect({ review: EMPTY_REVIEW, progress: p(12), ...on, testPilot: true }), "Test Pilot client: no client email is ever sent.");
});

test("Go Live from: day 11, or the next sending day after the approval (the one after if its evening push has run)", () => {
  // Day 9, Thu 10 Dec, 11am ET: day 11 (Mon 14 Dec).
  assert.equal(goLiveFrom(START, S, et("2026-12-10", "11:00")), "2026-12-14");
  // Day 13, Wed 16 Dec: Thu 17 Dec, until Thursday's evening push (01:00 UTC, 8 pm ET; counted from 7:30 pm).
  assert.equal(goLiveFrom(START, S, et("2026-12-16", "11:00")), "2026-12-17");
  assert.equal(goLiveFrom(START, S, et("2026-12-16", "18:00")), "2026-12-17", "6 pm: the push hasn't run");
  assert.equal(goLiveFrom(START, S, et("2026-12-16", "21:00")), "2026-12-18", "after Thursday's push: Friday");
  // Friday evening and the weekend, before Sunday's evening push: Monday. Sunday after it: Tuesday.
  assert.equal(goLiveFrom(START, S, et("2026-12-18", "18:00")), "2026-12-21");
  assert.equal(goLiveFrom(START, S, et("2026-12-18", "21:00")), "2026-12-21", "Friday's push loaded Monday, but Sunday's runs again");
  assert.equal(goLiveFrom(START, S, et("2026-12-19", "11:00")), "2026-12-21");
  assert.equal(goLiveFrom(START, S, et("2026-12-20", "18:00")), "2026-12-21");
  assert.equal(goLiveFrom(START, S, et("2026-12-20", "21:00")), "2026-12-22");
  // A holiday Monday (MLK Day, 18 Jan 2027): Friday evening gives Tuesday.
  assert.equal(goLiveFrom(START, S, et("2027-01-15", "18:00")), "2027-01-19");
  assert.equal(pushRanFor("2026-12-21", et("2026-12-20", "19:29")), false);
  assert.equal(pushRanFor("2026-12-21", et("2026-12-20", "19:30")), true);
});

test("Go Live undo: until its first day's evening push, never once leads were loaded at full pace since the approval, never once the client was told", () => {
  const args = { fullPaceFrom: "2026-12-14", loadedSinceApproval: 0, liveEmailSent: false };
  assert.deepEqual(goLiveUndo({ ...args, now: et("2026-12-10", "11:00") }), { ok: true });
  assert.deepEqual(goLiveUndo({ ...args, now: et("2026-12-11", "18:00") }), { ok: true }, "Friday evening");
  assert.deepEqual(goLiveUndo({ ...args, now: et("2026-12-13", "18:00") }), { ok: true }, "Sunday before the push");
  assert.equal(goLiveUndo({ ...args, now: et("2026-12-13", "21:00") }).ok, false, "Sunday after the push: Monday is loaded at 30");
  assert.equal(goLiveUndo({ ...args, now: et("2026-12-14", "10:00") }).ok, false, "its day has arrived");
  const pushed = goLiveUndo({ ...args, loadedSinceApproval: 40, now: et("2026-12-12", "11:00") });
  assert.equal(pushed.ok, false);
  assert.equal((pushed as { why: string }).why, "Too late to undo: 40 leads were loaded since the approval for days at full pace (from Mon, Dec 14).");
  const told = goLiveUndo({ ...args, liveEmailSent: true, now: et("2026-12-10", "11:00") });
  assert.equal((told as { why: string }).why, "Can't undo: the client was already emailed the Soft Launch summary (they are Live at full pace).");
  assert.equal(goLiveUndo({ ...args, fullPaceFrom: null, now: et("2026-12-10", "11:00") }).ok, false);
  // The summary: undo until its email went.
  assert.equal(summaryUndoable({ ...EMPTY_REVIEW, summaryApprovedAt: "x" }), true);
  assert.equal(summaryUndoable({ ...EMPTY_REVIEW, summaryApprovedAt: "x", clientEmailSentAt: "y" }), false);
});

test("results: counted as Campaign Analytics counts them; automatic replies never count", () => {
  const tz = S.timezone;
  const messages = [
    { id: "a", email: "a@x.vc", tier: 1, fund_type: "VC", fund_name: "X", pushed_at: "2026-11-30T01:00:00Z", meeting_at: "2026-12-08T15:00:00Z" },
    { id: "b", email: "b@y.vc", tier: 2, fund_type: "VC", fund_name: "Y", pushed_at: "2026-11-30T01:00:00Z", bounced_at: "2026-11-30T16:00:00Z", bounce: { action: "swap", at: "2026-11-30T16:00:00Z", replaced_by: "Dana" } },
  ];
  const events = [
    { event_type: "email_sent", lead_email: "a@x.vc", step: 1, at: "2026-11-30T15:00:00Z" },
    { event_type: "email_sent", lead_email: "b@y.vc", step: 1, at: "2026-11-30T15:01:00Z" },
    { event_type: "email_bounced", lead_email: "b@y.vc", step: 1, at: "2026-11-30T16:00:00Z" },
    { event_type: "email_sent", lead_email: "a@x.vc", step: 2, at: "2026-12-07T15:00:00Z" },
  ];
  const replies = [
    { message_id: "a", lead_email: "a@x.vc", at: "2026-12-01T15:00:00Z", auto: false, label: "interested", visibility: "released" },
    { message_id: "a", lead_email: "a@x.vc", at: "2026-12-02T15:00:00Z", auto: true, label: "out_of_office", visibility: "other" },
    { message_id: "a", lead_email: "a@x.vc", at: "2026-12-03T15:00:00Z", auto: false, label: "pass", visibility: "released" },
  ];
  const r = softLaunchResults({ messages, events, replies, timeZone: tz, from: START, to: "2026-12-10", days: ["2026-11-30", "2026-12-07"] });
  assert.deepEqual(
    [r.sent, r.delivered, r.bounced, r.firsts, r.followups, r.replies, r.interested, r.passes, r.meetings, r.swapped],
    [3, 2, 1, 2, 1, 2, 1, 1, 1, 1],
  );
  assert.deepEqual(r.daily, [{ day: "2026-11-30", sent: 2 }, { day: "2026-12-07", sent: 1 }]);
  assert.equal(daysAtPace([{ day: "2026-11-30", sent: 15 }, { day: "2026-12-01", sent: 14 }], () => 15), 1);
});

const RESULTS: SoftLaunchResults = { sent: 148, delivered: 146, bounced: 2, firsts: 112, followups: 36, replies: 4, interested: 1, questions: 1, notNow: 0, passes: 2, meetings: 1, swapped: 2, corrected: 0, caught: 3, daily: [], opened: 90, openedAgain: 12 };

test("Rupert's gate email (day 10): the subject carries the recommendation; one decision", () => {
  const gate = adminEmail({ company: "Acme", day: 10, days: 10, checks: checks({ replies: watch("1 waiting") }), results: RESULTS, link: "https://x/admin/war-room/soft-launch", softPace: 15, goLive: "30 a day from Mon, Dec 14 if released now" });
  assert.equal(gate.subject, "Soft Launch gate · Acme · Day 10 of 10 · Go Live, with a note");
  assert.match(gate.body, /^Recommendation: Go Live, with a note: Replies to review \(1 waiting\)\./);
  assert.match(gate.body, /Replies: 4 \(2\.7% of delivered\): 1 interested \(0\.7%\), 1 question, 0 not now, 2 passes/);
  assert.match(gate.body, /Landing in the inbox: confirmed: 4 investors replied/);
  assert.match(gate.body, /Opened: 90 \(61\.6% of delivered\); 12 investors opened again later/);
  assert.match(gate.body, /Meetings booked: 1/);
  assert.match(gate.body, /One decision: Release summary \+ Go Live \(Go Live: 30 a day from Mon, Dec 14 if released now;/);
  assert.match(gate.body, /Without it the campaign stays at 15 a day and the client gets no email\./);
  assert.doesNotMatch(gate.body, /Approve Client Summary/i, "no second approval");
  assert.equal(adminEmail({ company: "D", day: 10, days: 10, checks: checks({ bounce: problem("6.1%") }), results: RESULTS, link: "", softPace: 15, goLive: "" }).subject, "Soft Launch gate · D · Day 10 of 10 · Hold at 15");
});

test("the client's email renders both variants from its template, calm and without names", () => {
  const template = emailTemplate(SOFT_LAUNCH_SUMMARY_KEY)!;
  assert.equal(template.defaultEnabled, false, "off until the CEO switches it on");
  const base = { days: 10, softPace: 15, fullPace: 30, results: RESULTS, committed: 150, inboxOk: true, copyOk: true, fullDays: 10, note: "" };
  const render = (values: Record<string, string>) => renderEmail(template, { greeting: "Hi Maya,", portal_link: "https://heyrupert.com/portal/live-campaign/soft-launch", signature: "Dori\nHey Rupert", ...values });

  const live = render(clientEmailValues({ ...base, variant: "live", liveFrom: "2026-12-14" }));
  assert.equal(live.subject, "Your Soft Launch is complete");
  assert.match(live.body, /^Hi Maya,\n\nYour Soft Launch is complete\. For the first 10 sending days/);
  assert.match(live.body, /What we sent\n- 148 emails sent of the 150 planned\n- 112 investors received a first email\n- 36 follow-ups/);
  assert.match(live.body, /What we tested\n- Your inbox and domain: connected and sending normally\./);
  assert.match(live.body, /Delivery: 146 of 148 delivered \(98\.6%\)\. 2 bounces: 2 Swapped with another partner at the same fund\. Our check caught 3 addresses before sending/);
  assert.match(live.body, /Sending at 15 a day: 10 of 10 sending days reached 15\./);
  assert.match(live.body, /Your emails: sent as you approved them\./);
  assert.match(live.body, /Early response\n- 90 emails opened \(61\.6% of delivered\); 12 investors came back and opened again later, a good sign of real interest\.\n- 4 replies \(2\.7% of delivered\): 1 interested \(0\.7% of delivered\), 1 question, 1 meeting booked\.\n- 2 investors passed or said not now\./);
  assert.match(live.body, /148 emails are too few to judge the copy/);
  assert.match(live.body, /What happens next\nFrom Mon, Dec 14 we send at the full pace of up to 30 emails a day/);
  assert.match(live.body, /\[See your Soft Launch Summary\] → https:\/\/heyrupert\.com\/portal\/live-campaign\/soft-launch/);
  assert.doesNotMatch(live.body, /A note from Rupert/, "no note, no note line");
  // Rupert's note, typed in the release, goes with the Live variant too.
  const noted = render(clientEmailValues({ ...base, variant: "live", liveFrom: "2026-12-14", note: "Great first two weeks." }));
  assert.match(noted.body, /full pace of up to 30 emails a day, follow-ups included\. Replies keep reaching your Investor Inbox after Rupert has reviewed them\.\n\nA note from Rupert:\nGreat first two weeks\./);

  const held = render(clientEmailValues({ ...base, variant: "continuing", liveFrom: null, note: "We want a few more replies before sending more." }));
  assert.match(held.body, /What happens next\nWe are continuing at 15 emails a day for now, and will tell you before we move to the full pace\.\n\nA note from Rupert:\nWe want a few more replies before sending more\./);
  assert.doesNotMatch(held.body, /full pace of up to 30/);

  for (const body of [live.body, held.body]) {
    assert.doesNotMatch(body, /!/, "no exclamation marks");
    assert.doesNotMatch(body, /\{[a-z_]+\}/, "every fill-in filled");
  }
  // Only what holds is said: a copy difference leaves the copy line out; an inbox under watch says so.
  const careful = clientEmailValues({ ...base, variant: "live", liveFrom: "2026-12-14", copyOk: false, inboxOk: false });
  assert.doesNotMatch(careful.soft_launch_tested, /as you approved/);
  assert.match(careful.soft_launch_tested, /keeping an eye on its health/);
  // No passes: no pass sentence.
  assert.doesNotMatch(clientEmailValues({ ...base, results: { ...RESULTS, passes: 0 }, variant: "live", liveFrom: "2026-12-14" }).soft_launch_response, /passed/);
});

test("releasePlan: not before the Soft Launch's last day is done, except for a Test Pilot client", async () => {
  const { releasePlan: plan, releaseWait } = await import("./soft-launch.ts");
  const review = { goLiveApprovedAt: null, goLiveApprovedBy: null, summaryApprovedAt: null, summaryApprovedBy: null, note: "", gateSentAt: null, clientEmailSentAt: null, clientEmailVariant: null };
  const progress = (completed: number) => ({ days: 10, today: completed, completed, lastDay: "2026-12-18", clientEmailUntil: null, inSoftLaunch: completed < 10 });
  const early = plan({ fullPaceFrom: null, review, testPilot: false, progress: progress(7) });
  assert.equal(early.ok, false);
  assert.match(early.ok ? "" : early.error, /Opens once day 10 is done \(7 of 10 so far\)/);
  assert.deepEqual(plan({ fullPaceFrom: null, review, testPilot: false, progress: progress(10) }), { ok: true, goLive: true, summary: true });
  assert.deepEqual(plan({ fullPaceFrom: null, review, testPilot: true, progress: progress(3) }), { ok: true, goLive: true, summary: false });
  assert.equal(releaseWait(progress(10)), null);
});

test("repeatOpeners: a second open an hour or more after the first counts; automatic bursts don't", async () => {
  const { repeatOpeners } = await import("./soft-launch.ts");
  const messages = [{ id: "a", email: "a@x.vc" }, { id: "b", email: "b@x.vc" }, { id: "c", email: "c@x.vc" }];
  const open = (lead: string, at: string) => ({ event_type: "email_opened", lead_email: lead, step: 1, at });
  const events = [
    open("a@x.vc", "2026-12-02T15:00:00Z"), open("a@x.vc", "2026-12-03T18:00:00Z"),
    open("b@x.vc", "2026-12-02T15:00:00Z"), open("b@x.vc", "2026-12-02T15:00:20Z"),
    open("c@x.vc", "2026-12-02T15:00:00Z"),
    open("c@x.vc", "2026-12-20T15:00:00Z"),
    { event_type: "email_opened", lead_email: "b@x.vc", step: 2, at: "2026-12-05T15:00:00Z" },
  ];
  assert.equal(repeatOpeners({ messages, events, timeZone: "America/New_York", from: "2026-12-01", to: "2026-12-14" }), 1);
});

test("client email: inbox proof only with a reply", async () => {
  const { clientEmailValues: values } = await import("./soft-launch.ts");
  const base = { days: 10, softPace: 15, fullPace: 30, committed: 150, inboxOk: true, copyOk: true, fullDays: 10, note: "", variant: "live" as const, liveFrom: "2026-12-16" };
  assert.match(values({ ...base, results: RESULTS }).soft_launch_tested, /Landing in the inbox: confirmed: 4 investors replied, so the emails are reaching the inbox they read, not spam\./);
  assert.doesNotMatch(values({ ...base, results: { ...RESULTS, replies: 0, interested: 0, questions: 0, passes: 0, meetings: 0 } }).soft_launch_tested, /Landing/);
});

test("the client's email as Rupert edited it: subject on one line, body trimmed; nothing usable means the generated email", () => {
  assert.deepEqual(cleanEmailEdit({ subject: "  Your Soft Launch\n is complete ", body: "Hi Liron,\r\n\r\n- 147 sent\n" }), { subject: "Your Soft Launch is complete", body: "Hi Liron,\n\n- 147 sent" });
  for (const bad of [null, undefined, "text", {}, { subject: "A", body: "   " }, { subject: " ", body: "B" }, { subject: null, body: null }, { subject: 1, body: "B" }]) assert.equal(cleanEmailEdit(bad), null);
  assert.equal(cleanEmailEdit({ subject: "A", body: "x".repeat(EMAIL_BODY_MAX + 50) })?.body.length, EMAIL_BODY_MAX);
});
