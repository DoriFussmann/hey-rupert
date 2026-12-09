import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_LIVE_SETTINGS } from "./live.ts";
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

const S = { ...DEFAULT_LIVE_SETTINGS };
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

test("the day's plan from stored data: weekly planned days, loaded first emails, follow-ups due", () => {
  const contacts: DailyContact[] = [
    // Planned by the weekly push for Tue Dec 8 (pushed Sat).
    { id: "a", slot: "active", pushed_at: "2026-12-05T20:00:00Z", planned_send_day: "2026-12-08" },
    { id: "b", slot: "active", pushed_at: "2026-12-05T20:00:00Z", planned_send_day: "2026-12-08" },
    { id: "c", slot: "active", pushed_at: "2026-12-05T20:00:00Z", planned_send_day: "2026-12-09" },
    // First email Tue Dec 1 → follow-up 7 days later, Tue Dec 8; one replied before.
    { id: "d", slot: "active", pushed_at: "2026-12-01T01:00:00Z" },
    { id: "e", slot: "active", pushed_at: "2026-12-01T01:00:00Z", replied_at: "2026-12-03T15:00:00Z" },
  ];
  const p = dayPlan({ contacts, day: "2026-12-08", settings: S, followups: 1, sendStartDay: null, paceStart: "2026-11-30" });
  assert.deepEqual([p.plannedNew, p.plannedBy, p.loaded, p.followupsDue, p.total, p.cap], [2, "weekly", 2, 1, 3, 15]);
  // No weekly plan that week: the plan is what the evening push loaded.
  const nightly = dayPlan({ contacts: [{ id: "x", slot: "active", pushed_at: "2026-12-08T01:00:00Z" }], day: "2026-12-08", settings: S, followups: 1, sendStartDay: null, paceStart: "2026-11-02" });
  assert.deepEqual([nightly.plannedNew, nightly.plannedBy, nightly.cap], [1, "nightly", 30]);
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
  assert.equal(stripVerdict({ planned: 30, sent: 30, saved: "watch" }), "watch");
  assert.equal(stripVerdict({ planned: 30, sent: 5, inProgress: true }), "watch");
  assert.deepEqual(lastSendingDays("2026-12-08"), ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08"]);
});
