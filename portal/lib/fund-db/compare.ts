// Comparing a workbook offered as the next version with the latest one, so
// nothing is lost without the admin seeing it. Pure module.

import { KEY_COLUMNS, OVERVIEW_ROW, RECORD_TYPE } from "./schema.ts";
import type { DbTable } from "./workbook.ts";

/** "Hey Rupert Funds Database v11.xlsx" → "11"; null when the name holds no version or is not an .xlsx. */
export function versionLabelOfFile(fileName: string): string | null {
  if (!/\.xlsx$/i.test(fileName)) return null;
  return fileName.replace(/\.xlsx$/i, "").match(/(?:^|[\s_-])v(\d+(?:\.\d+)?)(?=[\s_()-]|$)/i)?.[1] ?? null;
}

/** Whether version `label` comes after `latest` ("11" after "10", "10.1" after "10", "10" after "9.3"). */
export function isLaterVersion(label: string, latest: string): boolean {
  const [a, b] = label.split(".").map(Number);
  const [c, d] = latest.split(".").map(Number);
  if (![a, c].every(Number.isFinite)) return false;
  return a > c || (a === c && (b || 0) > (d || 0));
}

const SAMPLE = 20;

export type VersionComparison = {
  records: number;
  contacts: number;
  overviews: number;
  firms: number;
  columns: number;
  /** Key columns the file lacks: it cannot be a version. */
  missingKeyColumns: string[];
  columnsAdded: string[];
  /** Columns of the latest version the file lacks. */
  columnsLost: string[];
  /** Contacts of the latest version (by email) not in the file. */
  emailsLost: { count: number; sample: string[] };
  emailsAdded: number;
  /** Contacts in both whose values differ in a column both have. */
  contactsChanged: number;
  firmsLost: { count: number; sample: string[] };
  firmsAdded: number;
  /** Contacts in both, identical in every column the latest version has. */
  contactsUnchanged: number;
  /** Contacts with no email in the latest version and not found in the file by FirmID and name. */
  noEmailLost: number;
};

function contactsOf(table: DbTable) {
  const recordType = table.header.indexOf(RECORD_TYPE);
  return table.rows.filter((row) => recordType < 0 || row[recordType] !== OVERVIEW_ROW);
}

/** What the file would change compared with the latest version. */
export function compareVersions(base: DbTable, next: DbTable): VersionComparison {
  const at = (table: DbTable, column: string) => table.header.indexOf(column);
  const baseContacts = contactsOf(base);
  const nextContacts = contactsOf(next);
  const shared = base.header.filter((column) => next.header.includes(column));
  const baseAt = shared.map((column) => at(base, column));
  const nextAt = shared.map((column) => at(next, column));

  const emailKey = (table: DbTable, row: string[]) => (row[at(table, "Work Email")] ?? "").trim().toLowerCase();
  const personKey = (table: DbTable, row: string[]) =>
    `${row[at(table, "FirmID")] ?? ""}|${(row[at(table, "First Name")] ?? "").toLowerCase()}|${(row[at(table, "Last Name")] ?? "").toLowerCase()}`;

  const nextByEmail = new Map<string, string[]>();
  const nextPeople = new Set<string>();
  for (const row of nextContacts) {
    const email = emailKey(next, row);
    if (email && !nextByEmail.has(email)) nextByEmail.set(email, row);
    nextPeople.add(personKey(next, row));
  }
  const baseEmails = new Set<string>();
  const lost: string[] = [];
  let changed = 0;
  let unchanged = 0;
  let noEmailLost = 0;
  for (const row of baseContacts) {
    const email = emailKey(base, row);
    if (!email) {
      if (!nextPeople.has(personKey(base, row))) noEmailLost += 1;
      continue;
    }
    if (baseEmails.has(email)) continue;
    baseEmails.add(email);
    const other = nextByEmail.get(email);
    if (!other) {
      lost.push(email);
      continue;
    }
    const same = baseAt.every((index, position) => (row[index] ?? "") === (other[nextAt[position]] ?? ""));
    if (same) unchanged += 1;
    else changed += 1;
  }

  const firmIds = (table: DbTable) => new Set(table.rows.map((row) => row[at(table, "FirmID")] ?? "").filter(Boolean));
  const baseFirms = firmIds(base);
  const nextFirms = firmIds(next);
  const firmsLost = Array.from(baseFirms).filter((id) => !nextFirms.has(id));
  const overviews = next.rows.length - nextContacts.length;

  return {
    records: next.rows.length,
    contacts: nextContacts.length,
    overviews,
    firms: nextFirms.size,
    columns: next.header.length,
    missingKeyColumns: KEY_COLUMNS.filter((column) => !next.header.includes(column)),
    columnsAdded: next.header.filter((column) => !base.header.includes(column)),
    columnsLost: base.header.filter((column) => !next.header.includes(column)),
    emailsLost: { count: lost.length, sample: lost.slice(0, SAMPLE) },
    emailsAdded: Array.from(nextByEmail.keys()).filter((email) => !baseEmails.has(email)).length,
    contactsChanged: changed,
    firmsLost: { count: firmsLost.length, sample: firmsLost.slice(0, SAMPLE) },
    firmsAdded: Array.from(nextFirms).filter((id) => !baseFirms.has(id)).length,
    contactsUnchanged: unchanged,
    noEmailLost,
  };
}

/** A first line for What Changed, from the comparison. The admin edits it before Add. */
export function describeComparison(result: VersionComparison): string {
  const parts: string[] = [];
  if (result.columnsAdded.length > 0) parts.push(`${result.columnsAdded.length} new fields (${result.columnsAdded.slice(0, 6).join(", ")}${result.columnsAdded.length > 6 ? "…" : ""}).`);
  if (result.overviews > 0) parts.push(`${result.overviews.toLocaleString("en-US")} fund Overview rows.`);
  parts.push(
    `${result.contacts.toLocaleString("en-US")} contacts: ${result.emailsAdded.toLocaleString("en-US")} added, ` +
      `${result.contactsChanged.toLocaleString("en-US")} changed, ${result.emailsLost.count.toLocaleString("en-US")} removed.`,
  );
  if (result.firmsAdded > 0) parts.push(`${result.firmsAdded.toLocaleString("en-US")} new funds.`);
  return parts.join(" ");
}
