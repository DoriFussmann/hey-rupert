import assert from "node:assert/strict";
import { test } from "node:test";
import { FLOW_STEPS, daysSince, defaultFlowStep, flowHint, flowState, flowStepOf, isFlowStepId, panelsOf } from "./client-flow.ts";
import type { StepState } from "./step-order.ts";

const p = (key: string, done: boolean, turn: StepState["turn"] = "none"): StepState => ({ key, done, turn });

test("every work panel of the client page belongs to exactly one step", () => {
  const keys = ["sow", "service_order", "nda", "intake", "materials", "brief", "framing", "investor_list", "email_copy", "core_contacts", "campaign", "go_live"];
  for (const key of keys) assert.ok(flowStepOf(key), key);
  const all = FLOW_STEPS.flatMap((step) => step.panels);
  assert.equal(new Set(all).size, all.length);
  assert.deepEqual([...all].sort(), [...keys].sort());
  assert.equal(flowStepOf("something_else"), null);
  assert.equal(FLOW_STEPS.length, 9);
});

test("a step's state: done only when all its panels are; Rupert's move before the client's", () => {
  assert.equal(flowState([]), "closed");
  assert.equal(flowState([p("intake", true), p("materials", true)]), "done");
  assert.equal(flowState([p("intake", true), p("materials", false, "client")]), "client");
  assert.equal(flowState([p("core_contacts", false, "client"), p("campaign", false, "admin")]), "admin");
  assert.equal(flowState([p("core_contacts", true), p("campaign", false)]), "closed");
  assert.equal(flowState([p("nda", false)]), "closed");
});

test("panelsOf keeps the step's order and skips panels the page doesn't have", () => {
  const campaign = FLOW_STEPS.find((step) => step.id === "campaign")!;
  assert.deepEqual(panelsOf(campaign, [p("campaign", false), p("go_live", false), p("core_contacts", true)]).map((x) => x.key), ["core_contacts", "campaign"]);
  assert.deepEqual(panelsOf(campaign, [p("campaign", false)]).map((x) => x.key), ["campaign"]);
});

test("the page opens on the pinned step, then the current panel's, then the last with panels", () => {
  const steps = FLOW_STEPS.map((step) => ({ id: step.id, hasPanels: ["sow", "service_order", "nda", "intake"].includes(step.id) }));
  assert.equal(defaultFlowStep(steps, "materials"), "intake");
  assert.equal(defaultFlowStep(steps, "brief"), "narrative");
  assert.equal(defaultFlowStep(steps, null, "go_live"), "go_live");
  assert.equal(defaultFlowStep(steps, "campaign", "go_live"), "go_live");
  assert.equal(defaultFlowStep(steps, null), "intake");
  assert.equal(defaultFlowStep([], null), "sow");
});

test("days waiting and the icon's words", () => {
  const now = Date.parse("2026-12-07T12:00:00Z");
  assert.equal(daysSince("2026-12-04T11:00:00Z", now), 3);
  assert.equal(daysSince("2026-12-07T11:00:00Z", now), 0);
  assert.equal(daysSince("2026-12-09T11:00:00Z", now), 0);
  assert.equal(daysSince(null, now), null);
  assert.equal(daysSince("nonsense", now), null);
  assert.equal(flowHint("client", { days: 3 }), "With the client · 3 days");
  assert.equal(flowHint("client", { days: 1 }), "With the client · 1 day");
  assert.equal(flowHint("admin", { days: 0 }), "Your move · today");
  assert.equal(flowHint("admin"), "Your move");
  assert.equal(flowHint("done", { doneOn: "Nov 27, 2026" }), "Done · Nov 27, 2026");
  assert.equal(flowHint("closed"), "Not open yet");
  assert.ok(isFlowStepId("go_live"));
  assert.ok(!isFlowStepId("live"));
});
