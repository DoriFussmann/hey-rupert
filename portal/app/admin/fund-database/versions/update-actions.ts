"use server";

import { revalidatePath } from "next/cache";
import { isClaudeConfigured } from "@/lib/anthropic";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { loadPrompt } from "@/lib/prompts-server";
import { dbVersionPath } from "@/lib/fund-db-versions";
import { enrichFirm, extractLines, mapHeaders } from "@/lib/fund-db/ai-server";
import {
  UPDATE_AI_LINES,
  UPDATE_AI_TEXT_CHARS,
  UPDATE_MAX_BYTES,
  UPDATE_MAX_LINES,
  cleanLine,
  readIntake,
  tableToLines,
  textToTable,
  type ColumnMap,
} from "@/lib/fund-db/intake";
import {
  applyEnrichment,
  buildIndex,
  buildRows,
  enrichTargets,
  nextVersion,
  rowsMissingKey,
  scanLines,
  versionProblems,
  type DbHealth,
  type EnrichScope,
  type UpdateLine,
} from "@/lib/fund-db/scan";
import { FIRM_COLUMNS, FUND_COLUMNS, hasRecordType, type HeaderTarget, type LineValues } from "@/lib/fund-db/schema";
import { buildOverview, type DbOverview } from "@/lib/fund-db/overview";
import { loadDirectory, loadIndex, loadOverview, loadVersionTable, loadVersions, saveIndex, saveOverview } from "@/lib/fund-db/store-server";
import {
  directoryDeals,
  directoryFacets,
  groupRounds,
  searchContacts,
  searchFirms,
  suggest,
  type ContactFilters,
  type DealRound,
  type DirContact,
  type DirFirm,
  type DirectoryFacets,
  type FirmFilters,
} from "@/lib/fund-db/directory";
import { readSheet, rowsDigest, writeWorkbook } from "@/lib/fund-db/workbook";
import { FUND_DB_BUCKET } from "@/lib/match/shared";
import { createServiceClient } from "@/lib/supabase/admin";

// Update the DB: reading dropped or pasted contacts into the Fund Database's
// schema, and adding them as a new version file. This works on the version
// workbooks only. It never reads or writes the data matching runs on.

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PAGE = "/admin/fund-database/versions";
/** Firms looked up per request, side by side. */
const ENRICH_BATCH = 4;

async function requireAdmin() {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return { ok: false as const, error: "You do not have permission to do that." };
  if (!isServiceRoleConfigured()) return { ok: false as const, error: "Service role key is not configured." };
  return { ok: true as const, supabase: createServiceClient(), email: user.email ?? null };
}

type OpenUpdate = {
  id: string;
  source: string;
  baseLabel: string;
  lines: UpdateLine[];
  enrich: Record<string, { scope: EnrichScope; ok: boolean; note: string }>;
};

async function openUpdate(supabase: ReturnType<typeof createServiceClient>, id: string): Promise<Result<{ update: OpenUpdate }>> {
  const { data, error } = await supabase
    .from("fund_db_updates")
    .select("id, source, base_label, lines, enrich")
    .eq("id", id)
    .eq("status", "open")
    .maybeSingle();
  if (error) return { ok: false, error: `The update could not be read: ${error.message}.` };
  if (!data) return { ok: false, error: "That update is no longer open. Reload the page." };
  return {
    ok: true,
    update: {
      id: String(data.id),
      source: String(data.source),
      baseLabel: String(data.base_label),
      lines: (data.lines ?? []) as UpdateLine[],
      enrich: (data.enrich ?? {}) as OpenUpdate["enrich"],
    },
  };
}

/** Reads a dropped file or pasted text into lines and opens an update for review. Nothing is added yet. */
export async function submitUpdate(form: FormData): Promise<Result<{ lines: number }>> {
  const access = await requireAdmin();
  if (!access.ok) return access;
  const supabase = access.supabase;
  const file = form.get("file");
  const pasted = String(form.get("text") ?? "");
  const hasFile = file instanceof File && file.size > 0;
  if (!hasFile && !pasted.trim()) return { ok: false, error: "Drop a file or paste some text first." };
  if (hasFile && file.size > UPDATE_MAX_BYTES) return { ok: false, error: "The file must be under 3 MB." };
  if (!hasFile && Buffer.byteLength(pasted) > UPDATE_MAX_BYTES) return { ok: false, error: "The pasted text must be under 3 MB." };

  const { versions, ready } = await loadVersions(supabase);
  if (!ready) return { ok: false, error: "Update the DB is not set up yet: supabase/fund_db_updates.sql has not been run." };
  const latest = versions[versions.length - 1];

  const { data: already } = await supabase.from("fund_db_updates").select("id").eq("status", "open").limit(1);
  if (already && already.length > 0) return { ok: false, error: "An update is already open. Add or discard it first." };

  // 1. The input as a table and as text.
  let table: string[][];
  let text: string;
  const inputName = hasFile ? file.name.slice(0, 200) : "Pasted text";
  if (hasFile && /\.xlsx$/i.test(file.name)) {
    const read = await readSheet(Buffer.from(await file.arrayBuffer()));
    if (!read.ok) return read;
    table = [read.table.header, ...read.table.rows];
    text = table.map((row) => row.join("\t")).join("\n");
  } else if (hasFile && !/\.(csv|tsv|txt)$/i.test(file.name)) {
    return { ok: false, error: "Use an .xlsx, .csv, .tsv or .txt file." };
  } else {
    text = hasFile ? await file.text() : pasted;
    table = textToTable(text);
  }
  if (table.length === 0) return { ok: false, error: "Nothing to read in that." };

  // 2. Lines in the schema: by header names where there are some, by AI where not.
  const intake = readIntake(table, text);
  let lines: LineValues[];
  let map: ColumnMap & { reader: "table" | "ai" };
  if (intake.kind === "table") {
    const unknown = intake.header.map((name, index) => (name.trim() && !intake.targets[index] ? index : -1)).filter((index) => index >= 0);
    let aiTargets: (HeaderTarget | null)[] = [];
    if (unknown.length > 0 && isClaudeConfigured()) {
      const answers = await mapHeaders(
        supabase,
        access.email,
        unknown.map((index) => intake.header[index]),
        intake.rows.slice(0, 5).map((row) => unknown.map((index) => row[index] ?? "")),
      );
      aiTargets = intake.header.map((_, index) => answers[unknown.indexOf(index)] ?? null);
    }
    const read = tableToLines(intake.header, intake.rows, intake.targets, aiTargets);
    lines = read.lines;
    map = { ...read.map, reader: "table" };
  } else {
    if (!isClaudeConfigured()) {
      return { ok: false, error: "No header row found, and AI reading is not configured. Add a header row (First Name, Work Email, Firm Name…)." };
    }
    if (intake.text.length > UPDATE_AI_TEXT_CHARS) {
      return { ok: false, error: "No header row found, and this is too long to read as free text. Add a header row (First Name, Work Email, Firm Name…)." };
    }
    const read = await extractLines(supabase, access.email, intake.text);
    if (!read.ok) return read;
    lines = read.lines;
    map = { used: [], ignored: [], reader: "ai" };
  }
  if (lines.length === 0) return { ok: false, error: "No contacts found in that." };
  if (lines.length > UPDATE_MAX_LINES) {
    return { ok: false, error: `That has ${lines.length.toLocaleString("en-US")} lines; an update takes up to ${UPDATE_MAX_LINES.toLocaleString("en-US")}.` };
  }

  // 3. The index of the latest version must exist before the review can show.
  const index = await loadIndex(supabase, latest.label);
  if (!index.ok) return index;
  if (index.index.health.missingColumns.length > 0) {
    return { ok: false, error: `v${latest.label}'s file lacks columns: ${index.index.health.missingColumns.join(", ")}.` };
  }

  const source = String(form.get("source") ?? "").replace(/\s+/g, " ").trim().slice(0, 80) || inputName.replace(/\.[a-z]+$/i, "");
  const { error } = await supabase.from("fund_db_updates").insert({
    input_name: inputName,
    source,
    base_label: latest.label,
    lines: lines.map((values) => ({ values })),
    column_map: map,
    created_by: access.email,
  });
  if (error) return { ok: false, error: `The update could not be saved: ${error.message}.` };
  revalidatePath(PAGE);
  return { ok: true, lines: lines.length };
}

/** Saves an edit to one line: its values, and whether it is taken. */
export async function saveUpdateLine(
  id: string,
  position: number,
  change: { values?: Record<string, string>; include?: boolean },
): Promise<Result<object>> {
  const access = await requireAdmin();
  if (!access.ok) return access;
  const found = await openUpdate(access.supabase, id);
  if (!found.ok) return found;
  const lines = found.update.lines;
  const line = lines[position];
  if (!Number.isInteger(position) || !line) return { ok: false, error: "Unknown line." };
  if (change.values) {
    const values = cleanLine(change.values);
    const ai = { ...(line.ai ?? {}) };
    // A value typed over an AI value is no longer AI's.
    for (const column of Object.keys(ai) as (keyof typeof ai)[]) if (values[column] !== line.values[column]) delete ai[column];
    // A new firm's fields are shared by its lines: a firm field changed here is cleared on the others, so this value counts.
    const index = await loadIndex(access.supabase, found.update.baseLabel);
    if (!index.ok) return index;
    const before = scanLines(lines, index.index).scans;
    const mine = before[position];
    if (mine.firm.kind === "new") {
      const key = mine.firm.key;
      for (const column of [...FIRM_COLUMNS, ...FUND_COLUMNS]) {
        if ((values[column] ?? "") === (mine.resolved[column] ?? "")) continue;
        for (const other of before) {
          if (other.index !== position && other.firm.kind === "new" && other.firm.key === key) {
            const cleared = { ...lines[other.index].values };
            delete cleared[column];
            lines[other.index] = { ...lines[other.index], values: cleared };
          }
        }
      }
    }
    lines[position] = { ...line, values, ai };
  }
  if (typeof change.include === "boolean") lines[position] = { ...lines[position], include: change.include };
  const { error } = await access.supabase.from("fund_db_updates").update({ lines }).eq("id", id).eq("status", "open");
  if (error) return { ok: false, error: `The line could not be saved: ${error.message}.` };
  revalidatePath(PAGE);
  return { ok: true };
}

/** Looks up the next few firms with AI. Call again while `remaining` is above zero. */
export async function enrichUpdateStep(
  id: string,
  scope: EnrichScope,
  /** Firms that failed earlier in this same run; they stay at the front of the list and are stepped over. */
  skip = 0,
): Promise<Result<{ remaining: number; filled: number; failed: number; failedNotes: string[] }>> {
  const access = await requireAdmin();
  if (!access.ok) return access;
  if (!isClaudeConfigured()) return { ok: false, error: "AI is not configured (ANTHROPIC_API_KEY)." };
  if (scope !== "required" && scope !== "all") return { ok: false, error: "Unknown scope." };
  const supabase = access.supabase;
  const found = await openUpdate(supabase, id);
  if (!found.ok) return found;
  const update = found.update;
  const index = await loadIndex(supabase, update.baseLabel);
  if (!index.ok) return index;

  const { scans } = scanLines(update.lines, index.index);
  // A firm already looked up at this scope (or the wider one) is not asked again. One whose lookup failed is.
  const pending = enrichTargets(scans, scope, UPDATE_AI_LINES, hasRecordType(index.index.header)).filter((target) => {
    const done = update.enrich[target.key];
    return !done || !done.ok || (done.scope === "required" && scope === "all");
  });
  // A firm that failed in this run is not retried within the same run: the client passes how many it has asked so far.
  const batch = pending.slice(skip, skip + ENRICH_BATCH);
  if (batch.length === 0) return { ok: true, remaining: 0, filled: 0, failed: 0, failedNotes: [] };

  // One prompt load (and one use recorded) per request, not per firm.
  const prompt = await loadPrompt(supabase, "fund_db_enrich", { purpose: "Update the DB: enrich firms", actor: access.email });
  if (!prompt.ok) return prompt;
  const answers = await Promise.all(batch.map((target) => enrichFirm(prompt.value, target, index.index.lists)));
  let lines = update.lines;
  const enrich = { ...update.enrich };
  let filled = 0;
  let failed = 0;
  const failedNotes: string[] = [];
  batch.forEach((target, position) => {
    const answer = answers[position];
    if (!answer.ok) {
      failed += 1;
      enrich[target.key] = { scope, ok: false, note: answer.error.slice(0, 200) };
      failedNotes.push(`${target.firm["Firm Name"] || target.key}: ${answer.error.slice(0, 120)}`);
      return;
    }
    const source = answer.searched ? `AI · ${answer.answer.source}` : "AI · no web search";
    lines = applyEnrichment(lines, target, { ...answer.answer, source });
    filled += 1;
    enrich[target.key] = { scope, ok: true, note: source };
  });
  const { error } = await supabase.from("fund_db_updates").update({ lines, enrich }).eq("id", id).eq("status", "open");
  if (error) return { ok: false, error: `The AI results could not be saved: ${error.message}.` };
  revalidatePath(PAGE);
  return { ok: true, remaining: Math.max(0, pending.length - skip - batch.length), filled, failed, failedNotes };
}

export async function discardUpdate(id: string): Promise<Result<object>> {
  const access = await requireAdmin();
  if (!access.ok) return access;
  const { error } = await access.supabase
    .from("fund_db_updates")
    .update({ status: "discarded", closed_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", "open");
  if (error) return { ok: false, error: `The update could not be discarded: ${error.message}.` };
  revalidatePath(PAGE);
  return { ok: true };
}

/**
 * Adds the update's ready lines to the database as a new version: the latest
 * workbook plus the new records, written, read back and checked before it is
 * kept. If any check fails nothing is saved.
 */
export async function applyUpdate(id: string): Promise<Result<{ label: string; added: number }>> {
  const access = await requireAdmin();
  if (!access.ok) return access;
  const supabase = access.supabase;
  const found = await openUpdate(supabase, id);
  if (!found.ok) return found;
  const update = found.update;

  const { versions, ready } = await loadVersions(supabase);
  if (!ready) return { ok: false, error: "Update the DB is not set up yet." };
  const latest = versions[versions.length - 1];
  if (latest.label !== update.baseLabel) {
    return { ok: false, error: `The database moved on to v${latest.label} since this update was read. Discard it and submit again.` };
  }

  // 1. The latest version, from its own file.
  const loaded = await loadVersionTable(supabase, latest.label);
  if (!loaded.ok) return loaded;
  const table = loaded.table;
  const baseIndex = buildIndex(latest.label, table);
  if (baseIndex.health.missingColumns.length > 0) {
    return { ok: false, error: `v${latest.label}'s file lacks columns: ${baseIndex.health.missingColumns.join(", ")}.` };
  }
  if (table.rows.length !== latest.records) {
    return {
      ok: false,
      error: `v${latest.label}'s file has ${table.rows.length.toLocaleString("en-US")} records; the version says ${latest.records.toLocaleString("en-US")}. Nothing was added.`,
    };
  }

  // 2. The new records.
  const { scans } = scanLines(update.lines, baseIndex);
  const next = nextVersion(latest.label, scans.filter((scan) => scan.included).length);
  const built = buildRows(scans, baseIndex, next.label, update.source);
  const added = built.rows.length;
  if (added === 0) return { ok: false, error: "No line is ready to add." };

  // 3. Write, read back, check.
  const base = {
    header: table.header,
    records: table.rows.length,
    duplicateEmails: baseIndex.health.duplicateEmails,
    digest: rowsDigest(table.rows, table.rows.length),
  };
  const workbook = await writeWorkbook({ header: table.header, rows: table.rows.concat(built.rows) });
  table.rows.length = 0; // The read-back below is the copy that counts.
  const back = await readSheet(workbook);
  if (!back.ok) return { ok: false, error: `The new version could not be read back. Nothing was added. ${back.error}` };
  const writtenIndex = buildIndex(next.label, back.table);
  const problems = versionProblems({
    base,
    written: {
      header: back.table.header,
      records: back.table.rows.length,
      duplicateEmails: writtenIndex.health.duplicateEmails,
      baseDigest: rowsDigest(back.table.rows, base.records),
      newRowsMissingKey: rowsMissingKey(back.table.header, back.table.rows.slice(base.records)),
    },
    added,
  });
  if (problems.length > 0) return { ok: false, error: `The new version failed its check, so nothing was added. ${problems.join(" ")}` };

  // 4. Keep it: the file first, then its row. A version label can exist once.
  const path = dbVersionPath(next.label);
  const upload = () => supabase.storage.from(FUND_DB_BUCKET).upload(path, workbook, { contentType: XLSX, upsert: false });
  let stored = await upload();
  if (stored.error && /exist|duplicate/i.test(stored.error.message)) {
    // A file with no version row is what an Add that died midway left behind: it is not a version, so it is replaced.
    const { data: row, error: rowError } = await supabase.from("fund_db_file_versions").select("label").eq("label", next.label).maybeSingle();
    if (!rowError && !row) {
      await supabase.storage.from(FUND_DB_BUCKET).remove([path]);
      stored = await upload();
    }
  }
  if (stored.error) return { ok: false, error: `v${next.label} could not be stored: ${stored.error.message}. Nothing was added.` };
  const contacts = added - built.overviews;
  const what =
    `${contacts.toLocaleString("en-US")} record${contacts === 1 ? "" : "s"} from ${update.source}` +
    (built.newFirms > 0
      ? ` (${built.newFirms.toLocaleString("en-US")} new firm${built.newFirms === 1 ? "" : "s"}` +
        (built.overviews > 0 ? `, each with its Overview row).` : ").")
      : ".");
  const { data: last } = await supabase.from("fund_db_file_versions").select("seq").order("seq", { ascending: false }).limit(1).maybeSingle();
  const inserted = await supabase.from("fund_db_file_versions").insert({
    label: next.label,
    seq: Number(last?.seq ?? versions.length) + 1,
    kind: next.kind,
    change: "Records added",
    what,
    records: back.table.rows.length,
    origin: "update",
    source: update.source,
    created_by: access.email,
  });
  if (inserted.error) {
    await supabase.storage.from(FUND_DB_BUCKET).remove([path]);
    return { ok: false, error: `v${next.label} could not be recorded: ${inserted.error.message}. Nothing was added.` };
  }
  // From here the version exists; the rest is bookkeeping.
  await saveIndex(supabase, writtenIndex);
  await saveOverview(supabase, buildOverview(next.label, back.table));
  await supabase
    .from("fund_db_updates")
    .update({ status: "applied", result_label: next.label, closed_at: new Date().toISOString() })
    .eq("id", id);
  revalidatePath(PAGE);
  return { ok: true, label: next.label, added };
}

/** Reads the latest version's file again and reports what it holds. */
export async function checkDatabase(): Promise<Result<{ label: string; health: DbHealth; expected: number }>> {
  const access = await requireAdmin();
  if (!access.ok) return access;
  const { versions } = await loadVersions(access.supabase);
  const latest = versions[versions.length - 1];
  const index = await loadIndex(access.supabase, latest.label, true);
  if (!index.ok) return index;
  return { ok: true, label: latest.label, health: index.index.health, expected: latest.records };
}

/** DB Overview: the counts of the latest version. Counted from its file the first time (up to a minute). */
export async function loadDbOverview(): Promise<Result<{ overview: DbOverview }>> {
  const access = await requireAdmin();
  if (!access.ok) return access;
  const { versions } = await loadVersions(access.supabase);
  return loadOverview(access.supabase, versions[versions.length - 1].label);
}

// ---------------------------------------------------------------------------
// DB Overview search: funds, contacts and deals of the latest version.

async function latestDirectory() {
  const access = await requireAdmin();
  if (!access.ok) return access;
  const { versions } = await loadVersions(access.supabase);
  return loadDirectory(access.supabase, versions[versions.length - 1].label);
}

const SEARCH_LIMIT = 50;
const text = (value: unknown, max = 200) => String(value ?? "").slice(0, max);
function cleanFilters(filters: unknown): Record<string, string> {
  const clean: Record<string, string> = {};
  if (filters && typeof filters === "object") {
    for (const [key, value] of Object.entries(filters as Record<string, unknown>).slice(0, 20)) {
      if (typeof value === "string" && value) clean[key.slice(0, 40)] = value.slice(0, 200);
    }
  }
  return clean;
}

/** The values each filter offers. */
export async function loadDbFacets(): Promise<Result<{ label: string; facets: DirectoryFacets; firms: number; contacts: number }>> {
  const loaded = await latestDirectory();
  if (!loaded.ok) return loaded;
  const { directory } = loaded;
  return { ok: true, label: directory.label, facets: directoryFacets(directory), firms: directory.firms.length, contacts: directory.contacts.length };
}

export async function searchDbFirms(input: { query: string; filters: FirmFilters }): Promise<Result<{ total: number; rows: DirFirm[] }>> {
  const loaded = await latestDirectory();
  if (!loaded.ok) return loaded;
  return { ok: true, ...searchFirms(loaded.directory, text(input?.query), cleanFilters(input?.filters) as FirmFilters, SEARCH_LIMIT) };
}

export async function searchDbContacts(input: { query: string; filters: ContactFilters }): Promise<Result<{ total: number; rows: DirContact[] }>> {
  const loaded = await latestDirectory();
  if (!loaded.ok) return loaded;
  return { ok: true, ...searchContacts(loaded.directory, text(input?.query), cleanFilters(input?.filters) as ContactFilters, SEARCH_LIMIT) };
}

export async function suggestDb(input: { kind: "firms" | "contacts"; query: string }): Promise<Result<{ names: string[] }>> {
  const loaded = await latestDirectory();
  if (!loaded.ok) return loaded;
  return { ok: true, names: suggest(loaded.directory, input?.kind === "contacts" ? "contacts" : "firms", text(input?.query, 100)) };
}

/** A fund with all its contacts, and the rounds it took part in with their other investors. */
export async function loadDbFirm(firmId: string): Promise<Result<{ firm: DirFirm; contacts: DirContact[]; rounds: DealRound[] }>> {
  const loaded = await latestDirectory();
  if (!loaded.ok) return loaded;
  const id = text(firmId, 60);
  const firm = loaded.directory.firms.find((item) => item.id === id);
  if (!firm) return { ok: false, error: "That fund is not in this version." };
  return {
    ok: true,
    firm,
    contacts: loaded.directory.contacts.filter((contact) => contact.firmId === id),
    rounds: groupRounds(directoryDeals(loaded.directory)).filter((round) => round.investors.some((investor) => investor.firmId === id)),
  };
}

/** Every round of the latest version, one row per company and round with all its investors, newest first. */
export async function loadDbDeals(): Promise<Result<{ rounds: DealRound[] }>> {
  const loaded = await latestDirectory();
  if (!loaded.ok) return loaded;
  return { ok: true, rounds: groupRounds(directoryDeals(loaded.directory)) };
}
