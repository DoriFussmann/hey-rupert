// Turning what was dropped or pasted into lines in the database's schema.
// Pure module. A table with a recognisable header row is read here; anything
// else (free text, a table without headers) goes to the AI reader.

import { parseCsv } from "../csv.ts";
import { DB_COLUMNS, type DbColumn, type HeaderTarget, type LineValues, headerTarget, isEmail, splitName } from "./schema.ts";

export const UPDATE_MAX_BYTES = 3 * 1024 * 1024;
export const UPDATE_MAX_LINES = 2000;
/** Lines one update may send to AI enrichment. */
export const UPDATE_AI_LINES = 200;
/** Text sent to the AI reader when the input is not a table. */
export const UPDATE_AI_TEXT_CHARS = 40_000;

export type ColumnMap = {
  /** Input header → the schema column it was read as. */
  used: { header: string; column: HeaderTarget; by: "name" | "ai" }[];
  /** Input headers that were not read. */
  ignored: string[];
};

export type Intake =
  | { kind: "table"; header: string[]; rows: string[][]; targets: (HeaderTarget | null)[] }
  | { kind: "text"; text: string };

/** Splits pasted or CSV text into a table. Pasted spreadsheet rows are tab-separated. */
export function textToTable(text: string): string[][] {
  return parseCsv(text).map((row) => row.map((cell) => cell.replace(/\s+/g, " ").trim()));
}

/**
 * Decides whether the input is a table with a header row we can read. It is
 * when the first row has no email in it and names an email column or a name
 * and a firm.
 */
export function readIntake(table: string[][], rawText: string): Intake {
  const header = table[0] ?? [];
  const targets = header.map((cell) => headerTarget(cell));
  // "Email" is the firm's inbox only beside a Work Email column; alone, it is the person's email.
  if (!targets.includes("Work Email") && targets.includes("Email")) targets[targets.indexOf("Email")] = "Work Email";
  const has = (target: HeaderTarget) => targets.includes(target);
  const headerLooksLikeData = header.some((cell) => isEmail(cell));
  const readable =
    !headerLooksLikeData &&
    header.length > 1 &&
    (has("Work Email") || ((has("First Name") || has("name")) && has("Firm Name")));
  if (readable && table.length > 1) return { kind: "table", header, rows: table.slice(1), targets };
  return { kind: "text", text: rawText };
}

/** Lines from a table, with the first header that maps to a column winning. */
export function tableToLines(
  header: string[],
  rows: string[][],
  targets: (HeaderTarget | null)[],
  aiTargets: (HeaderTarget | null)[] = [],
): { lines: LineValues[]; map: ColumnMap } {
  const map: ColumnMap = { used: [], ignored: [] };
  const taken = new Set<HeaderTarget>();
  const columns: (HeaderTarget | null)[] = header.map((name, index) => {
    const byName = targets[index] ?? null;
    const target = byName ?? aiTargets[index] ?? null;
    if (!name.trim()) return null;
    if (!target || taken.has(target)) {
      map.ignored.push(name);
      return null;
    }
    taken.add(target);
    map.used.push({ header: name, column: target, by: byName ? "name" : "ai" });
    return target;
  });
  const lines: LineValues[] = [];
  for (const row of rows) {
    const line: LineValues = {};
    columns.forEach((target, index) => {
      const cell = (row[index] ?? "").trim();
      if (!target || !cell) return;
      if (target === "name") {
        const { first, last } = splitName(cell);
        if (first && !line["First Name"]) line["First Name"] = first;
        if (last && !line["Last Name"]) line["Last Name"] = last;
      } else {
        line[target] = cell;
      }
    });
    if (Object.keys(line).length > 0) lines.push(line);
  }
  return { lines, map };
}

/** Keeps only schema columns with text in them (for lines that came from AI or an edit). */
export function cleanLine(input: unknown): LineValues {
  const line: LineValues = {};
  if (!input || typeof input !== "object") return line;
  for (const column of DB_COLUMNS) {
    const value = (input as Record<string, unknown>)[column];
    if (typeof value === "string" && value.trim()) line[column as DbColumn] = value.replace(/\s+/g, " ").trim().slice(0, 2000);
  }
  return line;
}
