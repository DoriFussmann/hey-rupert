import { test } from "node:test";
import assert from "node:assert/strict";
import { spareFor } from "./presend.ts";
import {
  GUIDED_STEPS,
  REPLACE_STEP,
  afterConfirm,
  afterRun,
  asFlow,
  canConfirm,
  canRun,
  currentStep,
  displayNo,
  finalRow,
  finalTotals,
  fundsNotReached,
  isAvailable,
  leadPrep,
  pickReplacements,
  prepCell,
  replaceCell,
  replaceComplete,
  selectWeekLeads,
  stepStatus,
  stepTitle,
  verifyLine,
  verifySummary,
  type LeadRow,
} from "./readiness-flow.ts";

// Lead prep (CEO, 2026-12-06): the week's target is To add + spares, all verified. Ready = verified
// as listed + swapped + replaced. A lead that ends not verified (no one else at its fund) is replaced
// by the next investor in the pipeline, in the new Replacements step (internal id 20).

const AT = { at: "2026-12-06T15:00:00.000Z", by: "ceo@heyrupert.com" };
const marks = (ns: number[]) => Object.fromEntries(ns.map((n) => [String(n), AT]));
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

let seq = 0;
const lead = (over: Partial<LeadRow>): LeadRow => ({
  clientId: "dex",
  messageId: `m${(seq += 1)}`,
  position: seq,
  person: `Person ${seq}`,
  fund: `Fund ${seq}`,
  email: `p${seq}@fund${seq}.vc`,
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
const already = (o: Partial<LeadRow> = {}) => lead({ verifiedBefore: true, webState: "pass", how: "verified", ...o });
const web = (o: Partial<LeadRow> = {}) => lead({ webState: "pass", how: "web", ...o });
const hunter = (o: Partial<LeadRow> = {}) => lead({ webState: "hunter", hunterState: "pass", how: "hunter", ...o });
const swapped = (o: Partial<LeadRow> = {}) =>
  lead({ webState: "swap", swapState: "swapped", reason: "Left the fund. Swapped: Other Person.", replacement: { person: "Other Person", email: "o@f.vc", pass: true, reason: "ok", how: "web" }, ...o });
const out = (reason: string, o: Partial<LeadRow> = {}) => lead({ webState: "swap", swapState: "out", reason: `${reason} No one else at this fund to Swap in.`, ...o });
const n = (k: number, make: () => LeadRow) => Array.from({ length: k }, make);

/** Dex World, week of 2026-12-07: list 38 = To add 29 + 9 spares. */
const dex = () => [
  ...n(17, () => already()),
  ...n(8, () => web()),
  ...n(4, () => hunter()),
  ...n(4, () => swapped()),
  ...n(4, () => out("Bounced before.")),
  out("Couldn't be confirmed."),
];

test("spares as listed for the three production clients: max(3, 30%)", () => {
  assert.deepEqual([spareFor(29), spareFor(25), spareFor(13)], [9, 8, 4]);
});

test("production counts: swapped is no longer inside verified; Ready of Target, to replace apart", () => {
  const d = verifySummary(dex(), 29 + 9);
  assert.deepEqual([d.ready, d.target, d.asListed, d.swapped, d.replaced, d.toReplace], [33, 38, 29, 4, 0, 5]);
  assert.equal(verifyLine(d), "Ready 33 of 38 · verified as listed 29 · swapped 4 · to replace 5");
  // Argentl: 33 = 25 + 8; 28 verified as listed, 2 swapped, 3 not verified.
  const argentl = [...n(28, () => web({ clientId: "arg" })), ...n(2, () => swapped({ clientId: "arg" })), ...n(3, () => out("Bounced before.", { clientId: "arg" }))];
  assert.equal(verifyLine(verifySummary(argentl, 33)), "Ready 30 of 33 · verified as listed 28 · swapped 2 · to replace 3");
  // Dayroom: 17 = 13 + 4; 16 verified, 1 not verified.
  const dayroom = [...n(16, () => web({ clientId: "day" })), out("Bounced before.", { clientId: "day" })];
  assert.equal(verifyLine(verifySummary(dayroom, 17)), "Ready 16 of 17 · verified as listed 16 · swapped 0 · to replace 1");
});

test("after Replacements: each failed place replaced by a verified investor; a failed replacement replaced in turn", () => {
  const rows = dex();
  const failed = rows.filter((r) => r.swapState === "out");
  const repl = failed.map((f, i) =>
    i === 0
      ? out("Bounced before.", { kind: "replacement", replacesMessageId: f.messageId }) // the first replacement fails too...
      : web({ kind: "replacement", replacesMessageId: f.messageId }),
  );
  const second = web({ kind: "replacement", replacesMessageId: repl[0].messageId }); // ...and is replaced in turn
  const p = leadPrep([...rows, ...repl, second], { target: 38 });
  assert.deepEqual([p.ready, p.asListed, p.swapped, p.replaced, p.toReplace, p.shortBy], [38, 29, 4, 5, 0, 0]);
  assert.equal(p.slots[failed[0].messageId], "replaced");
  // Without the second one, the first place still needs one: the failed replacement is what it replaces.
  const mid = leadPrep([...rows, ...repl], { target: 38 });
  assert.deepEqual(mid.need, [repl[0].messageId]);
  assert.equal(mid.ready, 37);
  // A replacement still being checked holds its place: nothing more is asked for meanwhile.
  const checking = leadPrep([...rows, ...failed.map((f) => lead({ kind: "replacement", replacesMessageId: f.messageId }))], { target: 38 });
  assert.deepEqual([checking.checking, checking.toReplace, checking.need.length], [5, 0, 0]);
});

test("replacement selection: queue order, skipping the list, Instantly, Swaps of listed leads and repeated addresses", () => {
  const q = (id: string, o: { pushed_at?: string | null; replaces_message_id?: string | null; email?: string } = {}) => ({ id, pushed_at: o.pushed_at ?? null, replaces_message_id: o.replaces_message_id ?? null, person: { email: o.email ?? `${id}@x.vc` } });
  const queue = [
    q("swapInForL1", { replaces_message_id: "L1" }), // a Swap's replacement for a listed lead: already on the week through it
    q("L2"), // on the list
    q("pushed", { pushed_at: "2026-12-05T01:00:00Z" }),
    q("sameAddress", { email: "l3@x.vc" }),
    q("next1"),
    q("next2"),
    q("next3"),
  ];
  const taken = new Set(["L1", "L2", "L3"]);
  const pick = pickReplacements({ queue, taken, takenEmails: new Set(["l3@x.vc"]), need: ["F1", "F2"] });
  assert.deepEqual(pick.pairs.map((p) => [p.replaces, p.lead.id]), [["F1", "next1"], ["F2", "next2"]]);
  assert.equal(pick.exhausted, false);
  // The pipeline runs out.
  const short = pickReplacements({ queue: [q("only")], taken, need: ["F1", "F2"] });
  assert.deepEqual(short.pairs.map((p) => p.lead.id), ["only"]);
  assert.equal(short.exhausted, true);
  assert.deepEqual(pickReplacements({ queue, taken, need: [] }), { pairs: [], exhausted: false });
  // A fund domain that refuses our senders (shared firm block) is never a replacement.
  const blocked = pickReplacements({ queue: [q("a", { email: "a@Accel.com" }), q("b")], taken, need: ["F1"], blockedDomains: new Set(["accel.com"]) });
  assert.deepEqual(blocked.pairs.map((p) => p.lead.id), ["b"]);
});

test("stops at Target: only the places the target still needs are replaced", () => {
  // Target 4 with 5 listed (a list longer than the target): 4 ready, 1 failed: nothing more is needed.
  const rows = [...n(4, () => web()), out("Bounced before.")];
  assert.deepEqual(leadPrep(rows, { target: 4 }).need, []);
  assert.equal(leadPrep(rows, { target: 5 }).need.length, 1);
  // Pipeline exhausted: "not replaced", nothing left to ask for.
  const ex = leadPrep(rows, { target: 5, exhausted: true });
  assert.deepEqual([ex.toReplace, ex.notReplaced, ex.need.length, ex.shortBy], [0, 1, 0, 1]);
});

test("funds not reached: failed with no one else at the fund; a fund reached through a Swap is not listed", () => {
  const rows = [
    swapped({ fund: "Swap Capital" }),
    out("Bounced before.", { fund: "Gone Fund", person: "Ann" }),
    out("Bounced before.", { fund: "Twice Fund", person: "Bo" }),
    web({ fund: "Twice Fund" }), // another person at the same fund is ready this week: reached
    out("Couldn't be confirmed.", { fund: "Gone Fund", person: "Cy" }), // one line per fund
  ];
  assert.deepEqual(fundsNotReached(rows), [{ fund: "Gone Fund", person: "Ann", reason: "Bounced before. No one else at this fund to Swap in." }]);
  // Still not reached once the place is replaced by another fund's investor.
  const f = rows[1];
  assert.equal(fundsNotReached([...rows, web({ kind: "replacement", replacesMessageId: f.messageId, fund: "New Fund" })]).length, 1);
});

test("Replacements' cell: nothing to replace; replacing; spares short (amber); short of To add (red)", () => {
  const ready = n(5, () => web());
  assert.equal(replaceCell(ready, { toAdd: 2, target: 5, exhausted: false }).value, "Nothing to replace");
  assert.equal(replaceCell(ready, { toAdd: 2, target: 5, exhausted: false }).state, "ok");
  const one = [...n(4, () => web()), out("Bounced before.")];
  assert.equal(replaceCell(one, { toAdd: 2, target: 5, exhausted: false }).state, "pending", "to replace and the pipeline not read out yet");
  const amber = replaceCell(one, { toAdd: 2, target: 5, exhausted: true });
  assert.equal(amber.state, "watch");
  assert.match(amber.detail, /1 spare short\. 1 not replaced: the pipeline has no one left\./);
  const red = replaceCell(one, { toAdd: 5, target: 7, exhausted: true });
  assert.equal(red.state, "problem");
  assert.match(red.detail, /Short of To add by 1/);
  // Complete: nothing waiting, and each client has its target or an empty pipeline.
  assert.equal(replaceComplete(one, [{ id: "dex", target: 5, exhausted: false }]), false);
  assert.equal(replaceComplete(one, [{ id: "dex", target: 5, exhausted: true }]), true);
  assert.equal(replaceComplete(one, [{ id: "dex", target: 5, exhausted: false }], ["dex"]), true, "a held client doesn't count");
});

test("Final list: one row per client and totals; red under To add, amber under Target", () => {
  const dexRow = finalRow(leadPrep(dex(), { target: 38, exhausted: true }), 29);
  assert.deepEqual(dexRow, { toAdd: 29, spares: 9, target: 38, asListed: 29, swapped: 4, replaced: 0, ready: 33, shortBy: 5 });
  const dayRow = finalRow(leadPrep([...n(16, () => web({ clientId: "day" })), out("x", { clientId: "day" })], { target: 17, exhausted: true }), 13);
  assert.deepEqual(finalTotals([dexRow, dayRow]), { toAdd: 42, spares: 13, target: 55, asListed: 45, swapped: 4, replaced: 0, ready: 49, shortBy: 6 });
  assert.equal(prepCell(leadPrep(dex(), { target: 38, exhausted: true }), 29).state, "watch", "33 ready: above To add 29, under Target 38");
  assert.equal(prepCell(leadPrep(dex(), { target: 38, exhausted: true }), 34).state, "problem");
  assert.equal(prepCell(leadPrep(n(3, () => web()), { target: 3 }), 2).state, "ok");
  assert.equal(prepCell(leadPrep([], { target: 0 }), 0).state, "na");
  // A listed lead the nightly push sent meanwhile counts as ready.
  const gone = lead({ webState: "gone", reason: "Already in Instantly." });
  assert.equal(leadPrep([gone], { target: 1, pushed: new Set([gone.messageId]) }).ready, 1);
  assert.equal(leadPrep([gone], { target: 1 }).ready, 0);
});

test("the push includes replacements as it includes Swaps: verified, unpushed, in queue order, up to To add", () => {
  const listed = new Set(["L1", "L2", "R1"]); // R1: a replacement on the week's list
  const m = (id: string, o: { send_check?: "pass" | "fail" | null; replaces_message_id?: string | null } = {}) => ({ id, send_check: o.send_check ?? ("pass" as const), pushed_at: null, replaces_message_id: o.replaces_message_id ?? null });
  const queue = [m("S2", { replaces_message_id: "R1" }), m("L1"), m("L2", { send_check: "fail" }), m("R1"), m("other")];
  const pick = selectWeekLeads({ queue, listed, limit: 3, recheck: () => null });
  assert.deepEqual(pick.push.map((x) => x.id), ["S2", "L1", "R1"]);
  assert.deepEqual(selectWeekLeads({ queue, listed, limit: 2, recheck: () => null }).push.map((x) => x.id), ["S2", "L1"], "spares ready but not needed are not pushed");
});

test("the step: a new internal id after Email verification, shown as 9; Final list onward needs it", () => {
  assert.equal(REPLACE_STEP, 20);
  assert.equal(stepTitle(REPLACE_STEP), "Replacements");
  assert.ok(isAvailable(REPLACE_STEP));
  const order = GUIDED_STEPS.map((s) => s.n as number).filter(isAvailable);
  assert.deepEqual(order.slice(7, 10), [8, 20, 11]);
  assert.deepEqual([displayNo(8), displayNo(20), displayNo(11)], [8, 9, 10]);
  const at8 = asFlow({ confirmed: marks(range(1, 10)), ran: marks(range(1, 8)) });
  assert.match((canRun(at8, 11) as { reason: string }).reason, /Confirm step 9 \(Replacements\) first/);
  // Re-doing Email verification takes Replacements back with it; re-doing Replacements keeps 8.
  const all = asFlow({ confirmed: marks([...range(1, 10), 20, 11]), ran: marks([...range(1, 8), 20, 11]) });
  assert.equal(afterRun(all, 8, AT).confirmed["20"], undefined);
  const redo20 = afterRun(all, 20, AT);
  assert.ok(redo20.confirmed["8"]);
  assert.equal(redo20.confirmed["11"], undefined, "Final List needs Replacements again");
  assert.ok(canConfirm(redo20, 20, { states: { dex: "ok" }, complete: true }).ok);
  assert.equal(canConfirm(redo20, 20, { states: { dex: "ok" }, complete: false }).ok, false, "not while replacements are being checked");
  assert.equal(currentStep(afterConfirm(redo20, 20, AT)), 11);
});

test("in-flight: a fresh week", () => {
  const fresh = asFlow(null);
  assert.equal(currentStep(fresh), 1);
  assert.equal(fresh.notice, undefined);
  assert.equal(stepStatus(fresh, 20, { complete: true }), "locked");
});

test("in-flight: the CEO's week (Email verification confirmed, later steps untouched): Replacements is current, not confirmed", () => {
  const ceo = asFlow({ confirmed: marks(range(1, 10)), ran: marks(range(1, 10)) });
  assert.equal(currentStep(ceo), 20);
  assert.equal(stepStatus(ceo, 20, { complete: true }), "ready");
  assert.equal(ceo.confirmed["20"], undefined);
  assert.equal(stepStatus(ceo, 11, { complete: true }), "locked");
  assert.equal(ceo.notice, undefined, "nothing was taken back, so no note");
});

test("in-flight: a week with Email verification and Final list already confirmed: Final list is taken back, with a note", () => {
  const w = asFlow({ confirmed: marks([...range(1, 10), 11, 12]), ran: marks([...range(1, 10), 11, 12, 13]) });
  assert.equal(currentStep(w), 20);
  assert.equal(w.confirmed["11"], undefined);
  assert.equal(w.confirmed["12"], undefined);
  assert.equal(w.ran["13"], undefined, "run but unconfirmed later steps are taken back too");
  assert.ok(w.confirmed["8"], "Email Verification stays confirmed");
  assert.equal(stepStatus(w, 11, { complete: true }), "locked");
  assert.equal(w.notice, "Replacements is a new step after Email Verification: steps 10, 11, 12 were taken back and need doing again after it.");
  // Once Replacements has run, nothing is taken back any more.
  const later = asFlow({ confirmed: marks([...range(1, 10), 11]), ran: marks([...range(1, 10), 20]) });
  assert.equal(later.notice, undefined);
  assert.equal(canRun(later, 12).ok, false, "gating still needs Replacements confirmed");
});

test("replacementCap: half the listed leads, at least 5", async () => {
  const { replacementCap } = await import("./readiness-flow.ts");
  assert.equal(replacementCap(38), 19);
  assert.equal(replacementCap(17), 9);
  assert.equal(replacementCap(4), 5);
  assert.equal(replacementCap(0), 5);
});

test("accepted shortfall: Replacements and Final list turn amber with the reason, only for that client", () => {
  const acc = { reason: "Limited list agreed with client", by: null, at: "2026-12-11T15:00:00Z" };
  const red = prepCell(leadPrep(dex(), { target: 38, exhausted: true }), 34);
  assert.equal(red.state, "problem");
  const amber = prepCell(leadPrep(dex(), { target: 38, exhausted: true }), 34, { accepted: acc });
  assert.equal(amber.state, "watch");
  assert.equal(amber.value, "1 short · accepted: Limited list agreed with client");
  const one = [web(), out("x")];
  assert.equal(replaceCell(one, { toAdd: 5, target: 7, exhausted: true }).state, "problem");
  assert.equal(replaceCell(one, { toAdd: 5, target: 7, exhausted: true, accepted: acc }).state, "watch");
  // Under Target only (spares short) stays as it was.
  assert.equal(prepCell(leadPrep(dex(), { target: 38, exhausted: true }), 29, { accepted: acc }).state, "watch");
  assert.doesNotMatch(prepCell(leadPrep(dex(), { target: 38, exhausted: true }), 29, { accepted: acc }).value, /accepted/);
});
