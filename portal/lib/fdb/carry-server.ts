import "server-only";
import { demoClients } from "@/lib/demo-server";

import { suggestDeal, suggestFirm, valueLists } from "@/lib/fdb/ai-server";
import {
  CARRY_SOURCE,
  dealDate,
  dealGaps,
  dealsFrom,
  firmGaps,
  firmRecord,
  judgeDealLookup,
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
/**
 * Runs finalized before this were loaded into the Funds Database with v13 (the
 * load ran 18 Dec 2026, 16:17 to 16:20 UTC; Lucyd, finalized that morning, is in it).
 */
export const CARRY_SINCE = "2026-12-18T17:00:00Z";

export type FirmFound = { values?: Record<string, string>; source?: string; researched?: boolean };
/** `companyId` is what Check saw (to know whether a vertical is needed); Send looks the company up again. */
type DealState = DealRecord & { companyId: string | null; vertical: string | null; description: string | null };
/** `sent`: the FirmIDs staged with the round so far (an investor added later is sent then). */
type DealFoundState = DealFound & { researched?: boolean; sent?: string[] };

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
  updated_at?: string;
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

/** JSON with object keys in order, so a record read back from the database compares equal to the one built again. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as object).sort().filter((key) => (value as Record<string, unknown>)[key] !== undefined).map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Every row of a query, a thousand at a time (the API returns at most a page per call). */
async function allRows<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: { message: string; code?: string } | null }>): Promise<{ ok: true; rows: T[] } | { ok: false; error: string; code?: string }> {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) return { ok: false, error: error.message, code: error.code };
    rows.push(...((data ?? []) as T[]));
    if ((data ?? []).length < 1000) return { ok: true, rows };
  }
}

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

const emptyCounts = (): Record<CarryStatus, number> => ({ ready: 0, needs: 0, held: 0, sending: 0, staged: 0, in_db: 0 });

/** A Send that claimed an item and never finished (the request died) frees it after this long. */
const SENDING_STALE_MS = 10 * 60 * 1000;

/**
 * Reads the client's approved added investors and recorded investments, and
 * files each as ready, needing a lookup, held, staged or already in the
 * database. Lookups already made are kept. Writes only to fdb_carry: a new
 * item is inserted; an existing one is updated only if nothing else changed
 * it since it was read here (a Find or Send running at the same time wins).
 */
export async function prepareCarry(supabase: ServiceClient, clientId: string, actor: string | null): Promise<Result<CarrySummary>> {
  const rpc = supabaseRpc(supabase);
  try {
    const [funds, investments, landscapes, existing, stagedFirms, taxonomy, lists, sectors] = await Promise.all([
      allRows<Record<string, unknown>>((from, to) => supabase.from("added_funds").select("*").eq("found_for_client", clientId).eq("status", "approved").order("id").range(from, to)),
      allRows<Record<string, unknown>>((from, to) => supabase.from("fund_investments").select("*").eq("found_for_client", clientId).order("id").range(from, to)),
      supabase.from("competitor_landscapes").select("competitors").eq("client_id", clientId).is("cleared_at", null),
      allRows<Row>((from, to) => supabase.from("fdb_carry").select("*").eq("client_id", clientId).order("id").range(from, to)),
      allRows<{ values: Record<string, string | null> }>((from, to) => supabase.from("fdb_staged").select("values").eq("status", "staged").eq("tab", "fdb_firms").eq("action", "insert").order("id").range(from, to)),
      loadTaxonomy(supabase),
      valueLists(rpc),
      sectorLists(rpc),
    ]);
    if (!existing.ok) return { ok: false, error: tableError(existing.error, existing.code) };
    if (!funds.ok) return funds;
    if (!investments.ok) return investments;
    if (!stagedFirms.ok) return stagedFirms;
    if (!taxonomy.ok) return { ok: false, error: taxonomy.error };
    const before = new Map(existing.rows.map((row) => [`${row.kind}|${row.source_key}`, row]));
    const spell = spellFn(rawForFn(taxonomy.value), lists);
    const stagedIds = new Set(stagedFirms.rows.map((row) => String(row.values?.firm_id ?? "")));

    // Batches of items sent earlier: published = in the database; all discarded = free to be sent again.
    const sentIds = Array.from(new Set(existing.rows.flatMap((row) => row.batch_ids ?? [])));
    const batchStatus = new Map<string, string>();
    for (let start = 0; start < sentIds.length; start += 200) {
      const { data, error } = await supabase.from("fdb_batches").select("id, status").in("id", sentIds.slice(start, start + 200));
      if (error) return { ok: false, error: error.message };
      for (const batch of data ?? []) batchStatus.set(String(batch.id), String(batch.status));
    }
    // A batch a person discarded means the item isn't (wholly) in staging any more: it is sent again in
    // full (what did get through is found, not added twice).
    const sentState = (row: Row | undefined): "none" | "staged" | "published" => {
      const states = (row?.batch_ids ?? []).map((id) => batchStatus.get(id));
      if (!states.length || states.includes("discarded") || states.some((state) => !state)) return "none";
      return states.includes("staged") ? "staged" : "published";
    };
    const reset = (row: Row | undefined) => !!row && (row.batch_ids ?? []).length > 0 && sentState(row) === "none";
    const claimed = (row: Row | undefined) => !!row && row.status === "sending" && Date.now() - new Date(row.updated_at ?? 0).getTime() < SENDING_STALE_MS;

    // Investors.
    const legacy: LegacyFund[] = funds.rows.map((row) => ({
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

    // Investments: only of investors the database may hold. An added investor (RUP-) that isn't approved
    // (pending, rejected, or removed) carries nothing, whichever client it was added for.
    const rupIds = Array.from(new Set(investments.rows.map((row) => String(row.firm_id ?? "")).filter((id) => id.startsWith("RUP-"))));
    const approved = new Set<string>();
    for (let start = 0; start < rupIds.length; start += 200) {
      const { data, error } = await supabase.from("added_funds").select("firm_id, status").in("firm_id", rupIds.slice(start, start + 200));
      if (error) return { ok: false, error: error.message };
      for (const fund of data ?? []) if (fund.status === "approved") approved.add(String(fund.firm_id));
    }

    // Which FirmIDs the database knows (published), and which websites.
    const firmIds = Array.from(new Set([...records.map((entry) => entry.record.firmId), ...investments.rows.map((row) => String(row.firm_id ?? ""))].filter(Boolean)));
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

    type Filed = { kind: CarryKind; source_key: string; label: string; record: unknown; found: unknown; missing: string[]; status: CarryStatus; note: string | null; reset?: boolean };
    const filed = new Map<string, Filed>();
    const file = (row: Filed) => filed.set(`${row.kind}|${row.source_key}`, row);
    const summary: CarrySummary = { firms: emptyCounts(), deals: emptyCounts(), unread: 0, contacts: 0, contactsLeftOut: 0 };
    const refusal = (prior: Row | undefined, record: unknown) => (prior?.status === "held" && prior.note && /^Refused: /.test(prior.note) && stable(prior.record) === stable(record) ? prior.note : null);

    for (const { fund, record } of records) {
      const prior = before.get(`firm|${fund.id}`);
      const found = (prior?.found ?? {}) as FirmFound;
      const label = `${record.fields["Firm Name"]} (${record.firmId})`;
      summary.contacts += record.contacts.length;
      summary.contactsLeftOut += record.contactsLeftOut.length;
      if (claimed(prior)) {
        file({ kind: "firm", source_key: fund.id, label, record: prior!.record, found, missing: prior!.missing ?? [], status: "sending", note: prior!.note });
        continue;
      }
      const hit = byDomain.get(domainOf(record.fields.Website ?? ""));
      const clash = hit && hit.id !== record.firmId ? `Same website as ${hit.name} (${hit.id}), already in the Funds Database: check by hand whether it is the same investor.` : null;
      const standing = firmStanding(record, found, { inDb: inDb.has(record.firmId), staged: stagedIds.has(record.firmId) || sentState(prior) === "staged", clash });
      // A refusal at Send stays until the record changes: sending it again would only be refused again.
      const refused = standing.status === "ready" ? refusal(prior, record) : null;
      file({ kind: "firm", source_key: fund.id, label, record, found, missing: standing.missing, status: refused ? "held" : standing.status, note: refused ?? standing.note, reset: reset(prior) });
    }

    const firmStatus = new Map(Array.from(filed.values()).map((row) => [(row.record as FirmRecord).firmId, row.status]));

    // Rounds.
    const oneLiners = new Map<string, string>();
    for (const land of (landscapes.data ?? []) as { competitors: { name?: string; oneLiner?: string }[] | null }[]) {
      for (const competitor of land.competitors ?? []) if (text(competitor.name) && text(competitor.oneLiner)) oneLiners.set(keyOf(text(competitor.name)), text(competitor.oneLiner).slice(0, 600));
    }
    const usable = investments.rows.filter((row) => !String(row.firm_id ?? "").startsWith("RUP-") || approved.has(String(row.firm_id)));
    const { deals, unread } = dealsFrom(
      usable.map(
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
    for (const row of investments.rows.filter((entry) => !usable.includes(entry))) {
      unread.push({ investor: String(row.investor_name ?? ""), company: String(row.company ?? ""), round: String(row.round ?? ""), why: "The investor isn't approved in live matching, so its investments aren't carried" });
    }
    summary.unread = unread.length;
    const companies = new Map<string, { id: string | null; clash: string | null }>();
    for (const deal of deals) {
      const companyKey = `${keyOf(deal.company)}|${deal.website ? domainOf(deal.website) : ""}`;
      if (!companies.has(companyKey)) companies.set(companyKey, await companyMatch(rpc, deal.company, deal.website));
      const prior = before.get(`deal|${deal.key}`);
      const found = (prior?.found ?? {}) as DealFoundState;
      const record: DealState = { ...deal, companyId: companies.get(companyKey)?.id ?? null, vertical: verticalOf(deal.sectors, sectors), description: oneLiners.get(keyOf(deal.company)) ?? null };
      const label = dealLabel(record, found);
      if (claimed(prior)) {
        file({ kind: "deal", source_key: deal.key, label, record: prior!.record, found, missing: prior!.missing ?? [], status: "sending", note: prior!.note });
        continue;
      }
      const sent = sentState(prior);
      const here = (investor: { firmId: string | null }) => !!investor.firmId && (inDb.has(investor.firmId) || stagedIds.has(investor.firmId));
      if (sent !== "none") {
        // Sent already. An investor that has reached the database since (it was held, or a later run found it) is still to add.
        const had = new Set(found.sent ?? []);
        const missingStill = record.investors.filter((investor) => investor.firmId && !had.has(investor.firmId));
        const toAdd = missingStill.filter(here);
        const leftOut = missingStill.filter((investor) => !here(investor));
        const tail = leftOut.length ? ` Left out until they are in the database: ${leftOut.map((investor) => investor.name).join(", ")}.` : "";
        if (toAdd.length) file({ kind: "deal", source_key: deal.key, label, record, found, missing: [], status: "ready", note: `Sent before; ${toAdd.length} more investor(s) to add to the round: ${toAdd.map((investor) => investor.name).join(", ")}.${tail}` });
        else file({ kind: "deal", source_key: deal.key, label, record, found, missing: [], status: sent === "published" ? "in_db" : "staged", note: sent === "published" ? `Published.${tail}` : prior!.note });
        continue;
      }
      // A discarded send is forgotten: who went with it no longer counts.
      const clean: DealFoundState = reset(prior) ? { ...found, sent: undefined } : found;
      const standing = dealStanding(record, clean, refusal(prior, record) ?? companies.get(companyKey)?.clash ?? null);
      // A round none of whose investors is in the database or on its way has nobody to attach to yet.
      const onTheWay = record.investors.some((investor) => here(investor) || (!!investor.firmId && ["needs", "ready", "sending", "staged"].includes(firmStatus.get(investor.firmId) ?? "")));
      if (standing.status === "ready" && !onTheWay) {
        file({ kind: "deal", source_key: deal.key, label, record, found: clean, missing: [], status: "held", note: "None of this round's investors is in the Funds Database or on its way: it goes in once one is.", reset: reset(prior) });
        continue;
      }
      file({ kind: "deal", source_key: deal.key, label, record, found: clean, missing: standing.missing, status: standing.status, note: standing.note, reset: reset(prior) });
    }
    // Investment rows that couldn't be read as a round: held and listed, never guessed.
    for (const row of unread) {
      file({
        kind: "deal", source_key: [clientId, "unread", keyOf(row.company), keyOf(row.investor), keyOf(row.round)].join("|"),
        label: `${row.company}: ${row.investor}${row.round ? `, “${row.round}”` : ""}`, record: { unread: row }, found: {}, missing: [], status: "held", note: `${row.why}.`,
      });
    }

    const now = new Date().toISOString();
    const fresh: Record<string, unknown>[] = [];
    for (const row of Array.from(filed.values())) {
      (row.kind === "firm" ? summary.firms : summary.deals)[row.status] += 1;
      const prior = before.get(`${row.kind}|${row.source_key}`);
      if (!prior) {
        fresh.push({ client_id: clientId, kind: row.kind, source_key: row.source_key, label: row.label, record: row.record, found: row.found, missing: row.missing, status: row.status, note: row.note, created_by: actor, updated_at: now });
        continue;
      }
      const same = !row.reset && prior.status === row.status && prior.label === row.label && (prior.note ?? null) === (row.note ?? null) && stable(prior.record) === stable(row.record) && stable(prior.missing ?? []) === stable(row.missing);
      if (same) continue;
      // Only what Check decides is written, and only if the row is as it was read. `found` and `batch_ids`
      // are left alone, except after a discarded send, which is forgotten (its batches and who went with it).
      const patch: Record<string, unknown> = { label: row.label, record: row.record, missing: row.missing, status: row.status, note: row.note, updated_at: now };
      if (row.reset) Object.assign(patch, { found: row.found, batch_ids: [] });
      const update = supabase.from("fdb_carry").update(patch).eq("id", prior.id).eq("status", prior.status);
      const { error } = await (prior.updated_at ? update.eq("updated_at", prior.updated_at) : update);
      if (error) return { ok: false, error: tableError(error.message, error.code) };
    }
    for (let start = 0; start < fresh.length; start += 100) {
      const { error } = await supabase.from("fdb_carry").upsert(fresh.slice(start, start + 100), { onConflict: "kind,source_key", ignoreDuplicates: true });
      if (error) return { ok: false, error: tableError(error.message, error.code) };
    }
    // Items whose legacy record is gone (a fund un-approved, a round re-recorded) and that were never sent.
    const gone = existing.rows.filter((row) => !filed.has(`${row.kind}|${row.source_key}`) && !(row.batch_ids ?? []).length && row.status !== "sending").map((row) => row.id);
    for (let start = 0; start < gone.length; start += 100) await supabase.from("fdb_carry").delete().in("id", gone.slice(start, start + 100)).neq("status", "sending").neq("status", "staged");
    return { ok: true, value: summary };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

type CompanyHit = { id: string; name: string; domain: string | null; staged: boolean; matchedBy: string };

/**
 * The company a round belongs to, looked up now: by website first, else by
 * name. A name match whose website differs from the one on record is not
 * taken: `clash` says so, for a person to decide.
 */
async function companyMatch(rpc: Rpc, name: string, website: string | null): Promise<{ id: string | null; clash: string | null }> {
  const domain = website ? domainOf(website) || null : null;
  const hits = ((await rpc("fdb_find_company", { p_domain: domain, p_name: name })) as CompanyHit[]).sort((a, b) => Number(a.staged) - Number(b.staged) || a.id.localeCompare(b.id));
  const byDomain = hits.find((hit) => hit.matchedBy === "Website Domain");
  if (byDomain) return { id: byDomain.id, clash: null };
  const byName = hits[0];
  if (!byName) return { id: null, clash: null };
  if (new Set(hits.map((hit) => hit.id)).size > 1) {
    return { id: null, clash: `Several companies named ${name} are in the Funds Database (${hits.map((hit) => hit.id).join(", ")}): check by hand which one this round belongs to.` };
  }
  if (domain && byName.domain && byName.domain.toLowerCase() !== domain) {
    return { id: null, clash: `A company named ${byName.name} (${byName.id}) is in the Funds Database with another website (${byName.domain}, ours ${domain}): check by hand whether it is the same company.` };
  }
  return { id: byName.id, clash: null };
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

/** Clients (not the demo client) whose live matching was finalized since the v13 load, with where their records stand. */
export async function loadCarryClients(supabase: ServiceClient): Promise<Result<CarryClient[]>> {
  const finals = await supabase.from("match_finalizations").select("client_id, finalized_at").is("cleared_at", null).gte("finalized_at", CARRY_SINCE).order("finalized_at", { ascending: false });
  if (finals.error) return { ok: false, error: finals.error.message };
  const { ids: demo } = await demoClients(supabase);
  const real = (finals.data ?? []).filter((row) => !demo.has(String(row.client_id)));
  const ids = Array.from(new Set(real.map((row) => String(row.client_id))));
  if (!ids.length) return { ok: true, value: [] };
  const [clients, items] = await Promise.all([
    supabase.from("clients").select("id, company_name").in("id", ids),
    allRows<{ client_id: string; kind: CarryKind; status: CarryStatus }>((from, to) => supabase.from("fdb_carry").select("client_id, kind, status").in("client_id", ids).order("id").range(from, to)),
  ]);
  if (!items.ok) return { ok: false, error: tableError(items.error, items.code) };
  const names = new Map((clients.data ?? []).map((client) => [String(client.id), String(client.company_name ?? "Client")]));
  const out = new Map<string, CarryClient>();
  for (const row of real) {
    const id = String(row.client_id);
    if (!out.has(id)) out.set(id, { clientId: id, name: names.get(id) ?? "Client", finalizedAt: String(row.finalized_at), firms: emptyCounts(), deals: emptyCounts(), checked: false });
  }
  for (const item of items.rows) {
    const client = out.get(String(item.client_id));
    if (!client) continue;
    client.checked = true;
    (item.kind === "firm" ? client.firms : client.deals)[item.status] += 1;
  }
  return { ok: true, value: Array.from(out.values()) };
}

export async function loadCarryItems(supabase: ServiceClient, clientId: string): Promise<Result<CarryItem[]>> {
  const loaded = await allRows<Row>((from, to) => supabase.from("fdb_carry").select("*").eq("client_id", clientId).order("kind", { ascending: false }).order("label").order("id").range(from, to));
  if (!loaded.ok) return { ok: false, error: tableError(loaded.error, loaded.code) };
  return { ok: true, value: loaded.rows.map(fromRow) };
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
    const loaded = await allRows<Row>((from, to) => supabase.from("fdb_carry").select("*").eq("client_id", clientId).eq("status", "needs").order("kind", { ascending: false }).order("label").order("id").range(from, to));
    if (!loaded.ok) return { ok: false, error: tableError(loaded.error, loaded.code) };
    const waiting = loaded.rows.map(fromRow);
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
    const fx = needDeal ? ((await rpc("fdb_fx", {})) as Record<string, number>) : {};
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
            // Values from the model's memory are a guess, not a finding: nothing is taken.
            if (!answer.searched) return await lookupFailed(supabase, item, "The lookup didn't search the web, so nothing was taken.");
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
          if (!answer.searched) return await lookupFailed(supabase, item, "The lookup didn't search the web, so nothing was taken.");
          const found: DealFoundState = { ...prior, source: `AI · ${answer.source}`.slice(0, 200), researched: true };
          const verdict = judgeDealLookup(
            record,
            { searched: answer.searched, roundType: answer.values["Round Type"], date: answer.values.Date, amount: answer.values.Amount, currency: answer.values.Currency },
            fx,
          );
          let held: string | null = null;
          if (verdict.ok) {
            found.date = verdict.date;
            if (verdict.amount && verdict.currency) Object.assign(found, { amount: verdict.amount, currency: verdict.currency });
            if (!record.companyId && !record.vertical && answer.values["Company Vertical"]) found.vertical = answer.values["Company Vertical"];
          } else held = `Not taken: ${verdict.why} (${found.source}).`;
          const gaps = dealGaps(record, { companyKnown: !!record.companyId, vertical: record.vertical }, found);
          const standing = dealStanding(record, found, gaps.length ? held : null);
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

/** Takes an item for this Send: false when another Send (another tab, another person) got it first. */
async function claim(supabase: ServiceClient, id: string): Promise<boolean> {
  const { data, error } = await supabase.from("fdb_carry").update({ status: "sending", updated_at: new Date().toISOString() }).eq("id", id).eq("status", "ready").select("id");
  if (error) throw new Error(tableError(error.message, error.code));
  return (data ?? []).length === 1;
}

/**
 * Stages up to `limit` ready items: investors first (Add a Firm, keeping the
 * live-matching FirmID, with their contacts), then rounds (Add a Deal). Each
 * flow finds before it creates. A round waits while any of its investors is
 * still being looked up or sent, and goes without an investor that is held
 * (it is added to the round when it reaches the database). A refusal holds the
 * item with the reason. Nothing is published here.
 */
export async function sendReady(supabase: ServiceClient, clientId: string, actor: string, limit = 6): Promise<Result<{ outcomes: CarryOutcome[]; left: number; waiting: number }>> {
  const rpc = supabaseRpc(supabase);
  try {
    const loaded = await allRows<Row>((from, to) => supabase.from("fdb_carry").select("*").eq("client_id", clientId).order("kind", { ascending: false }).order("label").order("id").range(from, to));
    if (!loaded.ok) return { ok: false, error: tableError(loaded.error, loaded.code) };
    const items = loaded.rows.map(fromRow);
    const ready = items.filter((item) => item.status === "ready");
    // Investors of this client still on their way: a round naming one of them waits.
    const pending = new Set(items.filter((item) => item.kind === "firm" && ["needs", "ready", "sending"].includes(item.status)).map((item) => (item.record as FirmRecord).firmId));
    const firmsFirst = ready.filter((item) => item.kind === "firm");
    const dealsFree = ready.filter((item) => item.kind === "deal" && !(item.record as DealState).investors.some((investor) => investor.firmId && pending.has(investor.firmId)));
    const queue = firmsFirst.length ? firmsFirst : dealsFree;
    const waiting = ready.length - firmsFirst.length - dealsFree.length;
    const batch = queue.slice(0, limit);
    const outcomes: CarryOutcome[] = [];
    // Approval is read again now (only approved added investors carry): a fund rejected or set back to
    // pending since Check doesn't go, and neither do its investments.
    const rup = Array.from(new Set(batch.flatMap((item) => (item.kind === "firm" ? [(item.record as FirmRecord).firmId] : (item.record as DealState).investors.map((investor) => investor.firmId ?? ""))).filter((id) => id.startsWith("RUP-"))));
    const approved = new Set<string>();
    for (let start = 0; start < rup.length; start += 200) {
      const { data, error } = await supabase.from("added_funds").select("firm_id, status").in("firm_id", rup.slice(start, start + 200));
      if (error) return { ok: false, error: error.message };
      for (const fund of data ?? []) if (fund.status === "approved") approved.add(String(fund.firm_id));
    }
    const allowed = (firmId: string | null) => !firmId || !firmId.startsWith("RUP-") || approved.has(firmId);
    for (const item of batch) {
      if (!(await claim(supabase, item.id))) continue;
      const stagedAt = new Date().toISOString();
      try {
        if (item.kind === "firm") {
          const record = item.record as FirmRecord;
          if (!allowed(record.firmId)) {
            const note = "No longer approved in live matching: not sent. Check removes it from this list.";
            await save(supabase, item.id, { status: "held", note });
            outcomes.push({ id: item.id, label: item.label, status: "held", note });
            continue;
          }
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
        // The company is looked up now, not taken from Check: it may have been staged, discarded or renamed since.
        const company = await companyMatch(rpc, record.company, record.website);
        const vertical = record.vertical ?? found.vertical ?? null;
        const gaps = dealGaps(record, { companyKnown: !!company.id, vertical: record.vertical }, found);
        if (company.clash || !date || gaps.length) {
          const note = company.clash ?? `Not found: ${gaps.join(", ") || "Date"}.`;
          await save(supabase, item.id, { status: "held", missing: gaps, note });
          outcomes.push({ id: item.id, label: item.label, status: "held", note });
          continue;
        }
        const notes: string[] = [...record.notes];
        const investors = [] as { name: string; firmId: string | null; lead: boolean }[];
        // Sent before: only the investors not staged with it then go now.
        const had = new Set(found.sent ?? []);
        for (const investor of record.investors.filter((entry) => (had.size ? !!entry.firmId && !had.has(entry.firmId) : true))) {
          // An investor the database doesn't hold (held back, or not approved yet) stays out of the round:
          // by name it could be tied to another firm of the same name. Check adds it once it is in.
          if (!allowed(investor.firmId)) notes.push(`${investor.name} is no longer approved in live matching: left out.`);
          else if (investor.firmId && !(await firmKnown(rpc, investor.firmId))) notes.push(`${investor.name} (${investor.firmId}) isn't in the Funds Database, so it is left out of the round for now.`);
          else investors.push(investor);
        }
        if (!investors.some((investor) => investor.firmId)) {
          const note = "None of this round's investors is in the Funds Database yet: it goes in once one is.";
          await save(supabase, item.id, { status: "held", note });
          outcomes.push({ id: item.id, label: item.label, status: "held", note });
          continue;
        }
        const amount = record.amount ?? found.amount ?? null;
        const currency = record.amount ? record.currency : (found.currency ?? null);
        const fields: Record<string, string> = {};
        if (vertical) fields.Vertical = vertical;
        if (record.description) fields.Description = record.description;
        const where = [record.sources[0] ? shortUrl(record.sources[0]) : null, found.source && found.date ? `date: ${found.source}` : null].filter(Boolean).join("; ");
        const result = await addDeal(rpc, actor, {
          company: { name: record.company, website: record.website, companyId: company.id, fields: Object.keys(fields).length ? fields : undefined },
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
        const sent = Array.from(new Set([...(found.sent ?? []), ...investors.map((investor) => investor.firmId).filter((id): id is string => !!id)]));
        const note = ["Staged.", ...notes, ...(result.notes ?? [])].join(" ").slice(0, 2000);
        await save(supabase, item.id, { status: "staged", missing: [], note, found: { ...found, sent }, batch_ids: [...item.batchIds, result.batchId], staged_at: stagedAt });
        outcomes.push({ id: item.id, label: item.label, status: "staged", note });
      } catch (err) {
        // Whether anything was staged is unknown: the item is held for a person, not sent again by itself.
        const note = `The send stopped with an error (${errorText(err).slice(0, 160)}). Check puts it back in the queue; sending it again is safe (what is already staged is found, not added twice).`;
        await save(supabase, item.id, { status: "held", note }).catch(() => null);
        outcomes.push({ id: item.id, label: item.label, status: "held", note });
        return { ok: true, value: { outcomes, left: 0, waiting } };
      }
    }
    // After investors, every ready round is still to come (those that waited for them are free next round).
    const roundsReady = ready.length - firmsFirst.length;
    return { ok: true, value: { outcomes, left: queue.length - batch.length + (firmsFirst.length ? roundsReady : 0), waiting: firmsFirst.length ? 0 : waiting } };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}
