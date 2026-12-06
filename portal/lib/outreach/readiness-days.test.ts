import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_LIVE_SETTINGS } from "./live.ts";
import { asFlow, dayTooLate, honouredChoices, isChecked, overridesFrom, paceTotals, setHold, type PaceCell } from "./readiness-flow.ts";

// Step 3's day choices made safe for live clients: too-late days are fixed, and the live jobs
// honour a stored choice only while its week has step 3 confirmed and the client isn't held.

const settings = { timezone: DEFAULT_LIVE_SETTINGS.timezone, to: DEFAULT_LIVE_SETTINGS.to }; // Eastern, window to 17:00
const at = (iso: string) => Date.parse(iso);

test("too late to change: every day up to the one the next evening push loads", () => {
  // Saturday afternoon: Friday evening's push already loaded Monday; Tuesday on can change.
  const saturday = at("2026-12-05T20:00:00Z"); // Sat 3 pm ET
  assert.equal(dayTooLate("2026-12-07", saturday, settings), true);
  assert.equal(dayTooLate("2026-12-08", saturday, settings), false);
  // Tuesday morning, window open: today is fixed, Wednesday still changeable.
  const tuesdayMorning = at("2026-12-08T15:00:00Z"); // Tue 10 am ET
  assert.equal(dayTooLate("2026-12-08", tuesdayMorning, settings), true);
  assert.equal(dayTooLate("2026-12-09", tuesdayMorning, settings), false);
  // From the window's close (5 pm ET) the next day is fixed, ahead of its 8 pm push.
  const tuesdayEvening = at("2026-12-08T22:30:00Z"); // Tue 5:30 pm ET
  assert.equal(dayTooLate("2026-12-09", tuesdayEvening, settings), true);
  assert.equal(dayTooLate("2026-12-10", tuesdayEvening, settings), false);
  // Friday after the close: Monday is fixed all weekend.
  assert.equal(dayTooLate("2026-12-14", at("2026-12-11T23:00:00Z"), settings), true);
  assert.equal(dayTooLate("2026-12-15", at("2026-12-11T23:00:00Z"), settings), false);
});

const cell = (day: string, over: Partial<PaceCell> = {}): PaceCell => ({ day, cap: 30, warmup: false, defaultSending: true, offReason: null, locked: false, ...over });

test("a too-late day gets no new row and keeps what was in force", () => {
  const rows = [{ clientId: "a", cells: [cell("2026-12-07", { tooLate: true }), cell("2026-12-08")] }];
  const choices = { a: { "2026-12-07": false, "2026-12-08": false } };
  assert.deepEqual(overridesFrom(rows, choices), [{ clientId: "a", day: "2026-12-08", sending: false }]);
  // Not confirmed: a too-late day shows its default, whatever was chosen; confirmed: the stored (in-force) choice.
  assert.equal(isChecked(rows[0].cells[0], false), true);
  assert.equal(isChecked(rows[0].cells[0], false, false), false);
  assert.deepEqual(paceTotals(rows, choices).perClient, { a: 30 });
  assert.deepEqual(paceTotals(rows, choices, true).perClient, { a: 0 });
});

test("the live jobs honour a stored choice only while step 3 is confirmed and the client isn't held", () => {
  const rows = [
    { clientId: "a", day: "2026-12-09", weekStart: "2026-12-07", sending: false },
    { clientId: "b", day: "2026-12-09", weekStart: "2026-12-07", sending: false },
    { clientId: "a", day: "2026-12-16", weekStart: "2026-12-14", sending: false },
    { clientId: "a", day: "2026-12-25", weekStart: "2026-12-21", sending: true },
  ];
  const weeks = new Map([
    ["2026-12-07", { step3Confirmed: true, held: ["b"] }],
    ["2026-12-14", { step3Confirmed: false, held: [] }], // un-confirmed, its rows left behind by a failed clean-up
  ]);
  const honoured = honouredChoices(rows, weeks);
  assert.equal(honoured.get("a")?.get("2026-12-09"), false);
  assert.equal(honoured.get("b"), undefined, "held client: ignored");
  assert.equal(honoured.get("a")?.get("2026-12-16"), undefined, "week un-confirmed: ignored");
  assert.equal(honoured.get("a")?.get("2026-12-25"), undefined, "week not readable: ignored");
  assert.equal(honouredChoices(rows, new Map()).size, 0, "readiness_weeks unreadable: no choices");
});

test("holding a client takes its choices out of force through the same rule", () => {
  const flow = setHold(asFlow({ confirmed: { 1: { at: "x", by: null }, 2: { at: "x", by: null }, 3: { at: "x", by: null } } }), "a", true);
  const weeks = new Map([["2026-12-07", { step3Confirmed: Boolean(flow.confirmed["3"]), held: flow.held }]]);
  assert.equal(honouredChoices([{ clientId: "a", day: "2026-12-09", weekStart: "2026-12-07", sending: false }], weeks).size, 0);
});
