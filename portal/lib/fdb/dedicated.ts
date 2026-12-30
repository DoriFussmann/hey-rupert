// Dedicated Funds tab (CEO, 29 Dec 2026): the funds with a Mandate (lib/fdb/
// mandates.ts) seen as one list, counted per group, and what research may
// propose for them. Pure module: the reads and the AI calls are in
// dedicated-server.ts.

import { MANDATES, MANDATE_LABELS, readMandates, readStrength, type MandateStrength } from "./mandates.ts";

export type DedicatedFund = {
  id: string;
  name: string;
  domain: string | null;
  type: string | null;
  hq: string | null;
  stage: string | null;
  mandates: string[];
  strength: MandateStrength | null;
  sectors: string;
  /** Matching leaves inactive funds out; they are listed and marked. */
  inactive: boolean;
};

/** A mandate that is staged and waits for Publish. */
export type StagedMandate = { firmId: string | null; name: string; mandates: string[]; strength: MandateStrength | null; batch: string };

export type GroupCount = { label: string; group: "founder" | "business"; total: number; exclusive: number; priority: number };
export type DedicatedSummary = { total: number; exclusive: number; priority: number; notStated: number; inactive: number; groups: GroupCount[] };

/** A fund counts once in the total and once in every group it is dedicated to. */
export function summarize(funds: readonly DedicatedFund[]): DedicatedSummary {
  const groups: GroupCount[] = MANDATES.map((mandate) => ({ label: mandate.label, group: mandate.group, total: 0, exclusive: 0, priority: 0 }));
  const byLabel = new Map(groups.map((group) => [group.label, group]));
  const summary: DedicatedSummary = { total: funds.length, exclusive: 0, priority: 0, notStated: 0, inactive: 0, groups };
  for (const fund of funds) {
    if (fund.strength === "Exclusive") summary.exclusive += 1;
    else if (fund.strength === "Priority") summary.priority += 1;
    else summary.notStated += 1;
    if (fund.inactive) summary.inactive += 1;
    for (const label of fund.mandates) {
      const group = byLabel.get(label);
      if (!group) continue;
      group.total += 1;
      if (fund.strength === "Exclusive") group.exclusive += 1;
      else if (fund.strength === "Priority") group.priority += 1;
    }
  }
  return summary;
}

const STRENGTH_ORDER: Record<string, number> = { Exclusive: 0, Priority: 1 };

/** The funds of one group (or all), Exclusive first, then Priority, then not stated; by name within each. */
export function filterFunds(funds: readonly DedicatedFund[], filter: { group?: string; strength?: string; query?: string }): DedicatedFund[] {
  const query = (filter.query ?? "").trim().toLowerCase();
  return funds
    .filter((fund) => !filter.group || fund.mandates.includes(filter.group))
    .filter((fund) => !filter.strength || (filter.strength === "Not stated" ? !fund.strength : fund.strength === filter.strength))
    .filter((fund) => !query || fund.name.toLowerCase().includes(query) || (fund.domain ?? "").toLowerCase().includes(query) || fund.id.toLowerCase() === query)
    .sort((a, b) => (STRENGTH_ORDER[a.strength ?? ""] ?? 2) - (STRENGTH_ORDER[b.strength ?? ""] ?? 2) || a.name.localeCompare(b.name));
}

/** The three firm fields from a row of fdb_firms (or staged values, same column names). */
export function readFundRow(row: Record<string, unknown>): Pick<DedicatedFund, "mandates" | "strength" | "sectors"> {
  const text = (key: string) => (typeof row[key] === "string" ? (row[key] as string) : "");
  return { mandates: readMandates(text("mandate")).labels, strength: readStrength(text("mandate_strength")), sectors: text("mandate_sectors").trim() };
}

export type MandateProposal = { mandates: string[]; strength: MandateStrength | null; sectors: string; evidence: string; source: string };

const short = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");
/** Only a web address is kept as a source. */
const link = (value: unknown) => (/^https?:\/\/\S+$/i.test(short(value, 400)) ? short(value, 400) : "");

/** What research said about one fund, kept to the list's values. Values off the list are dropped, never stored. */
export function readProposal(input: Record<string, unknown>): MandateProposal {
  const mandates = readMandates(Array.isArray(input.mandates) ? (input.mandates as unknown[]).map((item) => String(item ?? "")) : short(input.mandates, 600)).labels;
  return {
    mandates,
    // Strength and sectors mean nothing without a mandate.
    strength: mandates.length ? readStrength(short(input.strength, 20)) : null,
    sectors: mandates.length ? short(input.sectors, 200) : "",
    evidence: short(input.evidence, 400),
    source: link(input.source),
  };
}

export type FundCandidate = { name: string; website: string; hq: string; mandates: string[]; strength: MandateStrength | null; sectors: string; evidence: string; source: string };

/** Funds research found for a group: named, dedicated to that group, once each (by name), at most `max`. */
export function readCandidates(input: unknown, label: string, max = 15): FundCandidate[] {
  if (!Array.isArray(input) || !MANDATE_LABELS.includes(label)) return [];
  const seen = new Set<string>();
  const out: FundCandidate[] = [];
  for (const entry of input as Record<string, unknown>[]) {
    if (!entry || typeof entry !== "object") continue;
    const name = short(entry.name, 200);
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    const proposal = readProposal({ mandates: [label, ...(Array.isArray(entry.also) ? (entry.also as unknown[]) : [])], strength: entry.strength, sectors: entry.sectors, evidence: entry.evidence, source: entry.source });
    seen.add(key);
    out.push({ name, website: short(entry.website, 200), hq: short(entry.hq_country, 80), ...proposal });
    if (out.length >= max) break;
  }
  return out;
}

/** The Add a Firm form opened with what is already known about a fund (names and web addresses only). */
export function addFirmHref(known: { name?: string; website?: string; hq?: string; mandates?: readonly string[]; strength?: string | null; sectors?: string; source?: string }): string {
  const search = new URLSearchParams({ tab: "add", kind: "firm" });
  const put = (key: string, value: string | null | undefined) => {
    if (value && value.trim()) search.set(key, value.trim());
  };
  put("name", known.name);
  put("website", known.website);
  put("hq", known.hq);
  put("mandate", known.mandates?.join("; "));
  put("strength", known.strength);
  put("mandateSectors", known.sectors);
  put("source", known.source);
  return `/admin/fund-database/db?${search.toString()}`;
}

/** Add a Firm's fields from the link above. Mandate values off the list are dropped. */
export function addFirmPrefill(params: Record<string, string | string[] | undefined>): { fields: Record<string, string>; source: string } {
  const one = (key: string) => {
    const value = params[key];
    return ((Array.isArray(value) ? value[0] : value) ?? "").trim().slice(0, 300);
  };
  const fields: Record<string, string> = {};
  const put = (header: string, value: string) => {
    if (value) fields[header] = value;
  };
  put("Firm Name", one("name"));
  put("Website", one("website"));
  put("HQ Country", one("hq"));
  const mandates = readMandates(one("mandate")).labels;
  put("Mandate", mandates.join("; "));
  if (mandates.length) {
    put("Mandate Strength", readStrength(one("strength")) ?? "");
    put("Mandate Sectors", one("mandateSectors"));
  }
  return { fields, source: one("source") };
}
