import assert from "node:assert/strict";
import { test } from "node:test";
import { buildStory, daysToFinish, evidenceFunds } from "./soft-launch-story.ts";

const results = {
  sent: 150, delivered: 143, bounced: 7, firsts: 80, followups: 70, replies: 0, interested: 0, questions: 0, notNow: 0, passes: 0, meetings: 0,
  swapped: 5, corrected: 0, caught: 83,
  daily: [{ day: "2026-12-02", sent: 15 }, { day: "2026-12-03", sent: 14 }],
};

test("evidenceFunds: competitor and look-alike funds once each, first seen first; market funds left out", () => {
  const out = evidenceFunds([
    { fund: "1984 Ventures", bucket: "competitor", hook: "Stuut" },
    { fund: "Acme", bucket: "market", hook: null },
    { fund: "1984 Ventures", bucket: "competitor", hook: "Stuut" },
    { fund: "7BC", bucket: "lookalike", hook: "Phonely" },
    { fund: "NoHook", bucket: "competitor", hook: null },
  ]);
  assert.deepEqual(out, [
    { fund: "1984 Ventures", company: "Stuut", kind: "competitor" },
    { fund: "7BC", company: "Phonely", kind: "lookalike" },
  ]);
});

test("daysToFinish: two emails per new investor at full pace", () => {
  assert.equal(daysToFinish(0, 30), 0);
  assert.equal(daysToFinish(15, 30), 1);
  assert.equal(daysToFinish(410, 30), 28);
  assert.equal(daysToFinish(10, 1), 10);
});

test("buildStory: counts replies by label, names only interested funds, rates from delivered", () => {
  const s = buildStory({
    company: "Argentl", days: 10, softPace: 15, fullPace: 30, liveFrom: "2026-12-16", results, opened: 70,
    replies: [{ fund: "AltaIR", label: "interested" }, { fund: "AltaIR", label: "interested" }, { fund: "Betaworks", label: "pass" }, { fund: "X", label: "other" }, { fund: "Y", label: "not_now" }],
    reached: [{ fund: "A", bucket: "market", hook: null }, { fund: "B", bucket: "competitor", hook: "Monk" }, { fund: "A", bucket: "market", hook: null }],
    remaining: 410, doneBy: "2027-01-26",
  });
  assert.deepEqual(s.funnel, { sent: 150, delivered: 143, opened: 70, replies: 5, interested: 2 });
  assert.deepEqual(s.replyMix, { interested: 2, questions: 0, notNow: 1, passes: 1, other: 1 });
  assert.deepEqual(s.interestedFunds, ["AltaIR"]);
  assert.equal(s.fundsReached, 2);
  assert.equal(s.fullDays, 1);
  assert.equal(s.rates.delivered, "95.3%");
});
