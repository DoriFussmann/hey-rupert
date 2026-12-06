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

test("re-opening the days waits while a switched day is already set (keyed on the choice, not the date)", async () => {
  const { fixedDayBlock } = await import("./readiness-flow.ts");
  const settingsFor = () => settings;
  // Monday Dec 14 switched off, confirmed on Wednesday; Friday's push skipped Monday. Saturday afternoon re-do of step 2:
  const monday = [{ clientId: "d", company: "Dayroom Labs", day: "2026-12-14", sending: false }];
  assert.equal(fixedDayBlock({ step3Confirmed: true, rows: monday, now: at("2026-12-09T15:00:00Z"), settingsFor }), null, "Wednesday: Monday still open");
  assert.equal(
    fixedDayBlock({ step3Confirmed: true, rows: monday, now: at("2026-12-12T20:00:00Z"), settingsFor }),
    "Dayroom Labs has Monday switched off and that day is already set. Days can't be re-opened until it has passed.",
  );
  // Mid-week, 6 pm ET Tuesday: Wednesday's choice is set (the window closed), Thursday's isn't.
  const tue6pm = at("2026-12-15T23:00:00Z");
  assert.match(fixedDayBlock({ step3Confirmed: true, rows: [{ clientId: "d", company: "Dayroom Labs", day: "2026-12-16", sending: false }], now: tue6pm, settingsFor })!, /Wednesday switched off/);
  assert.equal(fixedDayBlock({ step3Confirmed: true, rows: [{ clientId: "d", company: "Dayroom Labs", day: "2026-12-17", sending: false }], now: tue6pm, settingsFor }), null);
  // A holiday switched on reads "on".
  assert.match(fixedDayBlock({ step3Confirmed: true, rows: [{ clientId: "a", company: "Argentl", day: "2026-12-25", sending: true }], now: at("2026-12-24T23:00:00Z"), settingsFor })!, /Argentl has Friday switched on/);
  // No choices, or step 3 not confirmed: the weekend re-do is allowed.
  assert.equal(fixedDayBlock({ step3Confirmed: true, rows: [], now: at("2026-12-12T20:00:00Z"), settingsFor }), null);
  assert.equal(fixedDayBlock({ step3Confirmed: false, rows: monday, now: at("2026-12-12T20:00:00Z"), settingsFor }), null);
});

test("at Confirm, choices on days already set are dropped and named", async () => {
  const { tooLateChoices } = await import("./readiness-flow.ts");
  const cells = [cell("2026-12-14", { tooLate: true }), cell("2026-12-15", { tooLate: true }), cell("2026-12-16"), cell("2026-12-18", { tooLate: true, locked: true })];
  assert.deepEqual(tooLateChoices(cells, { "2026-12-14": false, "2026-12-15": true, "2026-12-16": false, "2026-12-18": true }), [{ day: "2026-12-14", stays: true }]);
  assert.deepEqual(tooLateChoices(cells, undefined), []);
});

test("verifiedLabel: No, or Yes with how long ago", async () => {
  const { verifiedLabel } = await import("./readiness-flow.ts");
  const now = Date.parse("2026-12-06T14:00:00Z");
  assert.equal(verifiedLabel({ verifiedBefore: false, verifiedAt: null }, now), "No");
  assert.equal(verifiedLabel({ verifiedBefore: true, verifiedAt: null }, now), "Yes");
  assert.equal(verifiedLabel({ verifiedBefore: true, verifiedAt: "2026-12-06T02:00:00Z" }, now), "Yes · today");
  assert.equal(verifiedLabel({ verifiedBefore: true, verifiedAt: "2026-12-05T02:00:00Z" }, now), "Yes · 1 day");
  assert.equal(verifiedLabel({ verifiedBefore: true, verifiedAt: "2026-10-01T14:00:00Z" }, now), "Yes · 66 days");
});

test("inbox health: Instantly's 0 with no warm-up email is not a warning", async () => {
  const { inboxHealthCell } = await import("./readiness-flow.ts");
  assert.equal(inboxHealthCell({ email: "a@b.co", score: 0, landed: null }).state, "na", "0 and no warm-up mail: nothing to score");
  assert.equal(inboxHealthCell({ email: "a@b.co", score: 0, landed: null, warmupOn: false }).state, "na");
  assert.equal(inboxHealthCell({ email: "a@b.co", score: 100, landed: null, warmupOn: false }).state, "na", "warm-up off: a leftover score isn't shown as health");
  assert.equal(inboxHealthCell({ email: "a@b.co", score: 0, landed: 0, warmupOn: true, warmupSent: 12 }).state, "watch", "warm-up mail went out and none reached the inbox: a real 0");
  assert.equal(inboxHealthCell({ email: "a@b.co", score: 96, landed: 0.96, warmupOn: true, warmupSent: 50 }).state, "ok");
});

test("bounce step: the last 7 days and since launch, from the War Room cells", async () => {
  const { bounceKpis } = await import("./readiness-flow.ts");
  const k = bounceKpis("Bounce rate 2.1%: 3 of 140 in the last 7 days.", "98.2% delivered: 275 of 280 delivered since launch.");
  assert.deepEqual(k.recent, { sent: 140, bounced: 3, rate: "2.1%" });
  assert.deepEqual(k.total, { sent: 280, bounced: 5, rate: "1.8%" });
  assert.deepEqual(bounceKpis("Nothing sent in the last 7 days.", "Nothing sent yet."), { recent: null, total: null });
});

test("the bounce step's red is an alert: Confirm stays open; other steps still block", async () => {
  const { canConfirm, asFlow } = await import("./readiness-flow.ts");
  const mark = { at: "2026-12-06T00:00:00Z", by: "a" };
  const order = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 20, 11, 12, 13, 14, 15];
  const upTo = (last: number) => Object.fromEntries(order.slice(0, order.indexOf(last) + 1).map((k) => [String(k), mark]));
  const before14 = asFlow({ confirmed: upTo(13), ran: { ...upTo(13), "14": mark }, held: [] });
  const gate = canConfirm(before14, 14, { states: { a: "problem", b: "ok" }, complete: true });
  assert.ok(gate.ok, gate.ok ? "" : gate.reason);
  const before13 = asFlow({ confirmed: upTo(12), ran: { ...upTo(12), "13": mark }, held: [] });
  assert.equal(canConfirm(before13, 13, { states: { a: "problem", b: "ok" }, complete: true }).ok, false);
});
