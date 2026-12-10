import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_LIVE_SETTINGS,
  addDays,
  capForWeek,
  paceStartOf,
  paceWeek,
  paceWeekOf,
  sendingDayNumber,
  fullPaceStart,
  paceCap,
  sendingPlan,
  softLaunchHint,
  type LiveSettings,
} from "./live.ts";
import { weekAhead } from "./war-room.ts";

// CEO rule (2026-12-06): every client's first 10 SENDING days are at 15 a day (the Soft Launch).
// A sending day is a weekday that is not a federal holiday, on or after the client's first sending day.
// Holidays and weekends do not count toward the ten. Not connected to Instantly's warm-up.
// The gate (CEO, 2026-12-10): after the ten days the cap stays at 15 until Rupert approves Go Live;
// then 30 from the later of sending day 11 and the next sending day after the approval.

/** Go Live approved long ago: full pace from sending day 11, the rule before the gate. */
const S: LiveSettings = { ...DEFAULT_LIVE_SETTINGS, full_pace_from: "2000-01-01" };
/** Go Live not approved. */
const HELD: LiveSettings = { ...DEFAULT_LIVE_SETTINGS };
const capOn = (start: string, day: string, settings: LiveSettings = S) => capForWeek(settings, paceWeek(start, day, settings));

/** The caps on each weekday from `from` to `to` (inclusive), as { day: cap }. */
function caps(start: string, from: string, to: string, settings: LiveSettings = S) {
  const out: Record<string, number> = {};
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const w = new Date(`${d}T12:00:00Z`).getUTCDay();
    if (w !== 0 && w !== 6) out[d] = capOn(start, d, settings);
  }
  return out;
}

test("production: Dayroom, no send_start_day, activated Friday 27 Nov 14:54 ET: starts Mon 30 Nov, 30 a day from Mon 14 Dec", () => {
  const start = paceStartOf({ liveAt: "2026-11-27T19:54:00Z", sendStartDay: null, settings: S });
  assert.equal(start, "2026-11-30");
  assert.deepEqual(caps(start!, "2026-12-07", "2026-12-18"), {
    "2026-12-07": 15, "2026-12-08": 15, "2026-12-09": 15, "2026-12-10": 15, "2026-12-11": 15,
    "2026-12-14": 30, "2026-12-15": 30, "2026-12-16": 30, "2026-12-17": 30, "2026-12-18": 30,
  });
  assert.equal(sendingDayNumber(start!, "2026-12-11"), 10);
  // The same row through paceWeekOf (what checkCampaign, the push and the waves call).
  assert.equal(paceWeekOf({ live_at: "2026-11-27T19:54:00Z", send_start_day: null }, S, "2026-12-11"), 2);
  assert.equal(paceWeekOf({ live_at: "2026-11-27T19:54:00Z", send_start_day: null }, S, "2026-12-14"), 3);
});

test("production: Argentl, first sending day Wed 2 Dec: 15 through Tue 15 Dec, 30 from Wed 16 Dec", () => {
  assert.deepEqual(caps("2026-12-02", "2026-12-07", "2026-12-18"), {
    "2026-12-07": 15, "2026-12-08": 15, "2026-12-09": 15, "2026-12-10": 15, "2026-12-11": 15,
    "2026-12-14": 15, "2026-12-15": 15, "2026-12-16": 30, "2026-12-17": 30, "2026-12-18": 30,
  });
  assert.equal(paceWeekOf({ live_at: "2026-12-01T20:00:00Z", send_start_day: "2026-12-02" }, S, "2026-12-15"), 2);
});

test("production: Dex, first sending day Thu 3 Dec: 15 through Wed 16 Dec, 30 from Thu 17 Dec", () => {
  assert.deepEqual(caps("2026-12-03", "2026-12-07", "2026-12-18"), {
    "2026-12-07": 15, "2026-12-08": 15, "2026-12-09": 15, "2026-12-10": 15, "2026-12-11": 15,
    "2026-12-14": 15, "2026-12-15": 15, "2026-12-16": 15, "2026-12-17": 30, "2026-12-18": 30,
  });
});

test("a Thanksgiving inside the ten days pushes the switch one sending day later (Dayroom-style launch a week earlier)", () => {
  // Activated Friday 20 Nov afternoon: first sending day Mon 23 Nov. Thanksgiving (Thu 26 Nov) is not a sending day.
  const start = paceStartOf({ liveAt: "2026-11-20T20:00:00Z", sendStartDay: null, settings: S })!;
  assert.equal(start, "2026-11-23");
  assert.equal(sendingDayNumber(start, "2026-11-26"), 3, "Thanksgiving does not count");
  // Sending days: 23, 24, 25, 27, 30 Nov, 1, 2, 3, 4, 7 Dec. Without the holiday, day 10 would be Fri 4 Dec.
  assert.equal(sendingDayNumber(start, "2026-12-04"), 9);
  assert.equal(sendingDayNumber(start, "2026-12-07"), 10);
  assert.equal(capOn(start, "2026-12-07"), 15, "day 10: still the Soft Launch (it would be 30 without Thanksgiving)");
  assert.equal(capOn(start, "2026-12-08"), 30);
});

test("a holiday inside the ten days: Christmas pushes the switch one day later", () => {
  // Start Mon 21 Dec. Fri 25 Dec and Fri 1 Jan are federal holidays.
  const start = "2026-12-21";
  // Sending days: 21,22,23,24, 28,29,30,31, 4 Jan, 5 Jan = 10 (two holidays skipped).
  assert.equal(sendingDayNumber(start, "2027-01-05"), 10);
  assert.equal(capOn(start, "2027-01-05"), 15);
  assert.equal(capOn(start, "2027-01-06"), 30);
  assert.equal(capOn(start, "2026-12-25"), 15, "a holiday sits inside the block it falls in");
});

test("a Friday-afternoon launch starts the next Monday; a launch before the window opens on a Business Day starts that day", () => {
  assert.equal(paceStartOf({ liveAt: "2026-12-04T20:00:00Z", sendStartDay: null, settings: S }), "2026-12-07");
  // 08:30 ET on Fri 4 Dec, before the 09:00 window: Activate sends from that day (firstSendWindow).
  assert.equal(paceStartOf({ liveAt: "2026-12-04T13:30:00Z", sendStartDay: null, settings: S }), "2026-12-04");
  // A Saturday launch: Monday.
  assert.equal(paceStartOf({ liveAt: "2026-12-05T15:00:00Z", sendStartDay: null, settings: S }), "2026-12-07");
  // send_start_day wins when set.
  assert.equal(paceStartOf({ liveAt: "2026-12-04T20:00:00Z", sendStartDay: "2026-12-09", settings: S }), "2026-12-09");
  assert.equal(paceStartOf({ liveAt: null, sendStartDay: null, settings: S }), null);
  assert.equal(paceWeekOf({ live_at: null }, S, "2026-12-07"), 1, "not live: the first block");
});

test("ramps other than [15, 15]: one block of 5 sending days per entry", () => {
  const three: LiveSettings = { ...S, ramp: [10, 15, 20] };
  assert.deepEqual(
    ["2026-12-07", "2026-12-11", "2026-12-14", "2026-12-18", "2026-12-21", "2026-12-24", "2026-12-28", "2026-12-29"].map((d) => capOn("2026-12-07", d, three)),
    // 25 Dec is a holiday, so day 15 is Mon 28 Dec.
    [10, 10, 15, 15, 20, 20, 20, 30],
  );
  assert.equal(softLaunchHint(three, "2026-12-07", "2026-12-28"), "Soft Launch · day 15 of 15");
  const one: LiveSettings = { ...S, ramp: [12] };
  assert.equal(capOn("2026-12-07", "2026-12-11", one), 12);
  assert.equal(capOn("2026-12-07", "2026-12-14", one), 30);
  const none: LiveSettings = { ...S, ramp: [] };
  assert.equal(capOn("2026-12-07", "2026-12-07", none), 30);
  // daily_limit still caps the full pace, and MAX_DAILY_EMAILS still caps everything.
  assert.equal(capOn("2026-12-07", "2026-12-21", { ...S, daily_limit: 25 }), 25);
});

test("a client past its tenth sending day with Go Live approved: 30 a day, no Soft Launch hint", () => {
  assert.equal(capOn("2026-11-02", "2026-12-07"), 30);
  assert.equal(softLaunchHint(S, "2026-11-02", "2026-12-07"), null);
});

test("the step 3 hint: 'Soft Launch · day 7 of 10' during the Soft Launch; after it, until Go Live", () => {
  assert.equal(softLaunchHint(S, "2026-11-30", "2026-12-08"), "Soft Launch · day 7 of 10");
  assert.equal(softLaunchHint(S, "2026-11-30", "2026-12-11"), "Soft Launch · day 10 of 10");
  assert.equal(softLaunchHint(S, "2026-11-30", "2026-12-14"), null);
  assert.equal(softLaunchHint(S, "2026-12-09", "2026-12-08"), null, "before the first sending day");
  assert.equal(softLaunchHint({ ...S, daily_limit: 15 }, "2026-11-30", "2026-12-08"), null, "15 is already the full pace");
  // Not approved: day 11 is still at the Soft Launch pace, and says why.
  assert.equal(softLaunchHint(HELD, "2026-11-30", "2026-12-14"), "Soft Launch · until Go Live is approved");
  // Approved for a later day: the days before it say when full pace starts.
  assert.equal(softLaunchHint({ ...HELD, full_pace_from: "2026-12-16" }, "2026-11-30", "2026-12-15"), "Soft Launch · full pace from Dec 16");
  assert.equal(softLaunchHint({ ...HELD, full_pace_from: "2026-12-16" }, "2026-11-30", "2026-12-16"), null);
});

// ---------------------------------------------------------------------------
// The Soft Launch gate (CEO, 2026-12-10)

test("gate: without approval the cap stays at 15 after day 10, indefinitely", () => {
  // A client whose first sending day is Mon 30 Nov; day 10 is Fri 11 Dec.
  assert.deepEqual(caps("2026-11-30", "2026-12-10", "2026-12-16", HELD), {
    "2026-12-10": 15, "2026-12-11": 15, "2026-12-14": 15, "2026-12-15": 15, "2026-12-16": 15,
  });
  assert.equal(capOn("2026-11-30", "2027-06-01", HELD), 15, "no deadline: still 15 months later");
  // Every cap site reads the gate through the same helpers.
  assert.equal(paceWeek("2026-11-30", "2026-12-14", HELD), 2, "held at the last Soft Launch block");
  assert.equal(paceWeekOf({ live_at: "2026-11-27T19:54:00Z", send_start_day: null }, HELD, "2026-12-14"), 2);
  assert.equal(paceCap(HELD, "2026-11-30", "2026-12-14"), 15);
});

test("gate: approved on sending day 9: full pace from day 11 (the day-10/11 boundary)", () => {
  // Approved Thu 10 Dec (its day 9): the next sending day after it is Fri 11 Dec (day 10), so day 11 wins: Mon 14 Dec.
  const from = fullPaceStart("2026-11-30", HELD, "2026-12-10");
  assert.equal(from, "2026-12-14");
  const approved = { ...HELD, full_pace_from: from };
  assert.deepEqual(caps("2026-11-30", "2026-12-10", "2026-12-16", approved), {
    "2026-12-10": 15, "2026-12-11": 15, "2026-12-14": 30, "2026-12-15": 30, "2026-12-16": 30,
  });
  assert.equal(paceWeekOf({ live_at: "2026-11-27T19:54:00Z", send_start_day: null }, approved, "2026-12-11"), 2, "day 10: still the Soft Launch");
  assert.equal(paceWeekOf({ live_at: "2026-11-27T19:54:00Z", send_start_day: null }, approved, "2026-12-14"), 3, "day 11: full pace");
});

test("gate: approved early never brings full pace before day 11", () => {
  // Approved on day 2 (Tue 1 Dec): still day 11.
  assert.equal(fullPaceStart("2026-11-30", HELD, "2026-12-01"), "2026-12-14");
  // Even a full_pace_from stored earlier than day 11 can't open the Soft Launch's own days.
  assert.equal(capOn("2026-11-30", "2026-12-08", { ...HELD, full_pace_from: "2026-12-01" }), 15);
});

test("gate: approved on a later day: full pace from the next sending day after the approval", () => {
  // Approved Wed 16 Dec (day 13): Thu 17 Dec.
  const from = fullPaceStart("2026-11-30", HELD, "2026-12-16");
  assert.equal(from, "2026-12-17");
  assert.deepEqual(caps("2026-11-30", "2026-12-14", "2026-12-18", { ...HELD, full_pace_from: from }), {
    "2026-12-14": 15, "2026-12-15": 15, "2026-12-16": 15, "2026-12-17": 30, "2026-12-18": 30,
  });
  // Approved on a Friday: the next Monday. Approved the day before a holiday: the day after it.
  assert.equal(fullPaceStart("2026-11-30", HELD, "2026-12-18"), "2026-12-21");
  assert.equal(fullPaceStart("2026-11-30", HELD, "2026-12-24"), "2026-12-28", "Christmas is not a sending day");
  // Approved on a Saturday: Monday.
  assert.equal(fullPaceStart("2026-11-30", HELD, "2026-12-19"), "2026-12-21");
});

test("gate: undo (full_pace_from cleared) puts every day back at 15", () => {
  const approved = { ...HELD, full_pace_from: "2026-12-14" };
  assert.equal(capOn("2026-11-30", "2026-12-14", approved), 30);
  const undone = { ...approved, full_pace_from: null };
  assert.equal(capOn("2026-11-30", "2026-12-14", undone), 15);
});

test("gate: no Soft Launch (an empty ramp) is full pace from the start, approval or not", () => {
  assert.equal(capOn("2026-12-07", "2026-12-07", { ...HELD, ramp: [] }), 30);
  assert.equal(capOn("2026-12-07", "2026-12-21", { ...HELD, ramp: [] }), 30);
});

test("gate: the week ahead (War Room, Weekly Readiness, Daily Check, Next 5 Sending Days) agrees", () => {
  const args = { today: "2026-12-09", launchDay: "2026-11-27", sendStartDay: null, paceStart: "2026-11-30", followups: 1, contacts: [], queued: 0, nextPushDay: "2026-12-10" };
  const held = weekAhead({ ...args, settings: HELD });
  assert.deepEqual(held.filter((d) => d.sending).map((d) => d.cap), [15, 15, 15, 15, 15]);
  const approved = weekAhead({ ...args, settings: { ...HELD, full_pace_from: "2026-12-15" } });
  assert.deepEqual(approved.filter((d) => d.sending).map((d) => [d.day, d.cap]), [["2026-12-09", 15], ["2026-12-10", 15], ["2026-12-11", 15], ["2026-12-14", 15], ["2026-12-15", 30]]);
});

test("gate: the client's plan assumes day 11 until day 10 is over, then shows the held pace; it follows an approval", () => {
  // Before launch (no today): full pace assumed from day 11, as before the gate (the Launch Confirmation's months don't change).
  const before = sendingPlan({ total: 400, settings: HELD, launchDay: "2026-12-02", today: null });
  assert.deepEqual(before.slice(0, 3).map((w) => [w.phase, w.cap, Boolean(w.assumed)]), [["Soft Launch", 15, false], ["Follow-ups only", 15, false], ["Full pace", 30, true]]);
  // Day 10 (Tue 15 Dec), not approved: still assumed from day 11, and marked so.
  const day10 = sendingPlan({ total: 400, settings: HELD, launchDay: "2026-12-02", today: "2026-12-15" });
  assert.deepEqual([day10[2].cap, day10[2].assumed], [30, true]);
  // Day 13 (Fri 18 Dec), not approved: held at 15, as the caps really are; nothing says 30.
  const held = sendingPlan({ total: 400, settings: HELD, launchDay: "2026-12-02", today: "2026-12-18" });
  assert.ok(held.every((w) => w.cap === 15 && !w.assumed));
  assert.ok(held.every((w) => w.phase !== "Full pace"));
  // Approved for Fri 18 Dec: week 3 (Wed 16 Dec on) holds two days at 15, then 30; not an assumption.
  const approved = sendingPlan({ total: 400, settings: { ...HELD, full_pace_from: "2026-12-18" }, launchDay: "2026-12-02", today: "2026-12-17" });
  assert.equal(approved[2].cap, 30);
  assert.equal(Boolean(approved[2].assumed), false);
  assert.ok(approved[2].emails < 30 * 5, "two of its days are at 15");
});

test("the client-facing plan agrees: week 1 and 2 are the first 10 sending days, then full pace", () => {
  // Argentl-style: first sending day Wed 2 Dec.
  const plan = sendingPlan({ total: 400, settings: S, launchDay: "2026-12-02", today: "2026-12-15" });
  assert.deepEqual(plan.slice(0, 3).map((w) => [w.phase, w.cap, w.start, w.end, w.status]), [
    ["Soft Launch", 15, "2026-12-02", "2026-12-08", "done"],
    ["Follow-ups only", 15, "2026-12-09", "2026-12-15", "current"],
    ["Full pace", 30, "2026-12-16", "2026-12-22", "planned"],
  ]);
  // A holiday inside the plan: Thanksgiving week runs a day longer.
  const t = sendingPlan({ total: 200, settings: S, launchDay: "2026-11-23", today: null });
  assert.deepEqual([t[0].start, t[0].end, t[1].start, t[1].end, t[2].start], ["2026-11-23", "2026-11-30", "2026-12-01", "2026-12-07", "2026-12-08"]);
});

test("the week ahead (War Room, Weekly Readiness) caps by the same count", () => {
  // Dayroom on Wed 9 Dec: launch day Fri 27 Nov, first sending day Mon 30 Nov.
  const week = weekAhead({ today: "2026-12-09", launchDay: "2026-11-27", sendStartDay: null, paceStart: "2026-11-30", settings: S, followups: 1, contacts: [], queued: 0, nextPushDay: "2026-12-10" });
  assert.deepEqual(week.filter((d) => d.sending).map((d) => [d.day, d.cap]), [["2026-12-09", 15], ["2026-12-10", 15], ["2026-12-11", 15], ["2026-12-14", 30], ["2026-12-15", 30]]);
});
