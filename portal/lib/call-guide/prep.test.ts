import assert from "node:assert/strict";
import { test } from "node:test";
import type { KnownItem } from "./company.ts";
import { autoStart, cleanCallPrep, prepFactLines, prepStatusNow, promisesOutcome, quantities, staleReasons, storedPrep, unsupportedNumbers, type PrepInputs } from "./prep.ts";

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
  assert.deepEqual(prep.reasons, []);
  assert.equal(prep.caution, "They may be past Series A.");
  assert.equal(prep.dropped.length, 4);
  assert.match(prep.dropped[0], /Remark 1: .*35%/);
  assert.equal(prep.remarksNote, null);
  assert.equal(prep.remarksRemoved, 1);
  assert.equal(prep.reasonsRemoved, 3);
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

test("numbers: the same figure passes however it is written; anything else is flagged", () => {
  assert.deepEqual(unsupportedNumbers("Raising $3M with $40k MRR and 12 grocers.", context), []);
  assert.deepEqual(unsupportedNumbers("Raising $3 million.", context), []);
  assert.deepEqual(unsupportedNumbers("Raising three million with twelve grocers live.", context), []);
  assert.deepEqual(unsupportedNumbers("Raising $5M.", context), ["5m"]);
  assert.deepEqual(unsupportedNumbers("Up 40% this year.", context), ["40%"]);
  assert.deepEqual(unsupportedNumbers("We reach 200 matched investors.", context), []);
  assert.deepEqual(unsupportedNumbers("We reach 2,000 investors.", context), ["2,000"]);
  // Spelled out is a number too.
  assert.deepEqual(unsupportedNumbers("You're raising two million.", context), ["two million"]);
  assert.deepEqual(unsupportedNumbers("Twelve investors replied.", "Nothing stored."), ["twelve"]);
  assert.deepEqual(unsupportedNumbers("You can expect thirty meetings.", context), ["thirty"]);
  assert.deepEqual(unsupportedNumbers("About a dozen funds and a couple of angels.", "Nothing stored."), ["a dozen", "a couple"]);
  // A dozen is 12: the 12 grocers stored make it a supported figure.
  assert.deepEqual(unsupportedNumbers("A dozen grocers use it.", context), []);
  assert.deepEqual(unsupportedNumbers("Several hundred funds fit.", context), ["several hundred"]);
  assert.deepEqual(unsupportedNumbers("Several hundred funds fit.", "Several hundred funds in the database."), []);
  assert.deepEqual(unsupportedNumbers("Twenty-five funds.", "25 funds"), []);
  assert.deepEqual(unsupportedNumbers("Two hundred and fifty thousand.", "$250,000"), []);
  // The same figure written another way.
  for (const said of ["$2.5M", "2.5 million", "$2.5 M", "$2,500,000"]) {
    for (const stored of ["Raising $2,500,000", "Raising 2.5 million", "Raising $2.5 M", "Raising $2.5M"]) {
      assert.deepEqual(unsupportedNumbers(`You're raising ${said}.`, stored), [], `${said} vs ${stored}`);
    }
  }
  assert.deepEqual(unsupportedNumbers("A $500K pre-seed.", "Raised 500,000 so far"), []);
  // Not claims: years, 24/7, ordinals, names, "one" alone.
  assert.deepEqual(unsupportedNumbers("Founded in 2025, a B2B tool for Q3, the 2nd round, Series A, 24/7 support, one thing.", context), []);
  assert.deepEqual(quantities("forty percent").numbers.map((q) => [q.value, q.percent]), [[40, true]]);
});

test("promises: outcome promises in any form are caught", () => {
  for (const line of [
    "We guarantee replies.",
    "Rupert will get you meetings with the right funds.",
    "You'll have term sheets by spring.",
    "We'll introduce you to 40 investors who fit.",
    "You can expect meetings within two weeks.",
    "Our clients always raise their round.",
    "We ensure you land meetings.",
    "You'll raise your seed fast.",
    "Rupert lines up investor calls for you.",
    "We will get you 20 term sheets, guaranteed.",
    "We guarantee you 50 meetings and $5M.",
    "You're a fit. We'll get you replies from the best funds.",
  ]) {
    assert.ok(promisesOutcome(line), line);
  }
});

test("promises: plain descriptions and honest disclaimers are not promises", () => {
  for (const line of [
    "Rupert writes the emails and you approve each one.",
    "You will see every reply in the portal.",
    "We don't guarantee meetings.",
    "No promises on outcomes.",
    "Nobody can promise funding.",
    "I won't promise you a number.",
    "We can't guarantee replies, but every email is personal.",
    "Rupert can get your deck in front of the right funds.",
  ]) {
    assert.ok(!promisesOutcome(line), line);
  }
});

test("the caution and the note go through the same checks; a broken caution is flagged, not silently dropped", () => {
  const prep = cleanCallPrep(
    { industry: { remarks: [], not_supported: "We guarantee you 50 meetings and $5M." }, fit_reasons: [], fit_caution: "We will get you 20 term sheets, guaranteed." },
    ctx,
  );
  assert.equal(prep.caution, null);
  assert.equal(prep.cautionRemoved, true);
  assert.match(prep.remarksNote ?? "", /does not support/);
  assert.ok(!/guarantee/.test(prep.remarksNote ?? ""));
  assert.deepEqual(prep.dropped.map((d) => d.split(":")[0]), ["Note on the remarks", "Fit caution"]);
  // A caution with a number not stored is removed too; an honest one stays.
  assert.equal(cleanCallPrep({ fit_caution: "They want 30 meetings guaranteed." }, ctx).cautionRemoved, true);
  const honest = cleanCallPrep({ fit_caution: "They asked for a guarantee; we don't guarantee meetings." }, ctx);
  assert.equal(honest.caution, "They asked for a guarantee; we don't guarantee meetings.");
  assert.equal(honest.cautionRemoved, false);
});

test("when every remark or reason is removed, the page is told so, not shown the AI's note", () => {
  const prep = cleanCallPrep(
    {
      industry: { remarks: ["You'll raise your seed fast."], not_supported: "Not enough data." },
      fit_reasons: [{ say: "We'll introduce you to 40 investors who fit.", data_point_key: "answer:raising" }],
    },
    ctx,
  );
  assert.deepEqual(prep.remarks, []);
  assert.equal(prep.remarksRemoved, 1);
  assert.equal(prep.remarksNote, null);
  assert.deepEqual(prep.reasons, []);
  assert.equal(prep.reasonsRemoved, 1);
  // None returned at all is a different case.
  const none = cleanCallPrep({ industry: { remarks: [] }, fit_reasons: [] }, ctx);
  assert.equal(none.reasonsRemoved, 0);
  assert.equal(none.remarksRemoved, 0);
  // Points stored before these fields existed read back with zeros.
  const old = storedPrep({ remarks: [], reasons: [], remarksNote: "x" });
  assert.equal(old?.remarksRemoved, 0);
  assert.equal(old?.cautionRemoved, false);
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

test("auto-write on choosing a company: when to start, wait or leave alone", () => {
  const now = Date.parse("2026-12-16T18:00:00Z");
  const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  // Nothing stored yet: start.
  assert.equal(autoStart(null, now), "start");
  assert.equal(autoStart({ status: "none", startedAt: null, hasPoints: false }, now), "start");
  // A run is going (this tab, another tab, a reload mid-run): wait for it, also when points exist.
  assert.equal(autoStart({ status: "running", startedAt: ago(1), hasPoints: false }, now), "wait");
  assert.equal(autoStart({ status: "running", startedAt: ago(1), hasPoints: true }, now), "wait");
  // A run that died (running past the stale limit) or failed long ago: start again.
  assert.equal(autoStart({ status: "running", startedAt: ago(6), hasPoints: false }, now), "start");
  assert.equal(autoStart({ status: "failed", startedAt: ago(6), hasPoints: false }, now), "start");
  assert.equal(autoStart({ status: "failed", startedAt: null, hasPoints: false }, now), "start");
  // Failed just now: show the error and Try Again, no loop.
  assert.equal(autoStart({ status: "failed", startedAt: ago(1), hasPoints: false }, now), "none");
  // Done, and done but the data changed since: never rewritten by itself.
  assert.equal(autoStart({ status: "done", startedAt: ago(60), hasPoints: true }, now), "none");
  assert.equal(autoStart({ status: "failed", startedAt: ago(60), hasPoints: true }, now), "none");
});
