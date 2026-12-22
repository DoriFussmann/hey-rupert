// The Funds Database (v13 shape) as tables: one definition per workbook tab.
// The workbook's columns, in its order, are the contract: every tab maps to
// one fdb_ table with one text column per workbook column (snake_case), plus
// the columns every row carries (row_order, source, added_in, first_added,
// last_updated). Pure, no "server-only", so tests and the SQL generator use it.

export type TabName =
  | "README"
  | "Firms"
  | "Contacts"
  | "Companies"
  | "Rounds"
  | "Round Investors"
  | "Firm Similarity"
  | "Clients"
  | "Client Comparables"
  | "Match Log"
  | "Outcomes"
  | "Changelog";

export type TabDef = {
  name: TabName;
  table: string;
  /** The workbook's columns, in order. */
  headers: readonly string[];
  /** Columns (workbook headers) that identify a row. Empty = row_order. */
  key: readonly string[];
  /** Read-only columns: kept as loaded, never edited. */
  audit: readonly string[];
  /** Derived columns: recomputed at publish, never typed in. */
  derived: readonly string[];
  /**
   * Columns added after v13 (13.5 on), exported after the workbook's own and
   * before Source / Added In. Not expected in an uploaded v13 workbook.
   */
  added?: readonly string[];
  /** True for data tabs: they carry Source, Added In, First Added, Last Updated. */
  tracked: boolean;
};

/** "FirmID A" → "firm_id_a", "Industry (self-declared)" → "industry_self_declared". */
export function columnName(header: string): string {
  return header
    .replace(/LinkedIn/g, "Linkedin")
    .replace(/FundFinder/g, "Fundfinder")
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

const FIRMS = [
  "FirmID", "Firm Name", "Website Domain", "Type of Firm", "Region", "Year Founded", "Stage", "Financing",
  "Industry (self-declared)", "Vertical (self-declared)", "Geography", "Website", "LinkedIn", "X / Twitter", "HQ City",
  "HQ Country", "Business Model", "Cheque Min (GBP)", "Cheque Max (GBP)", "Leads Rounds", "Avg Deals per Year",
  "Last Fund Size", "Last Fund Announced", "Headcount", "Activity Status", "Fund Description", "Portfolio Sectors",
  "Notable Co-investors", "Similar Firms", "FundFinder Profile", "FundFinder Validated", "Website Check",
  "Website Checked On", "Source", "Notes", "Status Note", "Rounds in DB", "Companies in DB", "Last Deal Date",
  "Deals Last 12m", "Leads in DB", "Contacts", "Changed In", "Deals (v11.1 text)", "Firm Match",
] as const;

const CONTACTS = [
  "ContactID", "FirmID", "Principal Contact", "Office Lead Contact", "Prefix", "First Name", "Middle Initial", "Last Name",
  "Suffix", "Title", "Is Partner", "Work Email", "Work Phone", "Office Type", "Address 1", "Address 2", "City", "State",
  "Zip", "Country", "Phone", "Fax", "Email", "Contact LinkedIn", "Email Check", "Email Checked On", "Person Research",
  "Firm Match", "Source", "Contact Status", "Status Note", "Notes", "Changed In", "Firm Name (contact row, v11.1)",
  "Stage (contact row, v11.1)", "Website (contact row, v11.1)",
] as const;

const COMPANIES = [
  "CompanyID", "Company Name", "Name Variants", "Rounds", "Last Round Date", "Investors in DB", "Investors Named",
  "Website Domain", "Description", "Sector", "Vertical", "Niche", "Buyer", "Business Model", "HQ Country", "Status", "Source",
] as const;

const ROUNDS = [
  "RoundID", "CompanyID", "Company Name", "Date", "Date Precision", "Round Type", "Amount", "Currency", "Amount (GBP)",
  "Investors in DB", "Investors Named", "Source",
] as const;

const ROUND_INVESTORS = [
  "RoundID", "Company Name", "FirmID", "Firm Name", "Lead", "Follow-on", "Partner ContactID", "Source", "Linked By",
  "Original v11 text", "Note",
] as const;

export const TABS: readonly TabDef[] = [
  { name: "README", table: "fdb_readme", headers: ["Tab", "One row per", "Notes"], key: [], audit: [], derived: [], tracked: false },
  {
    name: "Firms", table: "fdb_firms", headers: FIRMS, key: ["FirmID"],
    audit: ["Deals (v11.1 text)", "Firm Match"],
    derived: [
      "Rounds in DB", "Companies in DB", "Last Deal Date", "Deals Last 12m", "Leads in DB", "Contacts",
      "Financing Type", "Invests in Funds", "Sectors From Deals", "Verticals From Deals",
    ],
    // Mandate Match (22 Dec 2026): typed or researched, not derived. Values: lib/fdb/mandates.ts.
    added: ["Financing Type", "Invests in Funds", "Sectors From Deals", "Verticals From Deals", "Mandate", "Mandate Strength", "Mandate Sectors"],
    tracked: true,
  },
  {
    name: "Contacts", table: "fdb_contacts", headers: CONTACTS, key: ["ContactID"],
    audit: ["Firm Match", "Firm Name (contact row, v11.1)", "Stage (contact row, v11.1)", "Website (contact row, v11.1)"],
    derived: [], tracked: true,
  },
  {
    name: "Companies", table: "fdb_companies", headers: COMPANIES, key: ["CompanyID"], audit: [],
    derived: ["Rounds", "Last Round Date", "Investors in DB", "Investors Named"],
    added: ["AI Filled"], tracked: true,
  },
  {
    name: "Rounds", table: "fdb_rounds", headers: ROUNDS, key: ["RoundID"], audit: [],
    derived: ["Investors in DB", "Investors Named"], tracked: true,
  },
  {
    name: "Round Investors", table: "fdb_round_investors", headers: ROUND_INVESTORS, key: ["RoundID", "FirmID", "Firm Name"],
    audit: ["Original v11 text"], derived: [], added: ["Board Seat"], tracked: true,
  },
  {
    name: "Firm Similarity", table: "fdb_firm_similarity",
    headers: ["FirmID A", "Firm A", "FirmID B", "Firm B", "Score", "Thematic", "Network", "Profile", "Computed On"],
    key: ["FirmID A", "FirmID B"], audit: [], derived: [], tracked: true,
  },
  {
    name: "Clients", table: "fdb_clients",
    headers: ["ClientID", "Company", "Stage", "Round Size", "HQ", "Markets", "Sectors", "Needs Lead", "Exclusions", "Source"],
    key: ["ClientID"], audit: [], derived: [], tracked: true,
  },
  {
    name: "Client Comparables", table: "fdb_client_comparables",
    headers: ["ClientID", "Client", "CompanyID", "Company", "Tier", "Exited", "Why", "Last Round", "Last Round Date"],
    key: ["ClientID", "CompanyID"], audit: [], derived: [], tracked: true,
  },
  {
    name: "Match Log", table: "fdb_match_log",
    headers: ["ClientID", "FirmID", "Rank", "Band", "List", "Score", "Thesis", "Evidence", "Lookalike", "Network", "Activity", "Role Fit", "Conflict", "Reason", "Run Date"],
    key: [], audit: [], derived: [], tracked: true,
  },
  { name: "Outcomes", table: "fdb_outcomes", headers: ["ClientID", "FirmID", "Status", "Date", "Note"], key: [], audit: [], derived: [], tracked: true },
  {
    name: "Changelog", table: "fdb_changelog",
    headers: ["Version", "Date", "Kind", "What", "Rows Firms", "Rows Contacts", "Rows Companies", "Rows Rounds", "Rows Round Investors"],
    key: ["Version"], audit: [], derived: [], tracked: false,
  },
];

/** Tabs in the workbook's order. */
export const TAB_ORDER: readonly TabName[] = TABS.map((tab) => tab.name);

export function tab(name: TabName): TabDef {
  const found = TABS.find((entry) => entry.name === name);
  if (!found) throw new Error(`Unknown tab ${name}`);
  return found;
}

/** Columns added by the database to tracked tabs, after the workbook's own. */
export const TRACK_HEADERS = ["Added In", "First Added", "Last Updated"] as const;

/**
 * The tab's columns on export: the workbook's, then Source when the workbook
 * has none, then Added In, First Added, Last Updated.
 */
export function exportHeaders(def: TabDef): string[] {
  if (!def.tracked) return [...def.headers, ...(def.added ?? [])];
  const extra = def.headers.includes("Source") ? [] : ["Source"];
  return [...def.headers, ...(def.added ?? []), ...extra, ...TRACK_HEADERS];
}

/** The workbook's columns plus the ones added after v13: every data column of the table. */
export function allHeaders(def: TabDef): string[] {
  return [...def.headers, ...(def.added ?? [])];
}

/** Database column of each export header, aligned with exportHeaders. */
export function exportColumns(def: TabDef): string[] {
  return exportHeaders(def).map(columnName);
}

/** Tables in dependency order (parents first). */
export const LOAD_ORDER = [
  "fdb_readme", "fdb_firms", "fdb_contacts", "fdb_companies", "fdb_rounds", "fdb_round_investors",
  "fdb_firm_similarity", "fdb_clients", "fdb_client_comparables", "fdb_match_log", "fdb_outcomes", "fdb_changelog",
] as const;
