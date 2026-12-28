// Reading and writing the multi-tab Funds Database workbook (v13 shape).
// No "server-only" so tests can run it; it needs Node (exceljs, streams).

import { PassThrough } from "node:stream";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { TABS, TAB_ORDER, columnName, exportHeaders, type TabDef, type TabName } from "./tabs.ts";

/** A cell is text, or null when empty. */
export type Cell = string | null;
export type Sheet = { header: string[]; rows: Cell[][] };
export type Book = Partial<Record<string, Sheet>>;

const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function unescape(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, code: string) => {
    if (code[0] === "#") return String.fromCodePoint(code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10));
    return ENTITY[code.toLowerCase()] ?? whole;
  });
}

/** The text of an <si> or <is> element: its <t> parts joined (rich text runs included, phonetic runs left out). */
function runText(xml: string): string {
  const clean = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
  let out = "";
  for (const match of Array.from(clean.matchAll(/<t(?:\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/t>)/g))) out += unescape(match[1] ?? "");
  return out;
}

/** "A1" → 0, "AB7" → 27. */
function columnIndex(ref: string): number {
  let index = 0;
  for (const char of Array.from(ref.replace(/\d+$/, "").toUpperCase())) index = index * 26 + (char.charCodeAt(0) - 64);
  return index - 1;
}

function attr(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return match ? match[1] : null;
}

/**
 * Reads every sheet of the workbook as text cells (null when empty), in tab
 * order. A small reader of the xlsx parts (zip, workbook, relationships,
 * shared strings, sheets): unlike exceljs's streaming reader, the result does
 * not depend on the order of the parts in the file (that reader dropped tabs
 * of workbooks written by a streamed writer, this portal's exports included).
 * Booleans read as Yes / No; any other cell as its stored text.
 *
 * `raw` (files as people keep them, not this portal's own exports): cells
 * formatted as dates read as YYYY-MM-DD instead of Excel's day number, and
 * blank rows are kept, so a row's place is its row in the file.
 */
export async function readBook(input: Buffer, options: { raw?: boolean } = {}): Promise<Book> {
  const zip = await JSZip.loadAsync(input);
  const read = async (path: string) => {
    const file = zip.file(path);
    return file ? file.async("string") : null;
  };
  const workbook = await read("xl/workbook.xml");
  if (!workbook) throw new Error("Not an .xlsx workbook (no xl/workbook.xml).");
  const rels = (await read("xl/_rels/workbook.xml.rels")) ?? "";
  const targets = new Map<string, string>();
  for (const match of Array.from(rels.matchAll(/<Relationship\b[^>]*>/g))) {
    const id = attr(match[0], "Id");
    const target = attr(match[0], "Target");
    if (id && target) targets.set(id, target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`);
  }
  const shared: string[] = [];
  const strings = await read("xl/sharedStrings.xml");
  if (strings) for (const match of Array.from(strings.matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g))) shared.push(runText(match[1] ?? ""));

  const dateStyles = options.raw ? dateStyleIndexes((await read("xl/styles.xml")) ?? "") : new Set<number>();
  const offset1904 = /<workbookPr\b[^>]*\sdate1904="(1|true)"/.test(workbook) ? 1462 : 0;

  const book: Book = {};
  for (const match of Array.from(workbook.matchAll(/<sheet\b[^>]*>/g))) {
    const name = unescape(attr(match[0], "name") ?? "").trim();
    const path = targets.get(attr(match[0], "r:id") ?? "") ?? "";
    const xml = await read(path);
    if (!name || !xml) continue;
    let header: string[] | null = null;
    let headerRow = 0;
    let counted = 0;
    const rows: Cell[][] = [];
    for (const rowMatch of Array.from(xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g))) {
      counted += 1;
      const rowNumber = Number(attr(` ${rowMatch[0].slice(4, rowMatch[0].indexOf(">"))}`, "r")) || counted;
      const cells: Cell[] = [];
      let next = 0;
      for (const cellMatch of Array.from((rowMatch[1] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g))) {
        const tag = ` ${cellMatch[1]}`;
        const ref = attr(tag, "r");
        const index = ref ? columnIndex(ref) : next;
        next = index + 1;
        const body = cellMatch[2] ?? "";
        const type = attr(tag, "t");
        const value = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        let text: string | null;
        if (type === "s") text = value != null ? (shared[Number(value)] ?? null) : null;
        else if (type === "inlineStr") text = runText(body.match(/<is>([\s\S]*?)<\/is>/)?.[1] ?? "");
        else if (type === "b") text = value == null ? null : value === "1" ? "Yes" : "No";
        else if (type === "e") text = null;
        else text = value != null ? unescape(value) : null;
        if (text && (type === null || type === "n") && dateStyles.has(Number(attr(tag, "s"))) && /^\d+(\.\d+)?$/.test(text) && Number(text) >= 1) {
          text = new Date(Math.round((Number(text) + offset1904 - 25569) * 86_400_000)).toISOString().slice(0, 10);
        }
        cells[index] = text === "" ? null : text;
      }
      if (!header) {
        header = Array.from({ length: cells.length }, (_, index) => (cells[index] ?? "").trim());
        while (header.length && header[header.length - 1] === "") header.pop();
        headerRow = rowNumber;
        continue;
      }
      const width = header.length;
      const aligned = Array.from({ length: width }, (_, index) => cells[index] ?? null);
      if (aligned.every((cell) => cell === null)) continue;
      // Raw: rows the file skips or leaves blank are kept as blank rows (capped, in case of a stray far-away cell).
      if (options.raw) for (let gap = Math.min(rowNumber - headerRow - 1 - rows.length, 5000); gap > 0; gap -= 1) rows.push(Array.from({ length: width }, () => null));
      rows.push(aligned);
    }
    if (header) book[name] = { header, rows };
  }
  return book;
}

/** The cell-style indexes (a cell's `s`) whose number format is a date. */
function dateStyleIndexes(styles: string): Set<number> {
  const custom = new Map<number, string>();
  for (const match of Array.from(styles.matchAll(/<numFmt\b[^>]*>/g))) custom.set(Number(attr(match[0], "numFmtId")), unescape(attr(match[0], "formatCode") ?? ""));
  const isDate = (id: number) => {
    if ((id >= 14 && id <= 17) || id === 22 || (id >= 27 && id <= 36) || (id >= 50 && id <= 58)) return true;
    const code = (custom.get(id) ?? "").replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").replace(/\\./g, "");
    return /[dy]/i.test(code) || /m+[/-]|[/-]m+/i.test(code);
  };
  const out = new Set<number>();
  const xfs = styles.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] ?? "";
  Array.from(xfs.matchAll(/<xf\b[^>]*>/g)).forEach((match, index) => {
    if (isDate(Number(attr(match[0], "numFmtId")))) out.add(index);
  });
  return out;
}

/** Problems with the workbook's shape: missing tabs, or columns not as the tab defines them. */
export function shapeProblems(book: Book): string[] {
  const problems: string[] = [];
  for (const def of TABS) {
    const sheet = book[def.name];
    if (!sheet) {
      problems.push(`Tab "${def.name}" is missing.`);
      continue;
    }
    const expected = def.headers.join(" | ");
    // An export of the tables carries (Source,) Added In, First Added, Last Updated after v13's columns: those are read past.
    const extras = exportHeaders(def).slice(def.headers.length);
    const own = sheet.header.length > def.headers.length && sheet.header.slice(def.headers.length).every((header) => extras.includes(header))
      ? sheet.header.slice(0, def.headers.length)
      : sheet.header;
    const found = own.join(" | ");
    if (expected !== found) {
      const missing = def.headers.filter((header) => !sheet.header.includes(header));
      const extra = sheet.header.filter((header) => !def.headers.includes(header));
      problems.push(
        `Tab "${def.name}": columns differ from v13` +
          (missing.length ? `; missing ${missing.join(", ")}` : "") +
          (extra.length ? `; not in v13 ${extra.join(", ")}` : "") +
          (!missing.length && !extra.length ? "; same columns in another order" : "") +
          ".",
      );
    }
  }
  const unknown = Object.keys(book).filter((name) => !TAB_ORDER.includes(name as TabName));
  if (unknown.length) problems.push(`Tabs not in v13 (would be lost): ${unknown.join(", ")}.`);
  return problems;
}

/** Rows of a tab as column objects for fdb_load_rows, with row_order and added_in. */
export function loadRows(def: TabDef, sheet: Sheet, from: number, to: number, version: string): Record<string, Cell | number>[] {
  const columns = def.headers.map(columnName);
  const out: Record<string, Cell | number>[] = [];
  for (let index = from; index < to; index += 1) {
    const row = sheet.rows[index];
    const record: Record<string, Cell | number> = { row_order: index + 1 };
    columns.forEach((column, position) => {
      record[column] = row[position] ?? null;
    });
    if (def.tracked) record.added_in = version;
    out.push(record);
  }
  return out;
}

/**
 * Splits a tab into pieces of at most `maxRows` rows and about `maxBytes` of
 * JSON, so each piece loads in one short database call.
 */
export function pieceRanges(sheet: Sheet, maxRows = 2000, maxBytes = 900_000): { from: number; to: number }[] {
  const ranges: { from: number; to: number }[] = [];
  let from = 0;
  let bytes = 0;
  for (let index = 0; index < sheet.rows.length; index += 1) {
    const size = sheet.rows[index].reduce((sum, cell) => sum + (cell ? cell.length + 24 : 12), 40);
    if (index > from && (index - from >= maxRows || bytes + size > maxBytes)) {
      ranges.push({ from, to: index });
      from = index;
      bytes = 0;
    }
    bytes += size;
  }
  if (sheet.rows.length > from) ranges.push({ from, to: sheet.rows.length });
  return ranges;
}

/** Writes the tabs, in order, as one workbook (plain text cells, bold frozen header). */
export async function writeBook(sheets: { name: string; header: string[]; rows: Iterable<Cell[]> }[]): Promise<Buffer> {
  const stream = new PassThrough();
  const chunks: Buffer[] = [];
  stream.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<void>((resolve, reject) => {
    stream.on("end", () => resolve());
    stream.on("error", reject);
  });
  const writer = new ExcelJS.stream.xlsx.WorkbookWriter({ stream, useSharedStrings: false, useStyles: true });
  for (const sheet of sheets) {
    const worksheet = writer.addWorksheet(sheet.name, { views: [{ state: "frozen", ySplit: 1 }] });
    const head = worksheet.addRow(sheet.header);
    head.font = { bold: true };
    head.commit();
    for (const row of Array.from(sheet.rows)) worksheet.addRow(row.map((cell: Cell) => (cell === "" ? null : cell))).commit();
    worksheet.commit();
  }
  await writer.commit();
  await done;
  return Buffer.concat(chunks);
}

export type CellDiff = { tab: string; row: number; column: string; file: Cell; tables: Cell };
export type TabComparison = { tab: string; fileRows: number; tableRows: number; cells: number; differences: number; sample: CellDiff[] };

/**
 * Compares one tab cell by cell: the file's rows against the tables' rows
 * (exported in row order, the file's columns first). Equal = same text, or
 * both empty.
 */
export function compareTab(tab: string, fileHeader: string[], fileRows: Cell[][], tableRows: Cell[][], sampleSize = 20): TabComparison {
  const result: TabComparison = { tab, fileRows: fileRows.length, tableRows: tableRows.length, cells: 0, differences: 0, sample: [] };
  const rows = Math.max(fileRows.length, tableRows.length);
  for (let index = 0; index < rows; index += 1) {
    const file = fileRows[index];
    const table = tableRows[index];
    for (let column = 0; column < fileHeader.length; column += 1) {
      const a = file ? (file[column] ?? null) : null;
      const b = table ? (table[column] ?? null) : null;
      result.cells += 1;
      if (!file || !table || (a ?? "") !== (b ?? "")) {
        result.differences += 1;
        if (result.sample.length < sampleSize) result.sample.push({ tab, row: index + 2, column: fileHeader[column], file: a, tables: b });
      }
    }
  }
  return result;
}
