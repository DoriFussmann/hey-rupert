import "server-only";

import { suggestDeal, suggestFirm, valueLists } from "@/lib/fdb/ai-server";
import {
  CARRY_SOURCE,
  dateAccepted,
  dealDate,
  dealGaps,
  dealsFrom,
  firmGaps,
  firmRecord,
  roundTypeOf,
  shortUrl,
  withFound,
  type CarryKind,
  type CarryStatus,
  type DealFound,
  type DealRecord,
  type FirmRecord,
  type LegacyFund,
  type LegacyInvestment,
} from "@/lib/fdb/carry";
import type { Rpc } from "@/lib/fdb/engine";
import { addDeal, addFirm, findFirm, sectorLists } from "@/lib/fdb/flows";
import { matchVertical, type SectorLists } from "@/lib/fdb/lists";
import { errorText, supabaseRpc, type ServiceClient } from "@/lib/fdb/server";
import { domainOf, standardize, type DbColumn, type ValueLists } from "@/lib/fund-db/schema";
import { ownSite, rawForFn } from "@/lib/match/added/core";
import { loadPrompt } from "@/lib/prompts-server";
import { loadTaxonomy } from "@/lib/taxonomy/server";

// Carrying what live matching learned for one client into the Funds Database
// (see lib/fdb/carry.ts for the rules). Three steps, each safe to run again:
// check (read live matching's records, see what is complete), find (look up
// what is missing), send (stage the complete ones through Add a Firm and Add a
// Deal). Publishing stays with a person, on Staged & Publish.

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export const CARRY_MIGRATION = "The carry-over table is missing. Run portal/supabase/fdb_carry.sql in the Supabase SQL editor.";
/** Runs finalized before this were loaded into the Funds Database with v13. */
export const CARRY_SINCE = "2026-12-18T00:00:00Z";

export type FirmFound = { values?: Record<string, string>; source?: string; researched?: boolean };
type DealState = DealRecord & { companyId: string | null; vertical: string | null; description: string | null };
type DealFoundState = DealFound & { researched?: boolean };

export type CarryItem = {
  id: string;
  clientId: string | null;
  kind: CarryKind;
  sourceKey: string;
  label: string;
  /** An investment row that couldn't be read as a round carries only `{ unread }`: always held. */
  record: FirmRecord | DealState;
  found: FirmFound | DealFoundState;
  missing: string[];
  status: CarryStatus;
  note: string | null;
  batchIds: string[];
};

type Row = {
  id: string;
  client_id: string | null;
  kind: CarryKind;
  source_key: string;
  label: string;
  record: FirmRecord | DealState;
  found: FirmFound | DealFoundState | null;
  missing: string[] | null;
  status: CarryStatus;
  note: string | null;
  batch_ids: string[] | null;
};

const fromRow = (row: Row): CarryItem => ({
  id: row.id,
  clientId: row.client_id,
  kind: row.kind,
  sourceKey: row.source_key,
  label: row.label,
  record: row.record,
  found: row.found ?? {},
  missing: row.missing ?? [],
  status: row.status,
  note: row.note,
  batchIds: row.batch_ids ?? [],
});

function tableError(message: string, code?: string) {
  return code === "42P01" || code === "PGRST205" || /fdb_carry/.test(message) ? CARRY_MIGRATION : message;
}

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const keyOf = (value: string) => value.toLowerCase().replace(/\s+/g, " ").trim();

// ---------------------------------------------------------------------------
// Spelling live matching's labels the way the Funds Database's columns hold them.

const TAX_FIELD: Record<string, string> = {
  "Type of Firm": "firm_type",
  Stage: "stage",
  Financing: "financing",
  Geography: "geography",
  "Industry (self-declared)": "industry",
  "Vertical (self-declared)": "vertical",
};
const LIST_NAME: Record<string, string> = { "Industry (self-declared)": "Industry", "Vertical (self-declared)": "Vertical" };

/**
 * One label in a column's spelling: the provider value the taxonomy maps to
 * it (as live matching writes an approved fund), kept only when the column's
 * value list has it. A column with no list keeps the label.
 */
function spellFn(rawFor: (field: string, label: string) => string, lists: ValueLists) {
  return (header: string, label: string) => {
    if (!label) return "";
    const column = (LIST_NAME[header] ?? header) as DbColumn;
    const field = TAX_FIELD[header];
    const raw = field ? rawFor(field, label) : label;
    return standardize(column, raw, lists).value || standardize(column, label, lists).value;
  };
}

// ---------------------------------------------------------------------------
// Where an item stands.

function firmStanding(record: FirmRecord, found: FirmFound, state: { inDb: boolean; staged: boolean; clash: string | null }) {
  if (state.inDb) return { status: "in_db" as const, missing: [], note: "Already in the Funds Database under this FirmID." };
  if (state.staged) return { status: "staged" as const, missing: [], note: "Staged: waiting for Publish." };
  if (state.clash) return { status: "held" as const, missing: [], note: state.clash };
  const missing = firmGaps(record, found.values);
  if (!missing.length) return { status: "ready" as const, missing, note: found.source ? `Looked up: ${found.source}` : null };
  return found.researched
    ? { status: "held" as const, missing, note: `Not found: ${missing.join(", ")}${found.source ? ` (looked up: ${found.source})` : ""}.` }
    : { status: "needs" as const, missing, note: null };
}

function dealStanding(record: DealState, found: DealFoundState, held?: string | null) {
  if (held) return { status: "held" as const, missing: dealGaps(record, { companyKnown: !!record.companyId, vertical: record.vertical }, found), note: held };
  const missing = dealGaps(record, { companyKnown: !!record.companyId, vertical: record.vertical }, found);
  if (!missing.length) return { status: "ready" as const, missing, note: found.source ? `Looked up: ${found.source}` : null };
  return found.researched
    ? { status: "held" as const, missing, note: `Not found: ${missing.join(", ")}${found.source ? ` (looked up: ${found.source})` : ""}.` }
    : { status: "needs" as const, missing, note: null };
}

// ---------------------------------------------------------------------------
// Check: read live matching's records for a client and file them.

export type CarrySummary = { firms: Record<CarryStatus, number>; deals: Record<CarryStatus, number>; unread: number; contacts: number; contactsLeftOut: number };

const emptyCounts = (): Record<CarryStatus, number> => ({ ready: 0, needs: 0, held: 0, staged: 0, in_db: 0 });

/**
 * Reads the client's approved added investors and recorded investments, and
 * files each as ready, needing a lookup, held, staged or already in the
 * database. Lookups already made are kept. Writes only to fdb_carry.
 */
export async function prepareCarry(supabase: ServiceClient, clientId: string, actor: string | null): Promise<Result<CarrySummary>> {
  const rpc = supabaseRpc(supabase);
  try {
    const [funds, investments, landscapes, existing, taxonomy, lists, sectors] = await Promise.all([
      supabase.from("added_funds").select("*").eq("found_for_client", clientId).eq("status", "approved").range(0, 4999),
      supabase.from("fund_investments").select("*").eq("found_for_client", clientId).range(0, 9999),
      supabase.from("competitor_landscapes").select("competitors").eq("client_id", clientId).is("cleared_at", null),
      supabase.from("fdb_carry").select("*").eq("client_id", clientId).range(0, 9999),
      loadTaxonomy(supabase),
      valueLists(rpc),
      sectorLists(rpc),
    ]);
    if (existing.error) return { ok: false, error: tableError(existing.error.message, existing.error.code) };
    if (funds.error) return { ok: false, error: funds.error.message };
    if (investments.error) return { ok: false, error: investments.error.message };
    if (!taxonomy.ok) return { ok: false, error: taxonomy.error };
    const before = new Map(((existing.data ?? []) as Row[]).map((row) => [`${row.kind}|${row.source_key}`, row]));
    const spell = spellFn(rawForFn(taxonomy.value), lists);

    // Batches of items sent earlier: a discarded one frees its item to be sent again.
    const sentIds = Array.from(new Set(Array.from(before.values()).flatMap((row) => row.batch_ids ?? [])));
    const batchStatus = new Map<string, string>();
    for (let start = 0; start < sentIds.length; start += 200) {
      const { data } = await supabase.from("fdb_batches").select("id, status").in("id", sentIds.slice(start, start + 200));
      for (const batch of data ?? []) batchStatus.set(String(batch.id), String(batch.status));
    }
    const stillSent = (row: Row | undefined) => !!row && row.status === "staged" && (row.batch_ids ?? []).some((id) => batchStatus.get(id) !== "discarded");

    // Investors.
    const legacy: LegacyFund[] = ((funds.data ?? []) as Record<string, unknown>[]).map((row) => ({
      id: String(row.id),
      firmId: String(row.firm_id ?? ""),
      name: String(row.name ?? ""),
      kind: row.kind === "angel" ? "angel" : "fund",
      website: (row.website as string) ?? null,
      description: (row.description as string) ?? null,
      hqCity: (row.hq_city as string) ?? null,
      hqCountry: (row.hq_country as string) ?? null,
      foundedYear: (row.founded_year as number) ?? null,
      firmType: (row.firm_type as string) ?? null,
      stages: (row.stages as string[]) ?? [],
      geographies: (row.geographies as string[]) ?? [],
      industries: (row.industries as string[]) ?? [],
      verticals: (row.verticals as string[]) ?? [],
      financing: (row.financing as string[]) ?? [],
      contacts: Array.isArray(row.contacts) ? (row.contacts as LegacyFund["contacts"]) : [],
      notes: (row.notes as string) ?? null,
    }));
    const records = legacy.filter((fund) => fund.firmId && fund.name).map((fund) => ({ fund, record: firmRecord(fund, spell, ownSite) }));
    const firmIds = records.map((entry) => entry.record.firmId);
    const domains = Array.from(new Set(records.map((entry) => domainOf(entry.record.fields.Website ?? "")).filter(Boolean)));
    const inDb = new Set<string>();
    const byDomain = new Map<string, { id: string; name: string }>();
    for (let start = 0; start < firmIds.length; start += 200) {
      const { data, error } = await supabase.from("fdb_firms").select("firm_id").in("firm_id", firmIds.slice(start, start + 200));
      if (error) return { ok: false, error: error.message };
      for (const firm of data ?? []) inDb.add(String(firm.firm_id));
    }
    for (let start = 0; start < domains.length; start += 200) {
      const { data, error } = await supabase.from("fdb_firms").select("firm_id, firm_name, website_domain").in("website_domain", domains.slice(start, start + 200));
      if (error) return { ok: false, error: error.message };
      for (const firm of data ?? []) byDomain.set(String(firm.website_domain).toLowerCase(), { id: String(firm.firm_id), name: String(firm.firm_name) });
    }
    const stagedFirms = await supabase.from("fdb_staged").select("values").eq("status", "staged").eq("tab", "fdb_firms").eq("action", "insert").range(0, 4999);
    const stagedIds = new Set(((stagedFirms.data ?? []) as { values: Record<string, string | null> }[]).map((row) => String(row.values?.firm_id ?? "")));

    const rows: Record<string, unknown>[] = [];
    const summary: CarrySummary = { firms: emptyCounts(), deals: emptyCounts(), unread: 0, contacts: 0, contactsLeftOut: 0 };
    const now = new Date().toISOString();
    for (const { fund, record } of records) {
      const prior = before.get(`firm|${fund.id}`);
      const found = (prior?.found ?? {}) as FirmFound;
      const hit = byDomain.get(domainOf(record.fields.Website ?? ""));
      const clash = hit && hit.id !== record.firmId ? `Same website as ${hit.name} (${hit.id}), already in the Funds Database: check by hand whether it is the same investor.` : null;
      const standing = firmStanding(record, found, { inDb: inDb.has(record.firmId), staged: stagedIds.has(record.firmId) || stillSent(prior), clash });
      // A held item a person's send refused keeps its reason until the record changes.
      const keep = prior?.status === "held" && prior.note && standing.status === "ready" && JSON.stringify(prior.record) === JSON.stringify(record) && /^Refused: /.test(prior.note);
      const status = keep ? "held" : standing.status;
      summary.firms[status] += 1;
      summary.contacts += record.contacts.length;
      summary.contactsLeftOut += record.contactsLeftOut.length;
      rows.push({
        client_id: clientId, kind: "firm", source_key: fund.id, label: `${record.fields["Firm Name"]} (${record.firmId})`, record, found,
        missing: standing.missing, status, note: keep ? prior!.note : standing.note, batch_ids: prior?.batch_ids ?? [], created_by: actor, updated_at: now,
      });
    }

    // Rounds.
    const oneLiners = new Map<string, string>();
    for (const land of (landscapes.data ?? []) as { competitors: { name?: string; oneLiner?: string }[] | null }[]) {
      for (const competitor of land.competitors ?? []) if (text(competitor.name) && text(competitor.oneLiner)) oneLiners.set(keyOf(text(competitor.name)), text(competitor.oneLiner).slice(0, 600));
    }
    const { deals, unread } = dealsFrom(
      ((investments.data ?? []) as Record<string, unknown>[]).map(
        (row): LegacyInvestment => ({
          firmId: String(row.firm_id ?? ""),
          investorName: String(row.investor_name ?? ""),
          company: String(row.company ?? ""),
          companyKey: (row.company_key as string) ?? null,
          companyWebsite: (row.company_website as string) ?? null,
          companySectors: (row.company_sectors as string[]) ?? [],
          round: (row.round as string) ?? null,
          lead: (row.lead as boolean) ?? null,
          sourceUrl: (row.source_url as string) ?? null,
          coInvestors: (row.co_investors as string[]) ?? [],
        }),
      ),
      clientId,
    );
    summary.unread = unread.length;
    const companies = new Map<string, string | null>();
    for (const deal of deals) {
      const companyKey = keyOf(deal.company);
      if (!companies.has(companyKey)) {
        const hits = (await rpc("fdb_find_company", { p_domain: deal.website ? domainOf(deal.website) || null : null, p_name: deal.company })) as { id: string; staged: boolean }[];
        companies.set(companyKey, hits[0]?.id ?? null);
      }
      const prior = before.get(`deal|${deal.key}`);
      const found = (prior?.found ?? {}) as DealFoundState;
      const record: DealState = { ...deal, companyId: companies.get(companyKey) ?? null, vertical: verticalOf(deal.sectors, sectors), description: oneLiners.get(companyKey) ?? null };
      const sent = stillSent(prior);
      const refused = prior?.status === "held" && prior.note && /^Refused: /.test(prior.note) && JSON.stringify(prior.record) === JSON.stringify(record) ? prior.note : null;
      const standing = sent ? { status: "staged" as const, missing: [], note: prior!.note } : dealStanding(record, found, refused);
      summary.deals[standing.status] += 1;
      rows.push({
        client_id: clientId, kind: "deal", source_key: deal.key, label: dealLabel(record, found), record, found,
        missing: standing.missing, status: standing.status, note: standing.note, batch_ids: prior?.batch_ids ?? [], created_by: actor, updated_at: now,
      });
    }
    // Investment rows that couldn't be read as a round: held and listed, never guessed.
    for (const row of unread) {
      summary.deals.held += 1;
      rows.push({
        client_id: clientId, kind: "deal", source_key: [clientId, "unread", keyOf(row.company), keyOf(row.investor), keyOf(row.round)].join("|"),
        label: `${row.company}: ${row.investor}${row.round ? `, “${row.round}”` : ""}`, record: { unread: row }, found: {}, missing: [], status: "held", note: `${row.why}.`,
        batch_ids: [], created_by: actor, updated_at: now,
      });
    }
    for (let start = 0; start < rows.length; start += 100) {
      const { error } = await supabase.from("fdb_carry").upsert(rows.slice(start, start + 100), { onConflict: "kind,source_key" });
      if (error) return { ok: false, error: tableError(error.message, error.code) };
    }
    // Items whose legacy record is gone (a fund un-approved, a round re-recorded) and that were never sent.
    const live = new Set(rows.map((row) => `${row.kind}|${row.source_key}`));
    const gone = Array.from(before.values()).filter((row) => !live.has(`${row.kind}|${row.source_key}`) && row.status !== "staged").map((row) => row.id);
    if (gone.length) await supabase.from("fdb_carry").delete().in("id", gone);
    return { ok: true, value: summary };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

/** Up to three verticals from the database's list that live matching's sector labels name. */
function verticalOf(labels: string[], lists: SectorLists): string | null {
  const picked: string[] = [];
  for (const label of labels) {
    const match = matchVertical(label, lists);
    if (match && match.vertical.status === "active" && !picked.includes(match.vertical.label)) picked.push(match.vertical.label);
  }
  return picked.length ? picked.slice(0, 3).join("; ") : null;
}

function dealLabel(record: DealRecord, found: DealFound): string {
  const date = dealDate(record, found);
  const amount = record.amount ?? found.amount ?? null;
  const currency = record.amount ? record.currency : (found.currency ?? null);
  return `${record.company} ${record.roundType}${amount ? ` ${currency ?? ""} ${Number(amount).toLocaleString("en-GB")}` : ""}${date ? ` (${date})` : ""}`.replace(/\s+/g, " ");
}

// ---------------------------------------------------------------------------
// Reading, for the page.

export type CarryClient = { clientId: string; name: string; finalizedAt: string; firms: Record<CarryStatus, number>; deals: Record<CarryStatus, number>; checked: boolean };

/** Clients whose live matching was finalized since the v13 load, with where their records stand. */
export async function loadCarryClients(supabase: ServiceClient): Promise<Result<CarryClient[]>> {
  const finals = await supabase.from("match_finalizations").select("client_id, finalized_at").is("cleared_at", null).gte("finalized_at", CARRY_SINCE).order("finalized_at", { ascending: false });
  if (finals.error) return { ok: false, error: finals.error.message };
  const ids = Array.from(new Set((finals.data ?? []).map((row) => String(row.client_id))));
  if (!ids.length) return { ok: true, value: [] };
  const [clients, items] = await Promise.all([
    supabase.from("clients").select("id, company_name").in("id", ids),
    supabase.from("fdb_carry").select("client_id, kind, status").in("client_id", ids).range(0, 19999),
  ]);
  if (items.error) return { ok: false, error: tableError(items.error.message, items.error.code) };
  const names = new Map((clients.data ?? []).map((client) => [String(client.id), String(client.company_name ?? "Client")]));
  const out = new Map<string, CarryClient>();
  for (const row of finals.data ?? []) {
    const id = String(row.client_id);
    if (!out.has(id)) out.set(id, { clientId: id, name: names.get(id) ?? "Client", finalizedAt: String(row.finalized_at), firms: emptyCounts(), deals: emptyCounts(), checked: false });
  }
  for (const item of (items.data ?? []) as { client_id: string; kind: CarryKind; status: CarryStatus }[]) {
    const client = out.get(String(item.client_id));
    if (!client) continue;
    client.checked = true;
    (item.kind === "firm" ? client.firms : client.deals)[item.status] += 1;
  }
  return { ok: true, value: Array.from(out.values()) };
}

export async function loadCarryItems(supabase: ServiceClient, clientId: string): Promise<Result<CarryItem[]>> {
  const { data, error } = await supabase.from("fdb_carry").select("*").eq("client_id", clientId).order("kind", { ascending: false }).order("label").range(0, 9999);
  if (error) return { ok: false, error: tableError(error.message, error.code) };
  return { ok: true, value: ((data ?? []) as Row[]).map(fromRow) };
}

// ---------------------------------------------------------------------------
// Find: look up what is missing. Nothing is staged here.

export type CarryOutcome = { id: string; label: string; status: CarryStatus; note: string };

/** The lookup itself failed (not "nothing found"): held for now; Check puts it back in the queue. */
async function lookupFailed(supabase: ServiceClient, item: CarryItem, reason: string): Promise<CarryOutcome> {
  const note = `Lookup failed: ${reason.slice(0, 200)} Press Check to put it back in the queue.`;
  await save(supabase, item.id, { status: "held", note });
  return { id: item.id, label: item.label, status: "held", note };
}

async function save(supabase: ServiceClient, id: string, patch: Record<string, unknown>) {
  const { error } = await supabase.from("fdb_carry").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id);
  if (error) throw new Error(tableError(error.message, error.code));
}

/**
 * Looks up the missing fields of up to `limit` items (in parallel) with the
 * Funds Database's own AI lookups: the firm enrichment for an investor, the
 * deal research for a round's date. An item still incomplete afterwards is
 * held with what wasn't found.
 */
export async function findMissing(supabase: ServiceClient, clientId: string, actor: string, limit = 3): Promise<Result<{ outcomes: CarryOutcome[]; left: number }>> {
  const rpc = supabaseRpc(supabase);
  try {
    const { data, error } = await supabase.from("fdb_carry").select("*").eq("client_id", clientId).eq("status", "needs").order("kind", { ascending: false }).order("label").range(0, 999);
    if (error) return { ok: false, error: tableError(error.message, error.code) };
    const waiting = ((data ?? []) as Row[]).map(fromRow);
    const batch = waiting.slice(0, limit);
    if (!batch.length) return { ok: true, value: { outcomes: [], left: 0 } };
    const needFirm = batch.some((item) => item.kind === "firm");
    const needDeal = batch.some((item) => item.kind === "deal");
    const [firmPrompt, dealPrompt, lists, sectors] = await Promise.all([
      needFirm ? loadPrompt(supabase, "fund_db_enrich", { purpose: "Funds Database: missing fields of an investor from live matching", actor }) : null,
      needDeal ? loadPrompt(supabase, "fdb_deal_research", { purpose: "Funds Database: the date of a round from live matching", actor }) : null,
      needFirm ? valueLists(rpc) : null,
      needDeal ? sectorLists(rpc) : null,
    ]);
    if (firmPrompt && !firmPrompt.ok) return firmPrompt;
    if (dealPrompt && !dealPrompt.ok) return dealPrompt;
    const verticals = sectors ? sectors.verticals.filter((vertical) => vertical.status === "active").map((vertical) => vertical.label) : [];
    const outcomes = await Promise.all(
      batch.map(async (item): Promise<CarryOutcome> => {
        try {
          if (item.kind === "firm") {
            const record = item.record as FirmRecord;
            const prior = item.found as FirmFound;
            const answer = await suggestFirm(firmPrompt!.value, lists!, withFound(record.fields, prior.values));
            if (!answer.ok) return await lookupFailed(supabase, item, answer.error);
            const found: FirmFound = { values: { ...(prior.values ?? {}), ...answer.values }, source: `AI · ${answer.source}`.slice(0, 200), researched: true };
            const standing = firmStanding(record, found, { inDb: false, staged: false, clash: null });
            await save(supabase, item.id, { found, missing: standing.missing, status: standing.status, note: standing.note, researched_at: new Date().toISOString() });
            return { id: item.id, label: item.label, status: standing.status, note: standing.note ?? "" };
          }
          const record = item.record as DealState;
          const prior = item.found as DealFoundState;
          const hints: Record<string, string> = {
            "Company Name": record.company,
            "Company Website": record.website ?? "",
            "Round Type": record.roundType,
            Amount: record.amount ? `${record.amount} ${record.currency ?? ""}`.trim() : "",
            "Year (from our records)": record.date ?? "",
            "Investors we know were in it": record.investors.slice(0, 8).map((investor) => investor.name).join(", "),
            "As recorded": record.texts.join(" | "),
            "Seen at": record.sources[0] ?? "",
          };
          const answer = await suggestDeal(dealPrompt!.value, hints, verticals);
          if (!answer.ok) return await lookupFailed(supabase, item, answer.error);
          const found: DealFoundState = { ...prior, source: `AI · ${answer.source}`.slice(0, 200), researched: true };
          // The round found must be this round: same type, and the same size when both give one.
          const type = answer.values["Round Type"] ? roundTypeOf(answer.values["Round Type"]) : null;
          const sameType = !type || type === record.roundType;
          const theirs = answer.values.Amount && answer.values.Currency ? { amount: Number(answer.values.Amount), currency: answer.values.Currency } : null;
          const sameSize = !theirs || !record.amount || theirs.currency !== record.currency || Math.abs(theirs.amount - Number(record.amount)) <= 0.25 * Number(record.amount);
          let held: string | null = null;
          if (!sameType) held = `The lookup found a ${answer.values["Round Type"]} round, not this ${record.roundType}: date not taken (${found.source}).`;
          else if (!sameSize) held = `The lookup found a round of ${theirs!.currency} ${theirs!.amount.toLocaleString("en-GB")}, not this one: date not taken (${found.source}).`;
          else {
            const accepted = dateAccepted(record, answer.values.Date);
            if (accepted.ok) found.date = answer.values.Date;
            else if (answer.values.Date) held = `Date not taken: ${accepted.why} (${found.source}).`;
            if (!record.amount && theirs && accepted.ok) Object.assign(found, { amount: String(Math.round(theirs.amount)), currency: theirs.currency });
            if (!record.companyId && !record.vertical && answer.values["Company Vertical"]) found.vertical = answer.values["Company Vertical"];
          }
          const standing = dealStanding(record, found, dealGaps(record, { companyKnown: !!record.companyId, vertical: record.vertical }, found).length ? held : null);
          await save(supabase, item.id, { found, missing: standing.missing, status: standing.status, note: standing.note, label: dealLabel(record, found), researched_at: new Date().toISOString() });
          return { id: item.id, label: dealLabel(record, found), status: standing.status, note: standing.note ?? "" };
        } catch (err) {
          return await lookupFailed(supabase, item, errorText(err)).catch(() => ({ id: item.id, label: item.label, status: "held" as const, note: "Lookup failed." }));
        }
      }),
    );
    return { ok: true, value: { outcomes, left: waiting.length - batch.length } };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

// ---------------------------------------------------------------------------
// Send: stage the complete items through the Funds Database's own flows.

async function firmKnown(rpc: Rpc, firmId: string): Promise<boolean> {
  return (await findFirm(rpc, { firmId })).some((entry) => entry.matchedBy === "FirmID");
}

/**
 * Stages up to `limit` ready items: investors first (Add a Firm, keeping the
 * live-matching FirmID, with their contacts), then rounds (Add a Deal). Each
 * flow finds before it creates. A refusal holds the item with the reason.
 * Nothing is published here.
 */
export async function sendReady(supabase: ServiceClient, clientId: string, actor: string, limit = 6): Promise<Result<{ outcomes: CarryOutcome[]; left: number }>> {
  const rpc = supabaseRpc(supabase);
  try {
    const { data, error } = await supabase.from("fdb_carry").select("*").eq("client_id", clientId).eq("status", "ready").order("kind", { ascending: false }).order("label").range(0, 999);
    if (error) return { ok: false, error: tableError(error.message, error.code) };
    const ready = ((data ?? []) as Row[]).map(fromRow);
    // Rounds wait until no investor is still ready to go, so their investors link by FirmID.
    const firmsFirst = ready.filter((item) => item.kind === "firm");
    const batch = (firmsFirst.length ? firmsFirst : ready).slice(0, limit);
    const outcomes: CarryOutcome[] = [];
    for (const item of batch) {
      const stagedAt = new Date().toISOString();
      try {
        if (item.kind === "firm") {
          const record = item.record as FirmRecord;
          const fields = withFound(record.fields, (item.found as FirmFound).values);
          const gaps = firmGaps(record, (item.found as FirmFound).values);
          if (gaps.length) {
            await save(supabase, item.id, { status: "held", missing: gaps, note: `Not found: ${gaps.join(", ")}.` });
            outcomes.push({ id: item.id, label: item.label, status: "held", note: `Missing ${gaps.join(", ")}` });
            continue;
          }
          const source = (item.found as FirmFound).source ? `${CARRY_SOURCE}; ${(item.found as FirmFound).source}` : CARRY_SOURCE;
          const result = await addFirm(rpc, actor, { fields, source: source.slice(0, 200), firmId: record.firmId, contacts: record.contacts, clientRef: clientId });
          if (!result.ok) {
            const names = result.found?.length ? ` ${result.found.map((entry) => `${entry.name} (${entry.id})`).join(", ")}.` : "";
            const note = `Refused: ${result.error}${names}`;
            await save(supabase, item.id, { status: "held", note });
            outcomes.push({ id: item.id, label: item.label, status: "held", note });
            continue;
          }
          const note = [`Staged with ${Object.keys(result.ids).filter((key) => key.startsWith("contact")).length} contact(s).`, ...(result.notes ?? []), ...record.contactsLeftOut.map((line) => `Left out: ${line}`)].join(" ");
          await save(supabase, item.id, { status: "staged", missing: [], note, batch_ids: [...item.batchIds, result.batchId], staged_at: stagedAt });
          outcomes.push({ id: item.id, label: item.label, status: "staged", note });
          continue;
        }
        const record = item.record as DealState;
        const found = item.found as DealFoundState;
        const date = dealDate(record, found);
        const gaps = dealGaps(record, { companyKnown: !!record.companyId, vertical: record.vertical }, found);
        if (!date || gaps.length) {
          await save(supabase, item.id, { status: "held", missing: gaps, note: `Not found: ${gaps.join(", ") || "Date"}.` });
          outcomes.push({ id: item.id, label: item.label, status: "held", note: `Missing ${gaps.join(", ") || "Date"}` });
          continue;
        }
        const notes: string[] = [...record.notes];
        const investors = [] as { name: string; firmId: string | null; lead: boolean }[];
        for (const investor of record.investors) {
          if (investor.firmId && !(await firmKnown(rpc, investor.firmId))) {
            // An investor held back (or not carried yet): in the round by name, to link once it is in.
            notes.push(`${investor.name} (${investor.firmId}) isn't in the Funds Database yet: kept by name; link it once the investor is added.`);
            investors.push({ ...investor, firmId: null });
          } else investors.push(investor);
        }
        const amount = record.amount ?? found.amount ?? null;
        const currency = record.amount ? record.currency : (found.currency ?? null);
        const vertical = record.vertical ?? found.vertical ?? null;
        const fields: Record<string, string> = {};
        if (vertical) fields.Vertical = vertical;
        if (record.description) fields.Description = record.description;
        const where = [record.sources[0] ? shortUrl(record.sources[0]) : null, found.source && found.date ? `date: ${found.source}` : null].filter(Boolean).join("; ");
        const result = await addDeal(rpc, actor, {
          company: { name: record.company, website: record.website, companyId: record.companyId, fields: Object.keys(fields).length ? fields : undefined },
          round: { type: record.roundType, date, amount, currency: amount ? currency : null },
          investors,
          source: `${CARRY_SOURCE}${where ? ` · ${where}` : ""}`.slice(0, 200),
          clientRef: clientId,
        });
        if (!result.ok) {
          const note = `Refused: ${result.error}`;
          await save(supabase, item.id, { status: "held", note });
          outcomes.push({ id: item.id, label: item.label, status: "held", note });
          continue;
        }
        const note = ["Staged.", ...notes, ...(result.notes ?? [])].join(" ").slice(0, 2000);
        await save(supabase, item.id, { status: "staged", missing: [], note, batch_ids: [...item.batchIds, result.batchId], staged_at: stagedAt });
        outcomes.push({ id: item.id, label: item.label, status: "staged", note });
      } catch (err) {
        outcomes.push({ id: item.id, label: item.label, status: "ready", note: `Not sent: ${errorText(err).slice(0, 160)}` });
        // The same failure would repeat: stop this round and report it.
        return { ok: true, value: { outcomes, left: 0 } };
      }
    }
    return { ok: true, value: { outcomes, left: ready.length - batch.length } };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}
