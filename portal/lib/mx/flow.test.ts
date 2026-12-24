import { test } from "node:test";
import assert from "node:assert/strict";
import { flow, type FlowInput } from "./flow.ts";

const base: FlowInput = { steps: { "1": { status: "open" } }, missing: [], proposed: 0, comparables: 0, left: 0, rounds: 0, built: false, onList: 0 };
const states = (i: FlowInput) => flow(i).steps.map((s) => s.state).join(",");

test("a new run: Step 1 is next, the rest are locked", () => {
  const f = flow(base);
  assert.equal(f.current, 1);
  assert.equal(states(base), "now,locked,locked,locked");
  assert.match(f.next, /Confirm Profile/);
});

test("missing profile fields are named in what to do next", () => {
  const f = flow({ ...base, missing: ["Stage", "Markets"] });
  assert.match(f.next, /Stage, Markets/);
  assert.equal(f.steps[0].summary, "Missing: Stage, Markets");
});

test("Step 2: find first, then review and confirm what was proposed", () => {
  const s1 = { "1": { status: "confirmed" } };
  assert.match(flow({ ...base, steps: s1 }).next, /Find Comparables/);
  const proposed = flow({ ...base, steps: { ...s1, "2": { status: "open" } }, proposed: 31 });
  assert.equal(proposed.current, 2);
  assert.match(proposed.next, /31 proposed companies/);
  assert.match(proposed.next, /Confirm Comparables/);
  assert.equal(proposed.steps[1].summary, "31 proposed, not confirmed");
});

test("Step 3: research, carry on after a stop, then confirm", () => {
  const steps = { "1": { status: "confirmed" }, "2": { status: "confirmed" } };
  const fresh = flow({ ...base, steps, comparables: 31, left: 31 });
  assert.equal(fresh.current, 3);
  assert.match(fresh.next, /Research Rounds to find who funded the 31 comparables/);
  const partial = flow({ ...base, steps, comparables: 31, left: 8, rounds: 12 });
  assert.match(partial.next, /8 companies still to research/);
  assert.equal(partial.steps[2].summary, "12 rounds found, 8 companies left");
  const all = flow({ ...base, steps, comparables: 31, left: 0, rounds: 20 });
  assert.match(all.next, /Review the 20 rounds found/);
  // Researched, nothing found: still Step 3, and it can be confirmed with no rounds.
  const none = flow({ ...base, steps, comparables: 5, left: 0, rounds: 0 });
  assert.equal(none.current, 3);
  assert.match(none.next, /Confirm: No Rounds to Add/);
  assert.equal(none.steps[2].summary, "No new rounds found");
});

test("Step 4 opens only once Step 3 is confirmed", () => {
  const steps = { "1": { status: "confirmed" }, "2": { status: "confirmed" }, "3": { status: "open" } };
  assert.equal(states({ ...base, steps, comparables: 3 }), "done,done,now,locked");
  const ready = { ...steps, "3": { status: "confirmed" } };
  assert.equal(states({ ...base, steps: ready, comparables: 3 }), "done,done,done,now");
  const built = flow({ ...base, steps: ready, comparables: 3, built: true, onList: 56 });
  assert.equal(built.current, null);
  assert.match(built.next, /56 funds/);
  assert.equal(built.steps[3].state, "done");
});

test("a later step never counts as done while an earlier one is open", () => {
  // Step 1 saved again without confirming, after the list was built.
  const steps = { "1": { status: "open" }, "2": { status: "confirmed" }, "3": { status: "confirmed" } };
  assert.equal(states({ ...base, steps, comparables: 3, built: true, onList: 10 }), "now,locked,locked,locked");
});

test("one fund, one company: singular", () => {
  const steps = { "1": { status: "confirmed" }, "2": { status: "confirmed" }, "3": { status: "confirmed" } };
  assert.match(flow({ ...base, steps, comparables: 1, built: true, onList: 1 }).next, /1 fund\./);
  assert.equal(flow({ ...base, steps: { "1": { status: "confirmed" }, "2": { status: "confirmed" } }, comparables: 2, left: 1, rounds: 1 }).steps[2].summary, "1 round found, 1 company left");
});
