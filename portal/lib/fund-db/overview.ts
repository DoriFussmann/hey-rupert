// DB Overview: counts of a Fund Database version, by firm type, stage and so
// on, by how many contacts a firm has, and (from v11) the funds' own data:
// deals, website checks, activity. Pure module; counts only, no records.
//
// From v11 a workbook has one Overview row per fund (Record Type = Overview)
// and one Contact row per person. Contacts are counted from Contact rows only;
// a fund's fields are read from its Overview row (from its first contact when
// it has none, as in older versions).

import { FIRM_COLUMNS, FUND_COLUMNS, MULTI_COLUMNS, RECORD_TYPE, type DbColumn, splitStored } from "./schema.ts";
import { isOverviewRow } from "./scan.ts";
import type { DbTable } from "./workbook.ts";

/** Bumped when the shape changes, so a stored overview of an older shape is counted again. */
export const OVERVIEW_SHAPE = 2;

export type OverviewRow = { label: string; firms: number; contacts: number };

export type OverviewGroup = {
  column: string;
  title: string;
  note: string;
  rows: OverviewRow[];
  /** Values not shown (the list is cut to the largest). */
  more: number;
};

/** A row of the deals counts: funds with at least one such deal, and the deals. */
export type DealRow = { label: string; funds: number; deals: number };

export type DbOverview = {
  shape: number;
  label: string;
  /** Every row of the workbook (the version's record count). */
  records: number;
  /** Contact rows. */
  contacts: number;
  /** Overview rows (one per fund from v11; 0 before). */
  overviews: number;
  firms: number;
  /** Funds with an Overview row and no contact. */
  firmsWithoutContacts: number;
  /** Has an email and no Contact Status. */
  matchable: number;
  blocked: number;
  noEmail: number;
  contactsPerFirm: { average: number; median: number; largest: number };
  /** Firms by how many contacts they have. */
  bySize: OverviewRow[];
  largestFirms: { name: string; contacts: number }[];
  groups: OverviewGroup[];
  /** Share of contacts with each contact field filled. */
  coverage: { field: string; filled: number }[];
  /** Share of funds with each fund field filled (over `firms`). */
  fundCoverage: { field: string; filled: number }[];
  deals: {
    /** Funds with at least one deal listed. */
    funds: number;
    total: number;
    /** Deals marked (lead). */
    lead: number;
    /** Deals marked (follow-on). */
    followOn: number;
    byCount: DealRow[];
    byRound: DealRow[];
    byYear: DealRow[];
  };
};

type GroupSpec = { column: DbColumn; title: string; note: string; blank: string; top?: number; level: "firm" | "contact"; token?: (value: string) => string[] };

const firstPart = (value: string) => [value.split(":")[0].trim() || value];
const month = (value: string) => [value.slice(0, 7)];

const GROUPS: GroupSpec[] = [
  { column: "Type of Firm", title: "By Firm Type", note: "", blank: "No type", level: "firm" },
  { column: "Stage", title: "By Stage", note: "A firm counts once in every stage it invests in.", blank: "No stage", level: "firm" },
  { column: "Industry", title: "By Industry", note: "A firm counts once in every industry it has.", blank: "No industry", level: "firm" },
  { column: "Vertical", title: "By Vertical", note: "Theme tags; many firms have none.", blank: "No vertical", level: "firm" },
  { column: "Financing", title: "By Financing", note: "", blank: "No financing", level: "firm" },
  { column: "Region", title: "By Region", note: "Where the firm is based.", blank: "No region", level: "firm" },
  { column: "Geography", title: "By Geography", note: "Where the firm invests. The 20 largest.", blank: "No geography", top: 20, level: "firm" },
  { column: "HQ Country", title: "By HQ Country", note: "The 15 largest.", blank: "No HQ country", top: 15, level: "firm" },
  { column: "Activity Status", title: "By Activity", note: "From FundFinder, where it covers the fund.", blank: "Not known", level: "firm" },
  { column: "Business Model", title: "By Business Model", note: "Who the fund's companies sell to, where known.", blank: "Not known", level: "firm" },
  { column: "Leads Rounds", title: "Leads Rounds", note: "Whether the fund leads, where known.", blank: "Not known", level: "firm" },
  {
    column: "Website Check",
    title: "By Website Check",
    note: "The last check of the fund's website. Checked per client; a check older than 30 days is redone.",
    blank: "Not checked",
    level: "firm",
    token: firstPart,
  },
  { column: "Website Checked On", title: "Website Checked, by Month", note: "When the last check ran.", blank: "Not checked", level: "firm", token: month },
  { column: "Portfolio Sectors", title: "By Portfolio Sector", note: "Sectors of the companies in the fund's researched deals. The 15 largest.", blank: "No researched deals", top: 15, level: "firm", token: (value) => splitStored(value).map((part) => part.replace(/\s*\(\d+\)$/, "")) },
  { column: "Source", title: "By Source", note: "Where the records came from.", blank: "No source", level: "contact" },
  { column: "Contact Status", title: "By Contact Status", note: "A status blocks the contact from matching.", blank: "Matchable (no status)", level: "contact" },
  { column: "Email Check", title: "By Email Check", note: "The last check of the contact's address.", blank: "Not checked", level: "contact" },
  { column: "Changed In", title: "By Version Last Changed", note: "The version that last touched the record.", blank: "Unchanged since it entered", level: "contact" },
];

const SIZES: { label: string; from: number; to: number }[] = [
  { label: "No contacts", from: 0, to: 0 },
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
  "Geography", "Region", "Year Founded", "HQ City", "HQ Country", "City", "Country", "Work Phone", "Contact LinkedIn",
  "Email Check", "Person Research",
];

const FUND_COVERAGE: DbColumn[] = [
  "Website", "Type of Firm", "Stage", "Financing", "Industry", "Vertical", "Geography", "HQ Country", "Year Founded",
  "Fund Description", "Deals", "Portfolio Sectors", "LinkedIn", "Cheque Min (GBP)", "Leads Rounds", "Activity Status",
  "Website Check", "Similar Firms",
];

const DEAL_COUNTS: { label: string; from: number; to: number }[] = [
  { label: "1 deal", from: 1, to: 1 },
  { label: "2 to 3", from: 2, to: 3 },
  { label: "4 to 5", from: 4, to: 5 },
  { label: "6 to 10", from: 6, to: 10 },
  { label: "Over 10", from: 11, to: Infinity },
];

const ROUNDS = ["Pre-Seed/Seed", "Pre-Seed", "Seed", "Series A", "Series B", "Series C", "Series D", "Series E", "Series F", "Series G", "Series H"];

/** One deal of the Deals column, "Nov 2026, $4m Seed, Tano (lead)": its round, year and tags. */
export function readDeal(entry: string): { round: string; year: string | null; lead: boolean; followOn: boolean } {
  const text = entry.trim().replace(/\s*\[with [^\]]*\]\s*$/i, "");
  const tags = text.match(/\(([^()]*)\)\s*$/)?.[1].toLowerCase() ?? "";
  const year = text.match(/^(?:[A-Z][a-z]{2} )?((?:19|20)\d\d)\b/)?.[1] ?? null;
  const lower = text.toLowerCase();
  let round = "Other round";
  for (const name of ROUNDS) {
    if (lower.includes(name.toLowerCase())) {
      round = name.startsWith("Series") && ["Series C", "Series D", "Series E", "Series F", "Series G", "Series H"].includes(name) ? "Series C and later" : name;
      break;
    }
  }
  if (round === "Other round" && /undisclosed/.test(lower)) round = "Undisclosed round";
  return { round, year, lead: /\blead\b/.test(tags), followOn: /follow-on/.test(tags) };
}

export function buildOverview(label: string, table: DbTable): DbOverview {
  const at = new Map(table.header.map((name, index) => [name, index]));
  const cell = (row: string[], column: string) => {
    const index = at.get(column);
    return index === undefined ? "" : (row[index] ?? "");
  };
  const recordType = at.get(RECORD_TYPE);
  const firmLevel: DbColumn[] = [...FIRM_COLUMNS, ...FUND_COLUMNS];

  type Firm = { name: string; contacts: number; values: Map<string, string>; fromOverview: boolean };
  const perFirm = new Map<string, Firm>();
  const contactRows: { row: string[]; firmId: string }[] = [];
  let overviews = 0;

  table.rows.forEach((row, position) => {
    // A record with no FirmID is its own firm, so it is still counted.
    const firmId = cell(row, "FirmID") || `row-${position}`;
    const overview = isOverviewRow(row, recordType);
    const firm = perFirm.get(firmId) ?? { name: cell(row, "Firm Name"), contacts: 0, values: new Map<string, string>(), fromOverview: false };
    if (overview || (!firm.fromOverview && firm.values.size === 0)) {
      firm.values = new Map(firmLevel.map((column) => [column, cell(row, column)]));
      firm.name = cell(row, "Firm Name") || firm.name;
      firm.fromOverview = overview;
    }
    if (overview) overviews += 1;
    else {
      firm.contacts += 1;
      contactRows.push({ row, firmId });
    }
    perFirm.set(firmId, firm);
  });

  let matchable = 0;
  let blocked = 0;
  let noEmail = 0;
  const filled = COVERAGE.map(() => 0);
  for (const { row } of contactRows) {
    const email = cell(row, "Work Email");
    const status = cell(row, "Contact Status");
    if (!email) noEmail += 1;
    if (status) blocked += 1;
    if (email && !status) matchable += 1;
    COVERAGE.forEach((column, index) => {
      if (cell(row, column)) filled[index] += 1;
    });
  }

  const tokensOf = (group: GroupSpec, value: string) =>
    !value ? [group.blank] : group.token ? group.token(value) : MULTI_COLUMNS.includes(group.column) ? splitStored(value) : [value];

  const groups: OverviewGroup[] = GROUPS.filter((group) => at.has(group.column)).map((group) => {
    const tally = new Map<string, { contacts: number; firms: Set<string> }>();
    const add = (token: string, firmId: string, contacts: number) => {
      const entry = tally.get(token) ?? { contacts: 0, firms: new Set<string>() };
      entry.contacts += contacts;
      entry.firms.add(firmId);
      tally.set(token, entry);
    };
    if (group.level === "firm") {
      for (const [firmId, firm] of Array.from(perFirm.entries())) {
        for (const token of Array.from(new Set(tokensOf(group, firm.values.get(group.column) ?? "")))) add(token, firmId, firm.contacts);
      }
    } else {
      for (const { row, firmId } of contactRows) {
        for (const token of Array.from(new Set(tokensOf(group, cell(row, group.column))))) add(token, firmId, 1);
      }
    }
    const rows = Array.from(tally.entries(), ([token, entry]) => ({ label: token, firms: entry.firms.size, contacts: entry.contacts })).sort(
      (a, b) => b.firms - a.firms || b.contacts - a.contacts || a.label.localeCompare(b.label, "en"),
    );
    const shown = group.top ? rows.slice(0, group.top) : rows;
    return { column: group.column, title: group.title, note: group.note, rows: shown, more: rows.length - shown.length };
  });

  // Deals: one count per fund's Deals column.
  const dealsPerFund: number[] = [];
  const byRound = new Map<string, { funds: Set<string>; deals: number }>();
  const byYear = new Map<string, { funds: Set<string>; deals: number }>();
  let lead = 0;
  let followOn = 0;
  const bump = (map: Map<string, { funds: Set<string>; deals: number }>, key: string, firmId: string) => {
    const entry = map.get(key) ?? { funds: new Set<string>(), deals: 0 };
    entry.deals += 1;
    entry.funds.add(firmId);
    map.set(key, entry);
  };
  for (const [firmId, firm] of Array.from(perFirm.entries())) {
    const entries = splitStored(firm.values.get("Deals") ?? "");
    if (entries.length === 0) continue;
    dealsPerFund.push(entries.length);
    for (const entry of entries) {
      const deal = readDeal(entry);
      bump(byRound, deal.round, firmId);
      bump(byYear, deal.year ?? "No date", firmId);
      if (deal.lead) lead += 1;
      if (deal.followOn) followOn += 1;
    }
  }
  const dealRows = (map: Map<string, { funds: Set<string>; deals: number }>) =>
    Array.from(map.entries(), ([key, entry]) => ({ label: key, funds: entry.funds.size, deals: entry.deals }));

  const firms = Array.from(perFirm.values());
  const sizes = firms.map((firm) => firm.contacts).sort((a, b) => a - b);
  const withContacts = sizes.filter((count) => count > 0);
  const middle = withContacts.length
    ? (withContacts[Math.floor((withContacts.length - 1) / 2)] + withContacts[Math.ceil((withContacts.length - 1) / 2)]) / 2
    : 0;

  return {
    shape: OVERVIEW_SHAPE,
    label,
    records: table.rows.length,
    contacts: contactRows.length,
    overviews,
    firms: perFirm.size,
    firmsWithoutContacts: firms.filter((firm) => firm.contacts === 0).length,
    matchable,
    blocked,
    noEmail,
    contactsPerFirm: {
      average: withContacts.length ? Math.round((contactRows.length / withContacts.length) * 10) / 10 : 0,
      median: middle,
      largest: sizes[sizes.length - 1] ?? 0,
    },
    bySize: SIZES.map((size) => {
      const inSize = sizes.filter((count) => count >= size.from && count <= size.to);
      return { label: size.label, firms: inSize.length, contacts: inSize.reduce((sum, count) => sum + count, 0) };
    }).filter((row) => row.firms > 0),
    largestFirms: firms
      .sort((a, b) => b.contacts - a.contacts || a.name.localeCompare(b.name, "en"))
      .slice(0, 10)
      .map((firm) => ({ name: firm.name || "(no name)", contacts: firm.contacts })),
    groups,
    coverage: COVERAGE.filter((column) => at.has(column)).map((field) => ({ field, filled: filled[COVERAGE.indexOf(field)] })),
    fundCoverage: FUND_COVERAGE.filter((column) => at.has(column)).map((field) => ({
      field,
      filled: firms.filter((firm) => Boolean(firm.values.get(field))).length,
    })),
    deals: {
      funds: dealsPerFund.length,
      total: dealsPerFund.reduce((sum, count) => sum + count, 0),
      lead,
      followOn,
      byCount: DEAL_COUNTS.map((band) => {
        const inBand = dealsPerFund.filter((count) => count >= band.from && count <= band.to);
        return { label: band.label, funds: inBand.length, deals: inBand.reduce((sum, count) => sum + count, 0) };
      }).filter((row) => row.funds > 0),
      byRound: dealRows(byRound).sort((a, b) => b.deals - a.deals || a.label.localeCompare(b.label, "en")),
      byYear: dealRows(byYear).sort((a, b) => (a.label === "No date" ? 1 : b.label === "No date" ? -1 : b.label.localeCompare(a.label))),
    },
  };
}

/** A share rounded to a whole percent: "43%", "<1%", ">99%". */
export function wholePercent(part: number, whole: number) {
  if (!whole) return "0%";
  const share = (part / whole) * 100;
  return `${share > 0 && share < 1 ? "<1" : share > 99 && share < 100 ? ">99" : Math.round(share)}%`;
}

/** Every count of the overview as a Markdown document, for download. */
export function overviewMarkdown(overview: DbOverview): string {
  const n = (value: number) => value.toLocaleString("en-US");
  const cell = (text: string) => text.replace(/\|/g, "\\|");
  const lines: string[] = [];
  const table = (head: string[], rows: string[][]) => {
    lines.push(`| ${head.join(" | ")} |`, `| ${head.map((_, index) => (index === 0 ? "---" : "---:")).join(" | ")} |`);
    for (const row of rows) lines.push(`| ${row.map(cell).join(" | ")} |`);
    lines.push("");
  };
  const counts = (rows: OverviewRow[], totals: { firms: number; contacts: number }, firmsLabel = "Funds", contactsLabel = "Contacts") =>
    table(
      ["", firmsLabel, `% of ${firmsLabel.toLowerCase()}`, contactsLabel, `% of ${contactsLabel.toLowerCase()}`],
      rows.map((row) => [row.label, n(row.firms), wholePercent(row.firms, totals.firms), n(row.contacts), wholePercent(row.contacts, totals.contacts)]),
    );
  const all = { firms: overview.firms, contacts: overview.contacts };

  lines.push(`# DB Overview: v${overview.label}`, "");
  lines.push("Percents are shares of all funds or all contacts. A fund can count in several values of a list (stage, industry, geography).", "");
  lines.push("## Totals", "");
  table(
    ["", "Count", "%"],
    [
      ["Records (rows)", n(overview.records), ""],
      ["Funds", n(overview.firms), "100%"],
      ["Fund Overview rows", n(overview.overviews), wholePercent(overview.overviews, overview.firms)],
      ["Funds without contacts", n(overview.firmsWithoutContacts), wholePercent(overview.firmsWithoutContacts, overview.firms)],
      ["Funds with deals", n(overview.deals.funds), wholePercent(overview.deals.funds, overview.firms)],
      ["Deals listed", n(overview.deals.total), ""],
      ["Contacts", n(overview.contacts), "100%"],
      ["Matchable contacts", n(overview.matchable), wholePercent(overview.matchable, overview.contacts)],
      ["Blocked contacts", n(overview.blocked), wholePercent(overview.blocked, overview.contacts)],
      ["Contacts with no email", n(overview.noEmail), wholePercent(overview.noEmail, overview.contacts)],
    ],
  );
  lines.push(
    `Contacts per fund (funds with contacts): average ${overview.contactsPerFirm.average}, median ${n(overview.contactsPerFirm.median)}, largest ${n(overview.contactsPerFirm.largest)}.`,
    "",
  );

  lines.push("## Funds by Number of Contacts", "");
  counts(overview.bySize, all);
  lines.push("## Funds With the Most Contacts", "");
  table(["Fund", "Contacts", "% of contacts"], overview.largestFirms.map((firm) => [firm.name, n(firm.contacts), wholePercent(firm.contacts, overview.contacts)]));

  for (const group of overview.groups) {
    lines.push(`## ${group.title}`, "");
    if (group.note) lines.push(group.note, "");
    counts(group.rows, all);
    if (group.more) lines.push(`And ${n(group.more)} more.`, "");
  }

  if (overview.deals.total > 0) {
    const deals = { firms: overview.deals.funds, contacts: overview.deals.total };
    const dealRows = (rows: DealRow[]) => rows.map((row) => ({ label: row.label, firms: row.funds, contacts: row.deals }));
    lines.push("## Deals", "");
    lines.push(
      `${n(overview.deals.total)} deals at ${n(overview.deals.funds)} funds; ${n(overview.deals.lead)} led (${wholePercent(overview.deals.lead, overview.deals.total)}), ` +
        `${n(overview.deals.followOn)} follow-ons (${wholePercent(overview.deals.followOn, overview.deals.total)}). Percents are shares of funds with deals and of all deals.`,
      "",
    );
    lines.push("### Deals by Round", "");
    counts(dealRows(overview.deals.byRound), deals, "Funds", "Deals");
    lines.push("### Deals by Year", "");
    counts(dealRows(overview.deals.byYear), deals, "Funds", "Deals");
    lines.push("### Funds by Number of Deals", "");
    counts(dealRows(overview.deals.byCount), deals, "Funds", "Deals");
  }

  if (overview.fundCoverage.length > 0) {
    lines.push("## How Complete the Funds Are", "");
    table(["Field", "Funds filled", "%"], overview.fundCoverage.map((item) => [item.field, n(item.filled), wholePercent(item.filled, overview.firms)]));
  }
  lines.push("## How Complete the Contacts Are", "");
  table(["Field", "Contacts filled", "%"], overview.coverage.map((item) => [item.field, n(item.filled), wholePercent(item.filled, overview.contacts)]));
  return lines.join("\n");
}
