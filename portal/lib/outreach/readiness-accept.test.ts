import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_ACCEPT_REASON, acceptReason, acceptedOf, asFlow, canConfirm, isAcceptedCell, pushCell, requiredCell, requiredOf, summaryEmail, withAcceptance, type Acceptance } from "./readiness-flow.ts";

// Accepted shortfalls (CEO, 2026-12-11): Aegis360's agreed limited list, To add 47 vs 4 waiting.
const aegis = requiredOf({ slots: 47, unsent: 0, waiting: 4, available: 4 });
const ok: Acceptance = { reason: DEFAULT_ACCEPT_REASON, by: "rupert@x", at: "2026-12-11T15:00:00Z" };

test("step 6: an unaccepted shortfall is a problem, unchanged", () => {
  const red = requiredCell(aegis);
  assert.equal(aegis.shortfall, 43);
  assert.equal(red.state, "problem");
  assert.equal(red.value, "43 short");
  assert.equal(requiredCell(aegis, null).state, "problem");
  assert.equal(isAcceptedCell(red), false);
});

test("step 6: an accepted shortfall is a watch naming the reason, and doesn't block Confirm", () => {
  const amber = requiredCell(aegis, ok);
  assert.equal(amber.state, "watch");
  assert.equal(amber.value, "43 short · accepted: Limited list agreed with client");
  assert.match(amber.detail, /Shortfall accepted: Limited list agreed with client/);
  assert.equal(isAcceptedCell(amber), true);
  // No shortfall: acceptance changes nothing.
  assert.equal(requiredCell(requiredOf({ slots: 10, unsent: 0, waiting: 20, available: 20 }), ok).state, "ok");

  const flow = { ...asFlow(null), confirmed: { 1: { at: "t", by: null }, 2: { at: "t", by: null }, 3: { at: "t", by: null }, 4: { at: "t", by: null }, 5: { at: "t", by: null } }, ran: { 6: { at: "t", by: null } } };
  assert.equal(canConfirm(flow, 6, { states: { a: requiredCell(aegis).state }, complete: true }).ok, false);
  assert.equal(canConfirm(flow, 6, { states: { a: requiredCell(aegis, ok).state }, complete: true }).ok, true);
});

test("acceptance is stored per client on results['6'], kept beside other keys, and undone", () => {
  const results = { "3": { choices: {} }, "6": { other: 1 } };
  const set = withAcceptance(results, "a", ok);
  assert.deepEqual(acceptedOf(set), { a: ok });
  assert.equal((set["6"] as { other: number }).other, 1);
  assert.ok(set["3"]);
  assert.deepEqual(acceptedOf(withAcceptance(set, "a", null)), {});
  assert.deepEqual(acceptedOf({ "6": { accepted: { a: { reason: 1 } } } }), {}, "a malformed entry is ignored");
  assert.equal(acceptReason("  "), DEFAULT_ACCEPT_REASON);
  assert.equal(acceptReason(" Agreed list "), "Agreed list");
});

test("step 17: a short push names the accepted reason; still a watch", () => {
  const n = { limit: 47, ready: 4, pushed: 4, already: 0, held: [], error: null };
  assert.equal(pushCell(n).state, "watch");
  assert.doesNotMatch(pushCell(n).detail, /accepted/);
  assert.match(pushCell(n, ok).detail, /Shortfall accepted: Limited list agreed with client/);
});

test("the summary names an accepted shortfall in one line", () => {
  const email = summaryEmail({
    weekStart: "2026-12-14",
    portalUrl: "p",
    pushAvailable: true,
    clients: [{ company: "Aegis360", held: false, sendingDays: "Mon–Fri", prep: null, watches: [], pushed: 4, accepted: { short: 43, reason: DEFAULT_ACCEPT_REASON } }],
  });
  assert.match(email.text, /- Accepted shortfall: 43 short \(Limited list agreed with client\)/);
});
