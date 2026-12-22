import { test } from "node:test";
import assert from "node:assert/strict";
import { suggestMandates } from "./mandate-suggest.ts";
import { MANDATE_LABELS } from "../fdb/mandates.ts";
import { DEFAULT_INTAKE_TOPICS, MANDATE_TOPIC_ID, withMatchingTopics } from "../intake.ts";

test("suggestions come only from what the founder said, with the sentence", () => {
  const s = suggestMandates("Both founders are women and one of us is an immigrant from Brazil. We are based in Ohio, outside the main tech hubs.");
  assert.deepEqual(s.map((x) => x.label), ["Women Founders", "Immigrant Founders", "Outside Major Hubs"]);
  assert.ok(s[0].why.startsWith('the founder said "Both founders are women'));
  assert.ok(s.every((x) => MANDATE_LABELS.includes(x.label)));
});

test("a denial, a skip or an empty answer suggests nothing", () => {
  for (const answer of ["None of these apply.", "Prefer not to say", "We are not veterans.", "", null, "Skipped."]) assert.deepEqual(suggestMandates(answer), [], String(answer));
  // One sentence denies, another states.
  assert.deepEqual(suggestMandates("I'm not a student. I am a first-time founder and a Latina.").map((x) => x.label), ["Latino Founders", "First-Time Founders"]);
});

test("the Dedicated funds topic is optional, explains itself, and is added to a saved list before Anything else", () => {
  const topic = DEFAULT_INTAKE_TOPICS.find((t) => t.id === MANDATE_TOPIC_ID)!;
  assert.equal(topic.required, false);
  assert.match(topic.guidance, /women-led companies/);
  assert.match(topic.guidance, /never guess or infer/);
  const saved = DEFAULT_INTAKE_TOPICS.filter((t) => t.id !== MANDATE_TOPIC_ID);
  const ids = withMatchingTopics(saved).map((t) => t.id);
  assert.equal(ids.indexOf(MANDATE_TOPIC_ID), ids.indexOf("anything_else") - 1);
  // Never required, whatever a saved list says.
  const forced = DEFAULT_INTAKE_TOPICS.map((t) => (t.id === MANDATE_TOPIC_ID ? { ...t, required: true } : t));
  assert.equal(withMatchingTopics(forced).find((t) => t.id === MANDATE_TOPIC_ID)!.required, false);
});
