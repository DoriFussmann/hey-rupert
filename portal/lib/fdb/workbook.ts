// Reading and writing the multi-tab Funds Database workbook (v13 shape).
// No "server-only" so tests can run it; it needs Node (exceljs, streams).

import { PassThrough, Readable } from "node:stream";
import ExcelJS from "exceljs";
import { TABS, TAB_ORDER, columnName, type TabDef, type TabName } from "./tabs.ts";

/** A cell is text, or null when empty. */
export type Cell = string | null;
export type Sheet = { header: string[]; rows: Cell[][] };
export type Book = Partial<Record<string, Sheet>>;

function cellText(value: ExcelJS.CellValue): Cell {
  if (value == null) return null;
  let text: string;
  if (typeof value === "string") text = value;
  else if (typeof value === "number") text = String(value);
  else if (typeof value === "boolean") text = value ? "Yes" : "No";
  else if (value instanceof Date) text = value.toISOString().slice(0, 10);
  else if (typeof value === "object" && "richText" in value && Array.isArray(value.richText)) text = value.richText.map((part) => part.text).join("");
  else if (typeof value === "object" && "text" in value && value.text != null) text = String(value.text);
  else if (typeof value === "object" && "result" in value) return cellText(value.result as ExcelJS.CellValue);
  else if (typeof value === "object" && "error" in value) return null;
  else text = String(value);
  return text === "" ? null : text;
}

/** Reads every sheet of the workbook as text cells (null when empty). */
export async function readBook(buffer: Buffer): Promise<Book> {
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from(buffer), {
    sharedStrings: "cache",
    hyperlinks: "ignore",
    styles: "ignore",
    worksheets: "emit",
    entries: "ignore",
  });
  const book: Book = {};
  for await (const worksheet of reader) {
    const name = String((worksheet as unknown as { name?: string }).name ?? "").trim();
    let header: string[] | null = null;
    const rows: Cell[][] = [];
    for await (const row of worksheet) {
      const values = (row.values as ExcelJS.CellValue[]) ?? [];
      const cells: Cell[] = [];
      for (let index = 1; index < values.length; index += 1) cells.push(cellText(values[index]));
      if (!header) {
        header = cells.map((cell) => (cell ?? "").trim());
        while (header.length && header[header.length - 1] === "") header.pop();
        continue;
      }
      const aligned = header.map((_, index) => cells[index] ?? null);
      if (aligned.every((cell) => cell === null)) continue;
      rows.push(aligned);
    }
    if (header) book[name] = { header, rows };
  }
  return book;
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
    const found = sheet.header.join(" | ");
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
    for (const row of sheet.rows) worksheet.addRow(row.map((cell) => (cell === "" ? null : cell))).commit();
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
