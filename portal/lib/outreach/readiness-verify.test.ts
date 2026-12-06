import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GUIDED_STEPS,
  STARTED_STEPS,
  afterConfirm,
  afterRun,
  asFlow,
  canConfirm,
  canRun,
  currentStep,
  displayNo,
  isAvailable,
  leadProgress,
  nextVerifyWork,
  redoVerifyRows,
  stepStatus,
  stepTitle,
  verifyCell,
  verifyComplete,
  verifySummary,
  type FlowState,
  type LeadRow,
} from "./readiness-flow.ts";

// Email verification (CEO, 2026-12-06): one step on the lead table, name by name, client by
// client, replacing the Web check, Hunter check and Swaps. Internal id 8; 9 and 10 retired.

const AT = { at: "2026-12-06T15:00:00.000Z", by: "admin@heyrupert.com" };
const marks = (ns: number[]) => Object.fromEntries(ns.map((n) => [String(n), AT]));
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

let seq = 0;
const lead = (over: Partial<LeadRow>): LeadRow => ({
  clientId: "a",
  messageId: `m${(seq += 1)}`,
  position: 0,
  person: "P",
  fund: "F",
  email: "p@f.vc",
  verifiedBefore: false,
  webState: "pending",
  hunterState: null,
  swapState: null,
  reason: null,
  how: null,
  replacement: null,
  cost: null,
  updatedAt: null,
  ...over,
});

test("the step list: Email verification in place of three steps, then Replacements; numbered 1 to 18; internal ids unchanged", () => {
  assert.equal(stepTitle(8), "Email verification");
  assert.equal(isAvailable(9), false);
  assert.equal(isAvailable(10), false);
  const shown = GUIDED_STEPS.filter((s) => isAvailable(s.n));
  // 18 since Replacements (2026-12-06; was 17): every shown number after Email verification moved up one.
  assert.equal(shown.length, 18);
  assert.deepEqual(shown.map((s) => displayNo(s.n)), range(1, 18));
  assert.equal(displayNo(8), 8);
  assert.equal(displayNo(20), 9, "Replacements is shown as 9");
  assert.equal(displayNo(11), 10, "Final list is shown as 10");
  assert.equal(displayNo(17), 16);
  assert.equal(displayNo(19), 18);
  assert.deepEqual(STARTED_STEPS, { 8: "Verify all", 20: "Replace all", 17: "Push to Instantly" });
});

test("gating: the retired steps are never required; the shown number names the step to confirm", () => {
  // 11 opens once 8 (which confirms 9 and 10) and Replacements (20, since 2026-12-06) are confirmed.
  assert.ok(canRun(asFlow({ confirmed: marks([...range(1, 10), 20]), ran: marks([...range(1, 8), 20]) }), 11).ok);
  assert.ok(canRun(asFlow({ confirmed: marks(range(1, 10)), ran: marks(range(1, 8)) }), 20).ok, "Replacements opens right after 8");
  assert.equal(canRun(asFlow({ confirmed: marks(range(1, 7)) }), 9).ok, false);
  const r = canRun(asFlow({ confirmed: marks(range(1, 7)) }), 11);
  assert.equal(r.ok, false);
  assert.match((r as { reason: string }).reason, /Confirm step 8 \(Email verification\) first/);
  const late = canRun(asFlow({ confirmed: marks([...range(1, 10), 20, 11, 12, 13]), ran: marks([20]) }), 15);
  assert.match((late as { reason: string }).reason, /Confirm step 13 \(Last week's bounce rate\) first/, "internal 14 shows as 13 (12 before Replacements)");
  // Confirming 8 confirms the retired steps with it.
  const flow = afterConfirm({ confirmed: marks(range(1, 7)), ran: marks(range(1, 8)), held: [] }, 8, AT);
  assert.ok(flow.confirmed["9"] && flow.confirmed["10"]);
  assert.equal(currentStep(flow), 20, "then Replacements (was 11 before 2026-12-06)");
  // A re-do of 8 un-confirms 8 to 19, the retired ones too.
  const redone = afterRun(flow, 8, AT);
  assert.equal(redone.confirmed["9"], undefined);
});

test("in-flight weeks: fresh, at step 7, old 8 confirmed with 9 running, old 8 to 10 confirmed", () => {
  // Fresh week.
  const fresh = asFlow(null);
  assert.equal(currentStep(fresh), 1);
  // At step 7 (the CEO's week right now): 7 open, then Email verification.
  const at7 = asFlow({ confirmed: marks(range(1, 6)), ran: marks(range(1, 7)) });
  assert.equal(currentStep(at7), 7);
  assert.equal(stepStatus(at7, 8, { complete: true }), "locked");
  // Old Web check confirmed, Hunter check running: the new step isn't confirmed; it continues the leads.
  const mid = asFlow({ confirmed: marks(range(1, 8)), ran: marks(range(1, 9)) });
  assert.equal(mid.confirmed["8"], undefined);
  assert.equal(currentStep(mid), 8);
  assert.equal(stepStatus(mid, 8, { complete: false }), "running");
  assert.equal(stepStatus(mid, 8, { complete: true }), "needs_you");
  assert.equal(canRun(mid, 11).ok, false);
  // Old 8, 9 and 10 all confirmed: the new step counts as confirmed; Replacements comes next (since 2026-12-06).
  const done = asFlow({ confirmed: marks(range(1, 10)), ran: marks(range(1, 10)) });
  assert.ok(done.confirmed["8"]);
  assert.equal(currentStep(done), 20);
  assert.ok(canRun(done, 20).ok);
  assert.equal(canRun(done, 11).ok, false);
});

test("order: client by client, four names at a time, each batch through web, then Hunter, then Swap", () => {
  const rows = [
    ...range(0, 5).map((i) => lead({ clientId: "a", position: i, messageId: `a${i}` })),
    ...range(0, 2).map((i) => lead({ clientId: "b", position: i, messageId: `b${i}` })),
  ];
  assert.deepEqual(nextVerifyWork(rows, ["a", "b"]), { clientId: "a", stage: "web", ids: ["a0", "a1", "a2", "a3"] });
  // The batch's web: a0 passed, a1 to Hunter, a2 failed (to Swap), a3 passed.
  const afterWeb = rows.map((r) =>
    r.messageId === "a0" || r.messageId === "a3" ? { ...r, webState: "pass" as const } : r.messageId === "a1" ? { ...r, webState: "hunter" as const, hunterState: "pending" as const } : r.messageId === "a2" ? { ...r, webState: "swap" as const, swapState: "pending" as const } : r,
  );
  assert.deepEqual(nextVerifyWork(afterWeb, ["a", "b"]), { clientId: "a", stage: "hunter", ids: ["a1"] }, "Hunter on the batch's web fails before the next names");
  const afterHunter = afterWeb.map((r) => (r.messageId === "a1" ? { ...r, hunterState: "swap" as const, swapState: "pending" as const } : r));
  assert.deepEqual(nextVerifyWork(afterHunter, ["a", "b"]), { clientId: "a", stage: "swap", ids: ["a1", "a2"] });
  const afterSwap = afterHunter.map((r) => (r.messageId === "a1" || r.messageId === "a2" ? { ...r, swapState: "swapped" as const } : r));
  assert.deepEqual(nextVerifyWork(afterSwap, ["a", "b"]), { clientId: "a", stage: "web", ids: ["a4", "a5"] }, "then the next names");
  const aDone = afterSwap.map((r) => (r.clientId === "a" ? { ...r, webState: r.webState === "pending" ? ("pass" as const) : r.webState } : r));
  assert.deepEqual(nextVerifyWork(aDone, ["a", "b"]), { clientId: "b", stage: "web", ids: ["b0", "b1", "b2"] }, "then the next client");
  assert.deepEqual(nextVerifyWork(aDone, ["a", "b"], ["b"]), null, "a held client is skipped");
  // The list is the bound: only listed leads are checked (To add + spares), nothing beyond.
  assert.equal(nextVerifyWork(aDone.map((r) => ({ ...r, webState: "pass" as const })), ["a", "b"]), null);
});

test("each lead's state in the Verified column", () => {
  const before = "Yes · 12 days";
  const active = { ids: ["x"], stage: "web" as const };
  assert.deepEqual(leadProgress(lead({ messageId: "v", verifiedBefore: true }), null, before), { label: before, tone: "ok", detail: null });
  assert.equal(leadProgress(lead({ messageId: "x" }), active, before).label, "Web…");
  assert.equal(leadProgress(lead({ messageId: "y" }), active, before).label, "Waiting");
  assert.equal(leadProgress(lead({ webState: "pass", how: "web" }), null, before).label, "Verified · web");
  assert.equal(leadProgress(lead({ messageId: "x", webState: "hunter", hunterState: "pending" }), { ids: ["x"], stage: "hunter" }, before).label, "Hunter…");
  assert.equal(leadProgress(lead({ webState: "hunter", hunterState: "pass" }), null, before).label, "Verified · Hunter");
  assert.equal(leadProgress(lead({ messageId: "x", webState: "swap", swapState: "pending" }), { ids: ["x"], stage: "swap" }, before).label, "Swapping…");
  assert.deepEqual(leadProgress(lead({ webState: "swap", swapState: "swapped", reason: "Left the fund." }), null, before), { label: "Swapped out", tone: "out", detail: "Left the fund." });
  // "Not verified" (was "No replacement"): since 2026-12-06 such a lead is replaced from the pipeline.
  assert.equal(leadProgress(lead({ webState: "swap", swapState: "out" }), null, before).label, "Not verified");
  assert.equal(leadProgress(lead({ webState: "error" }), null, before).tone, "error");
});

test("a client's panel: ready of target, verified as listed and swapped apart, to replace (CEO, 2026-12-06)", () => {
  const rows = [
    lead({ webState: "pass" }),
    lead({ webState: "hunter", hunterState: "pass" }),
    lead({ webState: "swap", swapState: "swapped", replacement: { person: "R", email: "r@f.vc", pass: true, reason: "ok", how: "web" } }),
    lead({ webState: "swap", swapState: "out" }),
  ];
  // Was { verified: 3 (Swaps included), notVerified: 1, short } against To add: swapped is now apart, and the target is To add + spares.
  assert.deepEqual(verifySummary(rows, 4), { done: true, total: 4, target: 4, ready: 3, asListed: 2, swapped: 1, replaced: 0, toReplace: 1, errors: 0 });
  assert.equal(verifyCell(rows, 4).state, "ok", "a lead to replace is the next step's work, not red here");
  assert.equal(verifyCell(rows, 4).value, "Ready 3 / 4");
  assert.match(verifyCell(rows, 4).detail, /Ready 3 of 4 · verified as listed 2 · swapped 1 · to replace 1\. Next: Replacements\./);
  assert.equal(verifyCell([...rows, lead({ webState: "pending" })], 3).state, "pending");
  assert.equal(verifyCell([...rows, lead({ webState: "error" })], 3).state, "watch", "errors to retry");
  assert.equal(verifyComplete(rows), true);
  assert.equal(verifyComplete([...rows, lead({ hunterState: "pending", webState: "hunter" })]), false);
});

test("Retry failed re-runs only errored leads; a pass or a Swap is never touched", () => {
  const rows = [
    lead({ messageId: "p", webState: "pass" }),
    lead({ messageId: "hp", webState: "hunter", hunterState: "pass" }),
    lead({ messageId: "s", webState: "swap", swapState: "swapped" }),
    lead({ messageId: "we", webState: "error" }),
    lead({ messageId: "he", webState: "hunter", hunterState: "error" }),
    lead({ messageId: "re", webState: "pending", hunterState: "error" }), // address changed: web first
    lead({ messageId: "se", webState: "swap", swapState: "error" }),
  ];
  const out = Object.fromEntries(redoVerifyRows(rows).map((r) => [r.messageId, [r.webState, r.hunterState, r.swapState]]));
  assert.deepEqual(out.p, ["pass", null, null]);
  assert.deepEqual(out.hp, ["hunter", "pass", null]);
  assert.deepEqual(out.s, ["swap", null, "swapped"]);
  assert.deepEqual(out.we, ["pending", null, null]);
  assert.deepEqual(out.he, ["hunter", "pending", null]);
  assert.deepEqual(out.re, ["pending", null, null]);
  assert.deepEqual(out.se, ["swap", null, "pending"]);
});

test("confirm of Email verification: red blocks, a held client is ignored", () => {
  const flow: FlowState = { confirmed: marks(range(1, 7)), ran: marks(range(1, 8)), held: [] };
  assert.equal(canConfirm(flow, 8, { states: { a: "ok", b: "problem" }, complete: true }).ok, false);
  assert.ok(canConfirm({ ...flow, held: ["b"] }, 8, { states: { a: "ok", b: "problem" }, complete: true }).ok);
  assert.equal(canConfirm(flow, 8, { states: { a: "ok" }, complete: false }).ok, false);
});
