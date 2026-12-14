// Reading and writing a Fund Database version workbook. No "server-only"
// import so the tests can run it; only server code uses it (it needs Node).

import { createHash } from "node:crypto";
import { PassThrough, Readable } from "node:stream";
import ExcelJS from "exceljs";

export const DB_SHEET = "All Contacts";

export type DbTable = {
  /** Column names, in the workbook's order. This is the schema. */
  header: string[];
  /** One array per record, aligned to header. Every cell is text ("" when empty). */
  rows: string[][];
};

function cellText(value: ExcelJS.CellValue): string {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    if ("richText" in value && Array.isArray(value.richText)) return value.richText.map((part) => part.text).join("");
    if ("text" in value && value.text != null) return String(value.text);
    if ("result" in value) return cellText(value.result as ExcelJS.CellValue);
    if ("error" in value) return "";
  }
  return String(value);
}

/**
 * Reads one sheet as text. `sheet` picks it by name; without a match (or
 * without a name) the first sheet with a header row is read.
 */
export async function readSheet(
  buffer: Buffer,
  sheet?: string,
): Promise<{ ok: true; table: DbTable; sheet: string } | { ok: false; error: string }> {
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from(buffer), {
    sharedStrings: "cache",
    hyperlinks: "ignore",
    styles: "ignore",
    worksheets: "emit",
    entries: "ignore",
  });
  const wanted = sheet?.trim().toLowerCase();
  let first: { table: DbTable; sheet: string } | null = null;
  try {
    for await (const worksheet of reader) {
      const name = String((worksheet as unknown as { name?: string }).name ?? "");
      const isWanted = wanted ? name.trim().toLowerCase() === wanted : true;
      // Every sheet has to be drained for the stream to move on.
      const keep = isWanted || !first;
      let header: string[] | null = null;
      const rows: string[][] = [];
      for await (const row of worksheet) {
        if (!keep) continue;
        const values = (row.values as ExcelJS.CellValue[]) ?? [];
        // exceljs rows are 1-based: index 0 is unused.
        // Array.from fills the gaps exceljs leaves for empty cells.
        const cells = Array.from(values.slice(1), (value) => cellText(value).trim());
        if (!header) {
          if (cells.every((cell) => !cell)) continue;
          while (cells.length > 0 && !cells[cells.length - 1]) cells.pop();
          header = cells;
          continue;
        }
        const record = new Array<string>(header.length).fill("");
        let any = false;
        for (let index = 0; index < header.length; index += 1) {
          const cell = cells[index] ?? "";
          if (cell) {
            record[index] = cell;
            any = true;
          }
        }
        if (any) rows.push(record);
      }
      if (!keep || !header) continue;
      const found = { table: { header, rows }, sheet: name };
      if (wanted && isWanted) return { ok: true, ...found };
      if (!first) first = found;
    }
  } catch (err) {
    return { ok: false, error: `The workbook could not be read: ${err instanceof Error ? err.message : "unknown error"}.` };
  }
  if (first) return { ok: true, ...first };
  return { ok: false, error: "The workbook has no sheet with a header row." };
}

/** Writes the table as a one-sheet workbook (plain cells, bold frozen header). */
export async function writeWorkbook(table: DbTable): Promise<Buffer> {
  const stream = new PassThrough();
  const chunks: Buffer[] = [];
  stream.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<void>((resolve, reject) => {
    stream.on("end", () => resolve());
    stream.on("error", reject);
  });
  const writer = new ExcelJS.stream.xlsx.WorkbookWriter({ stream, useSharedStrings: false, useStyles: true });
  const worksheet = writer.addWorksheet(DB_SHEET, { views: [{ state: "frozen", ySplit: 1 }] });
  const head = worksheet.addRow(table.header);
  head.font = { bold: true };
  head.commit();
  for (const record of table.rows) {
    // Empty cells are left out so the file stays small.
    worksheet.addRow(record.map((cell) => (cell === "" ? null : cell))).commit();
  }
  worksheet.commit();
  await writer.commit();
  await done;
  return Buffer.concat(chunks);
}

/** A fingerprint of the first `count` records, to prove existing records came through unchanged. */
export function rowsDigest(rows: string[][], count: number): string {
  const hash = createHash("sha256");
  for (let index = 0; index < count && index < rows.length; index += 1) {
    hash.update(rows[index].join("\u0001"));
    hash.update("\u0002");
  }
  return hash.digest("hex");
}
