import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_LIVE_SETTINGS, toInstantlySequenceHtml } from "./live.ts";
import {
  campaignCell,
  compareCopy,
  copyStepCell,
  copyLinks,
  copyWords,
  currentWeekStart,
  instantlyCell,
  lockMessage,
  readCampaign,
  readLeadsPage,
  runInProgress,
  sendingDaysLabel,
  targetWeekStart,
  verifyBudget,
  weekPlan,
} from "./readiness.ts";

// Go Live approved long ago (the Soft Launch gate, 2026-12-10): full pace from sending day 11, as these tests were written for.
const settings = { ...DEFAULT_LIVE_SETTINGS, full_pace_from: "2000-01-01" };

/** `n` contacts pushed at one instant. */
const pushed = (at: string, n: number) => Array.from({ length: n }, () => ({ slot: "active", pushed_at: at }));

test("target week: always the next Monday to Friday", () => {
  assert.equal(targetWeekStart("2026-12-05"), "2026-12-07"); // Saturday
  assert.equal(targetWeekStart("2026-12-06"), "2026-12-07"); // Sunday
  assert.equal(targetWeekStart("2026-12-07"), "2026-12-14"); // Monday: not this week
  assert.equal(targetWeekStart("2026-12-09"), "2026-12-14"); // Wednesday
  assert.equal(currentWeekStart("2026-12-07"), "2026-12-07");
  assert.equal(currentWeekStart("2026-12-10"), "2026-12-07");
  assert.equal(currentWeekStart("2026-12-13"), "2026-12-07");
});

test("week plan: a full-pace week with no one loaded yet", () => {
  const plan = weekPlan({ weekStart: "2026-12-07", launchDay: "2026-10-01", sendStartDay: null, settings, followups: 2, contacts: [], waiting: 400, nextPushDay: "2026-12-07" });
  assert.equal(plan.sendingDays, 5);
  assert.equal(plan.pace, "30 / day");
  assert.equal(plan.required, 150);
  assert.equal(plan.totalSends, 150);
  assert.equal(plan.newInvestors, 150);
  assert.equal(plan.shortfall, 0);
  assert.deepEqual(plan.days.map((d) => d.day), ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"]);
});

test("week plan: a holiday week (Christmas on Friday) has four sending days", () => {
  const plan = weekPlan({ weekStart: "2026-12-21", launchDay: "2026-10-01", sendStartDay: null, settings, followups: 2, contacts: [], waiting: 400, nextPushDay: "2026-12-21" });
  assert.equal(plan.sendingDays, 4);
  assert.equal(plan.required, 120);
  assert.deepEqual(plan.holidays, [{ day: "2026-12-25", name: "Christmas Day" }]);
  assert.equal(plan.days[4].sending, false);
  assert.equal(plan.days[4].cap, 0);
  assert.equal(sendingDaysLabel(plan), "4 · Fri holiday");
});

test("week plan: a campaign that starts mid-week sends from its start day only", () => {
  const plan = weekPlan({ weekStart: "2026-12-07", launchDay: "2026-12-04", sendStartDay: "2026-12-09", settings, followups: 2, contacts: [], waiting: 400, nextPushDay: "2026-12-07" });
  assert.equal(plan.startsOn, "2026-12-09");
  assert.deepEqual(plan.days.map((d) => d.sending), [false, false, true, true, true]);
  assert.equal(plan.days[0].before, true);
  assert.equal(plan.sendingDays, 3);
  assert.equal(plan.pace, "15 / day");
  assert.equal(plan.required, 45);
  assert.equal(sendingDaysLabel(plan), "3 · starts Wed");
});

test("week plan: the ramp ends mid-week, so the cap changes from 15 to 30", () => {
  // Launched Wed Dec 2: weeks 1 and 2 (ramp, 15) run to Tue Dec 15; week 3 (30) starts Wed Dec 16.
  const plan = weekPlan({ weekStart: "2026-12-14", launchDay: "2026-12-02", sendStartDay: null, settings, followups: 2, contacts: [], waiting: 400, nextPushDay: "2026-12-14" });
  assert.deepEqual(plan.days.map((d) => d.cap), [15, 15, 30, 30, 30]);
  assert.equal(plan.pace, "15 then 30");
  assert.equal(plan.required, 15 * 2 + 30 * 3);
});

test("week plan: follow-ups due take room from new investors", () => {
  // 10 first emails went out Mon Dec 7 (pushed Sunday evening): their first follow-up is Mon Dec 14.
  const contacts = pushed("2026-12-07T01:00:00Z", 10);
  const plan = weekPlan({ weekStart: "2026-12-14", launchDay: "2026-10-01", sendStartDay: null, settings, followups: 2, contacts, waiting: 400, nextPushDay: "2026-12-14" });
  assert.equal(plan.days[0].followups, 10);
  assert.equal(plan.days[0].needed, 20);
  assert.equal(plan.followups, 10);
  assert.equal(plan.required, 140);
  assert.equal(plan.totalSends, 150);
  // A contact who replied gets no more follow-ups.
  const replied = [...pushed("2026-12-07T01:00:00Z", 9), { slot: "active", pushed_at: "2026-12-07T01:00:00Z", replied_at: "2026-12-08T15:00:00Z" }];
  assert.equal(weekPlan({ weekStart: "2026-12-14", launchDay: "2026-10-01", sendStartDay: null, settings, followups: 2, contacts: replied, waiting: 400, nextPushDay: "2026-12-14" }).days[0].followups, 9);
});

test("week plan: first emails already loaded count for their day and aren't required again", () => {
  // Monday's batch pushed Sunday evening (Mon 01:00 UTC): 30 loaded for Monday. Pre-flight on Monday: the next push fills Tuesday.
  const contacts = pushed("2026-12-07T01:00:00Z", 30);
  const plan = weekPlan({ weekStart: "2026-12-07", launchDay: "2026-10-01", sendStartDay: null, settings, followups: 2, contacts, waiting: 400, nextPushDay: "2026-12-08" });
  assert.equal(plan.days[0].loaded, 30);
  assert.equal(plan.days[0].needed, 0);
  assert.equal(plan.loaded, 30);
  assert.equal(plan.required, 120);
  assert.equal(plan.totalSends, 150);
});

test("week plan: shortfall when fewer investors wait than the week needs", () => {
  const plan = weekPlan({ weekStart: "2026-12-07", launchDay: "2026-10-01", sendStartDay: null, settings, followups: 2, contacts: [], waiting: 100, nextPushDay: "2026-12-07" });
  assert.equal(plan.required, 150);
  assert.equal(plan.waiting, 100);
  assert.equal(plan.shortfall, 50);
  assert.equal(plan.newInvestors, 100);
  assert.deepEqual(plan.days.map((d) => d.fits), [30, 30, 30, 10, 0]);
});

test("copy words: formatting, entities, bullets and whitespace don't count; words and case do", () => {
  const rupert = "Hi {{firstName}},\n\nTwo things:\n- we grew 3x\n- we're profitable\n\nBest,\nDana";
  const instantly =
    "<div>Hi {{firstName}},</div><div><br /></div><div><b>Two</b> things:</div><ul><li>we grew 3x</li><li>we&#39;re&nbsp;profitable</li></ul><div><br></div><p>Best,<br/>Dana</p>";
  assert.equal(copyWords(toInstantlySequenceHtml(rupert)), copyWords(instantly));
  assert.equal(copyWords("• one\n◦ two"), copyWords("one two"));
  assert.notEqual(copyWords("Hi Dana"), copyWords("hi Dana"));
  assert.notEqual(copyWords("we grew 3x"), copyWords("we grew 4x"));
  assert.equal(copyWords("a &amp; b"), copyWords("a & b"));
});

test("copy compare: says which emails differ, and a missing step differs", () => {
  const mine = [
    { subject: "Intro", body: toInstantlySequenceHtml("Hi {{firstName}},\nHello.") },
    { subject: "", body: toInstantlySequenceHtml("Following up.") },
  ];
  const same = [{ variants: [{ subject: "Intro", body: "<p>Hi {{firstName}},<br>Hello.</p>" }] }, { variants: [{ subject: "", body: "<div>Following&nbsp;up.</div>" }] }];
  assert.deepEqual(compareCopy(mine, same), []);
  const changed = [same[0], { variants: [{ subject: "", body: "<div>Following up again.</div>" }] }];
  assert.deepEqual(compareCopy(mine, changed), [2]);
  assert.deepEqual(compareCopy(mine, [same[0]]), [2]);
  assert.deepEqual(compareCopy(mine, [{ variants: [{ subject: "Intro!", body: same[0].variants[0].body }] }, same[1]]), [1]);
});

test("copy step: words differ is a watch; per-lead-variable campaigns are not compared", () => {
  const confirmed = { state: "ok" as const, value: "v3", detail: "Copy v3, confirmed by the client." };
  assert.equal(copyStepCell({ confirmed, campaigns: [{ label: "Market Fit", words: { state: "match" } }] }).state, "ok");
  assert.equal(copyStepCell({ confirmed, campaigns: [{ label: "Market Fit", words: { state: "differ", differ: [2] } }] }).state, "watch");
  // Nothing compared is never "ok": only nothing to judge (review item 9).
  assert.equal(copyStepCell({ confirmed, campaigns: [{ label: "Campaign", words: { state: "na", note: "per-lead variables" } }] }).state, "na");
  assert.equal(copyStepCell({ confirmed, campaigns: [] }).state, "na");
  assert.match(copyStepCell({ confirmed, campaigns: [] }).detail, /No Instantly campaign to compare/);
  assert.equal(copyStepCell({ confirmed: { state: "watch", value: "Open", detail: "not confirmed" }, campaigns: [{ label: "A", words: { state: "match" } }] }).state, "watch");
  assert.equal(copyStepCell({ confirmed, campaigns: [{ label: "A", words: { state: "unread" } }] }).state, "watch");
});

test("Instantly leads: a mismatch is a watch with both numbers; unreadable is never ok", () => {
  const ok = instantlyCell([{ id: "c1", label: "Market Fit", leads: { total: 120, notContacted: 30 }, pushed: 120, waitingToSend: 30 }]);
  assert.equal(ok.state, "ok");
  const off = instantlyCell([{ id: "c1", label: "Market Fit", leads: { total: 118, notContacted: 30 }, pushed: 120, waitingToSend: 30 }]);
  assert.equal(off.state, "watch");
  assert.match(off.detail, /118 leads in Instantly, 120 pushed by Rupert/);
  assert.equal(instantlyCell([{ id: "c1", label: "Market Fit", leads: null, pushed: 1, waitingToSend: 0, error: "Instantly 500" }]).state, "watch");
  assert.equal(instantlyCell([]).state, "problem");
  assert.equal(readLeadsPage({ nope: true }), null);
  assert.equal(readLeadsPage({ items: [{ email: "a@b.co" }] }), null);
  const page = readLeadsPage({
    items: [
      { status: 1, timestamp_last_contact: null, status_summary: {} },
      { status: 1, timestamp_last_contact: "2026-12-04T15:00:00Z" },
      { status: -1 },
    ],
    next_starting_after: "abc",
  });
  assert.deepEqual(page, { counts: { total: 3, notContacted: 1 }, next: "abc" });
});

test("campaign: schedule, timezone, window and daily limit; unreadable is a watch", () => {
  const running = { state: "ok" as const, value: "Running", detail: "Running in Instantly (1 campaign)." };
  const good = readCampaign({
    status: 1,
    daily_limit: 30,
    campaign_schedule: { schedules: [{ name: "Weekdays", timing: { from: "09:00", to: "17:00" }, days: { 0: false, 1: true, 2: true, 3: true, 4: true, 5: true, 6: false }, timezone: "America/Detroit" }] },
    sequences: [{ steps: [{ type: "email", variants: [{ subject: "Hi", body: "<div>x</div>" }] }] }],
  });
  assert.ok(good);
  const base = { running, settings, firstCap: 30, maxCap: 30 };
  assert.equal(campaignCell({ ...base, campaigns: [{ id: "c", label: "A", read: good }] }).state, "ok");
  assert.equal(campaignCell({ ...base, campaigns: [{ id: "c", label: "A", read: { ...good!, dailyLimit: 15 } }] }).state, "watch");
  // Rises mid-week: the evening push raises the limit, so the first day's cap is what must hold now.
  assert.equal(campaignCell({ ...base, firstCap: 15, campaigns: [{ id: "c", label: "A", read: { ...good!, dailyLimit: 15 } }] }).state, "ok");
  assert.equal(campaignCell({ ...base, campaigns: [{ id: "c", label: "A", read: { ...good!, schedules: [{ ...good!.schedules[0], timezone: "America/Chicago" }] } }] }).state, "watch");
  assert.equal(campaignCell({ ...base, campaigns: [{ id: "c", label: "A", read: { ...good!, schedules: [{ ...good!.schedules[0], days: { ...good!.schedules[0].days, "6": true } }] } }] }).state, "watch");
  assert.equal(campaignCell({ ...base, campaigns: [{ id: "c", label: "A", read: null, error: "Instantly 404" }] }).state, "watch");
  assert.equal(campaignCell({ ...base, running: { state: "problem", value: "Paused", detail: "paused" }, campaigns: [{ id: "c", label: "A", read: good }] }).state, "problem");
  assert.equal(readCampaign({ status: 1 }), null);
  assert.equal(readCampaign(null), null);
});

test("week plan: shortfall counts only the contacts the queue can give (held second contacts don't count)", () => {
  // 200 approved and waiting, but only 100 available this week (the rest held by the second-contact delay).
  const plan = weekPlan({ weekStart: "2026-12-07", launchDay: "2026-10-01", sendStartDay: null, settings, followups: 2, contacts: [], waiting: 200, available: 100, nextPushDay: "2026-12-07" });
  assert.equal(plan.waiting, 200);
  assert.equal(plan.available, 100);
  assert.equal(plan.shortfall, 50);
  assert.equal(plan.newInvestors, 100);
  // Without `available`, waiting is used.
  assert.equal(weekPlan({ weekStart: "2026-12-07", launchDay: "2026-10-01", sendStartDay: null, settings, followups: 2, contacts: [], waiting: 200, nextPushDay: "2026-12-07" }).shortfall, 0);
});

test("run lock: an unfinished run under 15 minutes old holds it; a killed or finished one doesn't", () => {
  const now = Date.parse("2026-12-05T20:10:00Z");
  const ago = (min: number) => new Date(now - min * 60_000).toISOString();
  assert.equal(runInProgress([], now), null);
  const live = runInProgress([{ job: "readiness-run", started_at: ago(3), finished_at: null }], now);
  assert.equal(live?.job, "readiness-run");
  assert.equal(runInProgress([{ job: "readiness", started_at: ago(9), finished_at: null }], now)?.job, "readiness");
  assert.equal(runInProgress([{ job: "readiness-run", started_at: ago(3), finished_at: ago(1) }], now), null);
  assert.equal(runInProgress([{ job: "readiness-run", started_at: ago(16), finished_at: null }], now), null, "a killed run frees the lock after 15 minutes");
  assert.equal(runInProgress([{ job: "readiness-preflight", started_at: ago(1), finished_at: null }], now), null);
  assert.match(lockMessage(live!), /^A run is already in progress, started 3:07 PM ET/);
});

test("copy compare: link targets count, so a changed link behind the same text differs", () => {
  const mine = [{ subject: "Intro", body: toInstantlySequenceHtml("Our deck: https://deck.example.com/acme") }];
  // Instantly auto-linked the same address: same.
  assert.deepEqual(compareCopy(mine, [{ variants: [{ subject: "Intro", body: '<div>Our deck: <a href="https://deck.example.com/acme">https://deck.example.com/acme</a></div>' }] }]), []);
  // Same text, different target: differs.
  assert.deepEqual(compareCopy(mine, [{ variants: [{ subject: "Intro", body: '<div>Our deck: <a href="https://evil.example.net/x">https://deck.example.com/acme</a></div>' }] }]), [1]);
  assert.deepEqual(copyLinks('<a href="https://a.co/x/">A</a> and https://b.co.'), ["https://a.co/x", "https://b.co"]);
});

test("verify budget: at most 230 s, and 200 s always left for the email; out of time skips it", () => {
  const now = 1_000_000;
  assert.equal(verifyBudget(undefined, now), 230_000);
  assert.equal(verifyBudget(now + 760_000, now), 230_000);
  assert.equal(verifyBudget(now + 300_000, now), 100_000);
  assert.ok(verifyBudget(now + 200_000, now) <= 0);
  assert.ok(verifyBudget(now + 50_000, now) <= 0);
});
