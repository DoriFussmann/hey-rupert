// The add and edit flows of the Guide's section 8, as staged batches. Each flow
// finds before it creates; nothing here writes to the master tables: the rows
// go to fdb_staged and are applied by Publish (fdb_apply_batch), which fills
// empty fields only and sends different values to Review. Pure apart from the
// Rpc.

import { domainOf } from "../fund-db/schema.ts";
import type { Rpc } from "./engine.ts";
import type { DealRecord, ImportCheck } from "./import.ts";
import { listValues, matchSector, matchVertical, type SectorLists } from "./lists.ts";
import { checkMandateFields } from "./mandates.ts";
import { TABS, columnName } from "./tabs.ts";

export type Found = { id: string; name: string; matchedBy: string; staged: boolean; [key: string]: unknown };
export type FlowResult = { ok: true; batchId: string; ids: Record<string, string> } | { ok: false; error: string; found?: Found[] };
export type StagedRow = { tab: string; action: "insert" | "update" | "link" | "merge"; mode?: "fill" | "set" | "append"; target_key?: string; values: Record<string, string | null>; note?: string };

const clean = (value: unknown) => {
  const text = typeof value === "string" ? value.trim() : value == null ? "" : String(value).trim();
  return text === "" ? null : text;
};

const FIRMS = TABS.find((tab) => tab.name === "Firms")!;
const CONTACTS = TABS.find((tab) => tab.name === "Contacts")!;
const COMPANIES = TABS.find((tab) => tab.name === "Companies")!;

/** Firm columns a person may type: not the ID, derived, audit or system columns. */
export const FIRM_EDITABLE = [...FIRMS.headers, ...(FIRMS.added ?? [])].filter(
  (header) => header !== "FirmID" && header !== "Source" && header !== "Changed In" && !FIRMS.derived.includes(header) && !FIRMS.audit.includes(header) && header !== "Website Domain",
);
export const CONTACT_EDITABLE = CONTACTS.headers.filter(
  (header) => !["ContactID", "FirmID", "Source", "Changed In", "Is Partner"].includes(header) && !CONTACTS.audit.includes(header),
);
export const COMPANY_EDITABLE = COMPANIES.headers.filter((header) => !["CompanyID", "Source", "Name Variants"].includes(header) && !COMPANIES.derived.includes(header));

/** A new firm needs these (standing decision): Website not for an individual angel, and Industry or Vertical. */
export const FIRM_REQUIRED = ["Firm Name", "Website", "Type of Firm", "Stage", "Financing", "Geography", "HQ Country"] as const;

/** Required firm fields still empty; "Industry or Vertical" when both are. */
export function firmMissing(fields: Record<string, string | null | undefined>): string[] {
  const missing: string[] = FIRM_REQUIRED.filter((header) => !clean(fields[header]) && !(header === "Website" && fields["Type of Firm"] === "Individual Angel"));
  if (!clean(fields["Industry (self-declared)"]) && !clean(fields["Vertical (self-declared)"])) missing.push("Industry or Vertical");
  return missing;
}
export const CONTACT_REQUIRED = ["First Name", "Last Name", "Title", "Work Email"] as const;

/** Partner-level titles: partner, general partner, managing director, founder (Guide 5.2, to be tightened). */
export function isPartnerTitle(title: string | null): boolean {
  if (!title) return false;
  return /\b(general partner|managing partner|founding partner|partner|managing director|co-?founder|founder|gp)\b/i.test(title) && !/\b(assistant|associate to|analyst)\b/i.test(title);
}

export function valuesOf(headers: readonly string[], input: Record<string, string | null | undefined>): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const header of headers) {
    const value = clean(input[header]);
    if (value !== null) out[columnName(header)] = value;
  }
  return out;
}

async function stage(rpc: Rpc, kind: string, title: string, source: string, by: string, rows: StagedRow[], clientRef?: string | null) {
  return String(await rpc("fdb_stage", { p_kind: kind, p_title: title, p_source: source, p_client_ref: clientRef ?? null, p_by: by, p_rows: rows }));
}

export async function findFirm(rpc: Rpc, input: { firmId?: string | null; website?: string | null; name?: string | null; country?: string | null }) {
  const domain = input.website ? domainOf(input.website) || null : null;
  return (await rpc("fdb_find_firm", { p_firm_id: clean(input.firmId), p_domain: domain, p_name: clean(input.name), p_country: clean(input.country) })) as Found[];
}

/**
 * 8.1 Add a firm. Found by FirmID, domain or name + country = not added (the
 * caller offers an update). A name-only match is shown but may be overridden
 * with `confirmNew`. `link` names name-only round-investor rows to link.
 */
export async function addFirm(
  rpc: Rpc,
  by: string,
  input: {
    fields: Record<string, string | null | undefined>;
    source: string;
    confirmNew?: boolean;
    link?: number[];
    clientRef?: string | null;
    /** Its people (brief 4.6: at least one, aiming for two). None: the firm shows in the Needs Contacts queue. */
    contacts?: Record<string, string | null | undefined>[];
    /**
     * Keep this FirmID instead of taking the next F number: only for a fund live
     * matching already knows under it ("RUP-…"), so both sides keep one ID.
     */
    firmId?: string | null;
  },
): Promise<FlowResult & { notes?: string[] }> {
  const mandate = checkMandateFields(input.fields);
  if (!mandate.ok) return mandate;
  const fields = { ...input.fields, ...mandate.values };
  const missing = firmMissing(fields);
  if (missing.length) return { ok: false, error: `Required: ${missing.join(", ")}.` };
  const people = (input.contacts ?? []).filter((person) => Object.values(person).some((value) => clean(value)));
  for (const [index, person] of Array.from(people.entries())) {
    const gaps = CONTACT_REQUIRED.filter((header) => !clean(person[header]));
    if (gaps.length) return { ok: false, error: `Contact ${index + 1}: required ${gaps.join(", ")}.` };
    if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(String(clean(person["Work Email"])))) return { ok: false, error: `Contact ${index + 1}: Work Email doesn't look like an email address.` };
  }
  if (!clean(input.source)) return { ok: false, error: "Required: Source (where the firm came from)." };
  const found = await findFirm(rpc, { website: clean(fields.Website), name: clean(fields["Firm Name"]), country: clean(fields["HQ Country"]) });
  const strong = found.filter((entry) => entry.matchedBy !== "Firm Name (check by hand)");
  if (strong.length || (found.length && !input.confirmNew)) {
    return { ok: false, error: strong.length ? "This firm is already in the database: update it instead." : "A firm with this name exists. Check it is a different fund, then confirm.", found };
  }
  const kept = clean(input.firmId);
  if (kept) {
    if (!/^RUP-[0-9A-F]{8}$/.test(kept)) return { ok: false, error: "Only a live-matching FirmID (RUP-…) can be kept." };
    const taken = (await findFirm(rpc, { firmId: kept })).filter((entry) => entry.matchedBy === "FirmID");
    if (taken.length) return { ok: false, error: `FirmID ${kept} is already in the database.`, found: taken };
  }
  const id = kept ?? String(await rpc("fdb_next_id", { p_series: "F" }));
  const values: Record<string, string | null> = { ...valuesOf(FIRM_EDITABLE, fields), firm_id: id, source: clean(input.source) };
  const domain = clean(fields.Website) ? domainOf(String(fields.Website)) : "";
  if (domain) values.website_domain = domain;
  const rows: StagedRow[] = [{ tab: "fdb_firms", action: "insert", values }];
  for (const rowId of input.link ?? []) rows.push({ tab: "fdb_round_investors", action: "link", target_key: String(rowId), values: { firm_id: id } });
  const batchId = await stage(rpc, "add_firm", `Add firm ${values.firm_name} (${id})`, String(input.source), by, rows, input.clientRef);
  const ids: Record<string, string> = { firm: id };
  const notes: string[] = [];
  for (const [index, person] of Array.from(people.entries())) {
    const added = await addContact(rpc, by, { firmId: id, fields: person, source: input.source, clientRef: input.clientRef });
    if (added.ok) ids[`contact${index + 1}`] = added.ids.contact;
    else notes.push(`Contact ${index + 1} not staged: ${added.error}`);
  }
  if (!people.length) notes.push("No contacts yet: the firm is in the Needs Contacts queue.");
  return { ok: true, batchId, ids, notes };
}

/** 8.4 Update fields of an existing firm. `asEdit`: a person's edit wins (logged); else fill empty only. */
export async function updateFirm(
  rpc: Rpc,
  by: string,
  input: { firmId: string; fields: Record<string, string | null | undefined>; source: string; asEdit: boolean; note?: string },
): Promise<FlowResult> {
  const mandate = checkMandateFields(input.fields);
  if (!mandate.ok) return mandate;
  const values = valuesOf(FIRM_EDITABLE, { ...input.fields, ...mandate.values });
  if (input.fields.Website && domainOf(String(input.fields.Website))) values.website_domain = domainOf(String(input.fields.Website));
  if (!Object.keys(values).length) return { ok: false, error: "No field to change." };
  const batchId = await stage(rpc, "edit", `${input.asEdit ? "Edit" : "Update"} firm ${input.firmId}: ${Object.keys(values).join(", ")}`, input.source, by, [
    { tab: "fdb_firms", action: "update", mode: input.asEdit ? "set" : "fill", target_key: input.firmId, values, note: input.note },
  ]);
  return { ok: true, batchId, ids: { firm: input.firmId } };
}

/** 8.2 Add a contact. The firm must exist (or be staged). Found by email or name + firm = update (fill). */
export async function addContact(
  rpc: Rpc,
  by: string,
  input: { firmId: string; fields: Record<string, string | null | undefined>; source: string; clientRef?: string | null },
): Promise<FlowResult> {
  const firmId = clean(input.firmId);
  if (!firmId) return { ok: false, error: "Pick the contact's firm first." };
  const firm = (await findFirm(rpc, { firmId })).find((entry) => entry.matchedBy === "FirmID");
  if (!firm) return { ok: false, error: `Firm ${firmId} is not in the database. Add the firm first.` };
  const fields = input.fields;
  const email = clean(fields["Work Email"])?.toLowerCase() ?? null;
  if (email && !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) return { ok: false, error: "Work Email doesn't look like an email address." };
  const found = (await rpc("fdb_find_contact", { p_email: email, p_first: clean(fields["First Name"]), p_last: clean(fields["Last Name"]), p_firm_id: firmId })) as Found[];
  const values = valuesOf(CONTACT_EDITABLE, fields);
  if (email) values.work_email = email;
  if (found.length) {
    const existing = found[0];
    if (existing.staged) return { ok: false, error: "This person is already staged; publish first.", found };
    const batchId = await stage(rpc, "add_contact", `Update contact ${existing.id} (found by ${existing.matchedBy})`, input.source, by, [
      { tab: "fdb_contacts", action: "update", mode: "fill", target_key: existing.id, values, note: "Found when adding; different values go to Review" },
    ], input.clientRef);
    return { ok: true, batchId, ids: { contact: existing.id, updated: "yes" } };
  }
  const missing = CONTACT_REQUIRED.filter((header) => !clean(fields[header]));
  if (missing.length) return { ok: false, error: `Required: ${missing.join(", ")}.` };
  if (!clean(input.source)) return { ok: false, error: "Required: Source." };
  const id = String(await rpc("fdb_next_id", { p_series: "P" }));
  values.contact_id = id;
  values.firm_id = firmId;
  values.source = clean(input.source);
  if (isPartnerTitle(values.title)) values.is_partner = "Yes";
  const batchId = await stage(rpc, "add_contact", `Add contact ${[values.first_name, values.last_name].join(" ")} at ${firm.name} (${id})`, input.source, by, [
    { tab: "fdb_contacts", action: "insert", values },
  ], input.clientRef);
  return { ok: true, batchId, ids: { contact: id } };
}

export type DealInvestor = { name: string; firmId?: string | null; lead?: boolean; followOn?: boolean; boardSeat?: boolean; partnerContactId?: string | null };

/** The sector and vertical lists for companies (Sector = taxonomy group, Vertical = category or proposal). */
export async function sectorLists(rpc: Rpc, purpose: "company" | "fund" = "company"): Promise<SectorLists> {
  return (await rpc("fdb_sector_lists", { p_for: purpose })) as SectorLists;
}

/**
 * A company's Sector and Vertical in the lists' own spelling (brief 4.1, 4.2).
 * Each vertical (up to 3, "; "-separated) is matched by label, known spelling,
 * then similarity; one that matches nothing is proposed under the given
 * sector. Sector defaults to the first vertical's.
 */
export async function classifyCompany(
  rpc: Rpc,
  by: string,
  input: { sector?: string | null; vertical?: string | null; example?: string | null },
  lists?: SectorLists,
  /** Defer: new verticals are returned in `pending` and proposed by the caller once its rows are staged. */
  options: { defer?: boolean } = {},
): Promise<{ ok: true; sector: string; vertical: string; notes: string[]; pending: { label: string; sector: string }[] } | { ok: false; error: string }> {
  const all = lists ?? (await sectorLists(rpc));
  const wanted = listValues(input.vertical).slice(0, 3);
  if (!wanted.length) return { ok: false, error: "Required: the company's vertical." };
  const typedSector = clean(input.sector);
  const sector = typedSector ? matchSector(typedSector, all) : null;
  if (typedSector && !sector) return { ok: false, error: `“${typedSector}” is not a sector. Sectors: ${all.sectors.map((entry) => entry.label).join(", ")}.` };
  const notes: string[] = [];
  const verticals: string[] = [];
  const pending: { label: string; sector: string }[] = [];
  let first: string | null = null;
  for (const text of wanted) {
    const match = matchVertical(text, all);
    if (match) {
      if (match.by !== "label") notes.push(`Vertical “${text}” read as ${match.vertical.label} (${match.by === "alias" ? "known spelling" : "similar"}).`);
      if (!verticals.includes(match.vertical.label)) verticals.push(match.vertical.label);
      first = first ?? match.vertical.sector;
      continue;
    }
    if (!sector) return { ok: false, error: `Vertical “${text}” is not in the list: pick one, or give its sector to propose it as a new vertical.` };
    const label = text.trim().slice(0, 120);
    if (options.defer) {
      pending.push({ label, sector });
      notes.push(`Vertical “${label}” is new: proposed under ${sector}, waiting for approval on the Review tab.`);
      if (!verticals.includes(label)) verticals.push(label);
      first = first ?? sector;
      continue;
    }
    const proposal = (await rpc("fdb_propose_vertical", { p_label: label, p_sector: sector, p_example: clean(input.example), p_by: by })) as {
      label: string;
      status: string;
      moved_to: string | null;
      moved_to_sector: string | null;
    };
    // Decided since the lists were read: follow the decision.
    if (proposal.status === "rejected" && proposal.moved_to) {
      notes.push(`Vertical “${label}” was rejected: read as ${proposal.moved_to}.`);
      if (!verticals.includes(proposal.moved_to)) verticals.push(proposal.moved_to);
      first = first ?? proposal.moved_to_sector;
      continue;
    }
    notes.push(proposal.status === "approved" ? `Vertical “${proposal.label}” was approved.` : `Vertical “${proposal.label}” is new: proposed under ${sector}, waiting for approval on the Review tab.`);
    if (!verticals.includes(proposal.label)) verticals.push(proposal.label);
    first = first ?? sector;
  }
  const finalSector = sector ?? first;
  if (!finalSector) return { ok: false, error: "Required: the company's sector." };
  if (sector && first && sector !== first) notes.push(`Sector kept as ${sector}; the vertical ${verticals[0]} sits under ${first}.`);
  return { ok: true, sector: finalSector, vertical: verticals.join("; "), notes, pending };
}
export type DealInput = {
  company: { name: string; website?: string | null; companyId?: string | null; fields?: Record<string, string | null | undefined> };
  round: { type: string; date?: string | null; precision?: "Day" | "Month" | "Year" | null; amount?: string | null; currency?: string | null };
  investors: DealInvestor[];
  source: string;
  clientRef?: string | null;
};

/** Normalises a typed date to YYYY-MM-DD with its precision. "2026-03" = Month, "2026" = Year. */
export function readDate(text: string | null | undefined, precision?: string | null): { date: string | null; precision: string | null } {
  const value = clean(text);
  if (!value) return { date: null, precision: null };
  const real = (iso: string) => {
    const date = new Date(`${iso}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === iso;
  };
  if (/^\d{4}-\d{2}(-\d{2})?$/.test(value) && !real(value.length === 7 ? `${value}-01` : value)) return { date: null, precision: null };
  if (/^\d{4}$/.test(value)) return { date: `${value}-01-01`, precision: "Year" };
  if (/^\d{4}-\d{2}$/.test(value)) return { date: `${value}-01`, precision: "Month" };
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    if (precision === "Month") return { date: `${value.slice(0, 7)}-01`, precision: "Month" };
    if (precision === "Year") return { date: `${value.slice(0, 4)}-01-01`, precision: "Year" };
    return { date: value, precision: "Day" };
  }
  return { date: null, precision: null };
}

/** Amounts as plain numbers: "2.5M" → "2500000", "750k" → "750000". */
export function readAmount(text: string | null | undefined): string | null {
  const value = clean(text)?.replace(/[,\s£$€]/g, "").toLowerCase();
  if (!value) return null;
  const match = value.match(/^(\d+(?:\.\d+)?)(k|m|bn|b)?$/);
  if (!match) return null;
  const scale = match[2] === "k" ? 1e3 : match[2] === "m" ? 1e6 : match[2] === "b" || match[2] === "bn" ? 1e9 : 1;
  return String(Math.round(Number(match[1]) * scale));
}

/**
 * An imported firm's cheque sizes, read as given ("Cheque Min", "Cheque Max",
 * "Cheque Currency"), stored in GBP like v13 ("Cheque Min (GBP)", …) at the
 * database's rates. Amounts whose currency isn't known are not stored.
 */
export function firmChequesToGbp(record: Record<string, string>, fx: Record<string, number>): { record: Record<string, string>; note: string | null } {
  const { "Cheque Min": min, "Cheque Max": max, "Cheque Currency": rawCurrency, ...rest } = record;
  const out: Record<string, string> = { ...rest };
  const amounts = [readAmount(min), readAmount(max)];
  if (!amounts[0] && !amounts[1]) return { record: out, note: null };
  const currency = clean(rawCurrency)?.toUpperCase() ?? null;
  const rate = currency === "GBP" ? 1 : currency ? fx[currency] : undefined;
  if (!rate) {
    return { record: out, note: currency ? `No GBP rate known for ${currency}: cheque sizes not stored.` : "Cheque sizes give no currency: not stored. Type them in GBP on the firm page." };
  }
  if (amounts[0]) out["Cheque Min (GBP)"] = String(Math.round(Number(amounts[0]) * rate));
  if (amounts[1]) out["Cheque Max (GBP)"] = String(Math.round(Number(amounts[1]) * rate));
  const shown = [min, max].filter((value) => clean(value)).join(" to ");
  return { record: out, note: currency === "GBP" ? null : `Cheques ${shown} ${currency} stored as £${out["Cheque Min (GBP)"] ?? "–"} to £${out["Cheque Max (GBP)"] ?? "–"} (at ${rate} £ per ${currency}).` };
}

/** 8.3 Add a deal: company → round → investors, each found before it is created. */
export async function addDeal(rpc: Rpc, by: string, input: DealInput): Promise<FlowResult & { notes?: string[] }> {
  const notes: string[] = [];
  const companyName = clean(input.company.name);
  const roundType = clean(input.round.type);
  if (!companyName || !roundType) return { ok: false, error: "Required: company name and round type." };
  if (!clean(input.source)) return { ok: false, error: "Required: Source (where the deal was found)." };
  const date = readDate(input.round.date, input.round.precision);
  if (!clean(input.round.date)) return { ok: false, error: "Required: the round's date (at least the year: YYYY, YYYY-MM or YYYY-MM-DD)." };
  if (!date.date) return { ok: false, error: "Date must be YYYY-MM-DD, YYYY-MM or YYYY." };
  const amount = readAmount(input.round.amount);
  if (clean(input.round.amount) && !amount) return { ok: false, error: "Amount must be a number, e.g. 2500000 or 2.5M." };
  const currency = clean(input.round.currency)?.toUpperCase() ?? null;
  if (amount && !currency) return { ok: false, error: "Give the amount's currency." };
  const investors = input.investors.filter((investor) => clean(investor.name) || clean(investor.firmId));
  if (!investors.length) return { ok: false, error: "Add at least one investor." };

  const rows: StagedRow[] = [];
  const ids: Record<string, string> = {};

  // 1. Company. Sector and vertical in the lists' spelling: required for a new company, filled on a found one.
  const domain = input.company.website ? domainOf(input.company.website) || null : null;
  const companyFields: Record<string, string | null | undefined> = { ...(input.company.fields ?? {}) };
  let classified: Awaited<ReturnType<typeof classifyCompany>> | null = null;
  if (clean(companyFields.Vertical) || clean(companyFields.Sector)) {
    classified = await classifyCompany(rpc, by, { sector: companyFields.Sector, vertical: companyFields.Vertical, example: companyName }, undefined, { defer: true });
    if (!classified.ok) return classified;
    companyFields.Sector = classified.sector;
    companyFields.Vertical = classified.vertical;
    notes.push(...classified.notes);
  }
  let companyId = clean(input.company.companyId);
  let canonical = companyName;
  if (!companyId) {
    const found = (await rpc("fdb_find_company", { p_domain: domain, p_name: companyName })) as (Found & { variants: string | null })[];
    if (found.length) {
      companyId = found[0].id;
      canonical = found[0].name;
      notes.push(`Company found by ${found[0].matchedBy}: ${found[0].name} (${companyId}).`);
      const variants = (found[0].variants ?? found[0].name).split(";").map((part) => part.trim()).filter(Boolean);
      if (!variants.some((variant) => variant.toLowerCase() === companyName.toLowerCase()) && !found[0].staged) {
        rows.push({ tab: "fdb_companies", action: "update", mode: "append", target_key: companyId, values: { name_variants: companyName }, note: "New spelling" });
        notes.push(`“${companyName}” added to its Name Variants.`);
      }
      const fill = valuesOf(COMPANY_EDITABLE, companyFields);
      if (domain) fill.website_domain = domain;
      delete fill.company_name;
      // A company that already has a vertical keeps it (and its sector): change it with an edit, not with a deal.
      if (fill.vertical && clean(await rpc("fdb_val", { p_table: "fdb_companies", p_key_col: "company_id", p_key: companyId, p_col: "vertical" }))) {
        delete fill.vertical;
        delete fill.sector;
      }
      if (Object.keys(fill).length && !found[0].staged) rows.push({ tab: "fdb_companies", action: "update", mode: "fill", target_key: companyId, values: fill });
    } else {
      if (!classified) return { ok: false, error: `Required for a new company (${companyName}): its sector and vertical.` };
      companyId = String(await rpc("fdb_next_id", { p_series: "C" }));
      rows.push({
        tab: "fdb_companies",
        action: "insert",
        values: { ...valuesOf(COMPANY_EDITABLE, companyFields), company_id: companyId, company_name: companyName, name_variants: companyName, website_domain: domain, source: clean(input.source) },
      });
      notes.push(`New company ${companyName} (${companyId}).`);
    }
  }
  ids.company = companyId;

  // 2. Round.
  const roundFound = (await rpc("fdb_find_round", { p_company_id: companyId, p_round_type: roundType, p_date: date.date, p_precision: date.precision })) as (Found & { date: string | null; amount: string | null })[];
  const fx = amount && currency ? ((await rpc("fdb_fx", {})) as Record<string, number>) : {};
  const amountGbp = amount && currency && fx[currency] ? String(Math.round(Number(amount) * fx[currency])) : null;
  if (amount && currency && !fx[currency]) notes.push(`No GBP rate known for ${currency}: Amount (GBP) left empty.`);
  let roundId: string;
  if (roundFound.length) {
    roundId = roundFound[0].id;
    notes.push(`Round found (${roundFound[0].matchedBy}): ${roundId}. Empty date and amount are filled; nothing else changes.`);
    const fill: Record<string, string | null> = {};
    if (date.date) Object.assign(fill, { date: date.date, date_precision: date.precision });
    if (amount) Object.assign(fill, { amount, currency, amount_gbp: amountGbp });
    if (Object.keys(fill).length && !roundFound[0].staged) {
      // Date and its precision travel together: only when the round has no date.
      if (roundFound[0].date) {
        delete fill.date;
        delete fill.date_precision;
      }
      if (roundFound[0].amount) {
        delete fill.amount;
        delete fill.currency;
        delete fill.amount_gbp;
      }
      if (Object.keys(fill).length) rows.push({ tab: "fdb_rounds", action: "update", mode: "fill", target_key: roundId, values: fill });
    }
  } else {
    roundId = String(await rpc("fdb_next_id", { p_series: "R" }));
    rows.push({
      tab: "fdb_rounds",
      action: "insert",
      values: { round_id: roundId, company_id: companyId, company_name: canonical, date: date.date, date_precision: date.precision, round_type: roundType, amount, currency: amount ? currency : null, amount_gbp: amountGbp, source: clean(input.source) },
    });
    notes.push(`New round ${roundType} (${roundId}).`);
  }
  ids.round = roundId;

  // 3. Investors.
  const seen = new Set<string>();
  for (const investor of investors) {
    let firmId = clean(investor.firmId);
    let firmName = clean(investor.name) ?? "";
    if (!firmId) {
      // Published firms only: a staged firm could still be discarded.
      const found = (await findFirm(rpc, { name: firmName })).filter((entry) => !entry.staged);
      const exact = found.filter((entry) => entry.name.toLowerCase() === firmName.toLowerCase());
      if (exact.length === 1) {
        firmId = exact[0].id;
        notes.push(`${firmName}: linked to ${firmId} (exact name, one firm).`);
      } else if (exact.length > 1) {
        notes.push(`${firmName}: ${exact.length} firms share this name, so it is kept name only. Pick the FirmID to link it.`);
      } else {
        notes.push(`${firmName}: not in the database, kept name only.`);
      }
    } else {
      const firm = (await findFirm(rpc, { firmId })).find((entry) => entry.matchedBy === "FirmID");
      if (!firm) return { ok: false, error: `Firm ${firmId} is not in the database.` };
      firmName = firm.name;
    }
    // One row per investor: by FirmID, and by name too, so an investor given once by its FirmID and once
    // by name alone (a staged firm isn't linked by name) doesn't enter the round twice. The linked row wins.
    const nameKey = `name:${firmName.toLowerCase()}`;
    if (seen.has(firmId ?? nameKey)) continue;
    if (!firmId && seen.has(nameKey)) continue;
    if (firmId && seen.has(nameKey)) {
      const twin = rows.findIndex((row) => row.tab === "fdb_round_investors" && !row.values.firm_id && String(row.values.firm_name ?? "").toLowerCase() === firmName.toLowerCase());
      if (twin >= 0) {
        rows.splice(twin, 1);
        notes.push(`${firmName}: also given by name alone; kept once, linked to ${firmId}.`);
      }
    }
    if (firmId) seen.add(firmId);
    seen.add(nameKey);
    rows.push({
      tab: "fdb_round_investors",
      action: "insert",
      values: {
        round_id: roundId,
        company_name: canonical,
        firm_id: firmId,
        firm_name: firmName,
        lead: investor.lead ? "Yes" : null,
        follow_on: investor.followOn ? "Yes" : null,
        board_seat: investor.boardSeat ? "Yes" : null,
        partner_contact_id: clean(investor.partnerContactId),
        source: clean(input.source),
        linked_by: firmId ? (clean(investor.firmId) ? "FirmID (picked)" : "Exact name, one fund") : "Not in the database (name only)",
      },
    });
  }
  const batchId = await stage(rpc, "add_deal", `Add deal ${canonical} ${roundType}${date.date ? ` ${date.date.slice(0, date.precision === "Year" ? 4 : 7)}` : ""}`, input.source, by, rows, input.clientRef);
  // New verticals are proposed only now, and only when a staged company row carries them.
  if (classified?.ok && classified.pending.length) {
    const written = rows.some((row) => row.tab === "fdb_companies" && typeof row.values.vertical === "string");
    if (written) {
      for (const proposal of classified.pending) {
        await rpc("fdb_propose_vertical", { p_label: proposal.label, p_sector: proposal.sector, p_example: canonical, p_by: by });
      }
    } else {
      notes.push(`The new vertical was not proposed: ${canonical} is already in the database and its vertical isn't changed here.`);
    }
  }
  return { ok: true, batchId, ids, notes };
}

/** 8.5 Merge two firms that are the same fund: `from` is merged into `into` at the next publish. */
export async function mergeFirms(rpc: Rpc, by: string, input: { from: string; into: string; reason: string }): Promise<FlowResult> {
  const from = clean(input.from);
  const into = clean(input.into);
  if (!from || !into || from === into) return { ok: false, error: "Pick two different firms." };
  if (!clean(input.reason)) return { ok: false, error: "Say how you checked they are the same fund." };
  const a = (await findFirm(rpc, { firmId: from })).find((entry) => entry.matchedBy === "FirmID" && !entry.staged);
  const b = (await findFirm(rpc, { firmId: into })).find((entry) => entry.matchedBy === "FirmID" && !entry.staged);
  if (!a || !b) return { ok: false, error: "Both firms must be in the database (published)." };
  const batchId = await stage(rpc, "merge", `Merge ${a.name} (${from}) into ${b.name} (${into})`, `Merge by ${by}`, by, [
    { tab: "fdb_firms", action: "merge", target_key: from, values: { survivor: into }, note: clean(input.reason) ?? undefined },
  ]);
  return { ok: true, batchId, ids: { firm: into } };
}

/** Link name-only round-investor rows to a firm. */
export async function linkInvestors(rpc: Rpc, by: string, input: { firmId: string; rows: number[] }): Promise<FlowResult> {
  const firm = (await findFirm(rpc, { firmId: input.firmId })).find((entry) => entry.matchedBy === "FirmID");
  if (!firm) return { ok: false, error: "Unknown firm." };
  const rows = Array.from(new Set(input.rows.filter((id) => Number.isInteger(id) && id > 0)));
  if (!rows.length) return { ok: false, error: "Pick at least one name-only row." };
  const batchId = await stage(rpc, "link", `Link ${rows.length} name-only investor row${rows.length === 1 ? "" : "s"} to ${firm.name} (${firm.id})`, `Linked by ${by}`, by,
    rows.map((id) => ({ tab: "fdb_round_investors", action: "link" as const, target_key: String(id), values: { firm_id: firm.id } })));
  return { ok: true, batchId, ids: { firm: firm.id } };
}

// ---------------------------------------------------------------------------
// Checks without staging, for imports: what each record would do.


const filled = (value: unknown) => clean(value) !== null;

/** A firm record: new, an update of a firm found, a name to confirm, or missing required fields. */
export async function checkFirm(rpc: Rpc, fields: Record<string, string | null | undefined>): Promise<ImportCheck> {
  if (clean(fields.FirmID)) {
    const picked = (await findFirm(rpc, { firmId: fields.FirmID })).find((entry) => entry.matchedBy === "FirmID");
    if (!picked) return { status: "blocked", missing: [], found: null, notes: [`FirmID ${fields.FirmID} isn't in the database.`] };
    if (picked.staged) return { status: "blocked", missing: [], found: `${picked.name} (${picked.id}): staged, publish first`, notes: [], firmId: picked.id };
    return { status: "update", missing: [], found: `${picked.name} (${picked.id}), picked by hand`, notes: ["Only its empty fields are filled; different values go to Review."], firmId: picked.id };
  }
  const missing = firmMissing(fields);
  const found = await findFirm(rpc, { website: clean(fields.Website), name: clean(fields["Firm Name"]), country: clean(fields["HQ Country"]) });
  const strong = found.find((entry) => entry.matchedBy !== "Firm Name (check by hand)");
  if (!filled(fields["Firm Name"])) return { status: "blocked", missing: ["Firm Name"], found: null, notes: [] };
  if (strong) {
    return {
      status: strong.staged ? "blocked" : "update",
      missing: [],
      found: `${strong.name} (${strong.id}), by ${strong.matchedBy}${strong.staged ? ": staged, publish first" : ""}`,
      notes: strong.staged ? [] : ["Only its empty fields are filled; different values go to Review."],
      firmId: strong.id,
    };
  }
  if (missing.length) return { status: "missing", missing, found: null, notes: [] };
  if (found.length) {
    return { status: "name match", missing: [], found: found.map((entry) => `${entry.name} (${entry.id}${entry.country ? `, ${entry.country}` : ""})`).join("; "), notes: ["Tick it only if it is a different fund."] };
  }
  return { status: "new", missing: [], found: null, notes: [] };
}

/** The contact's firm: by FirmID, then website, then name (+ country); only a single sure match counts. */
export async function resolveFirm(rpc: Rpc, input: { firmId?: string | null; website?: string | null; name?: string | null; country?: string | null }) {
  if (clean(input.firmId)) {
    const byId = (await findFirm(rpc, { firmId: input.firmId })).find((entry) => entry.matchedBy === "FirmID");
    if (byId) return { firm: byId, note: null };
  }
  const found = await findFirm(rpc, { website: clean(input.website), name: clean(input.name), country: clean(input.country) });
  const domain = found.filter((entry) => entry.matchedBy === "Website Domain");
  if (domain.length === 1) return { firm: domain[0], note: null };
  const named = found.filter((entry) => entry.matchedBy.startsWith("Firm Name"));
  if (named.length === 1) return { firm: named[0], note: null };
  if (domain.length > 1 || named.length > 1) {
    return { firm: null, note: `${domain.length || named.length} firms match (offices of one fund?): ${[...domain, ...named].slice(0, 4).map((entry) => `${entry.name} ${entry.id}`).join(", ")}. Give the FirmID.` };
  }
  return { firm: null, note: "Firm not in the database: add it first (Add a Firm, or import firms), or give its FirmID." };
}

/** A contact record: its firm must be known; found by email = update. */
export async function checkContact(rpc: Rpc, fields: Record<string, string | null | undefined>): Promise<ImportCheck> {
  const { firm, note } = await resolveFirm(rpc, { firmId: fields.FirmID, website: fields["Firm Website"], name: fields["Firm Name"], country: fields.Country });
  const email = clean(fields["Work Email"])?.toLowerCase() ?? null;
  const notes: string[] = [];
  if (email && !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) notes.push("Work Email doesn't look like an email address.");
  if (!firm) return { status: "blocked", missing: [], found: null, notes: [note ?? "Firm not found."] };
  const found = (await rpc("fdb_find_contact", { p_email: email, p_first: clean(fields["First Name"]), p_last: clean(fields["Last Name"]), p_firm_id: firm.id })) as Found[];
  if (found.length) {
    if (found[0].staged) return { status: "blocked", missing: [], found: `${found[0].name} (${found[0].id}): staged, publish first`, notes, firmId: firm.id };
    return { status: "update", missing: [], found: `${found[0].name || found[0].id} (${found[0].id}) at ${firm.name}, by ${found[0].matchedBy}`, notes: [...notes, "Only empty fields are filled; a different title goes to Review."], firmId: firm.id };
  }
  const missing = CONTACT_REQUIRED.filter((header) => !filled(fields[header]));
  if (notes.length) return { status: "missing", missing: missing.length ? missing : ["Work Email"], found: `Firm: ${firm.name} (${firm.id})`, notes, firmId: firm.id };
  return { status: missing.length ? "missing" : "new", missing, found: `Firm: ${firm.name} (${firm.id})${firm.staged ? ", staged" : ""}`, notes, firmId: firm.id };
}

/** A deal record: company and round found or new, each investor linked or kept name only. */
export async function checkDeal(rpc: Rpc, record: DealRecord): Promise<ImportCheck> {
  const missing: string[] = [];
  if (!filled(record["Company Name"])) missing.push("Company Name");
  if (!filled(record["Round Type"])) missing.push("Round Type");
  if (!filled(record.Date) || !readDate(record.Date).date) missing.push("Date");
  const investors = (record.Investors ?? []).filter((investor) => filled(investor?.name));
  const notes: string[] = [];
  const date = readDate(record.Date);
  if (filled(record.Date) && !date.date) notes.push(`Date “${record.Date}” isn't a real date: type it as YYYY-MM-DD, YYYY-MM or YYYY.`);
  if (filled(record.Amount) && !readAmount(record.Amount)) notes.push(`Amount “${record.Amount}” isn't a number: it is left empty.`);
  if (readAmount(record.Amount) && !filled(record.Currency)) missing.push("Currency");
  if (!investors.length) return { status: "blocked", missing, found: null, notes: [...notes, "No investors named."] };
  if (missing.length) return { status: "missing", missing, found: null, notes };
  const companies = (await rpc("fdb_find_company", {
    p_domain: record["Company Website"] ? domainOf(record["Company Website"]) || null : null,
    p_name: clean(record["Company Name"]),
  })) as Found[];
  let found: string | null = null;
  let status: ImportCheck["status"] = "new";
  if (!companies.length && !filled(record["Company Vertical"])) return { status: "missing", missing: ["Company Vertical"], found: "New company: give its vertical (and sector if the vertical is new)", notes };
  if (filled(record["Company Vertical"])) {
    const lists = await sectorLists(rpc);
    const unknown = listValues(record["Company Vertical"]).filter((text) => !matchVertical(text, lists));
    if (unknown.length && !matchSector(record["Company Sector"], lists)) {
      return { status: "missing", missing: ["Company Sector"], found: null, notes: [...notes, `Vertical ${unknown.map((text) => `“${text}”`).join(", ")} is not in the list: give its sector (${lists.sectors.map((entry) => entry.label).join(", ")}) to propose it, or change the vertical.`] };
    }
  }
  if (companies.length) {
    const rounds = (await rpc("fdb_find_round", { p_company_id: companies[0].id, p_round_type: clean(record["Round Type"]), p_date: date.date, p_precision: date.precision })) as Found[];
    found = `${companies[0].name} (${companies[0].id})${rounds.length ? `, round ${rounds[0].id}` : ", new round"}`;
    if (rounds.length) status = "update";
  }
  for (const investor of investors) {
    if (clean(investor.firmId)) {
      const picked = (await findFirm(rpc, { firmId: investor.firmId })).find((entry) => entry.matchedBy === "FirmID");
      notes.push(picked ? `${investor.name}: ${picked.id} (${picked.name}, picked)${investor.lead ? " (lead)" : ""}` : `${investor.name}: FirmID ${investor.firmId} not found, kept name only`);
      continue;
    }
    const exact = (await findFirm(rpc, { name: clean(investor.name) })).filter((entry) => !entry.staged && entry.name.toLowerCase() === String(investor.name).trim().toLowerCase());
    notes.push(exact.length === 1 ? `${investor.name}: ${exact[0].id}${investor.lead ? " (lead)" : ""}` : `${investor.name}: name only${exact.length > 1 ? ` (${exact.length} firms share the name)` : ""}${investor.lead ? " (lead)" : ""}`);
  }
  return { status, missing: [], found, notes };
}

/** Stages one checked import record through the same flow as the single forms. */
export async function stageImported(
  rpc: Rpc,
  by: string,
  kind: "firm" | "contact" | "deal",
  record: Record<string, unknown>,
  source: string,
  options: { differentFund?: boolean; firmId?: string | null } = {},
): Promise<FlowResult> {
  if (kind === "firm") {
    const { FirmID: picked, ...fields } = record as Record<string, string>;
    if (clean(picked)) return updateFirm(rpc, by, { firmId: String(picked), fields, source, asEdit: false, note: "Import" });
    const found = await findFirm(rpc, { website: clean(fields.Website), name: clean(fields["Firm Name"]), country: clean(fields["HQ Country"]) });
    const strong = found.find((entry) => entry.matchedBy !== "Firm Name (check by hand)" && !entry.staged);
    if (strong) return updateFirm(rpc, by, { firmId: strong.id, fields, source, asEdit: false, note: "Import" });
    return addFirm(rpc, by, { fields, source, confirmNew: !!options.differentFund });
  }
  if (kind === "contact") {
    const fields = record as Record<string, string>;
    return addContact(rpc, by, { firmId: options.firmId ?? fields.FirmID ?? "", fields, source });
  }
  const deal = record as DealRecord;
  const date = readDate(deal.Date);
  return addDeal(rpc, by, {
    company: {
      name: String(deal["Company Name"] ?? ""),
      website: deal["Company Website"] ?? null,
      fields: { Sector: deal["Company Sector"], Vertical: deal["Company Vertical"], Description: deal["Company Description"] },
    },
    round: { type: String(deal["Round Type"] ?? ""), date: date.date, precision: (date.precision as "Day" | "Month" | "Year" | null) ?? null, amount: readAmount(deal.Amount), currency: deal.Currency ?? null },
    investors: (deal.Investors ?? []).map((investor) => ({ firmId: clean(investor.firmId), name: investor.name, lead: !!investor.lead, followOn: !!investor.followOn, boardSeat: !!investor.boardSeat })),
    source,
  });
}
