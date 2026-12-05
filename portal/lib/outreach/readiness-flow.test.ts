import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_LIVE_SETTINGS } from "./live.ts";
import { weekPlan } from "./readiness.ts";
import {
  afterConfirm,
  afterRun,
  asFlow,
  canConfirm,
  canRun,
  capacityOf,
  costOf,
  currentStep,
  emptyFlow,
  finalCell,
  inboxHealthCell,
  paceDays,
  redoLoses,
  redoStageRows,
  requiredCell,
  requiredOf,
  setHold,
  stageCell,
  stageComplete,
  stageProgress,
  stepStatus,
  summaryEmail,
  weekCalendar,
  weekChoices,
  worstState,
  type FlowState,
  type LeadRow,
} from "./readiness-flow.ts";

const AT = { at: "2026-12-05T20:00:00.000Z", by: "admin@heyrupert.com" };
/** Steps 1..n confirmed (and run). */
const upTo = (n: number, extra: Partial<FlowState> = {}): FlowState => {
  const marks = Object.fromEntries(Array.from({ length: n }, (_, i) => [String(i + 1), AT]).filter(([k]) => k !== "17" && k !== "18"));
  return { confirmed: { ...marks }, ran: { ...marks }, held: [], ...extra };
};

test("order: a step runs only when every earlier available step is confirmed; 17 and 18 are never available", () => {
  assert.ok(canRun(emptyFlow(), 1).ok);
  const blocked = canRun(emptyFlow(), 3);
  assert.equal(blocked.ok, false);
  assert.match((blocked as { reason: string }).reason, /Confirm step 1 \(Week\) first/);
  assert.ok(canRun(upTo(2), 3).ok);
  assert.equal(canRun(upTo(16), 17).ok, false);
  assert.equal(canRun(upTo(16), 18).ok, false);
  // 19 opens after 16 (17 and 18 are skipped in Part A).
  assert.ok(canRun(upTo(16), 19).ok);
  assert.equal(canRun(upTo(15), 19).ok, false);
  assert.equal(canRun(emptyFlow(), 99).ok, false);
});

test("confirm: a problem on any client blocks; a watch or n/a doesn't; held clients are ignored", () => {
  const flow = { ...upTo(5), ran: { ...upTo(5).ran, 6: AT } };
  assert.ok(canConfirm(flow, 6, { states: { a: "ok", b: "watch", c: "na" }, complete: true }).ok);
  const red = canConfirm(flow, 6, { states: { a: "ok", b: "problem" }, complete: true });
  assert.equal(red.ok, false);
  assert.match((red as { reason: string }).reason, /problem/);
  assert.ok(canConfirm({ ...flow, held: ["b"] }, 6, { states: { a: "ok", b: "problem" }, complete: true }).ok);
  // Not run yet, or still running: no Confirm.
  assert.equal(canConfirm(upTo(5), 6, { states: {}, complete: true }).ok, false);
  assert.equal(canConfirm(flow, 6, { states: { a: "ok" }, complete: false }).ok, false);
  // An earlier step not confirmed: no Confirm.
  assert.equal(canConfirm({ ...upTo(3), ran: { ...upTo(3).ran, 6: AT } }, 6, { states: {}, complete: true }).ok, false);
});

test("re-do un-confirms the step and every later one, and clears later runs", () => {
  const flow = upTo(9);
  assert.deepEqual(redoLoses(flow, 6), [6, 7, 8, 9]);
  const after = afterRun(flow, 6, { at: "2026-12-06T10:00:00.000Z", by: "x" });
  assert.deepEqual(Object.keys(after.confirmed).map(Number).sort((a, b) => a - b), [1, 2, 3, 4, 5]);
  assert.deepEqual(Object.keys(after.ran).map(Number).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);
  assert.equal(after.ran["6"].by, "x");
  assert.equal(currentStep(after), 6);
  assert.equal(stepStatus(after, 6, { complete: true }), "needs_you");
  assert.equal(stepStatus(after, 7, { complete: true }), "locked");
  const confirmed = afterConfirm(after, 6, AT);
  assert.equal(stepStatus(confirmed, 6, { complete: true }), "confirmed");
  assert.equal(stepStatus(confirmed, 7, { complete: true }), "ready");
});

test("step status: running while a lead stage is incomplete; 17 and 18 unavailable", () => {
  const flow = { ...upTo(7), ran: { ...upTo(7).ran, 8: AT } };
  assert.equal(stepStatus(flow, 8, { complete: false }), "running");
  assert.equal(stepStatus(flow, 8, { complete: true }), "needs_you");
  assert.equal(stepStatus(flow, 17, { complete: true }), "unavailable");
  assert.equal(currentStep(upTo(16)), 19);
  assert.equal(currentStep(emptyFlow()), 1);
});

test("hold: holding only removes the client; bringing it back un-confirms everything after step 2", () => {
  const flow = upTo(8);
  const held = setHold(flow, "c1", true);
  assert.deepEqual(held.held, ["c1"]);
  assert.equal(Object.keys(held.confirmed).length, 8);
  const back = setHold(held, "c1", false);
  assert.deepEqual(back.held, []);
  assert.deepEqual(Object.keys(back.confirmed).map(Number).sort(), [1, 2]);
  assert.deepEqual(Object.keys(back.ran).map(Number).sort(), [1, 2]);
  assert.equal(setHold(flow, "nobody", false), flow, "bringing back a client that wasn't held changes nothing");
  assert.equal(worstState({ a: "ok", b: "problem" }, ["b"]), "ok");
  assert.equal(worstState({ a: "watch", b: "ok" }, []), "watch");
});

test("the stored flow is read defensively", () => {
  assert.deepEqual(asFlow(null), emptyFlow());
  assert.deepEqual(asFlow({ confirmed: { 1: AT, 2: { nope: true } }, ran: "x", held: ["a", "a", 3] }), { confirmed: { 1: AT }, ran: {}, held: ["a", "3"] });
});

test("week: next week at the weekend; this or next on a weekday; holidays named on the tiles", () => {
  assert.deepEqual(weekChoices("2026-12-05"), { default: "2026-12-07", choices: [{ weekStart: "2026-12-07", label: "Next week" }] });
  const wed = weekChoices("2026-12-09");
  assert.equal(wed.default, "2026-12-14");
  assert.deepEqual(wed.choices.map((c) => c.weekStart), ["2026-12-07", "2026-12-14"]);
  const xmas = weekCalendar("2026-12-21");
  assert.equal(xmas.length, 5);
  assert.equal(xmas[4].holiday, "Christmas Day");
  assert.equal(xmas[0].holiday, null);
});

const settings = { ...DEFAULT_LIVE_SETTINGS };

test("pace, capacity and required: from the week plan, with unsent leftovers subtracted", () => {
  const plan = weekPlan({ weekStart: "2026-12-21", launchDay: "2026-12-16", sendStartDay: "2026-12-16", settings, followups: 2, contacts: [], waiting: 400, nextPushDay: "2026-12-21" });
  assert.deepEqual(
    paceDays(plan).map((d) => d.cap || d.off),
    [15, 15, 15, 15, "Christmas Day"],
  );
  const cap = capacityOf(plan);
  assert.deepEqual(cap, { totalSends: 60, followups: 0, slots: 60 });
  const r = requiredOf({ slots: cap.slots, unsent: 10, waiting: 80, available: 40 });
  assert.deepEqual(r, { slots: 60, unsent: 10, waiting: 80, available: 40, required: 50, shortfall: 10 });
  const red = requiredCell(r);
  assert.equal(red.state, "problem");
  assert.equal(red.value, "10 short");
  assert.match(red.detail, /40 of them held by the second-contact delay/);
  assert.equal(requiredCell(requiredOf({ slots: 60, unsent: 10, waiting: 80, available: 80 })).state, "ok");
  assert.equal(requiredOf({ slots: 5, unsent: 10, waiting: 0, available: 0 }).required, 0);
});

test("final list: short is a problem; inbox health is a watch at worst", () => {
  assert.equal(finalCell({ required: 50, verified: 49 }).state, "problem");
  assert.equal(finalCell({ required: 50, verified: 50 }).state, "ok");
  assert.equal(finalCell({ required: 0, verified: 0 }).state, "na");
  assert.equal(inboxHealthCell({ email: "a@b.co", score: 92, landed: 0.97 }).state, "ok");
  assert.equal(inboxHealthCell({ email: "a@b.co", score: 60, landed: 0.97 }).state, "watch");
  assert.equal(inboxHealthCell({ email: "a@b.co", score: 95, landed: 0.8 }).state, "watch");
  assert.equal(inboxHealthCell({ email: "a@b.co", score: null, landed: null }).state, "na");
  assert.equal(inboxHealthCell({ email: "a@b.co", score: null, landed: null, error: "Instantly 500" }).state, "watch");
});

const lead = (over: Partial<LeadRow>): LeadRow => ({
  clientId: "a",
  messageId: Math.random().toString(36).slice(2),
  position: 0,
  person: "P",
  fund: "F",
  email: "p@f.vc",
  verifiedBefore: false,
  webState: null,
  hunterState: null,
  swapState: null,
  reason: null,
  how: null,
  replacement: null,
  cost: null,
  updatedAt: null,
  ...over,
});

test("progress: n of m and % per client and in total; held clients don't count; complete when nothing waits", () => {
  const rows = [
    lead({ webState: "pass", cost: { usd: 0.1, searches: 2, hunter: 0 } }),
    lead({ webState: "hunter", hunterState: "pending" }),
    lead({ webState: "pending" }),
    lead({ webState: "swap", swapState: "pending" }),
    lead({ clientId: "b", webState: "pending" }),
  ];
  const p = stageProgress(rows, "web");
  assert.deepEqual(p.byClient.a, { total: 4, done: 3, pct: 75 });
  assert.deepEqual(p.byClient.b, { total: 1, done: 0, pct: 0 });
  assert.deepEqual(p.total, { total: 5, done: 3, pct: 60 });
  assert.deepEqual(stageProgress(rows, "web", ["b"]).total, { total: 4, done: 3, pct: 75 });
  assert.deepEqual(stageProgress(rows, "hunter").total, { total: 1, done: 0, pct: 0 });
  assert.equal(stageComplete(rows, "web"), false);
  assert.equal(stageComplete(rows.filter((r) => r.webState !== "pending"), "web"), true);
  assert.equal(stageComplete(rows.slice(0, 2).concat(rows[3], rows[4]), "web", ["b"]), true);
  assert.deepEqual(stageProgress([], "swap").total, { total: 0, done: 0, pct: 100 });
  assert.deepEqual(costOf(rows), { usd: 0.1, searches: 2, hunter: 0 });
  assert.equal(stageCell(rows.filter((r) => r.clientId === "a"), "web").state, "pending");
  assert.equal(stageCell([lead({ webState: "pass" }), lead({ webState: "error" })], "web").state, "watch");
  assert.equal(stageCell([lead({ swapState: "swapped" }), lead({ swapState: "out" })], "swap").state, "watch");
  assert.equal(stageCell([lead({ webState: null })], "hunter").state, "na");
});

test("re-doing a lead stage never resets a lead that passed or was already Swapped", () => {
  const rows = [
    lead({ messageId: "verified", verifiedBefore: true, webState: "pass" }),
    lead({ messageId: "passed", webState: "pass" }),
    lead({ messageId: "hunterPass", webState: "hunter", hunterState: "pass" }),
    lead({ messageId: "error", webState: "error" }),
    lead({ messageId: "toSwap", webState: "swap", swapState: "pending" }),
    lead({ messageId: "swapped", webState: "swap", swapState: "swapped" }),
    lead({ messageId: "hunterErr", webState: "hunter", hunterState: "error" }),
    lead({ messageId: "swapErr", webState: "swap", swapState: "error" }),
  ];
  const web = Object.fromEntries(redoStageRows(rows, "web").map((r) => [r.messageId, [r.webState, r.hunterState, r.swapState]]));
  assert.deepEqual(web.verified, ["pass", null, null]);
  assert.deepEqual(web.passed, ["pass", null, null]);
  assert.deepEqual(web.hunterPass, ["hunter", "pass", null]);
  assert.deepEqual(web.error, ["pending", null, null]);
  assert.deepEqual(web.toSwap, ["pending", null, null]);
  assert.deepEqual(web.swapped, ["swap", null, "swapped"]);
  const hunter = Object.fromEntries(redoStageRows(rows, "hunter").map((r) => [r.messageId, [r.webState, r.hunterState, r.swapState]]));
  assert.deepEqual(hunter.hunterPass, ["hunter", "pass", null]);
  assert.deepEqual(hunter.hunterErr, ["hunter", "pending", null]);
  assert.deepEqual(hunter.error, ["error", null, null]);
  const swap = Object.fromEntries(redoStageRows(rows, "swap").map((r) => [r.messageId, r.swapState]));
  assert.equal(swap.swapErr, "pending");
  assert.equal(swap.swapped, "swapped");
  assert.equal(swap.toSwap, "pending");
});

test("summary email preview: per client, held clients named, watches listed, and the push line in Part A", () => {
  const email = summaryEmail({
    weekStart: "2026-12-07",
    portalUrl: "https://portal.example",
    pushAvailable: false,
    clients: [
      { company: "Argentl", held: false, sendingDays: "5", required: 120, verified: 120, swapped: 3, watches: ["Copy: words differ in Market Fit (email 2)."] },
      { company: "Dex World", held: true, sendingDays: "5", required: null, verified: null, swapped: null, watches: [] },
    ],
  });
  assert.equal(email.subject, "Weekly Readiness · week of Dec 7 · 1 client ready, 1 held out");
  assert.ok(email.text.startsWith(email.subject));
  assert.match(email.text, /Argentl\n- Sending days: 5\n- Required 120 · verified 120 · swapped 3\n- Watch: Copy: words differ/);
  assert.match(email.text, /Held out of this week: Dex World\./);
  assert.match(email.text, /The push to Instantly \(steps 17 and 18\) isn't available yet/);
  assert.ok(email.text.trimEnd().endsWith("Open: https://portal.example/admin/readiness?week=2026-12-07"));
  assert.doesNotMatch(summaryEmail({ weekStart: "2026-12-07", portalUrl: "p", pushAvailable: true, clients: [] }).text, /isn't available yet/);
});
