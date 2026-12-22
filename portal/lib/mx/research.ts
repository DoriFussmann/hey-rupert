// Steps 1–3: reading the AI's answers into the engine's shapes. Pure module
// (the calls are in research-server.ts). Everything the AI returns is checked
// here: values outside the lists are dropped, dates and amounts must parse,
// tiers are capped, and nothing is invented to fill a gap.

import type { Tier } from "./core.ts";

export const TIER_MAX: Record<Tier, number> = { 1: 25, 2: 20, 3: 15, 4: 10 };
/** Research depth for comparables' rounds (CEO, 18 Dec 2026). */
export const RESEARCH_YEARS = 5;

const str = (v: unknown, max = 300) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export function cleanDomain(value: unknown): string | null {
  const s = str(value).toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0];
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s) ? s : null;
}

export type ProposedComparable = {
  name: string;
  domain: string | null;
  tier: Tier;
  why: string;
  status: "active" | "acquired" | "shut_down";
  source: "database" | "research" | "client";
  /** The company's own vertical, from the list (never the client's by default). */
  vertical: string | null;
};

/**
 * The list inside the AI's answer. Usually `{ companies: [...] }`; a long list
 * sometimes arrives as JSON text, under "comparables", or as the array itself.
 */
export function comparableRows(input: unknown): unknown[] {
  let value: unknown = input;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const o = value as Record<string, unknown>;
    value = o.companies ?? o.comparables ?? null;
  }
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const o = value as Record<string, unknown>;
      value = o.companies ?? o.comparables ?? null;
    }
  }
  return Array.isArray(value) ? value : [];
}

/** What the answer looked like, for the log when nothing could be read: field names, types and sizes only. */
export function answerShape(input: unknown): string {
  if (Array.isArray(input)) return `array(${input.length})`;
  if (!input || typeof input !== "object") return typeof input;
  const parts = Object.entries(input as Record<string, unknown>).map(([k, v]) =>
    Array.isArray(v) ? `${k}: array(${v.length})` : typeof v === "string" ? `${k}: text(${v.length})` : `${k}: ${v === null ? "null" : typeof v}`,
  );
  return parts.length ? parts.join(", ") : "empty object";
}

/** The AI's comparables: one per company (first tier wins), capped per tier, in the order given. */
export function readComparables(input: unknown, origin: (name: string, domain: string | null) => ProposedComparable["source"], verticals: string[] = []): ProposedComparable[] {
  const rows = comparableRows(input);
  const seen = new Set<string>();
  const count: Record<Tier, number> = { 1: 0, 2: 0, 3: 0, 4: 0 };
  const out: ProposedComparable[] = [];
  for (const raw of rows) {
    const r = raw as Record<string, unknown>;
    const name = str(r.name, 200);
    const tier = Number(r.tier) as Tier;
    if (!name || ![1, 2, 3, 4].includes(tier)) continue;
    const domain = cleanDomain(r.domain);
    const key = domain ?? name.toLowerCase();
    if (seen.has(key)) continue;
    if (count[tier] >= TIER_MAX[tier]) continue;
    seen.add(key);
    count[tier] += 1;
    const status = str(r.status).toLowerCase().replace(/\s+/g, "_");
    out.push({
      name,
      domain,
      tier,
      why: str(r.why, 240) || "(no reason given)",
      status: status === "acquired" || status === "shut_down" ? status : "active",
      source: origin(name, domain),
      vertical: verticals.find((v) => v.toLowerCase() === str(r.vertical).toLowerCase()) ?? null,
    });
  }
  return out;
}

export type ResearchedRound = {
  roundType: string;
  date: string;
  precision: "Day" | "Month" | "Year";
  amount: string | null;
  currency: string | null;
  investors: { name: string; lead: boolean; boardSeat: boolean; boardMember: string | null }[];
  source: string;
};

/** A date as YYYY-MM-DD, YYYY-MM or YYYY; returns the stored form and its precision, or null. */
export function readRoundDate(value: unknown): { date: string; precision: ResearchedRound["precision"] } | null {
  const s = str(value);
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const d = new Date(`${s}T12:00:00Z`);
    return d.toISOString().slice(0, 10) === s ? { date: s, precision: "Day" } : null;
  }
  m = s.match(/^(\d{4})-(\d{2})$/);
  if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12) return { date: `${m[1]}-${m[2]}-01`, precision: "Month" };
  m = s.match(/^(\d{4})$/);
  if (m) return { date: `${m[1]}-01-01`, precision: "Year" };
  return null;
}

/**
 * The AI's rounds for one company: a round needs a type, a date (at least the
 * year) and at least one investor (the database's rule for a deal), and must
 * fall inside the research period.
 */
export function readRounds(input: unknown, since: string): { rounds: ResearchedRound[]; skipped: string[] } {
  const rows = Array.isArray((input as { rounds?: unknown })?.rounds) ? ((input as { rounds: unknown[] }).rounds) : [];
  const rounds: ResearchedRound[] = [];
  const skipped: string[] = [];
  for (const raw of rows) {
    const r = raw as Record<string, unknown>;
    const roundType = str(r.round_type, 80);
    const when = readRoundDate(r.date);
    const investors = (Array.isArray(r.investors) ? r.investors : [])
      .map((i) => i as Record<string, unknown>)
      .filter((i) => str(i.name))
      .slice(0, 40)
      .map((i) => ({ name: str(i.name, 200), lead: i.lead === true, boardSeat: i.board_seat === true, boardMember: str(i.board_member, 120) || null }));
    const label = `${roundType || "?"} ${str(r.date) || "undated"}`;
    if (!roundType) {
      skipped.push(`${label}: no round type`);
      continue;
    }
    if (!when) {
      skipped.push(`${label}: no usable date`);
      continue;
    }
    if (investors.length === 0) {
      skipped.push(`${label}: no investor named`);
      continue;
    }
    // A round dated by year only counts if its year reaches the period.
    if ((when.precision === "Year" ? `${when.date.slice(0, 4)}-12-31` : when.date) < since) continue;
    const amount = str(r.amount).replace(/[,\s]/g, "");
    rounds.push({
      roundType,
      date: when.date,
      precision: when.precision,
      amount: /^\d+(\.\d+)?$/.test(amount) ? amount : null,
      currency: /^[A-Za-z]{3}$/.test(str(r.currency)) ? str(r.currency).toUpperCase() : null,
      investors,
      source: str(r.source, 200) || "web",
    });
  }
  return { rounds, skipped };
}

/** The first day of the research period. */
export function researchSince(asOf: string, years = RESEARCH_YEARS) {
  const [y, m, d] = asOf.split("-").map(Number);
  return `${y - years}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export type ProfileDraft = {
  description: string;
  vertical: { label: string; fromList: boolean } | null;
  markets: { label: string; planned: boolean }[];
  niche: string;
  buyer: string;
  businessModel: string;
  technology: string;
  needsLead: boolean | null;
};

export function readProfileDraft(input: unknown, verticals: string[]): ProfileDraft {
  const r = (input ?? {}) as Record<string, unknown>;
  const v = str(r.vertical, 120);
  const listed = verticals.find((x) => x.toLowerCase() === v.toLowerCase());
  return {
    description: str(r.description, 1200),
    vertical: v ? { label: listed ?? v, fromList: Boolean(listed) && r.vertical_from_list !== false } : null,
    markets: (Array.isArray(r.markets) ? r.markets : [])
      .map((m) => m as Record<string, unknown>)
      .filter((m) => str(m.name))
      .slice(0, 20)
      .map((m) => ({ label: str(m.name, 80), planned: m.planned === true })),
    niche: str(r.niche, 200),
    buyer: str(r.buyer, 200),
    businessModel: str(r.business_model, 120),
    technology: str(r.technology, 200),
    needsLead: typeof r.needs_lead === "boolean" ? r.needs_lead : null,
  };
}
