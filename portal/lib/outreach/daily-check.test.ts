import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_LIVE_SETTINGS } from "./live.ts";
import { plannedByDayOf } from "./readiness-flow.ts";
import {
  bounceSwaps,
  checkDay,
  dailyVerdict,
  dayPlan,
  dedupeLessons,
  lastSendingDays,
  lessonsByClient,
  sentOn,
  stripVerdict,
  type DailyContact,
  type DailyInput,
  type DayPlan,
} from "./daily-check.ts";

// The Daily Check (CEO, 2026-12-08): planned vs loaded vs sent, a fix now and a lesson for the next weekly.

// Go Live approved long ago (the Soft Launch gate, 2026-12-10): full pace from sending day 11, as these tests were written for.
const S = { ...DEFAULT_LIVE_SETTINGS, full_pace_from: "2000-01-01" };
const ok = { state: "ok" as const, value: "OK", detail: "fine" };
const plan = (o: Partial<DayPlan> = {}): DayPlan => ({ day: "2026-12-08", plannedNew: 20, plannedBy: "weekly", followupsDue: 10, total: 30, cap: 30, loaded: 20, ...o });
const input = (o: Partial<DailyInput> = {}): DailyInput => ({
  off: null,
  isToday: true,
  plan: plan(),
  limit: 30,
  sent: { sent: 12, last: "2026-12-08T16:00:00Z" },
  bounces: [],
  cells: { running: ok, inbox: ok, sending: ok },
  ready: 40,
  heldSeconds: 0,
  ...o,
});

test("which day: today on a sending day; the next sending day at the weekend or on a holiday, said so", () => {
  assert.deepEqual(checkDay("2026-12-08"), { day: "2026-12-08", isToday: true, note: null });
  const sat = checkDay("2026-12-12");
  assert.equal(sat.day, "2026-12-14");
  assert.equal(sat.isToday, false);
  assert.match(sat.note!, /No sending at the weekend\. Showing Mon, Dec 14, the next sending day/);
  const xmas = checkDay("2026-12-25");
  assert.equal(xmas.day, "2026-12-28");
  assert.match(xmas.note!, /^Christmas Day: no sending today/);
  assert.deepEqual(lastSendingDays("2026-12-29"), ["2026-12-22", "2026-12-23", "2026-12-24", "2026-12-28", "2026-12-29"], "Christmas isn't a sending day");
});

test("an off day (Weekly Readiness turned it off) is all good, labelled Off today", () => {
  const r = dailyVerdict(input({ off: "Off today (Weekly Readiness)", plan: plan({ loaded: 0 }) }));
  assert.equal(r.verdict, "ok");
  assert.equal(r.label, "Off today");
  assert.deepEqual(r.lessons, []);
});

test("all good: planned loaded, limit at the cap, sending on track", () => {
  const r = dailyVerdict(input());
  assert.equal(r.label, "All good");
  assert.equal(r.fixNow, null);
});

test("rule: leads were missing (none ready) → approve more now; list more spares next week", () => {
  const r = dailyVerdict(input({ plan: plan({ loaded: 15 }), ready: 0 }));
  assert.equal(r.verdict, "watch");
  assert.equal(r.fixNow, "Approve more investors: nothing more can go today.");
  assert.match(r.lessons[0], /^leads were missing for Tuesday: list more spares \(and approve more investors\) in step 7 \(The Lead List\)/);
  // Nothing loaded at all on the day: a problem.
  assert.equal(dailyVerdict(input({ plan: plan({ loaded: 0 }), ready: 0 })).verdict, "problem");
  // Ready leads wait: push them now; the cause isn't known.
  const unknown = dailyVerdict(input({ plan: plan({ loaded: 15 }), ready: 9 }));
  assert.equal(unknown.fixNow, "Push the missing 5 now from the client's Live Campaign page.");
  assert.match(unknown.lessons[0], /^cause not known: 5 planned but not loaded although 9 passed leads wait/);
});

test("rule: second contacts still pending → don't count them when listing", () => {
  const r = dailyVerdict(input({ plan: plan({ loaded: 15 }), ready: 2, heldSeconds: 6 }));
  assert.match(r.lessons[0], /^second contacts were still pending \(6 held by the delay\)/);
});

test("rule: Instantly's limit below the cap → raise it now; check Campaign settings next week", () => {
  const r = dailyVerdict(input({ limit: 15 }));
  assert.equal(r.verdict, "watch");
  assert.equal(r.fixNow, "Raise the daily limit in Instantly to 30: the evening push sets it, so check that it ran.");
  assert.deepEqual(r.lessons, ["Instantly's limit was below the cap: check step 14 (Campaign Settings in Instantly)"]);
  // Unreadable: a watch, no lesson.
  const unread = dailyVerdict(input({ limit: null }));
  assert.equal(unread.verdict, "watch");
  assert.deepEqual(unread.lessons, []);
});

test("rule: follow-ups larger than forecast → nothing to do today; plan fewer new leads that day", () => {
  const r = dailyVerdict(input({ plan: plan({ followupsDue: 14, total: 34 }) }));
  assert.equal(r.fixNow, "Nothing to do today: Instantly sends up to the cap and the rest go the next day.");
  assert.match(r.lessons[0], /^follow-ups larger than forecast on Tuesday/);
});

test("rule: a lost Swap → nothing to do today; keep a spare place each day", () => {
  const r = dailyVerdict(input({ bounces: [{ id: "b", fund: "Acme", person: "Ann", swap: "waiting", replacement: "Bo" }] }));
  assert.equal(r.verdict, "watch");
  assert.equal(r.fixNow, "Nothing to do today: the Swap goes first in the next morning's batch.");
  assert.match(r.lessons[0], /^a Swap was lost to a full day \(1\)/);
  assert.equal(dailyVerdict(input({ bounces: [{ id: "b", fund: "Acme", person: "Ann", swap: "pushed", replacement: "Bo" }] })).verdict, "ok");
});

test("rule: the campaign, the inbox and sending from the War Room's cells; worst first", () => {
  const paused = { state: "problem" as const, value: "Paused", detail: "Paused in Rupert." };
  const r = dailyVerdict(input({ cells: { running: paused, inbox: ok, sending: ok }, limit: 15 }));
  assert.equal(r.verdict, "problem");
  assert.equal(r.fixNow, "Paused in Rupert.", "the worst finding's fix comes first");
  assert.equal(r.lessons.length, 2);
  const late = dailyVerdict(input({ cells: { running: ok, inbox: ok, sending: { state: "watch", value: "Behind", detail: "2 sent by 1 pm." } } }));
  assert.match(late.lessons[0], /^cause not known: look at Instantly's log/);
  // The sending cell counts only for today.
  assert.equal(dailyVerdict(input({ isToday: false, cells: { running: ok, inbox: ok, sending: { state: "watch", value: "Behind", detail: "x" } } })).verdict, "ok");
  const inbox = dailyVerdict(input({ cells: { running: ok, inbox: { state: "problem", value: "Disconnected", detail: "Reconnect the inbox." }, sending: ok } }));
  assert.match(inbox.lessons[0], /step 11 \(Inbox Connection\)/);
});

test("the day's plan: new leads from the week's stored plan, loaded first emails, follow-ups due", () => {
  const contacts: DailyContact[] = [
    // Pushed by the weekly push for Tue Dec 8 (Sat).
    { id: "a", slot: "active", pushed_at: "2026-12-05T20:00:00Z", planned_send_day: "2026-12-08" },
    { id: "b", slot: "active", pushed_at: "2026-12-05T20:00:00Z", planned_send_day: "2026-12-08" },
    { id: "c", slot: "active", pushed_at: "2026-12-05T20:00:00Z", planned_send_day: "2026-12-09" },
    // First email Tue Dec 1 → follow-up 7 days later, Tue Dec 8; one replied before.
    { id: "d", slot: "active", pushed_at: "2026-12-01T01:00:00Z", sent_at: "2026-12-01T15:00:00Z" },
    { id: "e", slot: "active", pushed_at: "2026-12-01T01:00:00Z", replied_at: "2026-12-03T15:00:00Z" },
  ];
  const p = dayPlan({ contacts, day: "2026-12-08", settings: S, followups: 1, sendStartDay: null, paceStart: "2026-11-30", weeklyPlan: 2 });
  assert.deepEqual([p.plannedNew, p.plannedBy, p.loaded, p.followupsDue, p.total, p.cap], [2, "weekly", 2, 1, 3, 15]);
  // No stored plan for the week: planned = what was loaded.
  const none = dayPlan({ contacts, day: "2026-12-08", settings: S, followups: 1, sendStartDay: null, paceStart: "2026-11-02" });
  assert.deepEqual([none.plannedNew, none.plannedBy, none.cap], [2, "loaded", 30]);
});

test("the week's plan wanted 20 for Monday, 15 loaded: a watch, 5 of 20 not loaded", () => {
  const pushed = Array.from({ length: 15 }, (_, i): DailyContact => ({ id: `p${i}`, slot: "active", pushed_at: "2026-12-12T20:00:00Z", planned_send_day: "2026-12-14" }));
  const p = dayPlan({ contacts: pushed, day: "2026-12-14", settings: S, followups: 1, sendStartDay: null, paceStart: "2026-11-02", weeklyPlan: 20 });
  assert.deepEqual([p.plannedNew, p.loaded], [20, 15]);
  const r = dailyVerdict(input({ plan: p, ready: 0 }));
  assert.equal(r.verdict, "watch");
  assert.equal(r.findings[0].what, "5 of 20 planned first emails not loaded.");
  // The same day with no stored weekly plan: no shortfall is claimed.
  const q = dayPlan({ contacts: pushed, day: "2026-12-14", settings: S, followups: 1, sendStartDay: null, paceStart: "2026-11-02" });
  assert.equal(q.plannedBy, "loaded");
  assert.equal(dailyVerdict(input({ plan: q, ready: 0 })).findings.some((f) => /not loaded/.test(f.what)), false);
});

test("a planned contact Swapped out before it went doesn't count; its Swap holds the place", () => {
  const contacts: DailyContact[] = [
    { id: "a", slot: "active", pushed_at: "2026-12-05T20:00:00Z", planned_send_day: "2026-12-08" },
    { id: "b", slot: "removed", pushed_at: "2026-12-05T20:00:00Z", planned_send_day: "2026-12-08" },
    { id: "b2", slot: "active", pushed_at: "2026-12-07T15:00:00Z", planned_send_day: "2026-12-08", replaces_message_id: "b" },
    // Went, then bounced and moved out: it held its place that day.
    { id: "c", slot: "removed", pushed_at: "2026-12-05T20:00:00Z", planned_send_day: "2026-12-08", sent_at: "2026-12-08T15:00:00Z", bounced_at: "2026-12-08T15:05:00Z" },
  ];
  const p = dayPlan({ contacts, day: "2026-12-08", settings: S, followups: 1, sendStartDay: null, paceStart: "2026-11-02", weeklyPlan: 3 });
  assert.equal(p.loaded, 3);
  assert.equal(dailyVerdict(input({ plan: p })).label, "All good");
});

test("Instantly couldn't be read: a watch saying so, no lesson, and the day isn't saved", () => {
  const unknown = { state: "watch" as const, value: "Unknown", detail: "Couldn't confirm with Instantly that the campaign is running: 429." };
  const r = dailyVerdict(input({ cells: { running: unknown, inbox: ok, sending: ok } }));
  assert.equal(r.verdict, "watch");
  assert.deepEqual(r.lessons, []);
  assert.equal(r.unreadable, true);
  assert.match(r.findings[0].what, /^Couldn't read Instantly: the campaign's status\./);
  const inbox = dailyVerdict(input({ cells: { running: ok, inbox: { state: "watch", value: "Not checked", detail: "x" }, sending: ok }, limit: null }));
  assert.match(inbox.findings[0].what, /the inbox's status, the daily limit/);
  assert.equal(inbox.unreadable, true);
  assert.equal(dailyVerdict(input()).unreadable, false);
  // A real finding alongside still gives its lesson (it comes from Rupert's own data).
  const both = dailyVerdict(input({ cells: { running: unknown, inbox: ok, sending: ok }, plan: plan({ loaded: 15 }), ready: 0 }));
  assert.equal(both.lessons.length, 1);
});

test("sends and bounces of the day: last send time; each bounce's Swap", () => {
  const events = [
    { event_type: "email_sent", at: "2026-12-08T14:05:00Z" },
    { event_type: "email_sent", at: "2026-12-08T16:30:00Z" },
    { event_type: "email_opened", at: "2026-12-08T17:00:00Z" },
    { event_type: "email_sent", at: "2026-12-07T16:00:00Z" },
  ];
  assert.deepEqual(sentOn(events, "2026-12-08", S.timezone), { sent: 2, last: "2026-12-08T16:30:00Z" });
  const contacts: DailyContact[] = [
    { id: "b1", slot: "removed", pushed_at: "2026-12-07T01:00:00Z", bounced_at: "2026-12-08T15:00:00Z", fund_name: "Acme", bounce: { action: "removed", note: "Swapped" } },
    { id: "s1", slot: "active", pushed_at: "2026-12-08T15:30:00Z", replaces_message_id: "b1", send_check: "pass", person_name: "Bo" },
    { id: "b2", slot: "removed", pushed_at: "2026-12-07T01:00:00Z", bounced_at: "2026-12-08T15:00:00Z", fund_name: "Full Day", bounce: { action: "removed", note: "Swapped" } },
    { id: "s2", slot: "active", pushed_at: null, replaces_message_id: "b2", send_check: "pass", person_name: "Cy" },
    { id: "b3", slot: "removed", pushed_at: "2026-12-07T01:00:00Z", bounced_at: "2026-12-08T15:00:00Z", fund_name: "Alone", bounce: { action: "removed", note: "No one left" } },
  ];
  assert.deepEqual(bounceSwaps(contacts, "2026-12-08", S).map((b) => [b.fund, b.swap]), [["Acme", "pushed"], ["Full Day", "waiting"], ["Alone", "none"]]);
});

test("a bounce at a domain that refuses our senders closes the fund, whatever its Swap's state", () => {
  const bounced = { slot: "removed", pushed_at: "2026-12-16T01:00:00Z", bounced_at: "2026-12-17T15:00:00Z" };
  const contacts: DailyContact[] = [
    // CRV: the first bounce there; its Swap not checked yet when the email is built, but crv.com is on the blocked list.
    { id: "b1", ...bounced, fund_name: "CRV", email: "saar@crv.com", bounce: { action: "removed", note: "Hunter's lookup returned the same address.", replaced_by: "Murat" } },
    { id: "s1", slot: "reserve", pushed_at: null, replaces_message_id: "b1", send_check: null, person_name: "Murat", email: "murat@crv.com" },
    // DN Capital: the Swap went today and bounced too; its bounce says the domain rejects us.
    { id: "b2", ...bounced, fund_name: "DN Capital", email: "steve@dncapital.com", bounce: { action: "removed", note: "Hunter's lookup returned the same address.", replaced_by: "Nenad" } },
    { id: "s2", ...bounced, slot: "active", pushed_at: "2026-12-17T15:20:00Z", replaces_message_id: "b2", send_check: "pass", person_name: "Nenad", fund_name: "DN Capital", email: "nenad@dncapital.com", bounce: { action: "removed", note: "dncapital.com rejects mail from this inbox (every email there bounced, none opened): no Swap, the fund is set aside.", blocked: true } },
    // A Swap the nightly check refused for the block.
    { id: "b3", ...bounced, fund_name: "F-Prime", email: "a@fprime.com", bounce: { action: "removed", note: "x", replaced_by: "Bo" } },
    { id: "s3", slot: "reserve", pushed_at: null, replaces_message_id: "b3", send_check: "fail", send_check_note: "Blocked: fprime.com refuses mail from our senders (every email there bounced). Not sent.", person_name: "Bo" },
  ];
  const out = bounceSwaps(contacts, "2026-12-17", S, new Set(["crv.com"]));
  assert.deepEqual(out.map((b) => [b.fund, b.swap, b.domain]), [
    ["CRV", "blocked", "crv.com"],
    ["DN Capital", "blocked", "dncapital.com"],
    ["DN Capital", "blocked", "dncapital.com"],
    ["F-Prime", "blocked", "fprime.com"],
  ]);
  // Without the block list, CRV's unchecked Swap still waits.
  assert.equal(bounceSwaps(contacts, "2026-12-17", S)[0].swap, "waiting");
});

test("lessons once each; last week's per client, newest first", () => {
  assert.deepEqual(dedupeLessons(["list more spares", "List more  spares ", "check step 14"]), ["list more spares", "check step 14"]);
  const m = lessonsByClient([
    { clientId: "a", day: "2026-12-01", lessons: ["older"] },
    { clientId: "a", day: "2026-12-03", lessons: ["newer", "older"] },
    { clientId: "b", day: "2026-12-02", lessons: [] },
    { clientId: "c", day: "2026-12-02", lessons: "not a list" },
  ]);
  assert.deepEqual(m.get("a"), ["newer", "older"]);
  assert.equal(m.has("b"), false);
  assert.equal(m.has("c"), false);
});

test("the 5-day strip: saved verdict first; else from planned vs sent; today never red", () => {
  assert.equal(stripVerdict({ planned: 30, sent: 30 }), "ok");
  assert.equal(stripVerdict({ planned: 30, sent: 25 }), "watch");
  assert.equal(stripVerdict({ planned: 30, sent: 10 }), "problem");
  assert.equal(stripVerdict({ planned: 0, sent: 0 }), "none");
  // The worse of the saved verdict and the numbers'.
  assert.equal(stripVerdict({ planned: 30, sent: 30, saved: "watch" }), "watch");
  assert.equal(stripVerdict({ planned: 30, sent: 10, saved: "ok" }), "problem");
  assert.equal(stripVerdict({ planned: 0, sent: 0, saved: "watch" }), "watch");
  assert.equal(stripVerdict({ planned: 30, sent: 5, inProgress: true }), "watch");
  assert.deepEqual(lastSendingDays("2026-12-08"), ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08"]);
});

test("the plan step 17 stores per day: loaded before + the slots the push fills", () => {
  const days = [
    { day: "2026-12-14", sending: true, loaded: 3, needed: 12 },
    { day: "2026-12-15", sending: true, loaded: 0, needed: 15 },
    { day: "2026-12-16", sending: false, loaded: 0, needed: 0 },
  ];
  const pushDays = [...Array(12).fill("2026-12-14"), ...Array(5).fill("2026-12-15")];
  assert.deepEqual(plannedByDayOf({ days } as unknown as Parameters<typeof plannedByDayOf>[0], pushDays), { "2026-12-14": 15, "2026-12-15": 5 });
});

import { daySplit } from "./daily-check.ts";

test("daySplit: first emails, follow-ups, opens and bounces of one day", () => {
  const tz = "America/New_York";
  const events = [
    { event_type: "email_sent", step: 1, at: "2026-12-10T14:33:00Z" },
    { event_type: "email_sent", step: 2, at: "2026-12-10T15:00:00Z" },
    { event_type: "email_sent", step: 2, at: "2026-12-10T16:00:00Z" },
    { event_type: "email_opened", step: 2, at: "2026-12-10T17:00:00Z" },
    { event_type: "email_bounced", step: 1, at: "2026-12-10T18:00:00Z" },
    { event_type: "email_sent", step: 1, at: "2026-12-11T04:59:00Z" },
    { event_type: "email_sent", step: 1, at: "2026-12-11T05:01:00Z" },
  ];
  assert.deepEqual(daySplit(events, "2026-12-10", tz), { firsts: 2, followups: 2, opened: 1, bounced: 1 });
});
