import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SCORING,
  adjust,
  combineWays,
  coinvestorScore,
  isSpecialist,
  profileScore,
  fundEvidence,
  fundLeads,
  monthsBetween,
  recency,
  shownScore,
  siblingScore,
  stageCloseness,
  stageRung,
  verticalFit,
  waveCuts,
  waveOf,
} from "./scoring.ts";

const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);

test("stage rungs: Pre-Seed and Seed are one; undisclosed says nothing", () => {
  assert.equal(stageRung("Pre-Seed"), stageRung("Seed"));
  assert.equal(stageRung("Series A"), 1);
  assert.equal(stageRung("Series E"), 4);
  assert.equal(stageRung("Undisclosed round"), null);
  assert.equal(stageRung(""), null);
});

test("stage closeness", () => {
  assert.equal(stageCloseness("Seed", "Pre-Seed"), 1.0);
  assert.equal(stageCloseness("Series A", "Seed"), 1.0);
  assert.equal(stageCloseness("Series B", "Seed"), 0.6);
  assert.equal(stageCloseness("Series C", "Seed"), 0.3);
  assert.equal(stageCloseness("Undisclosed round", "Seed"), 0.6);
});

test("recency bands", () => {
  assert.equal(monthsBetween("2026-01-15", "2026-12-18"), 11);
  assert.equal(recency("2026-01-15", "2026-12-18"), 1.0);
  assert.equal(recency("2025-06-01", "2026-12-18"), 0.7);
  assert.equal(recency("2024-06-01", "2026-12-18"), 0.4);
  assert.equal(recency("2020-01-01", "2026-12-18"), 0.2);
  assert.equal(recency(null, "2026-12-18"), 0.4);
});

test("evidence: product of parts, summed over distinct rounds", () => {
  const ctx = { clientStage: "Seed", asOf: "2026-12-18" };
  const e = fundEvidence(
    [
      { roundId: "R1", tier: 1, date: "2026-03-01", roundType: "Seed", led: true },
      { roundId: "R1", tier: 1, date: "2026-03-01", roundType: "Seed", led: true },
      { roundId: "R2", tier: 3, date: null, roundType: "Series B", led: false },
    ],
    ctx,
  );
  close(e.value, 1.0 * 1.0 * 1.0 * 1.5 + 0.6 * 0.4 * 0.6 * 1.0);
  assert.equal(e.parts.length, 2);
});

test("vertical fit", () => {
  const client = { vertical: "Payments", sector: "Fintech" };
  assert.equal(verticalFit({ verticals: ["payments"], sectors: [] }, client), 1.0);
  assert.equal(verticalFit({ verticals: ["Lending"], sectors: ["Fintech"] }, client), 0.7);
  assert.equal(verticalFit({ verticals: ["Lending"], sectors: ["Health"] }, client), 0.4);
  assert.equal(verticalFit({ verticals: [], sectors: [] }, client), 0.7);
});

test("siblings and co-investors", () => {
  close(siblingScore(0.5, 2, 0.7), 0.7);
  const uncapped = { ...SCORING, coinvestorCap: Infinity };
  close(coinvestorScore(1, 3, 1, uncapped), 1);
  close(coinvestorScore(6, 3, 1, uncapped), 3);
  // A source in more other rounds than coinvestorBusy (6): its co-investors count in proportion.
  close(coinvestorScore(6, 3, 1, uncapped, 6), 3);
  close(coinvestorScore(6, 3, 1, uncapped, 27), 3 * (6 / 27));
  close(coinvestorScore(6, 3, 1, { ...uncapped, coinvestorBusy: undefined } as unknown as typeof SCORING, 12), 1.5); // a stored config without the value
  // What comes from the source is capped; the busy discount and the fit still apply after it. Below the cap nothing changes.
  close(coinvestorScore(6, 3, 1), SCORING.coinvestorCap);
  close(coinvestorScore(6, 30, 0.4, SCORING, 12), SCORING.coinvestorCap * 0.5 * 0.4);
  assert.ok(coinvestorScore(3, 5, 1, SCORING, 11) > coinvestorScore(3, 5, 1, SCORING, 40));
  assert.ok(coinvestorScore(3, 5, 1) > coinvestorScore(3, 5, 0.4));
  close(coinvestorScore(1, 0.9, 1), 0.3);
  close(coinvestorScore(6, 3, 1, { ...SCORING, coinvestorCap: undefined } as unknown as typeof SCORING), 0.6); // a stored config without the cap
  // Profile score: a vertical fit is always above sector only, and higher the fewer verticals the fund states.
  close(profileScore(false), 0.03);
  close(profileScore(true), 0.05);
  close(profileScore(true, SCORING, 4), 0.04);
  assert.ok(profileScore(true, SCORING, 40) > profileScore(false));
  assert.equal(isSpecialist(true, 4), true);
  assert.equal(isSpecialist(true, 5), false);
  assert.equal(isSpecialist(false, 1), false);
  assert.equal(isSpecialist(true, 0), false);
  assert.equal(isSpecialist(true, 1, SCORING, "Fintech"), true);
  assert.equal(isSpecialist(true, 1, SCORING, " saas "), false); // a broad vertical
  assert.equal(isSpecialist(true, 1, { ...SCORING, profile: { vertical: 0.05, sectorOnly: 0.03 } } as unknown as typeof SCORING, "AI/ML"), false); // a stored config without the list
  // Lookalikes and co-investors come in by strength, never by count (CEO, 2026-12-30).
  assert.equal(SCORING.lookalikeCut, 0.5);
  assert.equal(SCORING.coinvestorMinShared, 2);
  assert.equal("perSource" in SCORING, false);
});

test("several ways: best + 0.1 × the rest", () => {
  close(combineWays([1, 3, 2]), 3 + 0.1 * 3);
  assert.equal(combineWays([]), 0);
});

test("adjustments multiply and never remove", () => {
  close(adjust(2, { clientNeedsLead: true, fundLeads: true, unknownFilters: 2 }).value, 2 * 1.1 * 0.95 * 0.95);
  close(adjust(2, { clientNeedsLead: null, fundLeads: true, unknownFilters: 0 }).value, 2);
  assert.equal(fundLeads({ leads_in_db: "3" }), true);
  assert.equal(fundLeads({ leads_rounds: "Yes" }), true);
  assert.equal(fundLeads({}), false);
});

test("shown score scales to the top fund", () => {
  assert.equal(shownScore(5, 5), 100);
  assert.equal(shownScore(2.5, 5), 50);
  assert.equal(shownScore(0.001, 5), 1);
  assert.equal(shownScore(0, 5), 0);
});

test("waves: 20% / 30% / rest", () => {
  assert.deepEqual(waveCuts(100), { first: 20, second: 50 });
  assert.deepEqual(waveCuts(3), { first: 1, second: 2 });
  assert.equal(waveOf(0, 100), 1);
  assert.equal(waveOf(20, 100), 2);
  assert.equal(waveOf(50, 100), 3);
});

test("stage rungs read taxonomy ids", () => {
  assert.equal(stageRung("stage.pre_seed"), 0);
  assert.equal(stageRung("stage.series_a"), 1);
});
