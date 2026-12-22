// Dedicated Funds (CEO, 22 Dec 2026): for a Matching Only company, the funds
// set up to back a particular kind of founder or business, whatever the
// industry. They come from the boxes the admin ticks from what the company
// told us (never inferred, never filled by AI) and the funds' own Mandate in
// the Funds Database. A group of its own beside the match: not filtered by
// stage, geography, cheque or financing. Pure module.

import { MANDATE_LABELS, mandateMatch, readMandates, readStrength, type MandateStrength } from "../fdb/mandates.ts";
import type { InvestorSummaries } from "../setup.ts";

export const DEDICATED_MIGRATION_MISSING =
  "The Dedicated Funds column is missing. Run portal/supabase/match_only_mandates.sql in the Supabase SQL editor, then try again.";

export const DEDICATED_PARTNER_LINE =
  "Funds with a stated focus on particular founders or businesses, whatever the industry. Not filtered by stage or geography.";

/** For the admin, wherever a tick or a share is about to reach someone. */
export const DEDICATED_SHARE_WARNING = "Anyone you share this match with can work out what you ticked from the funds listed.";

export const isBoxesColumnError = (message: string) => /mandate_boxes/.test(message);

/** The ticked boxes on a client row: values of the list only. None when the column isn't there yet. */
export function readBoxes(client: Record<string, unknown> | null | undefined): string[] {
  const value = client?.mandate_boxes;
  return Array.isArray(value) ? readMandates(value.map((item) => String(item ?? ""))).labels : [];
}

/** A fund with a mandate, from fdb_firms. */
export type MandateFirm = {
  firmId: string;
  name: string;
  website: string;
  mandates: string[];
  strength: MandateStrength | null;
  /** A sector limit the fund states. Empty: any industry. */
  sectors: string[];
};

export type RosterFirm = { firmId: string; name: string; website: string };

export type DedicatedFund = MandateFirm & {
  /** The mandates the ticked boxes meet (the umbrella included). */
  covers: string[];
  onRoster: boolean;
};

const domain = (website: string) =>
  website
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/[/?#:].*$/, "");
const nameKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9\u00c0-\uffff]+/g, "");

/** Sites many funds share: the same one says nothing. */
const SHARED_SITES = /(^|\.)(linkedin\.com|facebook\.com|instagram\.com|x\.com|twitter\.com|crunchbase\.com|angel\.co|wellfound\.com|medium\.com|substack\.com|notion\.site|google\.com|linktr\.ee)$/;

/** First words too common to tie two names together. */
const COMMON_WORDS = new Set([
  "the", "a", "an", "new", "first", "one", "open", "global", "international", "american", "national", "united", "venture", "ventures", "capital",
  "fund", "funds", "partners", "invest", "investment", "investments", "investors", "angel", "angels", "seed", "growth", "impact", "women", "womens",
  "female", "black", "latino", "latina", "latinx", "asian", "indigenous", "immigrant", "veteran", "veterans", "student", "students", "founder", "founders",
]);

/** Two names of one house: one holds the other, or both start with the same distinctive word. */
function relatedNames(a: string, b: string) {
  const [x, y] = [nameKey(a), nameKey(b)];
  if (!x || !y) return false;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length >= 3 && !COMMON_WORDS.has(short) && long.includes(short)) return true;
  const first = (name: string) => nameKey(name.trim().split(/[\s\-–—,.:/&]+/).find((word) => word.toLowerCase() !== "the") ?? "");
  return first(a).length >= 3 && first(a) === first(b) && !COMMON_WORDS.has(first(a));
}

/**
 * Whether a fund of the Funds Database is on the roster, which is built from
 * the live Fund Database. Both carry FirmIDs of one lineage but are edited
 * apart, so nothing counts on its own:
 * - the same FirmID with the same name;
 * - the same name, unless their websites differ;
 * - the same website (never one many funds share) with related names: a
 *   program on its parent's site is not the parent.
 */
export function rosterLookup(roster: RosterFirm[]) {
  const byName = new Map<string, RosterFirm[]>();
  const byDomain = new Map<string, RosterFirm[]>();
  const add = (map: Map<string, RosterFirm[]>, key: string, firm: RosterFirm) => {
    if (key) map.set(key, [...(map.get(key) ?? []), firm]);
  };
  for (const firm of roster) {
    add(byName, nameKey(firm.name), firm);
    const site = domain(firm.website);
    if (!SHARED_SITES.test(site)) add(byDomain, site, firm);
  }
  return (fund: RosterFirm): RosterFirm | null => {
    const site = domain(fund.website);
    const named = (byName.get(nameKey(fund.name)) ?? []).find((firm) => {
      const other = domain(firm.website);
      return (firm.firmId !== "" && firm.firmId === fund.firmId) || !site || !other || site === other;
    });
    return named ?? (byDomain.get(site) ?? []).find((firm) => relatedNames(firm.name, fund.name)) ?? null;
  };
}

const STRENGTH_ORDER = (strength: MandateStrength | null) => (strength === "Exclusive" ? 0 : strength === "Priority" ? 1 : 2);

/** The funds whose mandate covers a ticked box: Exclusive first, then Priority, then by name. */
export function dedicatedFunds(firms: MandateFirm[], boxes: string[], roster: RosterFirm[]): DedicatedFund[] {
  if (boxes.length === 0) return [];
  const find = rosterLookup(roster);
  return firms
    .map((firm) => ({ ...firm, covers: mandateMatch(firm.mandates, boxes), onRoster: find(firm) !== null }))
    .filter((firm) => firm.covers.length > 0)
    .sort((a, b) => STRENGTH_ORDER(a.strength) - STRENGTH_ORDER(b.strength) || a.name.localeCompare(b.name) || a.firmId.localeCompare(b.firmId));
}

/**
 * Funds on the roster that invest only in founders or businesses that are not
 * ticked ("mandate: check" in the new engine). For the admin only. With no
 * box ticked nothing is known about the company, so nothing is flagged.
 */
export function onlyForOthers(firms: MandateFirm[], boxes: string[], roster: RosterFirm[]): MandateFirm[] {
  if (boxes.length === 0) return [];
  const find = rosterLookup(roster);
  return firms
    .filter((firm) => firm.strength === "Exclusive" && firm.mandates.length > 0 && mandateMatch(firm.mandates, boxes).length === 0 && find(firm) !== null)
    .sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------
// What the partner gets, frozen at Push to Client

/** One fund as the partner sees it: its own stated focus, never what was ticked for the company. */
export type PartnerDedicatedFund = {
  name: string;
  website: string;
  focus: string[];
  strength: MandateStrength | null;
  sectors: string[];
  onRoster: boolean;
};

/** Null: no section at all (no box ticked, or no fund). */
export function partnerDedicated(funds: DedicatedFund[]): PartnerDedicatedFund[] | null {
  if (funds.length === 0) return null;
  return funds.map(({ name, website, mandates, strength, sectors, onRoster }) => ({ name, website, focus: mandates, strength, sectors, onRoster }));
}

/** The published group, read back defensively. */
export function asPartnerDedicated(value: unknown): PartnerDedicatedFund[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const text = (item: unknown) => (typeof item === "string" ? item : "");
  const list = (item: unknown) => (Array.isArray(item) ? item.map(text).filter(Boolean) : []);
  const funds = value
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .map((item) => ({
      name: text(item.name),
      website: text(item.website),
      focus: list(item.focus),
      strength: readStrength(text(item.strength)),
      sectors: list(item.sectors),
      onRoster: item.onRoster === true,
    }))
    .filter((item) => item.name);
  return funds.length > 0 ? funds : undefined;
}

/** What the last push was made with. Kept on the admin's draft, never on what the partner is sent. */
export const PUSHED_BOXES_KEY = "mandates_at_push";
export const PUSHED_ROSTER_KEY = "roster_at_push";

const record = (value: unknown) => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

/**
 * The matched list the partner is looking at, for the "Also on the matched
 * list" marks: kept at push, or read from the published list itself for a
 * match published before that. The roster of today may have moved on.
 */
export function pushedRoster(draft: unknown, summaries: InvestorSummaries | undefined): RosterFirm[] {
  const kept = record(draft)[PUSHED_ROSTER_KEY];
  if (Array.isArray(kept)) {
    return kept.map(record).map((item) => ({ firmId: String(item.firmId ?? ""), name: String(item.name ?? ""), website: String(item.website ?? "") }));
  }
  const list = summaries?.matching.steps.find((step) => step.key === "step4")?.tables.find((table) => table.search);
  return (list?.rows ?? []).map((row, index) => {
    const site = list?.details?.[index]?.find((item) => item.label === "Website")?.value;
    return { firmId: "", name: String(row.name ?? ""), website: site && typeof site === "object" && !Array.isArray(site) ? site.href : "" };
  });
}

/**
 * Whether the partner sees something other than what a push would publish now:
 * other boxes were ticked, or the funds behind the same boxes changed (new
 * mandates published, a fund gone inactive). `current` null: it couldn't be read.
 */
export function dedicatedOutdated(input: {
  published: boolean;
  boxes: string[];
  draft: unknown;
  shown: PartnerDedicatedFund[] | undefined;
  current: { group: PartnerDedicatedFund[] | null } | null;
}): boolean {
  if (!input.published) return false;
  const pushed = readBoxes({ mandate_boxes: record(input.draft)[PUSHED_BOXES_KEY] });
  if (MANDATE_LABELS.some((label) => input.boxes.includes(label) !== pushed.includes(label))) return true;
  if (!input.current) return false;
  // Both through the reader, so the same fields are compared in the same order.
  return JSON.stringify(asPartnerDedicated(input.shown) ?? []) !== JSON.stringify(asPartnerDedicated(input.current.group) ?? []);
}

/** The published list with only its Dedicated Funds replaced, or taken out when there are none. */
export function withDedicated(published: unknown, group: PartnerDedicatedFund[] | null): Record<string, unknown> {
  const { dedicated: _old, ...rest } = record(published);
  void _old;
  return group ? { ...rest, dedicated: group } : rest;
}

/** A new-engine run of a Matching Only client: the boxes as suggestions, beside any the app had. Never ticked. */
export function boxSuggestions(client: Record<string, unknown> | null | undefined, others: { label: string; why: string }[]) {
  if (client?.is_match_only !== true) return others;
  const boxes = readBoxes(client).map((label) => ({ label, why: "ticked on the Matching Only page" }));
  return [...boxes, ...others.filter((item) => !boxes.some((box) => box.label === item.label))];
}
