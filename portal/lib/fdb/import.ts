// Import into the Funds Database from a dropped file or pasted text: the
// input becomes text pieces the AI reads into records (firms, contacts or
// deals), each record is checked against the database before anything is
// staged. Pure: no I/O.

import { parseCsv } from "../csv.ts";
import type { Book } from "./workbook.ts";

export type ImportKind = "firm" | "contact" | "deal";

/** The fields the AI reads per kind (workbook header names). Required ones first. */
export const IMPORT_FIELDS: Record<Exclude<ImportKind, "deal">, readonly string[]> = {
  firm: [
    "Firm Name", "Website", "Type of Firm", "Stage", "HQ Country", "HQ City", "Region", "Geography", "Industry (self-declared)",
    "Vertical (self-declared)", "Financing", "Year Founded", "LinkedIn", "Cheque Min (GBP)", "Cheque Max (GBP)", "Leads Rounds", "Fund Description",
  ],
  contact: [
    "Firm Name", "Firm Website", "FirmID", "First Name", "Last Name", "Title", "Work Email", "Work Phone", "Contact LinkedIn", "City", "Country",
  ],
};

export type ImportInvestor = { name: string; lead?: boolean; followOn?: boolean; boardSeat?: boolean; /** A firm picked by hand in the preview. */ firmId?: string | null };
export type DealRecord = {
  "Company Name"?: string;
  "Company Website"?: string;
  /** Required for a company not in the database (brief 4.2). */
  "Company Sector"?: string;
  "Company Vertical"?: string;
  "Company Description"?: string;
  "Round Type"?: string;
  Date?: string;
  Amount?: string;
  Currency?: string;
  Investors?: ImportInvestor[];
  Source?: string;
};
export type ImportRecord = Record<string, string> | DealRecord;

/** Rows a piece holds, and characters of free text a piece holds. */
export const PIECE_ROWS = 40;
export const PIECE_CHARS = 15_000;
/** Most records one import reads. */
export const MAX_RECORDS = 500;
export const IMPORT_MAX_BYTES = 3 * 1024 * 1024;

function tsv(rows: string[][]): string {
  return rows.map((row) => row.map((cell) => cell.replace(/[\t\r\n]+/g, " ").trim()).join("\t")).join("\n");
}

/** A table: at least a header and one row, more than one column on most rows. */
function isTable(rows: string[][]): boolean {
  if (rows.length < 2) return false;
  const wide = rows.filter((row) => row.filter((cell) => cell.trim()).length > 1).length;
  return wide >= Math.max(2, rows.length * 0.6);
}

/** Splits a table into pieces of PIECE_ROWS rows, each with the header row. */
export function tablePieces(rows: string[][], label?: string): string[] {
  const header = rows[0];
  const body = rows.slice(1).filter((row) => row.some((cell) => cell.trim()));
  const pieces: string[] = [];
  for (let start = 0; start < body.length; start += PIECE_ROWS) {
    const part = tsv([header, ...body.slice(start, start + PIECE_ROWS)]);
    pieces.push(label ? `Sheet: ${label}\n${part}` : part);
  }
  return pieces;
}

/** Splits free text into pieces of about PIECE_CHARS, at blank lines where it can. */
export function textPieces(text: string): string[] {
  const clean = text.replace(/\r\n?/g, "\n").trim();
  if (!clean) return [];
  const pieces: string[] = [];
  let current = "";
  for (const block of clean.split(/\n\s*\n/)) {
    if (current && current.length + block.length + 2 > PIECE_CHARS) {
      pieces.push(current);
      current = "";
    }
    if (block.length > PIECE_CHARS) {
      for (let start = 0; start < block.length; start += PIECE_CHARS) pieces.push(block.slice(start, start + PIECE_CHARS));
      continue;
    }
    current = current ? `${current}\n\n${block}` : block;
  }
  if (current) pieces.push(current);
  return pieces;
}

/** Pasted or CSV / TSV text: a table when it looks like one, else free text. */
export function piecesFromText(text: string): string[] {
  const rows = parseCsv(text).map((row) => row.map((cell) => cell.trim()));
  return isTable(rows) ? tablePieces(rows) : textPieces(text);
}

/** A workbook: every tab with rows, as tables. */
export function piecesFromBook(book: Book): string[] {
  const pieces: string[] = [];
  for (const [name, sheet] of Object.entries(book)) {
    if (!sheet || !sheet.rows.length) continue;
    pieces.push(...tablePieces([sheet.header, ...sheet.rows.map((row) => row.map((cell) => cell ?? ""))], Object.keys(book).length > 1 ? name : undefined));
  }
  return pieces;
}

/** What each record is, once checked against the database. */
export type ImportStatus =
  | "new" // not in the database, has what it needs: staged as a new row
  | "update" // already in the database: empty fields filled, differences to Review
  | "name match" // a firm with the same name exists: staged only if ticked as a different fund
  | "missing" // required fields missing: type them in the table
  | "blocked"; // can't be staged (contact without its firm, deal without investors…)

export type ImportCheck = {
  status: ImportStatus;
  /** Required fields still empty. */
  missing: string[];
  /** What was found in the database, in plain words. */
  found: string | null;
  /** Other notes (investors linked or kept name only, invalid date…). */
  notes: string[];
  /** For contacts: the firm the person belongs to. */
  firmId?: string | null;
};

/** One line per record, for the preview table. */
export function recordLabel(kind: ImportKind, record: ImportRecord): string {
  const r = record as Record<string, unknown>;
  if (kind === "firm") return String(r["Firm Name"] ?? "(no name)");
  if (kind === "contact") return [r["First Name"], r["Last Name"]].filter(Boolean).join(" ") || String(r["Work Email"] ?? "(no name)");
  return [r["Company Name"], r["Round Type"]].filter(Boolean).join(" · ") || "(no company)";
}
