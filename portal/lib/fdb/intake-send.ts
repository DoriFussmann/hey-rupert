// Send to Database: turns a material's passing rows (the audit's plan) into
// the rows Staged & Publish applies. Pure: IDs and the database's current
// values are handed in. The audit has already applied the Add forms' rules;
// here a new firm or person becomes an insert, and one already in the
// database a fill of its empty fields.

import { domainOf } from "../fund-db/schema.ts";
import { CONTACT_EDITABLE, FIRM_EDITABLE, firmChequesToGbp, isPartnerTitle, valuesOf, type StagedRow } from "./flows.ts";
import type { PlanItem } from "./intake.ts";

export type SendCounts = { newFirms: number; filledFirms: number; newContacts: number; filledContacts: number; deals: number; kept: number };
export const NO_COUNTS: SendCounts = { newFirms: 0, filledFirms: 0, newContacts: 0, filledContacts: 0, deals: 0, kept: 0 };

export function addCounts(a: SendCounts, b: SendCounts): SendCounts {
  return { newFirms: a.newFirms + b.newFirms, filledFirms: a.filledFirms + b.filledFirms, newContacts: a.newContacts + b.newContacts, filledContacts: a.filledContacts + b.filledContacts, deals: a.deals + b.deals, kept: a.kept + b.kept };
}

type Current = Record<string, string | null> | null | undefined;
const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * The values worth sending for a record already in the database: those whose
 * field is empty there. A field holding another value is the database's to
 * keep ("keep", counted), or goes to Review as a conflict ("review").
 * `current` unknown: everything is sent, and Publish sorts it (fill or Review).
 */
export function fillOnly(values: Record<string, string | null>, current: Current, conflicts: "keep" | "review"): { values: Record<string, string | null>; kept: number } {
  if (!current) return { values, kept: 0 };
  const out: Record<string, string | null> = {};
  let kept = 0;
  for (const [column, value] of Object.entries(values)) {
    if (value == null || value === "") continue;
    const has = current[column];
    if (has == null || String(has).trim() === "") out[column] = value;
    else if (same(String(has), value)) continue;
    else if (conflicts === "review") out[column] = value;
    else kept += 1;
  }
  return { values: out, kept };
}

/**
 * One firm of the plan with its people, as staged rows. `ids.firm`: the new
 * FirmID (a new firm only); `ids.contacts[i]`: the new ContactID of person i
 * (a new person only).
 */
export function firmRows(
  item: Extract<PlanItem, { kind: "firm" }>,
  ids: { firm: string | null; contacts: (string | null)[] },
  source: string,
  current: { firm: Current; contacts: Record<string, Current> },
  conflicts: "keep" | "review",
  fx: Record<string, number>,
): { rows: StagedRow[]; counts: SendCounts; notes: string[] } {
  const rows: StagedRow[] = [];
  const counts = { ...NO_COUNTS };
  const notes: string[] = [];
  const firmId = item.firmId ?? ids.firm;
  if (!firmId) throw new Error(`No FirmID for ${item.label}.`);
  const cheques = firmChequesToGbp(item.fields, fx);
  if (cheques.note) notes.push(`${item.label}: ${cheques.note}`);
  const firmValues = valuesOf(FIRM_EDITABLE, cheques.record);
  const domain = cheques.record.Website ? domainOf(cheques.record.Website) : "";
  if (domain) firmValues.website_domain = domain;
  if (!item.firmId) {
    rows.push({ tab: "fdb_firms", action: "insert", values: { ...firmValues, firm_id: firmId, source } });
    counts.newFirms += 1;
  } else {
    const fill = fillOnly(firmValues, current.firm, conflicts);
    counts.kept += fill.kept;
    if (Object.keys(fill.values).length) {
      rows.push({ tab: "fdb_firms", action: "update", mode: "fill", target_key: firmId, values: fill.values, note: "From a material: empty fields only" });
      counts.filledFirms += 1;
    }
  }
  item.people.forEach((person, index) => {
    const values = valuesOf(CONTACT_EDITABLE, person.fields);
    if (values.work_email) values.work_email = values.work_email.toLowerCase();
    if (person.id) {
      const fill = fillOnly(values, current.contacts[person.id], conflicts);
      counts.kept += fill.kept;
      if (Object.keys(fill.values).length) {
        rows.push({ tab: "fdb_contacts", action: "update", mode: "fill", target_key: person.id, values: fill.values, note: "From a material: empty fields only" });
        counts.filledContacts += 1;
      }
      return;
    }
    const contactId = ids.contacts[index];
    if (!contactId) throw new Error(`No ContactID for row ${person.row}.`);
    rows.push({ tab: "fdb_contacts", action: "insert", values: { ...values, contact_id: contactId, firm_id: firmId, source, ...(isPartnerTitle(values.title ?? null) ? { is_partner: "Yes" } : {}) } });
    counts.newContacts += 1;
  });
  return { rows, counts, notes };
}

/** What a finished or running send looks like, kept on the material. */
export type SendState = {
  state: "staging" | "staged" | "published";
  /** The version of the file that is being sent. */
  n: number;
  total: number;
  next: number;
  batchIds: string[];
  counts: SendCounts;
  /** Rows that stay behind (failed the audit, or could not be staged). */
  left: number;
  failedRows: number[];
  notes: string[];
  planPath: string;
  startedAt: string;
  /** The database version it became. */
  version?: string | null;
  leftoverId?: string | null;
  error?: string | null;
  /** A step is running since this time (one at a time; taken over after it must have ended). */
  busyAt?: string | null;
  /** Plan items each batch holds, as [from, to): what a batch discarded by hand takes back out. */
  ranges?: Record<string, [number, number]>;
  /** What the piece about to be staged leaves behind, saved before it is staged: a step that dies after staging loses none of it. */
  prep?: { key: string; failedRows: number[]; notes: string[]; counts: SendCounts } | null;
  /** The leftover material is made and audited. */
  leftoverReady?: boolean;
  /** The deal being staged when a step last began one: if it is still here on the next step, that step never finished. */
  pending?: number | null;
};

/** The firms and people of a piece that turned up in the database after the plan was made: they must not be added again. */
export function staleInPiece(
  piece: Extract<PlanItem, { kind: "firm" }>[],
  now: { firms: { name: string | null; domain: string | null }[]; contacts: { email: string }[] },
): { firms: Set<number>; people: Set<number> } {
  const domains = new Set(now.firms.map((firm) => (firm.domain ?? "").toLowerCase()).filter(Boolean));
  const names = new Set(now.firms.map((firm) => (firm.name ?? "").trim().toLowerCase()).filter(Boolean));
  const emails = new Set(now.contacts.map((contact) => contact.email.toLowerCase()));
  const firms = new Set<number>();
  const people = new Set<number>();
  piece.forEach((item, index) => {
    if (!item.firmId) {
      const domain = item.fields.Website ? domainOf(item.fields.Website) : "";
      const name = (item.fields["Firm Name"] ?? "").trim().toLowerCase();
      // A name alone is no hit for a firm the file calls a different fund of that name.
      if ((domain && domains.has(domain)) || (!item.confirmNew && name && names.has(name))) firms.add(index);
    }
    for (const person of item.people) if (!person.id && emails.has((person.fields["Work Email"] ?? "").toLowerCase())) people.add(person.row);
  });
  return { firms, people };
}

/** What a send did, in a sentence. */
export function sendLine(counts: SendCounts, left: number): string {
  const parts: string[] = [];
  const say = (n: number, one: string, many: string) => {
    if (n) parts.push(`${n.toLocaleString("en-US")} ${n === 1 ? one : many}`);
  };
  say(counts.newFirms, "new firm", "new firms");
  say(counts.filledFirms, "firm already there enriched", "firms already there enriched");
  say(counts.newContacts, "new contact", "new contacts");
  say(counts.filledContacts, "contact enriched", "contacts enriched");
  say(counts.deals, "deal", "deals");
  const tail = [counts.kept ? `${counts.kept.toLocaleString("en-US")} value${counts.kept === 1 ? "" : "s"} differed from the database and were left as the database has them` : "", left ? `${left.toLocaleString("en-US")} row${left === 1 ? "" : "s"} stayed behind as a leftover material` : ""].filter(Boolean);
  return `${parts.length ? parts.join(", ") : "Nothing new: every value was already in the database"}.${tail.length ? ` ${tail.join("; ")}.` : ""}`;
}
