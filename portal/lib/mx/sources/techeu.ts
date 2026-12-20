// Tech.eu Funding Explorer (https://funding.tech.eu): European funding rounds
// with their investors, free under CC BY 4.0 (attribute "Tech.eu Funding
// Explorer"). Pure module: reading its JSON, and matching our comparables to
// its companies. The calls are in techeu-server.ts.
//
// What it gives: dated rounds (YYYY-MM-DD), stage, amount in EUR, investor
// names, the company's sectors and country, and a cited source. What it
// doesn't: a lead flag (step 3 research still looks for leads and board
// seats at direct competitors), or a company search (hence the local copy).

import type { ResearchedRound } from "../research.ts";

export const TECHEU_API = "https://funding.tech.eu/api/v1";
export const TECHEU_ATTRIBUTION = "Tech.eu Funding Explorer (CC BY 4.0)";

export type ExtRound = {
  source: "techeu";
  ext_round_id: string;
  ext_company_id: string | null;
  company_name: string;
  company_key: string;
  company_country: string | null;
  company_sectors: string[];
  date: string | null;
  stage: string | null;
  raw_round_type: string | null;
  amount_eur: number | null;
  investors: string[];
  source_url: string | null;
  confidence: string | null;
  page_url: string | null;
};

const LEGAL = /\b(ltd|limited|plc|gmbh|ag|sa|sas|sarl|bv|nv|ab|as|oy|oyj|aps|srl|spa|sl|inc|llc|co|company|technologies|technology|labs?|hq|group|holding|holdings|ai)\b/g;

/** "Upflow SAS" / "upflow" / "Upflow.io" → "upflow". */
export function companyKey(name: string) {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\.(io|com|ai|co|app|tech|eu|de|fr|uk)\b/g, " ")
    .replace(/&/g, " and ")
    .replace(LEGAL, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

const s = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

function investorName(v: unknown): string | null {
  if (typeof v === "string") return s(v);
  if (v && typeof v === "object") return s((v as { name?: unknown }).name);
  return null;
}

/** One round of /api/v1/rounds → our copy. Null when it has no id or company. */
export function readTecheuRound(raw: unknown): ExtRound | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  const c = (r.company ?? {}) as Record<string, unknown>;
  const id = s(r.id);
  const name = s(c.name);
  if (!id || !name) return null;
  const date = s(r.date);
  const src = r.source as Record<string, unknown> | string | undefined;
  const amount = Number(r.amountEur);
  return {
    source: "techeu",
    ext_round_id: id,
    ext_company_id: s(c.id),
    company_name: name,
    company_key: companyKey(name),
    company_country: s(c.country),
    company_sectors: Array.isArray(c.sectors) ? (c.sectors as unknown[]).map(s).filter((x): x is string => Boolean(x)) : [],
    date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
    stage: s(r.stage),
    raw_round_type: s(r.rawRoundType),
    amount_eur: Number.isFinite(amount) && amount > 0 ? amount : null,
    investors: (Array.isArray(r.investors) ? (r.investors as unknown[]) : []).map(investorName).filter((x): x is string => Boolean(x)),
    source_url: typeof src === "string" ? s(src) : s(src?.url) ?? s(src?.domain) ?? s(src?.name),
    confidence: s(r.confidence),
    page_url: s(r.pageUrl) ?? s(r.url),
  };
}

/** The domain of a website ("https://www.upflow.io/fr" → "upflow.io"). */
export function domainOf(url: string | null | undefined) {
  const v = (url ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0];
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(v) ? v : null;
}

/**
 * A comparable's rounds among the copy's rows for its name: kept only when
 * the rows point to one company (a name shared by two companies is not
 * guessed), and only inside the research period. A stage of "Other" keeps
 * the announcement's own wording.
 */
export function roundsForComparable(rows: ExtRound[], since: string): { companyId: string | null; rounds: ResearchedRound[]; ambiguous: boolean } {
  const companies = new Set(rows.map((r) => r.ext_company_id ?? r.company_name));
  if (companies.size > 1) return { companyId: null, rounds: [], ambiguous: true };
  const rounds: ResearchedRound[] = rows
    .filter((r) => r.date && r.date >= since && r.investors.length > 0)
    .sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""))
    .map((r) => ({
      roundType: r.stage && r.stage !== "Other" ? r.stage : r.raw_round_type ?? "Undisclosed round",
      date: r.date!,
      precision: "Day" as const,
      amount: r.amount_eur ? String(Math.round(r.amount_eur)) : null,
      currency: r.amount_eur ? "EUR" : null,
      // No lead flag in the source: leads come from research (direct competitors) or stay unknown.
      investors: r.investors.map((name) => ({ name, lead: false, boardSeat: false, boardMember: null })),
      source: `${TECHEU_ATTRIBUTION}${r.source_url ? ` · ${r.source_url}` : ""}`,
    }));
  return { companyId: rows[0]?.ext_company_id ?? null, rounds, ambiguous: false };
}

/** Rounds from two sources for one company: the same round type within 60 days is one round (investors merged, a lead kept). */
export function mergeRounds(a: ResearchedRound[], b: ResearchedRound[]): ResearchedRound[] {
  const out = a.map((r) => ({ ...r, investors: [...r.investors] }));
  const days = (x: string, y: string) => Math.abs(Date.parse(`${x}T12:00:00Z`) - Date.parse(`${y}T12:00:00Z`)) / 86_400_000;
  const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const r of b) {
    const same = out.find((o) => norm(o.roundType) === norm(r.roundType) && days(o.date, r.date) <= 60);
    if (!same) {
      out.push({ ...r, investors: [...r.investors] });
      continue;
    }
    if (same.precision !== "Day" && r.precision === "Day") {
      same.date = r.date;
      same.precision = "Day";
    }
    same.amount = same.amount ?? r.amount;
    same.currency = same.currency ?? r.currency;
    for (const inv of r.investors) {
      const had = same.investors.find((i) => companyKey(i.name) === companyKey(inv.name));
      if (!had) same.investors.push(inv);
      else {
        had.lead = had.lead || inv.lead;
        had.boardSeat = had.boardSeat || inv.boardSeat;
        had.boardMember = had.boardMember ?? inv.boardMember;
      }
    }
    if (!same.source.includes(r.source)) same.source = `${same.source}; ${r.source}`.slice(0, 200);
  }
  return out.sort((x, y) => x.date.localeCompare(y.date));
}
