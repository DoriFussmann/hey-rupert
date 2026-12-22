// Step 1: the client's profile as a run reads it (Build Brief, step 1, and
// the CEO's walkthrough decisions of 18 Dec 2026). Pure module.
//
// - The master stays in the live profile (clients, company_profile_versions);
//   a run keeps a snapshot (mx_runs.profile), confirmed by Rupert's team.
// - Vertical is inferred, never asked of the client. A vertical matching none
//   of the 61 is decided on the Step 1 screen: one of the 1–3 nearest, or the
//   proposed one approved into the taxonomy. A run never uses a pending one.
// - Geography = the client's markets, current and planned (required). HQ is
//   not used for matching.
// - Short description, niche, buyer and business model are drafted by the
//   app and confirmed by the admin; the client can correct them in step 9.

import type { CompanyProfile } from "../company-profile/core.ts";
import { containers } from "../match/tiers/core.ts";
import type { TaxIndex } from "../taxonomy/core.ts";
import { readMandates } from "../fdb/mandates.ts";
import type { ClientProfile } from "./core.ts";

export type RunProfile = {
  /** The client company's name and website (step 2 finds companies like it). */
  company?: { name: string; website: string };
  sector: { nodeId: string; label: string } | null;
  vertical: { nodeId: string | null; label: string; status: "listed" | "proposed" } | null;
  description: string;
  stage: { nodeId: string; label: string } | null;
  /** Markets the company sells in now, and plans to (taxonomy geography node ids). */
  markets: { nodeId: string; label: string; planned: boolean }[];
  hq: { country: string | null; label: string | null };
  niche: string;
  roundSize: { text: string; gbp: number | null };
  needsLead: boolean | null;
  /** Blank = none. The form asks every time. */
  exclusions: { existingInvestors: string[]; alreadyPitched: string[]; noGo: string[] };
  financing: "equity" | "debt";
  buyer: string;
  businessModel: string;
  technology: string;
  currentInvestors: string[];
  foundersBackground: string;
  /** Funds the client named (step 7B). */
  namedFunds: string[];
  /** The client's direct competitors as they see them: a starting list for step 2, never a tier. */
  competitors: string[];
  /**
   * Mandate Match: the boxes ticked at Step 1 (lib/fdb/mandates.ts), confirmed
   * by the admin with the step. Absent on runs started before the boxes existed.
   */
  mandates?: string[];
  /**
   * Boxes the app suggests from what the client told us, each with where it
   * came from. Shown beside the boxes; never used by the engine until ticked.
   */
  mandateSuggestions?: { label: string; why: string }[];
};

export const REQUIRED: (keyof RunProfile)[] = ["sector", "vertical", "description", "stage", "markets"];

export function missingRequired(p: RunProfile): string[] {
  const out: string[] = [];
  if (!p.sector) out.push("Sector");
  if (!p.vertical) out.push("Vertical");
  else if (p.vertical.status === "proposed") out.push("Vertical (proposed: decide on the Step 1 screen)");
  if (!p.description.trim()) out.push("Short description");
  if (!p.stage) out.push("Stage");
  if (p.markets.length === 0) out.push("Markets (current or planned)");
  return out;
}

/** Rates the Funds Database uses for GBP (fdb_fx medians). */
export const GBP_RATES: Record<string, number> = { USD: 0.79, EUR: 0.85, GBP: 1, CAD: 0.57, SEK: 0.073 };

/**
 * "$3M", "€1.5m", "2,500,000 USD", "£800k" → GBP. A range ("$2-3M", "2 to 3
 * million", "£1.5m–2m") reads as its lower bound, the suffix applying to
 * every number. Null when it can't be read (no cheque-size filter then).
 */
export function roundSizeGbp(text: string): number | null {
  const t = text.trim().toLowerCase().replace(/,/g, "");
  if (!t) return null;
  const cur = /£|gbp/.test(t) ? "GBP" : /€|eur/.test(t) ? "EUR" : /cad|c\$/.test(t) ? "CAD" : /sek/.test(t) ? "SEK" : "USD";
  const parts = Array.from(t.matchAll(/(\d+(?:\.\d+)?)\s*(k|mm|m|million|bn|b|billion)?\b/g)).map((m) => ({ n: Number(m[1]), suffix: m[2] ?? "" }));
  if (parts.length === 0 || parts.length > 2) return null;
  const mult: Record<string, number> = { "": 1, k: 1e3, m: 1e6, mm: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9 };
  // A suffix written once covers the whole range ("2-3M").
  const shared = parts[parts.length - 1].suffix;
  const values = parts.map((p) => p.n * mult[p.suffix || shared]);
  const value = Math.min(...values);
  // A bare number below 1,000 is most likely a misread ("Seed", "round 2"): no filter.
  if (!Number.isFinite(value) || value < 1000) return null;
  return Math.round(value * GBP_RATES[cur]);
}

/** The group (sector) a sector node sits in: itself if it is a group. */
function groupOf(index: TaxIndex, nodeId: string): string {
  const node = index.nodes.get(nodeId);
  if (!node || node.kind === "group" || !node.parentId) return nodeId;
  const up = Array.from(containers(index, nodeId));
  return up.find((id) => index.nodes.get(id)?.kind === "group") ?? node.parentId;
}

/** A first snapshot from the live profile; the admin completes it on the Step 1 screen. */
export function snapshotFromCompanyProfile(profile: CompanyProfile, index: TaxIndex, extra: Partial<RunProfile> = {}): RunProfile {
  const primary = profile.sectors.find((s) => s.role === "primary") ?? null;
  let sector: RunProfile["sector"] = null;
  let vertical: RunProfile["vertical"] = null;
  if (primary) {
    const group = groupOf(index, primary.nodeId);
    sector = { nodeId: group, label: index.nodes.get(group)?.label ?? primary.label };
    if (group !== primary.nodeId) vertical = { nodeId: primary.nodeId, label: primary.label, status: "listed" };
  }
  const financing = profile.financing.some((f) => /debt|loan|credit|mezz/i.test(f.label)) && !profile.financing.some((f) => /equity/i.test(f.label)) ? "debt" : "equity";
  return {
    company: { name: profile.identity.name, website: profile.identity.website },
    sector,
    vertical,
    description: profile.identity.oneLiner ?? "",
    stage: profile.stage ? { nodeId: profile.stage.nodeId, label: profile.stage.label } : null,
    markets: profile.markets.map((m) => ({ nodeId: m.nodeId, label: m.label, planned: false })),
    hq: { country: profile.hq.country?.nodeId ?? null, label: profile.hq.country?.label ?? null },
    niche: "",
    roundSize: { text: profile.raise.amount ?? "", gbp: roundSizeGbp(profile.raise.amount ?? "") },
    needsLead: null,
    exclusions: { existingInvestors: profile.exclusions.existingInvestors, alreadyPitched: profile.exclusions.alreadyPitched, noGo: profile.exclusions.noGo },
    financing,
    buyer: "",
    businessModel: "",
    technology: "",
    currentInvestors: profile.exclusions.existingInvestors,
    foundersBackground: "",
    namedFunds: [],
    competitors: profile.exclusions.competitors,
    mandates: [],
    mandateSuggestions: [],
    ...extra,
  };
}

/** The engine's view of a confirmed snapshot. Refuses a snapshot with missing required fields. */
export function engineProfile(p: RunProfile): { ok: true; value: ClientProfile } | { ok: false; error: string } {
  const missing = missingRequired(p);
  if (missing.length) return { ok: false, error: `Step 1 is missing: ${missing.join(", ")}.` };
  return {
    ok: true,
    value: {
      sector: p.sector!.nodeId,
      sectorLabel: p.sector!.label,
      vertical: p.vertical!.label,
      stage: p.stage!.nodeId,
      stageLabel: p.stage!.label,
      markets: p.markets.map((m) => m.nodeId),
      financing: p.financing,
      roundSizeGbp: p.roundSize.gbp,
      needsLead: p.needsLead,
      // Only values of the list reach the engine. No field at all = a run from before the boxes.
      mandates: p.mandates === undefined ? undefined : readMandates(p.mandates).labels,
      startup: true,
    },
  };
}

// ---------------------------------------------------------------------------
// A vertical that matches none of the list (CEO, 18 Dec 2026): the admin sees
// the proposal and the 1–3 nearest verticals, and decides on the Step 1 screen.

import { similarity, type SectorLists } from "../fdb/lists.ts";

export function nearestVerticals(label: string, lists: SectorLists, n = 3) {
  return lists.verticals
    .filter((v) => v.status === "active")
    .map((v) => ({ id: v.id, label: v.label, sector: v.sector, score: Math.max(similarity(label, v.label), ...v.aliases.map((a) => similarity(label, a))) }))
    .sort((a, b) => b.score - a.score || a.label.localeCompare(b.label))
    .slice(0, n);
}
