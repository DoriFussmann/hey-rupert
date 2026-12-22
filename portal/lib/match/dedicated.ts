// Dedicated Funds (CEO, 22 Dec 2026): for a Matching Only company, the funds
// set up to back a particular kind of founder or business, whatever the
// industry. They come from the boxes the admin ticks from what the company
// told us (never inferred, never filled by AI) and the funds' own Mandate in
// the Funds Database. A group of its own beside the match: not filtered by
// stage, geography, cheque or financing. Pure module.

import { MANDATE_LABELS, mandateMatch, readMandates, readStrength, type MandateStrength } from "../fdb/mandates.ts";

export const DEDICATED_MIGRATION_MISSING =
  "The Dedicated Funds column is missing. Run portal/supabase/match_only_mandates.sql in the Supabase SQL editor, then try again.";

export const DEDICATED_PARTNER_LINE =
  "Funds set up to back founders or companies like this one, whatever the industry. Not filtered by stage or geography.";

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

/**
 * Whether a fund of the Funds Database is on the roster, which is built from
 * the live Fund Database. Both carry FirmIDs of one lineage, but they are
 * edited apart, so the same FirmID counts only when the website or the name
 * agrees too. Otherwise the same website domain (never a shared site) does.
 */
export function rosterLookup(roster: RosterFirm[]) {
  const byId = new Map(roster.map((firm) => [firm.firmId, firm]));
  const byDomain = new Map<string, RosterFirm>();
  for (const firm of roster) {
    const key = domain(firm.website);
    if (key && !SHARED_SITES.test(key) && !byDomain.has(key)) byDomain.set(key, firm);
  }
  return (fund: RosterFirm): RosterFirm | null => {
    const same = byId.get(fund.firmId);
    if (same && nameKey(same.name) !== "" && nameKey(same.name) === nameKey(fund.name)) return same;
    return byDomain.get(domain(fund.website)) ?? null;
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

/** Where the boxes of the last push are kept: on the admin's draft, never on what the partner is sent. */
export const PUSHED_BOXES_KEY = "mandates_at_push";

/** The boxes changed since the match was published. A match published before the boxes existed had none. */
export function boxesOutdated(boxes: string[], draft: unknown, published: boolean): boolean {
  if (!published) return false;
  const raw = draft && typeof draft === "object" ? (draft as Record<string, unknown>)[PUSHED_BOXES_KEY] : null;
  const pushed = readBoxes({ mandate_boxes: raw });
  return MANDATE_LABELS.some((label) => boxes.includes(label) !== pushed.includes(label));
}

/** A new-engine run of a Matching Only client: the boxes as suggestions, beside any the app had. Never ticked. */
export function boxSuggestions(client: Record<string, unknown> | null | undefined, others: { label: string; why: string }[]) {
  if (client?.is_match_only !== true) return others;
  const boxes = readBoxes(client).map((label) => ({ label, why: "ticked on the Matching Only page" }));
  return [...boxes, ...others.filter((item) => !boxes.some((box) => box.label === item.label))];
}
