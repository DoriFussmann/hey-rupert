import assert from "node:assert/strict";
import { test } from "node:test";
import { STAGES, clock, progressAt } from "./progress.ts";

const stages = [
  { label: "Read", seconds: 10 },
  { label: "Write", seconds: 30 },
];

test("the bar moves through the stages and names the one running", () => {
  assert.deepEqual(progressAt(stages, 0), { percent: 0, label: "Read", step: 1, steps: 2, overdue: false });
  const reading = progressAt(stages, 5_000);
  assert.equal(reading.label, "Read");
  assert.equal(reading.percent, 11);
  const writing = progressAt(stages, 25_000);
  assert.equal(writing.label, "Write");
  assert.equal(writing.step, 2);
  assert.equal(writing.percent, 56);
});

test("it never claims to be done, and never goes backwards", () => {
  let last = -1;
  for (let ms = 0; ms <= 20 * 60_000; ms += 500) {
    const at = progressAt(stages, ms);
    assert.ok(at.percent >= last, `went back at ${ms}`);
    assert.ok(at.percent <= 99);
    last = at.percent;
  }
  assert.equal(progressAt(stages, 40_000).percent, 90);
  assert.equal(progressAt(stages, 45_000).overdue, false);
  const late = progressAt(stages, 120_000);
  assert.equal(late.overdue, true);
  assert.equal(late.label, "Write");
  assert.ok(late.percent > 90 && late.percent < 100);
});

test("odd input is harmless", () => {
  assert.equal(progressAt([], 5_000).percent, 0);
  assert.equal(progressAt(stages, -5).percent, 0);
  assert.equal(progressAt([{ label: "Zero", seconds: 0 }], 100).label, "Working");
});

test("each action has stages, sized by what it has to do", () => {
  assert.equal(clock(125_000), "2:05");
  const one = STAGES.study(1, 0).reduce((n, s) => n + s.seconds, 0);
  const many = STAGES.study(6, 2).reduce((n, s) => n + s.seconds, 0);
  assert.ok(many > one);
  assert.equal(STAGES.study(2, 1)[0].label, "Reading 1 PDF");
  assert.equal(STAGES.study(2, 0)[0].label, "Reading 2 links");
  assert.match(STAGES.send(12, false)[1].label, /Sending 12 emails/);
  assert.match(STAGES.send(1, true)[1].label, /Scheduling 1 email$/);
  for (const list of [STAGES.angles(), STAGES.database(), STAGES.draft(), STAGES.scan(11), STAGES.testSend(), STAGES.sync()]) {
    assert.ok(list.length > 0 && list.every((s) => s.seconds > 0 && s.label.length > 3));
  }
});
