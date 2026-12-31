import { test } from "node:test";
import assert from "node:assert/strict";
import { indexTaxonomy, rawKey, type TaxAlias, type TaxNode } from "../taxonomy/core.ts";
import { splitList, taxonomyResolvers, toFund } from "./adapt.ts";

const node = (id: string, dimension: TaxNode["dimension"], label: string, parentId: string | null, kind: string): TaxNode => ({
  id, dimension, label, parentId, kind, description: "", synonyms: [], attrs: {}, status: "active", sort: 0,
});
const alias = (field: TaxAlias["field"], raw: string, nodeIds: string[], review: TaxAlias["review"] = "approved"): TaxAlias => ({
  field, rawKey: rawKey(raw), rawValue: raw, nodeIds, state: "mapped", review, method: "seed", rationale: "", aiProposal: null, reviewedBy: null, reviewedAt: null, updatedAt: "",
});

const index = indexTaxonomy({
  revision: 1,
  nodes: [
    node("geo.na", "geography", "North America", null, "region"),
    node("geo.us", "geography", "United States", "geo.na", "country"),
    node("geo.eu", "geography", "Europe", null, "region"),
    node("geo.fr", "geography", "France", "geo.eu", "country"),
    node("stage.pre_seed", "stage", "Pre-Seed", null, "stage"),
    node("stage.seed", "stage", "Seed", null, "stage"),
    node("stage.a", "stage", "Series A", null, "stage"),
    node("sec.fin", "sector", "Financial services", null, "group"),
    node("sec.fintech", "sector", "Fintech", "sec.fin", "sector"),
    node("sec.health", "sector", "Healthcare", null, "group"),
  ],
  aliases: [
    alias("geography", "United States", ["geo.us"]),
    alias("geography", "North America", ["geo.na"]),
    alias("geography", "Europe", ["geo.eu"]),
    alias("geography", "Mars", ["geo.eu"], "needs_review"),
    alias("stage", "Pre-Seed", ["stage.pre_seed"]),
    alias("stage", "Series A", ["stage.a"]),
    alias("industry", "Financial Services", ["sec.fin"]),
    alias("industry", "Healthcare Services", ["sec.health"]),
  ],
  edges: [],
});
const r = taxonomyResolvers(index);

test("geography: hierarchy, Global, unmapped = unknown", () => {
  assert.equal(r.geographyCovers(["North America"], "geo.us"), "pass");
  assert.equal(r.geographyCovers(["Europe"], "geo.us"), "fail");
  assert.equal(r.geographyCovers(["Global"], "geo.us"), "pass");
  assert.equal(r.geographyCovers(["Mars"], "geo.us"), "unknown");
  assert.equal(r.geographyCovers([], "geo.fr"), "pass");
});

test("stage: Pre-Seed covers a Seed client", () => {
  assert.equal(r.stageIncludes(["Pre-Seed"], "stage.seed"), "pass");
  assert.equal(r.stageIncludes(["Series A"], "stage.seed"), "fail");
  assert.equal(r.stageIncludes(["Something"], "stage.seed"), "unknown");
});

test("sector: group covers its categories; labels from deals match", () => {
  assert.equal(r.sectorIncludes(["Financial Services"], "sec.fintech"), "pass");
  assert.equal(r.sectorIncludes(["Fintech"], "sec.fintech"), "pass");
  assert.equal(r.sectorIncludes(["Healthcare Services"], "sec.fintech"), "fail");
});

test("rows to funds", () => {
  assert.deepEqual(splitList("Fintech (3); SaaS (1)"), ["Fintech", "SaaS"]);
  const f = toFund({
    firm: { firm_id: "F1", firm_name: "One", geography: "", stage: "Seed; Series A", industry_self_declared: "Financial Services", sectors_from_deals: null, verticals_from_deals: "Payments (2)", financing_type: "Equity & Debt", invests_in_funds: "Yes", cheque_min_gbp: "250000", cheque_max_gbp: "", leads_in_db: "", leads_rounds: "Yes", website_domain: "One.vc" },
    contacts: [{ id: "P1", first: "A", last: "B", title: "Partner", email: "a@one.vc", isPartner: "Yes", linkedin: null, emailCheck: null, principal: null }],
    siblings: [{ id: "F2", name: "Two", score: 0.5 }],
  });
  assert.deepEqual(f.geography, []);
  assert.deepEqual(f.sectors, ["Financial Services"]);
  assert.deepEqual(f.verticals, ["Payments"]);
  assert.deepEqual(f.statedVerticals, []);
  const stated = toFund({ firm: { firm_id: "F3", firm_name: "Three", verticals_from_deals: "AI/ML (1)", vertical_self_declared: "Fintech; SaaS" }, contacts: [], siblings: [] });
  assert.deepEqual([stated.verticals, stated.statedVerticals], [["AI/ML"], ["Fintech", "SaaS"]]); // what it states is kept beside what its deals show
  assert.equal(f.financingType, "Equity & Debt");
  assert.equal(f.investsInFunds, true);
  assert.equal(f.chequeMinGbp, 250000);
  assert.equal(f.chequeMaxGbp, null);
  assert.equal(f.leads, true);
  assert.equal(f.domain, "one.vc");
  assert.equal(f.contacts[0].partner, true);
});

test("an approved 'ignored' value carries no meaning: it neither passes nor makes the check unknown", () => {
  const idx = indexTaxonomy({
    revision: 1,
    nodes: [node("geo.us", "geography", "United States", null, "country"), node("geo.uk", "geography", "United Kingdom", null, "country")],
    aliases: [alias("geography", "United Kingdom", ["geo.uk"]), { ...alias("geography", "Opportunistic", []), state: "ignored" }],
    edges: [],
  });
  assert.equal(taxonomyResolvers(idx).geographyCovers(["Opportunistic", "United Kingdom"], "geo.us"), "fail");
});

test("toFund: mandate values from the list only; none for an inactive or merged-away firm", () => {
  const row = (firm: Record<string, string | null>) => ({ firm: { firm_id: "F1", firm_name: "One", ...firm }, contacts: [], siblings: [] });
  const f = toFund(row({ mandate: "women founders; Space", mandate_strength: "exclusive", mandate_sectors: "Health; Climate" }));
  assert.deepEqual([f.mandates, f.mandateStrength, f.mandateSectors], [["Women Founders"], "Exclusive", ["Health", "Climate"]]);
  assert.deepEqual(toFund(row({ mandate: "Women Founders", activity_status: "inactive" })).mandates, []);
  assert.deepEqual(toFund(row({ mandate: "Women Founders", status_note: "Merged into F2" })).mandates, []);
});
