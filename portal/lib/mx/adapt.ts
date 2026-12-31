// Adapters between the Funds Database / live taxonomy and the engine core.
// Pure module: the taxonomy index and the bulk rows are passed in.
//
// - Resolvers read the live taxonomy's APPROVED aliases only, as live matching
//   does (lib/match/tiers README): geography through the region hierarchy,
//   stage with Pre-Seed and Seed as one, sector by group.
// - A value with no approved alias is "unknown" (kept, flagged), never a fail.

import { containers, acceptedStages } from "../match/tiers/core.ts";
import { findAlias, type FieldKey, type TaxIndex } from "../taxonomy/core.ts";
import type { BulkFirm, BulkRound } from "../fdb/matching.ts";
import { readMandates, readStrength } from "../fdb/mandates.ts";
import type { Check, DealRound, Fund, Resolvers } from "./core.ts";

const GLOBAL = /^(global|worldwide|international|any|all)$/i;

/** "Fintech (3); SaaS (1)" or "Fintech; SaaS" → ["Fintech", "SaaS"]. */
export function splitList(value: string | null | undefined): string[] {
  return (value ?? "")
    .split(";")
    .map((v) => v.replace(/\(\s*\d+\s*\)\s*$/, "").trim())
    .filter(Boolean);
}

function num(value: string | null | undefined): number | null {
  const n = Number(String(value ?? "").replace(/[, ]/g, ""));
  return value != null && String(value).trim() !== "" && Number.isFinite(n) ? n : null;
}

/**
 * Node ids an approved alias maps the raw value to. [] = an approved "ignored"
 * value (carries no meaning, as live matching treats it); null = no approved
 * mapping (unknown).
 */
function approvedNodes(index: TaxIndex, field: FieldKey, raw: string): string[] | null {
  const alias = findAlias(index, field, raw);
  if (!alias || alias.review !== "approved") return null;
  if (alias.state === "ignored") return [];
  if (alias.state !== "mapped") return null;
  return alias.nodeIds;
}

function nodeByLabel(index: TaxIndex, label: string): string | null {
  const key = label.trim().toLowerCase();
  let found: string | null = null;
  index.nodes.forEach((node, id) => {
    if (!found && node.label.trim().toLowerCase() === key) found = id;
  });
  return found;
}

/** Same node, or one contains the other (a group and its categories). */
function related(index: TaxIndex, a: string, b: string) {
  return a === b || containers(index, a).has(b) || containers(index, b).has(a);
}

export function taxonomyResolvers(index: TaxIndex): Resolvers {
  return {
    geographyCovers(fundGeography, market) {
      if (fundGeography.length === 0) return "pass"; // blank = Global
      const up = containers(index, market);
      let unclear = false;
      for (const raw of fundGeography) {
        if (GLOBAL.test(raw.trim())) return "pass";
        const nodes = approvedNodes(index, "geography", raw);
        if (!nodes) {
          unclear = true;
          continue;
        }
        if (nodes.some((id) => id === market || up.has(id))) return "pass";
      }
      return unclear ? "unknown" : "fail";
    },
    stageIncludes(fundStages, clientStage) {
      const wanted = new Set(acceptedStages(clientStage, index).own);
      let unclear = false;
      for (const raw of fundStages) {
        const nodes = approvedNodes(index, "stage", raw);
        if (!nodes) {
          unclear = true;
          continue;
        }
        if (nodes.some((id) => wanted.has(id))) return "pass";
      }
      return unclear ? "unknown" : "fail";
    },
    sectorIncludes(fundSectors, clientSector) {
      let unclear = false;
      for (const raw of fundSectors) {
        const byLabel = nodeByLabel(index, raw);
        const nodes = approvedNodes(index, "industry", raw) ?? approvedNodes(index, "vertical", raw) ?? (byLabel ? [byLabel] : null);
        if (!nodes) {
          unclear = true;
          continue;
        }
        if (nodes.some((id) => related(index, id, clientSector))) return "pass";
      }
      return unclear ? "unknown" : "fail";
    },
  };
}

/** A sanity resolver set for the backtest without the taxonomy: exact, case-blind label matches. */
export const plainResolvers: Resolvers = {
  geographyCovers: (geo, market) => (geo.length === 0 || geo.some((g) => GLOBAL.test(g) || g.toLowerCase() === market.toLowerCase()) ? "pass" : "fail"),
  stageIncludes: (stages, stage) => (stages.some((s) => s.toLowerCase() === stage.toLowerCase()) ? "pass" : "fail"),
  sectorIncludes: (sectors, sector) => (sectors.some((s) => s.toLowerCase() === sector.toLowerCase()) ? "pass" : "fail"),
};

// ---------------------------------------------------------------------------
// Database rows → engine shapes

export function toFund(row: BulkFirm): Fund {
  const f = row.firm;
  const fromDealsSectors = splitList(f.sectors_from_deals);
  const fromDealsVerticals = splitList(f.verticals_from_deals);
  const financing = (f.financing_type ?? "").trim();
  return {
    firmId: String(f.firm_id),
    name: String(f.firm_name ?? f.firm_id),
    geography: splitList(f.geography),
    stages: splitList(f.stage),
    // Sectors from deals, otherwise stated industry (brief, step 4 filter).
    sectors: fromDealsSectors.length ? fromDealsSectors : splitList(f.industry_self_declared),
    // Verticals from deals, else stated; a stated vertical is never overwritten in the database.
    verticals: fromDealsVerticals.length ? fromDealsVerticals : splitList(f.vertical_self_declared),
    // What the fund states, kept beside what its deals show: one recorded deal must not hide it.
    statedVerticals: splitList(f.vertical_self_declared),
    financingType: financing === "Equity" || financing === "Debt" || financing === "Equity & Debt" ? financing : null,
    investsInFunds: /^y(es)?$/i.test((f.invests_in_funds ?? "").trim()),
    chequeMinGbp: num(f.cheque_min_gbp),
    chequeMaxGbp: num(f.cheque_max_gbp),
    leads: num(f.leads_in_db) !== null && num(f.leads_in_db)! > 0 ? true : /^y(es)?$/i.test((f.leads_rounds ?? "").trim()),
    domain: f.website_domain ? String(f.website_domain).toLowerCase() : null,
    siblings: row.siblings.map((s) => ({ firmId: s.id, score: Number(s.score) || 0 })),
    contacts: row.contacts.map((c) => ({
      id: c.id,
      name: [c.first, c.last].filter(Boolean).join(" "),
      title: c.title,
      email: c.email,
      partner: /^y(es)?$/i.test((c.isPartner ?? "").trim()),
      emailCheck: c.emailCheck,
    })),
    // Mandate Match: only values of the list count; anything else is ignored (unknown).
    // A firm that is inactive or merged away has no mandate to match (fdb_firms_with_mandate leaves it out too).
    mandates: /^inactive$/i.test((f.activity_status ?? "").trim()) || /^Merged into /.test(f.status_note ?? "") ? [] : readMandates(f.mandate).labels,
    mandateStrength: readStrength(f.mandate_strength),
    mandateSectors: splitList(f.mandate_sectors),
    inactive: /^inactive$/i.test((f.activity_status ?? "").trim()) || /^Merged into /.test(f.status_note ?? ""),
  };
}

export function toRound(row: BulkRound): DealRound {
  const r = row.round;
  return {
    roundId: String(r.round_id),
    companyId: String(r.company_id ?? row.company?.id ?? ""),
    roundType: r.round_type ?? null,
    date: r.date ?? null,
    investors: row.investors.map((i) => ({ firmId: i.firmId, name: i.firmName, lead: i.lead, boardSeat: i.boardSeat })),
  };
}

/** The fund-of-funds exceptions: a fund with an approved exception is not dropped as a fund of funds. */
export function applyFofExceptions(funds: Map<string, Fund>, exceptions: Set<string>) {
  for (const id of Array.from(exceptions)) {
    const f = funds.get(id);
    if (f) f.investsInFunds = false;
  }
}

export type { Check };
