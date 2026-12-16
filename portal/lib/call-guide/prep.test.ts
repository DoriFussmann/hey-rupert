import assert from "node:assert/strict";
import { test } from "node:test";
import type { KnownItem } from "./company.ts";
import { cleanCallPrep, prepFactLines, prepStatusNow, promisesOutcome, staleReasons, storedPrep, unsupportedNumbers, type PrepInputs } from "./prep.ts";

// Made-up companies only.

const items: KnownItem[] = [
  { key: "brief.company", label: "What the company does", value: "Route planning for cold-chain fleets." },
  { key: "answer:raising", label: "How much are you raising?", value: "$3M Seed" },
  { key: "fact.1", label: "Traction", value: "$40k MRR, 12 grocers" },
];
const context = `${prepFactLines([{ title: "Stored", items }])}\nRupert runs outreach to 200 matched investors. Pre-Seed to Series A.`;
const ctx = { items, context, guideUsed: true };

test("the facts the AI gets: one line per item, with its key", () => {
  assert.equal(prepFactLines([{ title: "Stored", items: items.slice(0, 1) }]), "### Stored\n[brief.company] What the company does: Route planning for cold-chain fleets.");
});

test("a good answer is kept; each reason shows the stored data point, not the AI's wording", () => {
  const prep = cleanCallPrep(
    {
      industry: { remarks: ["Cold-chain routing is all about spoilage windows, right?", "", "third", "fourth"] },
      fit_reasons: [
        { say: "You're raising a Seed round of $3M; we match you to funds that do Seed.", data_point_key: "answer:raising", rupert_does: "Matched investor list" },
        { say: "With 12 grocers live you have a story investors can check.", data_point_key: "fact.1", rupert_does: "Narrative and email copy" },
      ],
      fit_caution: "",
      based_on: ["answer:raising", "brief.company", "made.up"],
    },
    ctx,
  );
  assert.equal(prep.remarks.length, 2);
  assert.equal(prep.remarksNote, null);
  assert.equal(prep.reasons.length, 2);
  assert.deepEqual(prep.reasons[0].basis, items[1]);
  assert.equal(prep.reasons[0].rupert, "Matched investor list");
  assert.equal(prep.caution, null);
  assert.deepEqual(prep.basedOn.map((b) => b.key), ["answer:raising", "brief.company", "fact.1"]);
  assert.deepEqual(prep.dropped, []);
});

test("honesty in code: promises, unknown numbers and reasons with no stored data point are removed and counted", () => {
  const prep = cleanCallPrep(
    {
      industry: { remarks: ["The market grew 35% last year."] },
      fit_reasons: [
        { say: "We guarantee you meetings with Seed funds.", data_point_key: "answer:raising", rupert_does: "" },
        { say: "You'll get funding within weeks of launch, with investors lined up.", data_point_key: "answer:raising", rupert_does: "" },
        { say: "Your 12 grocers make a good story.", data_point_key: "not.a.key", rupert_does: "" },
        { say: "Reason four is never read.", data_point_key: "fact.1", rupert_does: "" },
      ],
      fit_caution: "They may be past Series A.",
    },
    ctx,
  );
  assert.deepEqual(prep.remarks, []);
  assert.match(prep.remarksNote ?? "", /does not support/);
  assert.deepEqual(prep.reasons, []);
  assert.equal(prep.caution, "They may be past Series A.");
  assert.equal(prep.dropped.length, 4);
  assert.match(prep.dropped[0], /Remark 1: .*35%/);
  assert.match(prep.dropped[1], /Reason 1: it promised/);
  assert.match(prep.dropped[2], /Reason 2: it promised/);
  assert.match(prep.dropped[3], /Reason 3: it did not rest/);
});

test("without the guide, what Rupert does is left out", () => {
  const prep = cleanCallPrep(
    { industry: { remarks: [], not_supported: "Only a name is stored." }, fit_reasons: [{ say: "Your Seed raise fits.", data_point_key: "answer:raising", rupert_does: "Something invented" }] },
    { ...ctx, guideUsed: false },
  );
  assert.equal(prep.reasons[0].rupert, "");
  assert.equal(prep.guideUsed, false);
  assert.equal(prep.remarksNote, "Only a name is stored.");
});

test("a malformed answer never throws and gives empty points", () => {
  for (const input of [null, "text", 42, [], { industry: "x", fit_reasons: "y", based_on: {} }]) {
    const prep = cleanCallPrep(input, ctx);
    assert.deepEqual(prep.remarks, []);
    assert.deepEqual(prep.reasons, []);
    assert.equal(prep.caution, null);
  }
  assert.equal(storedPrep(null), null);
  assert.equal(storedPrep({ remarks: "x" }), null);
  const back = storedPrep(JSON.parse(JSON.stringify(cleanCallPrep({ fit_reasons: [{ say: "Fits.", data_point_key: "fact.1" }] }, ctx))));
  assert.equal(back?.reasons[0].basis.key, "fact.1");
});

test("numbers: the same figure written the same way passes; anything else is flagged", () => {
  assert.deepEqual(unsupportedNumbers("Raising $3M with $40k MRR and 12 grocers.", context), []);
  assert.deepEqual(unsupportedNumbers("Raising $3 million.", context), []);
  assert.deepEqual(unsupportedNumbers("Raising $5M.", context), ["5m"]);
  assert.deepEqual(unsupportedNumbers("Up 40% this year.", context), ["40%"]);
  assert.deepEqual(unsupportedNumbers("A B2B tool for Q3, the 2nd round.", context), []);
  assert.deepEqual(unsupportedNumbers("We reach 200 matched investors.", context), []);
  assert.deepEqual(unsupportedNumbers("We reach 2,000 investors.", context), ["2000"]);
});

test("promises: outcome words are caught, plain descriptions are not", () => {
  assert.ok(promisesOutcome("We guarantee replies."));
  assert.ok(promisesOutcome("Rupert will get you in front of the right funds."));
  assert.ok(promisesOutcome("You'll have term sheets by spring."));
  assert.ok(!promisesOutcome("Rupert writes the emails and you approve each one."));
  assert.ok(!promisesOutcome("You will see every reply in the portal."));
});

test("a run that never finished counts as failed after 5 minutes", () => {
  const start = "2026-12-16T18:00:00Z";
  assert.equal(prepStatusNow("running", start, Date.parse(start) + 60_000), "running");
  assert.equal(prepStatusNow("running", start, Date.parse(start) + 6 * 60_000), "failed");
  assert.equal(prepStatusNow("running", null), "failed");
  assert.equal(prepStatusNow("done", null), "done");
});

test("stale: says what changed since the points were written", () => {
  const was: PrepInputs = { briefAt: "a", matchAt: "m", facts: ["traction:40kmrr"], pipelineAt: "p", callId: "c1", guideVersion: 3 };
  assert.deepEqual(staleReasons(was, { ...was }), []);
  assert.deepEqual(staleReasons(was, { ...was, facts: ["traction:40kmrr", "round:seed"] }), ["new facts were accepted from a call review"]);
  // A fact the admin dismissed later is not news.
  assert.deepEqual(staleReasons(was, { ...was, facts: [] }), []);
  assert.deepEqual(staleReasons(was, { ...was, briefAt: "b", guideVersion: 4 }), ["the brief was rewritten", "the Call Guide changed"]);
  assert.deepEqual(staleReasons(was, { ...was, pipelineAt: "q", callId: "c2", matchAt: null }), [
    "the fund estimate changed",
    "there is a new booking",
    "there are new notes or a new follow-up",
  ]);
  assert.deepEqual(staleReasons(null, was), []);
});
