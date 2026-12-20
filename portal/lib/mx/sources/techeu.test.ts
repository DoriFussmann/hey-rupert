import { test } from "node:test";
import assert from "node:assert/strict";
import { companyKey, domainOf, mergeRounds, readTecheuRound, roundsForComparable } from "./techeu.ts";

const raw = {
  id: "A1",
  date: "2026-12-18",
  stage: "Seed",
  rawRoundType: "seed round",
  amountEur: 4800000,
  company: { id: "C9", name: "Turnleaf Analytics Ltd", country: "UK", sectors: ["Fintech"] },
  investors: ["BrightCap Ventures", { name: "Fuel Ventures" }],
  source: { url: "therecursive.com/x" },
  confidence: "low",
  pageUrl: "https://funding.tech.eu/deals/A1",
};

test("reading a round", () => {
  const r = readTecheuRound(raw)!;
  assert.equal(r.company_key, "turnleaf analytics");
  assert.deepEqual(r.investors, ["BrightCap Ventures", "Fuel Ventures"]);
  assert.equal(r.amount_eur, 4800000);
  assert.equal(r.source_url, "therecursive.com/x");
  assert.equal(readTecheuRound({ id: "x" }), null);
});

test("company keys and domains", () => {
  assert.equal(companyKey("Upflow SAS"), companyKey("upflow.io"));
  assert.equal(companyKey("Zürich Labs GmbH"), "zurich");
  assert.equal(domainOf("https://www.upflow.io/fr"), "upflow.io");
});

test("a name shared by two companies is not guessed; rounds inside the period only", () => {
  const a = readTecheuRound(raw)!;
  const b = { ...a, ext_round_id: "A2", ext_company_id: "C10" };
  assert.equal(roundsForComparable([a, b], "2021-01-01").ambiguous, true);
  const old = { ...a, ext_round_id: "A0", date: "2019-01-01" };
  const r = roundsForComparable([a, old], "2021-12-19");
  assert.equal(r.rounds.length, 1);
  assert.equal(r.rounds[0].currency, "EUR");
  assert.equal(r.rounds[0].investors[0].lead, false);
});

test("merging research and Tech.eu: one round, investors joined, the lead kept", () => {
  const research = [{ roundType: "Seed", date: "2026-12-01", precision: "Month" as const, amount: null, currency: null, investors: [{ name: "BrightCap", lead: true, boardSeat: false, boardMember: null }], source: "web" }];
  const tech = roundsForComparable([readTecheuRound(raw)!], "2021-01-01").rounds;
  const m = mergeRounds(research, tech);
  assert.equal(m.length, 1);
  assert.equal(m[0].date, "2026-12-18");
  assert.equal(m[0].precision, "Day");
  assert.equal(m[0].amount, "4800000");
  assert.equal(m[0].investors.length, 3); // "BrightCap" ≠ "BrightCap Ventures" by key; kept apart rather than guessed
  assert.ok(m[0].investors.some((i) => i.lead));
});
