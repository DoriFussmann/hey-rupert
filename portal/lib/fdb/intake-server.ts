import "server-only";

import { randomUUID } from "node:crypto";
import { callClaudeAgent } from "@/lib/anthropic";
import { parseCsv } from "@/lib/csv";
import {
  ALL_FIELDS,
  INTAKE_MAX_ROWS,
  aliasMapping,
  audit,
  cleanRules,
  contentDiff,
  MAX_TABS,
  headerOverlap,
  oneTodoMarkdown,
  todoMarkdown,
  verdictLine,
  keysOf,
  kindOf,
  profileOf,
  REFERENCE_FIELDS,
  readRecords,
  referenceLists,
  referenceMarkdown,
  sameReading,
  tabParts,
  versionDelta,
  tidySheet,
  withCheckColumn,
  withoutRows,
  type Audit,
  type Delta,
  type FileStatus,
  type Known,
  type Mapping,
  type Profile,
  type Rec,
  type Rules,
  type Task,
  type TodoItem,
  type Verdict,
} from "@/lib/fdb/intake";
import type { SectorLists } from "@/lib/fdb/lists";
import type { SendState } from "@/lib/fdb/intake-send";
import { formLists } from "@/lib/fdb/read-server";
import { FdbError, storageFiles, supabaseRpc, type ServiceClient } from "@/lib/fdb/server";
import { FUND_DB_BUCKET } from "@/lib/match/shared";
import { readBook, writeBook, type Book, type Sheet } from "@/lib/fdb/workbook";
import { promptSystem } from "@/lib/prompts";
import { loadPrompt } from "@/lib/prompts-server";

// Materials: the stored files, their scans and their to-do lists. Reads the
// Funds Database; writes only the fdb_intake_ tables and the intake/ folder.

export const INTAKE_FOLDER = "intake";
/** `done_by` of a tick the audit made itself. */
export const AUDIT = "audit";
export const INTAKE_SQL_NOTE = "Materials is not set up yet: run supabase/fdb_intake.sql.";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export const BEING_SENT = "This file is being sent to the database: finish or discard that first.";
/** True while a send is under way (rows staged, not yet published): the file must not change under it. */
export function sending(file: { send: SendState | null }): boolean {
  return file.send?.state === "staging" || file.send?.state === "staged";
}

export type Summary = { what: string; fits: string; notes: string[] };
export type Scan = { profile: Profile; verdict: Verdict; at: string; delta?: Delta };
export type FileRow = {
  id: string;
  title: string;
  source: string;
  note: string;
  status: FileStatus;
  mapping: Mapping | null;
  rules: Rules;
  summary: Summary | null;
  latest: number;
  sentVersion: string | null;
  /** A send to the database, running or done. */
  send: SendState | null;
  createdAt: string;
  updatedAt: string;
};
export type VersionRow = { id: string; n: number; fileName: string; path: string; bytes: number; note: string; scan: Scan | null; createdBy: string | null; createdAt: string };
export type TaskRow = Omit<Task, "count" | "rows" | "how"> & { id: number; how: string; rows: Task["rows"]; firstCount: number; openCount: number; done: boolean; doneAt: string | null; doneBy: string | null };

function fail(message: string | undefined): never {
  throw new FdbError(/does not exist|schema cache|Could not find/i.test(message ?? "") ? INTAKE_SQL_NOTE : `Materials: ${message ?? "unknown error"}`);
}

function fileOf(row: Record<string, unknown>): FileRow {
  return {
    id: String(row.id),
    title: String(row.title ?? ""),
    source: String(row.source ?? ""),
    note: String(row.note ?? ""),
    status: String(row.status ?? "new") as FileStatus,
    mapping: (row.mapping as Mapping | null) ?? null,
    rules: cleanRules(row.rules),
    summary: (row.summary as Summary | null) ?? null,
    latest: Number(row.latest ?? 0),
    sentVersion: (row.sent_version as string | null) ?? null,
    send: (row.sent_result as SendState | null) ?? null,
    createdAt: String(row.created_at ?? ""),
    updatedAt: String(row.updated_at ?? ""),
  };
}

function versionOf(row: Record<string, unknown>): VersionRow {
  return {
    id: String(row.id),
    n: Number(row.n),
    fileName: String(row.file_name ?? ""),
    path: String(row.path ?? ""),
    bytes: Number(row.bytes ?? 0),
    note: String(row.note ?? ""),
    scan: (row.scan as Scan | null) ?? null,
    createdBy: (row.created_by as string | null) ?? null,
    createdAt: String(row.created_at ?? ""),
  };
}

export async function intakeReady(supabase: ServiceClient): Promise<boolean> {
  const { error } = await supabase.from("fdb_intake_files").select("id").limit(1);
  return !error;
}

export type FileListItem = FileRow & { verdict: Verdict | null; openTasks: number; doneTasks: number; fileName: string | null };

export async function listFiles(supabase: ServiceClient): Promise<FileListItem[]> {
  const files = await supabase.from("fdb_intake_files").select("*").order("updated_at", { ascending: false }).limit(500);
  if (files.error) fail(files.error.message);
  const rows = (files.data ?? []).map(fileOf);
  if (!rows.length) return [];
  const ids = rows.map((file) => file.id);
  // Read in pages: the API returns at most 1,000 rows a call.
  const pages = async (table: "fdb_intake_versions" | "fdb_intake_tasks", columns: string) => {
    const out: Record<string, unknown>[] = [];
    for (let from = 0; ; from += 1000) {
      const page = await supabase.from(table).select(columns).in("file_id", ids).order("id").range(from, from + 999);
      if (page.error) fail(page.error.message);
      out.push(...((page.data ?? []) as unknown as Record<string, unknown>[]));
      if ((page.data ?? []).length < 1000) return out;
    }
  };
  const [versions, tasks] = await Promise.all([pages("fdb_intake_versions", "file_id, n, file_name, scan"), pages("fdb_intake_tasks", "file_id, blocking, open_count, done")]);
  return rows.map((file) => {
    const latest = versions.find((version) => version.file_id === file.id && Number(version.n) === file.latest);
    const own = tasks.filter((task) => task.file_id === file.id && task.blocking);
    return {
      ...file,
      verdict: ((latest?.scan as Scan | null) ?? null)?.verdict ?? null,
      fileName: latest ? String(latest.file_name) : null,
      openTasks: own.filter((task) => Number(task.open_count) > 0).length,
      doneTasks: own.filter((task) => task.done).length,
    };
  });
}

export async function loadFile(supabase: ServiceClient, id: string): Promise<{ file: FileRow; versions: VersionRow[]; tasks: TaskRow[] } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [file, versions, tasks] = await Promise.all([
    supabase.from("fdb_intake_files").select("*").eq("id", id).maybeSingle(),
    supabase.from("fdb_intake_versions").select("*").eq("file_id", id).order("n", { ascending: false }),
    supabase.from("fdb_intake_tasks").select("*").eq("file_id", id).order("seq"),
  ]);
  if (file.error) fail(file.error.message);
  if (!file.data) return null;
  if (versions.error) fail(versions.error.message);
  if (tasks.error) fail(tasks.error.message);
  return {
    file: fileOf(file.data),
    versions: (versions.data ?? []).map(versionOf),
    tasks: (tasks.data ?? []).map((row) => {
      const detail = (row.detail ?? {}) as { how?: string; rows?: Task["rows"] };
      return {
        id: Number(row.id),
        key: String(row.key),
        title: String(row.title),
        blocking: !!row.blocking,
        unit: String(row.unit) as Task["unit"],
        removable: !!row.removable,
        how: String(detail.how ?? ""),
        rows: Array.isArray(detail.rows) ? detail.rows : [],
        firstCount: Number(row.first_count ?? 0),
        openCount: Number(row.open_count ?? 0),
        done: !!row.done,
        doneAt: (row.done_at as string | null) ?? null,
        doneBy: (row.done_by as string | null) ?? null,
      };
    }),
  };
}

/** A stored file as sheets of text cells. */
export async function readStored(supabase: ServiceClient, version: { path: string; fileName: string }): Promise<Book> {
  const bytes = await storageFiles(supabase).get(version.path);
  if (/\.xlsx$/i.test(version.fileName)) {
    const book = await readBook(bytes, { raw: true });
    return Object.fromEntries(Object.entries(book).map(([name, sheet]) => [name, tidySheet(sheet!)]));
  }
  // Blank lines are kept (the header is the first line with text), so row numbers are the file's.
  const lines = parseCsv(bytes.toString("utf8"), true);
  const start = lines.findIndex((row) => row.some((cell) => cell.trim() !== ""));
  if (start < 0) return {};
  const header = lines[start].map((cell) => cell.trim());
  while (header.length && header[header.length - 1] === "") header.pop();
  return { Sheet1: tidySheet({ header, rows: lines.slice(start + 1).map((row) => header.map((_, index) => (row[index]?.trim() ? row[index].trim() : null))) }) };
}

function sheetNames(book: Book): { name: string; rows: number }[] {
  return Object.entries(book).filter(([, sheet]) => sheet && sheet.header.some(Boolean)).map(([name, sheet]) => ({ name, rows: sheet!.rows.length }));
}

/** The tab to read: the mapping's when the file still has it, else the one with the most rows. */
function pickSheet(book: Book, wanted?: string | null): { name: string; sheet: Sheet } | null {
  const names = sheetNames(book);
  if (!names.length) return null;
  const name = wanted && book[wanted] ? wanted : [...names].sort((a, b) => b.rows - a.rows)[0].name;
  return { name, sheet: book[name]! };
}

/** The mapping for a sheet: saved columns kept for headers the file still has (whatever the tab is called now), aliases for the rest. */
function mappingFor(name: string, sheet: Sheet, saved: Mapping | null): Mapping {
  const alias = aliasMapping(sheet.header);
  const columns: Record<string, string | null> = {};
  for (const header of sheet.header.filter(Boolean)) {
    const kept = saved && header in saved.columns ? saved.columns[header] : undefined;
    const field = kept !== undefined ? kept : alias[header];
    columns[header] = field && ALL_FIELDS.includes(field) ? field : null;
  }
  return { sheet: name, columns };
}

function sampleText(book: Book): string {
  const cut = (cell: string | null) => String(cell ?? "").replace(/[\t\r\n]+/g, " ").slice(0, 60);
  return sheetNames(book)
    .slice(0, 5)
    .map(({ name, rows }) => {
      const sheet = book[name]!;
      return [`Tab: ${name} (${rows} rows)`, sheet.header.map(cut).join("\t"), ...sheet.rows.slice(0, 12).map((row) => row.map(cut).join("\t"))].join("\n");
    })
    .join("\n\n");
}

/** One AI call: which tab, what each column means, and what the file is. */
async function aiScan(supabase: ServiceClient, book: Book, actor: string): Promise<{ ok: true; mapping: Mapping; summary: Summary } | { ok: false; error: string }> {
  const prompt = await loadPrompt(supabase, "fdb_intake_scan", { purpose: "Funds Database: scan a material", actor });
  if (!prompt.ok) return { ok: false, error: prompt.error };
  const names = sheetNames(book);
  const guess = Object.fromEntries(names.slice(0, 5).map(({ name }) => [name, aliasMapping(book[name]!.header)]));
  const result = await callClaudeAgent<{ sheet?: string; columns?: { header?: string; field?: string }[]; what?: string; fits?: string; notes?: string[] }>({
    system: promptSystem(prompt.value),
    content: [
      {
        type: "text",
        text: `Database fields: ${ALL_FIELDS.join(" | ")}\n\nFirst guess (tab → column → field):\n${JSON.stringify(guess)}\n\nInput:\n<input>\n${sampleText(book)}\n</input>`,
      },
    ],
    tool: {
      name: "scan",
      description: "The tab holding the records, each of its columns' database field, and what the file is.",
      input_schema: {
        type: "object",
        properties: {
          sheet: { type: "string", description: "The tab's name, exactly as given." },
          columns: {
            type: "array",
            description: "One entry per column of that tab.",
            items: { type: "object", properties: { header: { type: "string" }, field: { type: "string", description: "A database field from the list, or an empty string when none fits." } }, required: ["header", "field"] },
          },
          what: { type: "string" },
          fits: { type: "string" },
          notes: { type: "array", items: { type: "string" } },
        },
        required: ["sheet", "columns", "what", "fits"],
      },
    },
    maxTokens: 4000,
    timeoutMs: 90_000,
  });
  if (!result.ok) return { ok: false, error: result.reason };
  const picked = pickSheet(book, result.input.sheet);
  if (!picked) return { ok: false, error: "No tab with rows." };
  const base = mappingFor(picked.name, picked.sheet, null);
  const used = new Set<string>();
  const columns: Record<string, string | null> = {};
  const said = new Map((result.input.columns ?? []).map((column) => [String(column.header ?? "").trim(), String(column.field ?? "").trim()]));
  for (const header of Object.keys(base.columns)) {
    const field = said.has(header) ? (ALL_FIELDS.includes(said.get(header)!) ? said.get(header)! : null) : base.columns[header];
    const joinable = field === "Stage" || field === "Geography" || field === "Investors" || field === "Industry (self-declared)" || field === "Vertical (self-declared)" || field === "Financing" || field === "Lead Investors";
    columns[header] = field && used.has(field) && !joinable ? null : field;
    if (field) used.add(field);
  }
  const text = (value: unknown, max: number) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  return {
    ok: true,
    mapping: { sheet: picked.name, columns },
    summary: { what: text(result.input.what, 400), fits: text(result.input.fits, 400), notes: (Array.isArray(result.input.notes) ? result.input.notes : []).map((note) => text(note, 300)).filter(Boolean).slice(0, 4) },
  };
}

export async function loadKnown(supabase: ServiceClient, keys: ReturnType<typeof keysOf>): Promise<Known> {
  const data = (await supabaseRpc(supabase)("fdb_intake_match", {
    p_firm_ids: keys.firmIds,
    p_domains: keys.domains,
    p_names: keys.names,
    p_emails: keys.emails,
    p_company_domains: keys.companyDomains,
    p_company_names: keys.companyNames,
    p_people: keys.people,
  })) as Partial<Known> | null;
  return {
    firms: (data?.firms ?? []).map((firm) => ({ ...firm, contacts: Number(firm.contacts ?? 0) })),
    contacts: data?.contacts ?? [],
    companies: data?.companies ?? [],
    people: data?.people ?? [],
  };
}

async function closedLists(supabase: ServiceClient): Promise<Partial<Record<string, string[]>>> {
  const lists = await formLists(supabase);
  // The four closed lists, and the three where a new value is allowed but shown.
  const byField: Record<string, string[]> = {
    "Type of Firm": lists.type,
    Stage: lists.stage,
    Financing: lists.financing,
    Region: lists.region,
    Geography: lists.geography,
    "Industry (self-declared)": lists.industry,
    "Vertical (self-declared)": lists.vertical,
  };
  // Facets can hold combined cells ("Seed; Series A"): the list is their parts.
  return Object.fromEntries(Object.entries(byField).map(([field, values]) => [field, Array.from(new Set(values.flatMap((value) => value.split(";").map((part) => part.trim())).filter(Boolean)))]));
}

/** Reads the version and audits it against the database. Writes nothing. */
export async function auditVersion(
  supabase: ServiceClient,
  file: Pick<FileRow, "mapping" | "rules">,
  version: Pick<VersionRow, "path" | "fileName">,
  mappingOverride?: Mapping,
  rowsKept?: number,
): Promise<{ book: Book; sheet: Sheet; mapping: Mapping; profile: Profile; result: Audit; records: Rec[] }> {
  const book = await readStored(supabase, version);
  const picked = pickSheet(book, (mappingOverride ?? file.mapping)?.sheet);
  if (!picked) throw new FdbError("The file has no rows to read (a header row and at least one row are needed).");
  if (picked.sheet.rows.length > INTAKE_MAX_ROWS) throw new FdbError(`The tab has ${picked.sheet.rows.length.toLocaleString("en-US")} rows; the most a file can hold here is ${INTAKE_MAX_ROWS.toLocaleString("en-US")}. Split it.`);
  const mapping = mappingOverride ?? mappingFor(picked.name, picked.sheet, file.mapping);
  const records = readRecords(picked.sheet, mapping);
  const deals = kindOf(mapping.columns) === "deals";
  const [known, lists, sectors] = await Promise.all([
    loadKnown(supabase, keysOf(records)),
    deals ? Promise.resolve({}) : closedLists(supabase),
    deals ? (supabaseRpc(supabase)("fdb_sector_lists", { p_for: "company" }) as Promise<SectorLists>) : Promise.resolve(null),
  ]);
  const result = audit(records, mapping, known, file.rules, lists, sectors, rowsKept);
  const others = sheetNames(book).filter((entry) => entry.name !== picked.name);
  return { book, sheet: picked.sheet, mapping, profile: profileOf(picked.name, picked.sheet, mapping, others), result, records };
}

/**
 * Scans the file's latest version: maps the columns (AI on request, or when
 * the file has no mapping yet), audits every row, and saves the scan, the
 * to-do list and the file's status.
 */
export async function scanFile(
  supabase: ServiceClient,
  fileId: string,
  actor: string,
  options: { ai?: boolean; mapping?: Mapping; sameFileOnly?: boolean } = {},
): Promise<{ verdict: Verdict; aiNote: string | null; delta: Delta | null }> {
  const loaded = await loadFile(supabase, fileId);
  if (!loaded) throw new FdbError("Unknown file.");
  const { file, versions, tasks } = loaded;
  const version = versions[0];
  if (!version) throw new FdbError("The file has no version yet.");
  if (sending(file)) throw new FdbError(BEING_SENT);
  let mapping = options.mapping;
  let summary = file.summary;
  let aiNote: string | null = null;
  if (!mapping && (options.ai || !file.mapping)) {
    const read = await aiScan(supabase, await readStored(supabase, version), actor);
    if (read.ok) {
      mapping = read.mapping;
      summary = read.summary;
    } else aiNote = `The AI reading didn't run (${read.error}); the columns were matched by their names only.`;
  }
  const audited = await auditVersion(supabase, file, version, mapping);
  // A new version with mostly other columns is probably another file: it belongs in a material of its own.
  const earlier = versions[1]?.scan?.profile.columns.map((column) => column.header);
  if (options.sameFileOnly && earlier) {
    const now = audited.profile.columns.map((column) => column.header);
    const share = headerOverlap(earlier, now);
    if (share < 0.5) throw new DifferentFileError(`Only ${Math.round(share * 100)}% of this file's columns match version ${versions[1].n} of “${file.title}”.`);
  }
  const at = new Date().toISOString();
  // The first audit of a new version says what it changed; later audits of the same version keep that.
  const fresh = !version.scan && version.n > 1 && !!versions[1]?.scan;
  // A to-do that disappears is done only if the file is still read the same way.
  const trusted = sameReading(file.mapping, (version.scan ?? versions[1]?.scan)?.verdict.kind, audited.mapping);
  const delta = fresh
    ? versionDelta(versions[1].n, tasks.map((task) => ({ key: task.key, title: task.title, blocking: task.blocking, count: task.openCount })), audited.result.tasks, versions[1].scan!.verdict.ok, audited.result.verdict, trusted)
    : (version.scan?.delta ?? null);
  // And what else differs from the file before it, whatever the to-dos asked: rows gone, values replaced or emptied.
  if (fresh && delta) {
    try {
      const earlierBook = await readStored(supabase, versions[1]);
      const earlierSheet = pickSheet(earlierBook, file.mapping?.sheet);
      if (earlierSheet) delta.content = contentDiff(readRecords(earlierSheet.sheet, mappingFor(earlierSheet.name, earlierSheet.sheet, file.mapping)), audited.records, audited.result.verdict.kind);
    } catch {
      // The comparison is extra: the audit stands without it.
    }
  }
  const scan: Scan = { profile: audited.profile, verdict: audited.result.verdict, at, ...(delta ? { delta } : {}) };
  const saved = await supabase.from("fdb_intake_versions").update({ scan }).eq("id", version.id);
  if (saved.error) fail(saved.error.message);

  const before = new Map(tasks.map((task) => [task.key, task]));
  const found = audited.result.tasks;
  if (found.length) {
    const upsert = await supabase.from("fdb_intake_tasks").upsert(
      found.map((task, index) => ({
        file_id: fileId,
        key: task.key,
        seq: index,
        title: task.title,
        blocking: task.blocking,
        unit: task.unit,
        removable: task.removable,
        detail: { how: task.how, rows: task.rows },
        first_count: before.get(task.key)?.firstCount || task.count,
        open_count: task.count,
        updated_at: at,
      })),
      { onConflict: "file_id,key" },
    );
    if (upsert.error) fail(upsert.error.message);
  }
  const gone = tasks.filter((task) => !found.some((entry) => entry.key === task.key));
  const cleared = gone.filter((task) => task.openCount > 0).map((task) => task.id);
  if (cleared.length) {
    const update = await supabase.from("fdb_intake_tasks").update({ open_count: 0, updated_at: at }).in("id", cleared);
    if (update.error) fail(update.error.message);
  }
  // The audit ticks what it finds done, and takes its own tick back if the problem returns. A tick made by hand is never changed.
  // A box the admin unticked by hand (done_by kept) is left alone.
  const tick = trusted ? gone.filter((task) => task.blocking && !task.done && !task.doneBy).map((task) => task.id) : [];
  if (tick.length) {
    const update = await supabase.from("fdb_intake_tasks").update({ done: true, done_at: at, done_by: AUDIT }).in("id", tick).eq("done", false).is("done_by", null);
    if (update.error) fail(update.error.message);
  }
  const untick = tasks.filter((task) => task.done && task.doneBy === AUDIT && found.some((entry) => entry.key === task.key && entry.count > 0)).map((task) => task.id);
  if (untick.length) {
    const update = await supabase.from("fdb_intake_tasks").update({ done: false, done_at: null, done_by: null }).in("id", untick).eq("done_by", AUDIT);
    if (update.error) fail(update.error.message);
  }
  const worked = version.n > 1 || tasks.some((task) => task.done);
  const status: FileStatus = file.status === "sent" || file.status === "archived" ? file.status : audited.result.verdict.ready ? "ready" : worked ? "in_work" : "new";
  const update = await supabase.from("fdb_intake_files").update({ mapping: audited.mapping, summary, status, updated_at: at }).eq("id", fileId);
  if (update.error) fail(update.error.message);
  return { verdict: audited.result.verdict, aiNote, delta: fresh ? delta : null };
}

/** A new version that doesn't look like the material it was uploaded to. */
export class DifferentFileError extends FdbError {}

/** The reference appended to every to-do download: the database's own values, read at download time. */
async function referenceFor(supabase: ServiceClient, kind: Verdict["kind"]): Promise<string> {
  try {
    if (kind === "deals") return referenceMarkdown(kind, {}, (await supabaseRpc(supabase)("fdb_sector_lists", { p_for: "company" })) as SectorLists);
    const firms: Record<string, string | null>[] = [];
    const columns = REFERENCE_FIELDS.map((field) => field.column).join(", ");
    for (let from = 0; ; from += 1000) {
      const page = await supabase.from("fdb_firms").select(columns).order("row_order").range(from, from + 999);
      if (page.error) throw new Error(page.error.message);
      firms.push(...((page.data ?? []) as unknown as Record<string, string | null>[]));
      if ((page.data ?? []).length < 1000) break;
    }
    return referenceMarkdown(kind, referenceLists(firms), null);
  } catch {
    // The to-dos are still worth having without it.
    return "";
  }
}

/** The to-do list of one material as Markdown, from a fresh audit of its latest version: every row, not the first 200. `key`: one to-do only. */
export async function todoFile(supabase: ServiceClient, fileId: string, keys: string[] | null): Promise<{ text: string; name: string } | null> {
  const key = keys?.length === 1 ? keys[0] : null;
  const loaded = await loadFile(supabase, fileId);
  const version = loaded?.versions[0];
  if (!loaded || !version) return null;
  const audited = await auditVersion(supabase, loaded.file, version, undefined, Infinity);
  const done = new Map(loaded.tasks.map((task) => [task.key, task.done]));
  const items: TodoItem[] = audited.result.tasks.map((task) => ({
    task,
    done: done.get(task.key) ?? false,
    rows: task.rows,
  }));
  // Ticked to-dos the latest version no longer has stay on the list, as cleared.
  for (const task of loaded.tasks) {
    if (task.done && task.blocking && !items.some((item) => item.task.key === task.key)) items.push({ task: { key: task.key, title: task.title, blocking: true, unit: task.unit, count: 0, how: task.how }, done: true, rows: [] });
  }
  const doc = {
    title: loaded.file.title,
    source: loaded.file.source,
    version: version.n,
    fileName: version.fileName,
    audited: new Date().toLocaleString("en-US", { timeZone: "America/Los_Angeles", dateStyle: "medium", timeStyle: "short" }),
    verdict: verdictLine(audited.result.verdict),
  };
  const safe = (text: string) => text.replace(/[^A-Za-z0-9 ._()-]/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
  const title = safe(loaded.file.title) || "Material";
  const reference = await referenceFor(supabase, audited.result.verdict.kind);
  const openTotal = items.filter((entry) => entry.task.blocking && entry.task.count > 0).length;
  // Several chosen to-dos: one file holding just those, in the audit's order.
  if (keys && keys.length > 1) {
    const chosen = items.filter((entry) => keys.includes(entry.task.key));
    if (!chosen.length) return null;
    const openChosen = chosen.filter((entry) => entry.task.blocking && entry.task.count > 0).length;
    return { text: todoMarkdown(doc, chosen, reference, audited.result.verdict.kind, Math.max(openTotal, openChosen)), name: `${title} - To Do (v${version.n}, ${chosen.length} of ${items.length}).md` };
  }
  if (key === null) return { text: todoMarkdown(doc, items, reference, audited.result.verdict.kind), name: `${title} - To Do (v${version.n}).md` };
  const index = items.filter((item) => item.task.blocking).findIndex((item) => item.task.key === key);
  const item = items.find((entry) => entry.task.key === key);
  if (!item) return null;
  const open = items.filter((entry) => entry.task.blocking && entry.task.count > 0).length;
  return { text: oneTodoMarkdown(doc, item, reference, audited.result.verdict.kind, open), name: `${title} - To Do ${index >= 0 ? `${index + 1} ` : ""}- ${safe(item.task.title) || "To-Do"}.md` };
}

/** Registers an uploaded object as the file's next version (and the file itself when new). */
export async function addVersion(
  supabase: ServiceClient,
  actor: string,
  input: { fileId: string; path: string; name: string; size: number; note?: string; title?: string; source?: string },
): Promise<{ n: number }> {
  const existing = await supabase.from("fdb_intake_files").select("id, latest, status, sent_result").eq("id", input.fileId).maybeSingle();
  if (existing.error) fail(existing.error.message);
  if (existing.data?.status === "sent") throw new FdbError("This file is already in the database: upload it as a new material instead.");
  if (existing.data && sending({ send: existing.data.sent_result as SendState | null })) throw new FdbError(BEING_SENT);
  const n = Number(existing.data?.latest ?? 0) + 1;
  if (!existing.data) {
    const created = await supabase.from("fdb_intake_files").insert({
      id: input.fileId,
      title: (input.title?.trim() || input.name.replace(/\.[a-z]+$/i, "")).slice(0, 200),
      source: (input.source ?? "").trim().slice(0, 300),
      rules: cleanRules(null),
      created_by: actor,
    });
    if (created.error) fail(created.error.message);
  }
  const version = await supabase.from("fdb_intake_versions").insert({ file_id: input.fileId, n, file_name: input.name.slice(0, 255), path: input.path, bytes: input.size, note: (input.note ?? "").trim().slice(0, 500), created_by: actor });
  if (version.error) fail(version.error.message);
  const bumped = await supabase.from("fdb_intake_files").update({ latest: n, updated_at: new Date().toISOString() }).eq("id", input.fileId);
  if (bumped.error) fail(bumped.error.message);
  return { n };
}

export type SplitResult = { made: { fileId: string; title: string; line: string }[]; skipped: string[]; byName: string[] };

/** After this long in one upload, the remaining tabs are mapped by their headers' names, without the AI reading. */
const SPLIT_AI_BUDGET_MS = 150_000;

/**
 * A new workbook with several tabs of data: each tab becomes its own material
 * (a one-tab workbook in its own folder, its own scan and to-do list). The
 * upload itself stays in storage as it was. Returns null when the workbook has
 * one tab of data: it is then kept whole.
 */
export async function splitTabs(supabase: ServiceClient, actor: string, input: { fileId: string; path: string; name: string; source?: string }): Promise<SplitResult | null> {
  const started = Date.now();
  let parts: ReturnType<typeof tabParts>;
  try {
    parts = tabParts(await readStored(supabase, { path: input.path, fileName: input.name }), input.name);
    if (parts.length > MAX_TABS) throw new FdbError(`The workbook has ${parts.length} tabs with data; the most split at once is ${MAX_TABS}. Save the tabs you want as their own files.`);
  } catch (err) {
    // Nothing was made of it: the upload is not kept.
    await supabase.storage.from(FUND_DB_BUCKET).remove([input.path]);
    throw err;
  }
  if (parts.length < 2) return null;
  const out: SplitResult = { made: [], skipped: [], byName: [] };
  for (const [index, part] of Array.from(parts.entries())) {
    // The first tab takes the upload's own id, so the original sits in a material's folder.
    const fileId = index === 0 ? input.fileId : randomUUID();
    const path = `${INTAKE_FOLDER}/${fileId}/${randomUUID()}.xlsx`;
    let n = 0;
    try {
      const bytes = await writeBook([{ name: part.tab, header: part.sheet.header, rows: part.sheet.rows }]);
      await storageFiles(supabase).put(path, bytes, XLSX);
      n = (await addVersion(supabase, actor, { fileId, path, name: part.fileName, size: bytes.length, title: part.title, source: input.source, note: `Tab “${part.tab}” of ${input.name}, split on upload.` })).n;
      const late = Date.now() - started > SPLIT_AI_BUDGET_MS;
      const scanned = await scanFile(supabase, fileId, actor, late ? { mapping: { sheet: part.tab, columns: aliasMapping(part.sheet.header) } } : {});
      if (late || scanned.aiNote) out.byName.push(part.tab);
      out.made.push({ fileId, title: part.title, line: verdictLine(scanned.verdict) });
    } catch (err) {
      if (n) await dropVersion(supabase, fileId, n, path);
      else {
        await supabase.storage.from(FUND_DB_BUCKET).remove([path]);
        await supabase.from("fdb_intake_files").delete().eq("id", fileId).eq("latest", 0);
      }
      out.skipped.push(`${part.tab}: ${err instanceof Error ? err.message : "could not be read"}`);
    }
  }
  if (!out.made.length) {
    await supabase.storage.from(FUND_DB_BUCKET).remove([input.path]);
    throw new FdbError(`None of the tabs could be read. ${out.skipped.join(" ")}`);
  }
  return out;
}

/** Takes back a version that could not be read (and the material itself when it was its first): nothing half-added stays. */
export async function dropVersion(supabase: ServiceClient, fileId: string, n: number, path: string): Promise<void> {
  if (n <= 1) await supabase.from("fdb_intake_files").delete().eq("id", fileId);
  else {
    await supabase.from("fdb_intake_versions").delete().eq("file_id", fileId).eq("n", n);
    await supabase.from("fdb_intake_files").update({ latest: n - 1 }).eq("id", fileId).eq("latest", n);
  }
  await supabase.storage.from(FUND_DB_BUCKET).remove([path]);
}

/** A new version without the rows a removable task names; the upload it came from is kept. */
export async function removeTaskRows(supabase: ServiceClient, fileId: string, key: string, actor: string): Promise<{ removed: number }> {
  const loaded = await loadFile(supabase, fileId);
  if (!loaded || !loaded.versions[0]) throw new FdbError("Unknown file.");
  const task = loaded.tasks.find((entry) => entry.key === key);
  if (!task?.removable) throw new FdbError("These rows can't be removed automatically.");
  const version = loaded.versions[0];
  const audited = await auditVersion(supabase, loaded.file, version);
  const remove = new Set(audited.result.rows.filter((row) => row.problems.includes(key) || row.info?.includes(key)).map((row) => row.row));
  if (!remove.size) throw new FdbError("No rows left to remove: scan the file again.");
  const sheets = Object.entries(audited.book)
    .filter(([, sheet]) => sheet)
    .map(([name, sheet]) => ({ name, ...(name === audited.mapping.sheet ? withoutRows(sheet!, remove) : sheet!) }));
  const bytes = await writeBook(sheets);
  const name = `${version.fileName.replace(/\.[a-z]+$/i, "").replace(/ \(rows removed\)$/, "")} (rows removed).xlsx`;
  const path = `${INTAKE_FOLDER}/${fileId}/${randomUUID()}.xlsx`;
  await storageFiles(supabase).put(path, bytes, XLSX);
  const added = await addVersion(supabase, actor, { fileId, path, name, size: bytes.length, note: `Removed ${remove.size} row${remove.size === 1 ? "" : "s"}: ${task.title}.` });
  try {
    await scanFile(supabase, fileId, actor);
  } catch (err) {
    await dropVersion(supabase, fileId, added.n, path);
    throw err;
  }
  return { removed: remove.size };
}

/** The version as a workbook with the audit's note on every row (first column). */
export async function checkedWorkbook(supabase: ServiceClient, fileId: string, versionId: string): Promise<{ bytes: Buffer; name: string } | null> {
  const loaded = await loadFile(supabase, fileId);
  const version = loaded?.versions.find((entry) => entry.id === versionId);
  if (!loaded || !version) return null;
  const audited = await auditVersion(supabase, loaded.file, version);
  const sheets = Object.entries(audited.book)
    .filter(([, sheet]) => sheet)
    .map(([name, sheet]) => ({ name, ...(name === audited.mapping.sheet ? withCheckColumn(sheet!, audited.result.rows) : sheet!) }));
  return { bytes: await writeBook(sheets), name: `${version.fileName.replace(/\.[a-z]+$/i, "")} (checked v${version.n}).xlsx` };
}
