import { test } from "node:test";
import assert from "node:assert/strict";
import { engineProfile, missingRequired, roundSizeGbp, type RunProfile } from "./profile.ts";

const base: RunProfile = {
  sector: { nodeId: "sec.fin", label: "Financial services" },
  vertical: { nodeId: "sec.fintech", label: "Fintech", status: "listed" },
  description: "Payments for clinics.",
  stage: { nodeId: "stage.seed", label: "Seed" },
  markets: [{ nodeId: "geo.us", label: "United States", planned: false }],
  hq: { country: null, label: null },
  niche: "", roundSize: { text: "$3M", gbp: 2370000 }, needsLead: true,
  exclusions: { existingInvestors: [], alreadyPitched: [], noGo: [] },
  financing: "equity", buyer: "", businessModel: "", technology: "", currentInvestors: [], foundersBackground: "", namedFunds: [], competitors: [],
};

test("round size in GBP", () => {
  assert.equal(roundSizeGbp("$3M"), 2370000);
  assert.equal(roundSizeGbp("£800k"), 800000);
  assert.equal(roundSizeGbp("€1.5m"), 1275000);
  assert.equal(roundSizeGbp(""), null);
  assert.equal(roundSizeGbp("tbd"), null);
});

test("required fields; a proposed vertical blocks the run", () => {
  assert.deepEqual(missingRequired(base), []);
  assert.equal(engineProfile({ ...base, vertical: { nodeId: null, label: "Clinic payments", status: "proposed" } }).ok, false);
  assert.equal(engineProfile({ ...base, markets: [] }).ok, false);
  const ok = engineProfile(base);
  assert.ok(ok.ok && ok.value.stageLabel === "Seed" && ok.value.sectorLabel === "Financial services");
});

import { nearestVerticals } from "./profile.ts";

test("nearest verticals to a proposal", () => {
  const lists = { sectors: [], verticals: [
    { id: "v1", label: "Payments", sector: "Fintech", sectorId: null, status: "active" as const, aliases: ["Payment processing"] },
    { id: "v2", label: "Lending", sector: "Fintech", sectorId: null, status: "active" as const, aliases: [] },
    { id: "v3", label: "Clinic Software", sector: "Health", sectorId: null, status: "active" as const, aliases: [] },
    { id: "v4", label: "Old", sector: "Fintech", sectorId: null, status: "proposed" as const, aliases: [] },
  ] };
  const near = nearestVerticals("Clinic payments", lists, 2);
  assert.equal(near.length, 2);
  assert.ok(near.every((v) => v.id !== "v4"));
});

test("round size ranges read as the lower bound", () => {
  assert.equal(roundSizeGbp("$2-3M"), 1580000);
  assert.equal(roundSizeGbp("2 to 3 million"), 1580000);
  assert.equal(roundSizeGbp("£1.5m–2m"), 1500000);
  assert.equal(roundSizeGbp("USD 2.5 million"), 1975000);
  assert.equal(roundSizeGbp("Seed round 2"), null);
});
