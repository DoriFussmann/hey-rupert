// DB Overview: counts of a Fund Database version, by firm type, stage and so
// on, and by how many contacts a firm has. Pure module; counts only, no
// records.

import { MULTI_COLUMNS, type DbColumn, splitStored } from "./schema.ts";
import type { DbTable } from "./workbook.ts";

export type OverviewRow = { label: string; firms: number; contacts: number };

export type OverviewGroup = {
  column: string;
  title: string;
  note: string;
  rows: OverviewRow[];
  /** Values not shown (the list is cut to the largest). */
  more: number;
};

export type DbOverview = {
  label: string;
  records: number;
  firms: number;
  /** Has an email and no Contact Status. */
  matchable: number;
  blocked: number;
  noEmail: number;
  contactsPerFirm: { average: number; median: number; largest: number };
  /** Firms by how many contacts they have. */
  bySize: OverviewRow[];
  largestFirms: { name: string; contacts: number }[];
  groups: OverviewGroup[];
  /** Share of records with each field filled. */
  coverage: { field: string; filled: number }[];
};

const GROUPS: { column: DbColumn; title: string; note: string; blank: string; top?: number }[] = [
  { column: "Type of Firm", title: "By Firm Type", note: "", blank: "No type" },
  { column: "Stage", title: "By Stage", note: "A firm counts once in every stage it invests in.", blank: "No stage" },
  { column: "Industry", title: "By Industry", note: "A firm counts once in every industry it has.", blank: "No industry" },
  { column: "Vertical", title: "By Vertical", note: "Theme tags; many firms have none.", blank: "No vertical" },
  { column: "Financing", title: "By Financing", note: "", blank: "No financing" },
  { column: "Region", title: "By Region", note: "Where the firm is based.", blank: "No region" },
  { column: "Geography", title: "By Geography", note: "Where the firm invests. The 20 largest.", blank: "No geography", top: 20 },
  { column: "HQ Country", title: "By HQ Country", note: "The 15 largest.", blank: "No HQ country", top: 15 },
  { column: "Source", title: "By Source", note: "Where the records came from.", blank: "No source" },
  { column: "Contact Status", title: "By Contact Status", note: "A status blocks the contact from matching.", blank: "Matchable (no status)" },
  { column: "Changed In", title: "By Version Last Changed", note: "The version that last touched the record.", blank: "Unchanged since it entered" },
];

const SIZES: { label: string; from: number; to: number }[] = [
  { label: "1 contact", from: 1, to: 1 },
  { label: "2 to 3", from: 2, to: 3 },
  { label: "4 to 5", from: 4, to: 5 },
  { label: "6 to 10", from: 6, to: 10 },
  { label: "11 to 20", from: 11, to: 20 },
  { label: "21 to 50", from: 21, to: 50 },
  { label: "Over 50", from: 51, to: Infinity },
];

const COVERAGE: DbColumn[] = [
  "Work Email", "First Name", "Last Name", "Title", "Website", "Type of Firm", "Stage", "Financing", "Industry", "Vertical",
  "Geography", "Region", "Year Founded", "HQ City", "HQ Country", "City", "Country", "Work Phone",
];

export function buildOverview(label: string, table: DbTable): DbOverview {
  const at = new Map(table.header.map((name, index) => [name, index]));
  const cell = (row: string[], column: string) => {
    const index = at.get(column);
    return index === undefined ? "" : (row[index] ?? "");
  };

  const perFirm = new Map<string, { name: string; contacts: number }>();
  const tallies = GROUPS.map(() => new Map<string, { contacts: number; firms: Set<string> }>());
  const filled = COVERAGE.map(() => 0);
  let matchable = 0;
  let blocked = 0;
  let noEmail = 0;

  table.rows.forEach((row, position) => {
    // A record with no FirmID is its own firm, so it is still counted.
    const firmId = cell(row, "FirmID") || `row-${position}`;
    const firm = perFirm.get(firmId) ?? { name: cell(row, "Firm Name"), contacts: 0 };
    firm.contacts += 1;
    perFirm.set(firmId, firm);

    const email = cell(row, "Work Email");
    const status = cell(row, "Contact Status");
    if (!email) noEmail += 1;
    if (status) blocked += 1;
    if (email && !status) matchable += 1;
    COVERAGE.forEach((column, index) => {
      if (cell(row, column)) filled[index] += 1;
    });

    GROUPS.forEach((group, index) => {
      const value = cell(row, group.column);
      const tokens = !value ? [group.blank] : MULTI_COLUMNS.includes(group.column) ? splitStored(value) : [value];
      for (const token of Array.from(new Set(tokens))) {
        const tally = tallies[index].get(token) ?? { contacts: 0, firms: new Set<string>() };
        tally.contacts += 1;
        tally.firms.add(firmId);
        tallies[index].set(token, tally);
      }
    });
  });

  const sizes = Array.from(perFirm.values(), (firm) => firm.contacts).sort((a, b) => a - b);
  const middle = sizes.length ? (sizes[Math.floor((sizes.length - 1) / 2)] + sizes[Math.ceil((sizes.length - 1) / 2)]) / 2 : 0;

  return {
    label,
    records: table.rows.length,
    firms: perFirm.size,
    matchable,
    blocked,
    noEmail,
    contactsPerFirm: {
      average: perFirm.size ? Math.round((table.rows.length / perFirm.size) * 10) / 10 : 0,
      median: middle,
      largest: sizes[sizes.length - 1] ?? 0,
    },
    bySize: SIZES.map((size) => {
      const inSize = sizes.filter((count) => count >= size.from && count <= size.to);
      return { label: size.label, firms: inSize.length, contacts: inSize.reduce((sum, count) => sum + count, 0) };
    }).filter((row) => row.firms > 0),
    largestFirms: Array.from(perFirm.values())
      .sort((a, b) => b.contacts - a.contacts || a.name.localeCompare(b.name, "en"))
      .slice(0, 10)
      .map((firm) => ({ name: firm.name || "(no name)", contacts: firm.contacts })),
    groups: GROUPS.map((group, index) => {
      const rows = Array.from(tallies[index].entries(), ([token, tally]) => ({ label: token, firms: tally.firms.size, contacts: tally.contacts })).sort(
        (a, b) => b.firms - a.firms || b.contacts - a.contacts || a.label.localeCompare(b.label, "en"),
      );
      const shown = group.top ? rows.slice(0, group.top) : rows;
      return { column: group.column, title: group.title, note: group.note, rows: shown, more: rows.length - shown.length };
    }),
    coverage: COVERAGE.map((field, index) => ({ field, filled: filled[index] })),
  };
}
