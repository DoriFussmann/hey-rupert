import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_LIVE_SETTINGS } from "./live.ts";
import { weekPlan } from "./readiness.ts";
import {
  GUIDED_STEPS,
  stepOrder,
  afterConfirm,
  afterRun,
  asFlow,
  canConfirm,
  canRun,
  chunkDecision,
  finalVerified,
  nightlyBlock,
  summarySendGate,
  capacityOf,
  stepTitle,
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
/**
 * Every step up to n, in flow order, confirmed (and run). Since 2026-12-06 that is not "ids 1..n":
 * Replacements (id 20) comes after Email verification (8), so it is in upTo(11) onward.
 */
const upTo = (n: number, extra: Partial<FlowState> = {}): FlowState => {
  const ids = GUIDED_STEPS.map((st) => st.n as number).filter((k) => stepOrder(k) <= stepOrder(n));
  const marks = Object.fromEntries(ids.map((k) => [String(k), AT]).filter(([k]) => k !== "17" && k !== "18"));
  return { confirmed: { ...marks }, ran: { ...marks }, held: [], ...extra };
};

test("order: a step runs only when every earlier available step is confirmed; the push (17, 18) comes before the summary (19)", () => {
  assert.ok(canRun(emptyFlow(), 1).ok);
  const blocked = canRun(emptyFlow(), 3);
  assert.equal(blocked.ok, false);
  assert.match((blocked as { reason: string }).reason, /Confirm step 1 \(Week\) first/);
  assert.ok(canRun(upTo(2), 3).ok);
  // Part B (2026-12-05): 17 opens after 16, 18 after 17, and 19 after 18.
  assert.ok(canRun(upTo(16), 17).ok);
  assert.equal(canRun(upTo(16), 18).ok, false);
  assert.equal(canRun(upTo(16), 19).ok, false);
  assert.ok(canRun({ ...upTo(16), confirmed: { ...upTo(16).confirmed, 17: AT, 18: AT } }, 19).ok);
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

test("step status: running while a lead stage is incomplete; the push is a normal step", () => {
  const flow = { ...upTo(7), ran: { ...upTo(7).ran, 8: AT } };
  assert.equal(stepStatus(flow, 8, { complete: false }), "running");
  assert.equal(stepStatus(flow, 8, { complete: true }), "needs_you");
  assert.equal(stepStatus(flow, 17, { complete: true }), "locked");
  assert.equal(currentStep(upTo(16)), 17);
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

// Go Live approved long ago (the Soft Launch gate, 2026-12-10): full pace from sending day 11, as these tests were written for.
const settings = { ...DEFAULT_LIVE_SETTINGS, full_pace_from: "2000-01-01" };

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
      {
        company: "Argentl",
        held: false,
        sendingDays: "5",
        prep: { toAdd: 25, spares: 8, target: 33, asListed: 28, swapped: 2, replaced: 3, ready: 33, shortBy: 0 },
        notReached: [{ fund: "Acme Ventures", person: "Ann Lee", reason: "Bounced before. No one else at this fund to Swap in." }],
        watches: ["Copy: words differ in Market Fit (email 2)."],
      },
      { company: "Dex World", held: true, sendingDays: "5", prep: null, watches: [] },
    ],
  });
  assert.equal(email.subject, "Weekly Readiness · week of Dec 7 · 1 client ready, 1 not sending");
  assert.ok(email.text.startsWith(email.subject));
  // The lead-prep words (CEO, 2026-12-06): swapped and replaced are not inside "verified"; then the funds not reached.
  assert.match(
    email.text,
    /Argentl\n- Sending days: 5\n- Last lead-prep run: ready 33 of 33 \(to add 25 \+ 8 spares\): verified as listed 28 · swapped 2 · replaced 3\n- Funds not reached this week:\n  · Acme Ventures \(Ann Lee\): Bounced before\. No one else at this fund to Swap in\.\n- Watch: Copy: words differ/,
  );
  assert.match(email.text, /Not sending this week: Dex World\./);
  assert.match(email.text, /The push to Instantly \(steps 17 and 18\) isn't available yet/);
  assert.ok(email.text.trimEnd().endsWith("Open: https://portal.example/admin/readiness?week=2026-12-07"));
  assert.doesNotMatch(summaryEmail({ weekStart: "2026-12-07", portalUrl: "p", pushAvailable: true, clients: [] }).text, /isn't available yet/);
});

test("confirm: an active client with no result for the step blocks; held clients don't; a confirmed step can't be confirmed again", () => {
  const flow = { ...upTo(5), ran: { ...upTo(5).ran, 6: AT } };
  const missing = canConConfirm(flow, { a: "ok", b: undefined });
  assert.equal(missing.ok, false);
  assert.match((missing as { reason: string }).reason, /Not run for Beta: re-do the step/);
  assert.ok(canConConfirm({ ...flow, held: ["b"] }, { a: "ok", b: undefined }).ok);
  const done = afterConfirm(flow, 6, AT);
  assert.equal(canConfirm(done, 6, { states: { a: "ok" }, complete: true }).ok, false);
});
function canConConfirm(flow: FlowState, states: Record<string, "ok" | undefined>) {
  return canConfirm(flow, 6, { states, complete: true, names: { a: "Alpha", b: "Beta" } });
}

test("a stage doesn't stay running for a client no longer in scope", () => {
  const rows = [lead({ clientId: "a", webState: "pass" }), lead({ clientId: "gone", webState: "pending" })];
  assert.equal(stageComplete(rows, "web"), false);
  assert.equal(stageComplete(rows, "web", [], ["a"]), true);
  assert.deepEqual(stageProgress(rows, "web", [], ["a"]).total, { total: 1, done: 1, pct: 100 });
});

test("nightly window: no lead step or chunk from 00:30 to 01:30 UTC, or while the nightly check runs", () => {
  const at = (hhmm: string) => Date.parse(`2026-12-06T${hhmm}:00Z`);
  assert.equal(nightlyBlock({ now: at("00:29"), presendRunning: false }), null);
  const blocked = nightlyBlock({ now: at("00:30"), presendRunning: false })!;
  assert.equal(blocked.reason, "The nightly check is running. Try again after 8:30 pm ET.");
  assert.equal(new Date(blocked.retryAt).toISOString(), "2026-12-06T01:30:00.000Z");
  assert.ok(nightlyBlock({ now: at("01:00"), presendRunning: false }));
  assert.ok(nightlyBlock({ now: at("01:29"), presendRunning: false }));
  assert.equal(nightlyBlock({ now: at("01:30"), presendRunning: false }), null);
  // The nightly run still going after the window (or the 5am-style rerun): wait a minute and ask again.
  const running = nightlyBlock({ now: at("02:10"), presendRunning: true })!;
  assert.equal(running.retryAt, at("02:10") + 60_000);
  // A chunk started at 00:29 lasts at most the route's 800 s: done by 00:43, before the 01:00 UTC run.
  assert.ok(at("00:29") + 800_000 < at("00:55"));
});

test("auto-continue: continue, wait (lock or nightly window), or stop on a chunk that changed nothing", () => {
  const base = { running: true, locked: false, blockedUntil: null, now: 1_000, ranAt: "2026-12-05T20:00:00.000Z", lastChunk: null };
  assert.equal(chunkDecision(base), "continue");
  assert.equal(chunkDecision({ ...base, running: false }), "idle");
  assert.equal(chunkDecision({ ...base, locked: true }), "wait");
  assert.equal(chunkDecision({ ...base, blockedUntil: 5_000 }), "wait");
  assert.equal(chunkDecision({ ...base, blockedUntil: 500 }), "continue");
  assert.equal(chunkDecision({ ...base, lastChunk: { at: "2026-12-05T20:05:00.000Z", changed: 4 } }), "continue");
  assert.equal(chunkDecision({ ...base, lastChunk: { at: "2026-12-05T20:05:00.000Z", changed: 0 } }), "stalled");
  // A Re-do after the stalled chunk starts afresh.
  assert.equal(chunkDecision({ ...base, ranAt: "2026-12-05T20:10:00.000Z", lastChunk: { at: "2026-12-05T20:05:00.000Z", changed: 0 } }), "continue");
});

test("summary email goes once: refused when confirmed or already claimed; a re-send says updated", () => {
  assert.ok(summarySendGate({ confirmed: false, sentAt: null }).ok);
  assert.equal(summarySendGate({ confirmed: true, sentAt: "2026-12-05T21:00:00Z" }).ok, false);
  assert.equal(summarySendGate({ confirmed: false, sentAt: "2026-12-05T21:00:00Z" }).ok, false);
  const again = summaryEmail({ weekStart: "2026-12-07", portalUrl: "p", pushAvailable: false, clients: [], updated: true });
  assert.ok(again.subject.startsWith("Updated: Weekly Readiness · week of Dec 7"));
  assert.match(again.text, /replaces the summary sent earlier/);
});

test("final list: leads from the list pushed since count as verified", () => {
  const pass = { send_check: "pass" as const };
  const none = { send_check: null };
  // 10 required; the nightly push sent 4 of the list since; the queue now starts with 6 passes.
  assert.equal(finalVerified({ required: 10, pushedSinceList: 4, queue: [pass, pass, pass, pass, pass, pass, none] }), 10);
  // Without counting the pushed ones the head of the queue would read short.
  assert.equal(finalVerified({ required: 10, pushedSinceList: 0, queue: [pass, pass, pass, pass, pass, pass, none] }), 6);
  assert.equal(finalVerified({ required: 3, pushedSinceList: 5, queue: [] }), 3);
  assert.equal(finalCell({ required: 10, verified: finalVerified({ required: 10, pushedSinceList: 4, queue: Array(6).fill(pass) }) }).state, "ok");
});

test("step 4 is 'Emails this week': emails this week − follow-ups = new-lead slots", () => {
  assert.equal(stepTitle(4), "Emails This Week");
  // First sending day Mon 30 Nov: the week of 14 Dec is past the first 10 sending days, so full pace (30).
  const plan = weekPlan({ weekStart: "2026-12-14", launchDay: "2026-11-30", sendStartDay: null, paceStart: "2026-11-30", settings, followups: 1, contacts: [], waiting: 400, nextPushDay: "2026-12-14" });
  const cap = capacityOf(plan);
  assert.equal(cap.totalSends - cap.followups, cap.slots);
  assert.equal(cap.totalSends, 150, "5 sending days at 30, the full pace after the first 10 sending days");
});
