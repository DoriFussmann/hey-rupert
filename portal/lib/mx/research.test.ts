import { test } from "node:test";
import assert from "node:assert/strict";
import { answerShape, cleanDomain, comparableRows, readComparables, readProfileDraft, readRoundDate, readRounds, researchSince } from "./research.ts";

test("comparables: one per company, capped per tier, statuses cleaned", () => {
  const companies = [
    { name: "A", domain: "https://www.a.com/about", tier: 1, why: "same", status: "Shut down" },
    { name: "A again", domain: "a.com", tier: 2, why: "dup" },
    { name: "B", tier: 5 },
    ...Array.from({ length: 30 }, (_, i) => ({ name: `D${i}`, tier: 4, why: "x" })),
  ];
  const out = readComparables({ companies }, (name) => (name === "A" ? "client" : "research"));
  assert.equal(out[0].domain, "a.com");
  assert.equal(out[0].status, "shut_down");
  assert.equal(out[0].source, "client");
  assert.equal(out.filter((c) => c.tier === 4).length, 10);
  assert.ok(!out.some((c) => c.name === "B" || c.name === "A again"));
});

test("dates and domains", () => {
  assert.deepEqual(readRoundDate("2025-03"), { date: "2025-03-01", precision: "Month" });
  assert.deepEqual(readRoundDate("2024"), { date: "2024-01-01", precision: "Year" });
  assert.equal(readRoundDate("2024-02-30"), null);
  assert.equal(readRoundDate("March 2024"), null);
  assert.equal(cleanDomain("not a domain"), null);
  assert.equal(researchSince("2026-12-18"), "2021-12-18");
});

test("rounds: type, date and an investor required; inside the period", () => {
  const { rounds, skipped } = readRounds(
    {
      rounds: [
        { round_type: "Seed", date: "2024-05-02", amount: "3,000,000", currency: "usd", investors: [{ name: "X", lead: true, board_seat: true, board_member: "Jo" }], source: "tc.com/x" },
        { round_type: "Series A", date: "", investors: [{ name: "Y" }] },
        { round_type: "Pre-Seed", date: "2019", investors: [{ name: "Z" }] },
        { round_type: "Seed", date: "2023", investors: [] },
      ],
    },
    "2021-12-18",
  );
  assert.equal(rounds.length, 1);
  assert.equal(rounds[0].amount, "3000000");
  assert.equal(rounds[0].currency, "USD");
  assert.deepEqual(rounds[0].investors[0], { name: "X", lead: true, boardSeat: true, boardMember: "Jo" });
  assert.equal(skipped.length, 2);
});

test("profile draft: vertical from the list or proposed", () => {
  const d = readProfileDraft({ description: "Sells X.", vertical: "fintech", markets: [{ name: "United States" }, { name: "UK", planned: true }], needs_lead: true }, ["Fintech", "SaaS"]);
  assert.deepEqual(d.vertical, { label: "Fintech", fromList: true });
  assert.equal(d.markets[1].planned, true);
  assert.equal(d.needsLead, true);
  assert.deepEqual(readProfileDraft({ vertical: "Clinic payments" }, ["Fintech"]).vertical, { label: "Clinic payments", fromList: false });
});

test("comparables keep their own vertical from the list; year-dated rounds in the first year count", () => {
  const out = readComparables({ companies: [{ name: "S", tier: 4, why: "supplier", vertical: "payments" }, { name: "T", tier: 3, why: "x", vertical: "Made Up" }] }, () => "research", ["Payments", "SaaS"]);
  assert.equal(out[0].vertical, "Payments");
  assert.equal(out[1].vertical, null);
  const { rounds } = readRounds({ rounds: [{ round_type: "Seed", date: "2021", investors: [{ name: "A" }] }] }, "2021-12-18");
  assert.equal(rounds.length, 1);
});

test("the comparables list is read when it arrives as JSON text, under another name, or bare", () => {
  const list = [{ name: "A", tier: 1, why: "x" }, { name: "B", tier: 2, why: "y" }];
  const origin = () => "research" as const;
  assert.equal(readComparables({ companies: JSON.stringify(list) }, origin).length, 2);
  assert.equal(readComparables({ comparables: list }, origin).length, 2);
  assert.equal(readComparables(list, origin).length, 2);
  assert.equal(readComparables({ companies: JSON.stringify({ companies: list }) }, origin).length, 2);
  assert.equal(readComparables({ companies: "not json" }, origin).length, 0);
  assert.equal(comparableRows({}).length, 0);
  assert.equal(answerShape({ companies: "abc", note: null }), "companies: text(3), note: null");
  assert.equal(answerShape({ companies: [] }), "companies: array(0)");
});
