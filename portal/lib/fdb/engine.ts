// Loading a workbook into the fdb_ tables, comparing the tables with it cell
// by cell, and exporting the tables as a workbook. Talks to the database only
// through the fdb_ functions (an Rpc) and to storage through Files, so the same
// code runs on the portal (Supabase) and in local tests (plain Postgres).

import { buildDateOf, fileChecks, type Check } from "./checks.ts";
import { LOAD_ORDER, TABS, columnName, exportColumns, exportHeaders, type TabDef } from "./tabs.ts";
import { compareTab, loadRows, pieceRanges, readBook, shapeProblems, type Book, type Cell, type TabComparison } from "./workbook.ts";

export type Rpc = (fn: string, args: Record<string, unknown>) => Promise<unknown>;
export type Files = {
  put(path: string, body: Buffer | string, contentType: string): Promise<void>;
  get(path: string): Promise<Buffer>;
};

export type Piece = { path: string; from: number; to: number };
export type LoadPlan = {
  version: string;
  buildDate: string;
  tabs: { table: string; tab: string; rows: number; pieces: Piece[] }[];
};
export type TabPreview = { tab: string; inFile: number; inTables: number; toAdd: number };
export type Prepared = { plan: LoadPlan; checks: Check[]; shape: string[]; preview: TabPreview[]; tablesEmpty: boolean };

function defOf(table: string): TabDef {
  const def = TABS.find((entry) => entry.table === table);
  if (!def) throw new Error(`Unknown table ${table}`);
  return def;
}

/** The version the workbook describes: its last Changelog row (e.g. "13.0"). */
export function versionOf(book: Book): string | null {
  const sheet = book.Changelog;
  if (!sheet) return null;
  const index = sheet.header.indexOf("Version");
  const versions = sheet.rows.map((row) => row[index]).filter((v): v is string => !!v && /^\d+\.\d+$/.test(v));
  return versions.length ? versions[versions.length - 1] : null;
}

export async function tableCounts(rpc: Rpc): Promise<Record<string, number>> {
  const counts = (await rpc("fdb_counts", {})) as Record<string, number | string>;
  return Object.fromEntries(Object.entries(counts).map(([tab, n]) => [tab, Number(n)]));
}

/**
 * Reads the workbook, runs the checks and writes it as load pieces under
 * `folder`. Nothing is written to the tables.
 */
export async function prepareLoad(rpc: Rpc, files: Files, folder: string, workbook: Buffer): Promise<Prepared> {
  const book = await readBook(workbook);
  const shape = shapeProblems(book);
  const version = versionOf(book) ?? "13.0";
  const buildDate = buildDateOf(book);
  const checks = shape.length ? [] : fileChecks(book);
  const counts = await tableCounts(rpc);
  const plan: LoadPlan = { version, buildDate, tabs: [] };
  const preview: TabPreview[] = [];
  for (const table of LOAD_ORDER) {
    const def = defOf(table);
    const sheet = book[def.name];
    const inTables = counts[def.name] ?? 0;
    preview.push({ tab: def.name, inFile: sheet?.rows.length ?? 0, inTables, toAdd: inTables === 0 ? (sheet?.rows.length ?? 0) : 0 });
    if (!sheet || shape.length) continue;
    const pieces: Piece[] = [];
    const ranges = pieceRanges(sheet);
    for (let n = 0; n < ranges.length; n += 1) {
      const range = ranges[n];
      const path = `${folder}/pieces/${table}-${String(n).padStart(4, "0")}.json`;
      await files.put(path, JSON.stringify(loadRows(def, sheet, range.from, range.to, version)), "application/json");
      pieces.push({ path, ...range });
    }
    plan.tabs.push({ table, tab: def.name, rows: sheet.rows.length, pieces });
  }
  const tablesEmpty = Object.values(counts).every((n) => n === 0);
  return { plan, checks, shape, preview, tablesEmpty };
}

export function pieceId(table: string, index: number) {
  return `${table}:${index}`;
}

/**
 * Writes pieces not yet written, in dependency order, until `deadline` (ms
 * since epoch). Returns the pieces written so far. Re-running a piece inserts
 * nothing twice.
 */
export async function loadStep(rpc: Rpc, files: Files, plan: LoadPlan, done: string[], deadline: number): Promise<{ done: string[]; finished: boolean; rows: number }> {
  const written = new Set(done);
  let rows = 0;
  for (const entry of plan.tabs) {
    for (let index = 0; index < entry.pieces.length; index += 1) {
      const piece = entry.pieces[index];
      const id = pieceId(entry.table, index);
      if (written.has(id)) continue;
      if (Date.now() > deadline) return { done: Array.from(written), finished: false, rows };
      const body = JSON.parse((await files.get(piece.path)).toString("utf8"));
      rows += Number(await rpc("fdb_load_rows", { p_table: entry.table, p_rows: body }));
      written.add(id);
    }
  }
  return { done: Array.from(written), finished: true, rows };
}

/** Reads a table back in row order, `columns` per row. */
export async function* exportRows(rpc: Rpc, table: string, columns: string[], pageSize = 10000): AsyncGenerator<Cell[][]> {
  let after = 0;
  for (;;) {
    const page = (await rpc("fdb_export_chunk", { p_table: table, p_columns: columns, p_after: after, p_limit: pageSize })) as {
      rows: Cell[][];
      last: number | null;
    };
    if (!page.rows.length || page.last == null) return;
    yield page.rows;
    after = page.last;
    if (page.rows.length < pageSize) return;
  }
}

/**
 * Compares the tables with the loaded pieces, cell by cell, over the
 * workbook's own columns, for the tabs in `tabs` (default all).
 */
export async function verifyLoad(rpc: Rpc, files: Files, plan: LoadPlan, tabs?: string[]): Promise<TabComparison[]> {
  const results: TabComparison[] = [];
  for (const entry of plan.tabs) {
    if (tabs && !tabs.includes(entry.tab)) continue;
    const def = defOf(entry.table);
    const columns = def.headers.map(columnName);
    const fileRows: Cell[][] = [];
    for (const piece of entry.pieces) {
      const body = JSON.parse((await files.get(piece.path)).toString("utf8")) as Record<string, Cell>[];
      for (const record of body) fileRows.push(columns.map((column) => record[column] ?? null));
    }
    const tableRows: Cell[][] = [];
    for await (const page of exportRows(rpc, entry.table, columns)) tableRows.push(...page);
    results.push(compareTab(def.name, [...def.headers], fileRows, tableRows));
  }
  return results;
}

/** Every tab, in workbook order, with the columns the tables add. */
export async function exportBook(rpc: Rpc, write: (sheets: { name: string; header: string[]; rows: Iterable<Cell[]> }[]) => Promise<Buffer>) {
  const sheets: { name: string; header: string[]; rows: Cell[][] }[] = [];
  for (const def of TABS) {
    const rows: Cell[][] = [];
    for await (const page of exportRows(rpc, def.table, exportColumns(def))) rows.push(...page);
    sheets.push({ name: def.name, header: exportHeaders(def), rows });
  }
  return write(sheets);
}
