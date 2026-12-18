// Database Versions Controls: the Fund Database's file versions, the rules for
// numbering them and the field tiers. Pure module (no server code).
//
// Reference only: nothing here is read by matching, and no version below is
// applied to the live database by this page. Source: the Fund Database handoff
// and "Versions Evolution" (CEO, 2026-12-13). The versions themselves live in
// the fund_db_file_versions table; DB_VERSIONS is its seed and the fallback.

export type DbVersionKind = "Base" | "Major" | "Point";

export type DbVersion = {
  /** "7.2": shown as v7.2. */
  label: string;
  kind: DbVersionKind;
  /** What kind of change made the version, e.g. "Schema". */
  change: string;
  what: string;
  records: number;
};

/** Oldest first. The last one is the latest. */
export const DB_VERSIONS: readonly DbVersion[] = [
  {
    label: "1",
    kind: "Base",
    change: "Provider workbook",
    what: "Funds_Merged_Criteria.xlsx: the All Contacts tab as the one master table. Firms and Offices tabs dropped (their content is on the contact rows).",
    records: 55970,
  },
  { label: "1.1", kind: "Point", change: "Records added", what: "1 record: the only contact at WRF Capital, from the Offices tab.", records: 55971 },
  { label: "2", kind: "Major", change: "Schema", what: "New field: Source (where each record came from).", records: 55971 },
  {
    label: "3",
    kind: "Major",
    change: "Records added",
    what: "72 Israel VC Forum records. Folded in: 2 existing people's emails updated.",
    records: 56043,
  },
  {
    label: "4",
    kind: "Major",
    change: "Records added",
    what: "847 Rupert client-matching records (about 300 new firms). New firm type: Individual Angel.",
    records: 56890,
  },
  {
    label: "5",
    kind: "Major",
    change: "Records removed",
    what: "258 duplicate emails removed, so every email appears once. 47 picks are best guesses, marked Needs verification.",
    records: 56632,
  },
  {
    label: "6",
    kind: "Major",
    change: "Schema",
    what: "New fields: Contact Status, Status Note, Changed In. Folded in: 6 email swaps, 55 blocks, 8 Role changed warnings.",
    records: 56632,
  },
  {
    label: "7",
    kind: "Major",
    change: "Bulk rule",
    what: "Industry derived from Vertical (165 records). Folded in: 12 Not an investor blocks, 10 Check fit flags.",
    records: 56632,
  },
  { label: "7.1", kind: "Point", change: "Firm-level", what: "4 sector-agnostic firms set to Diversified (20 records).", records: 56632 },
  {
    label: "7.2",
    kind: "Point",
    change: "Bulk rules",
    what: "Early-stage = Pre-Seed, Seed, Series A (5 records). Borderless funds with no geography get all six regions (3 records).",
    records: 56632,
  },
];

export const LATEST_DB_VERSION = DB_VERSIONS[DB_VERSIONS.length - 1];

export function dbVersion(label: string): DbVersion | null {
  return DB_VERSIONS.find((version) => version.label === label) ?? null;
}

/** Folder in the private fund-database bucket that holds the version files. */
export const DB_VERSION_FOLDER = "versions";

export function dbVersionPath(label: string) {
  return `${DB_VERSION_FOLDER}/v${label}.xlsx`;
}

/** The name a downloaded version gets. */
export function dbVersionFileName(label: string) {
  return `Hey Rupert Funds Database v${label}.xlsx`;
}

/**
 * The version a file belongs to, read from its name ("… v7.2.xlsx",
 * "…_v7.1 (1).xlsx"). Null when it isn't an .xlsx or names no known version.
 */
export function dbVersionOfFile(fileName: string): DbVersion | null {
  if (!/\.xlsx$/i.test(fileName)) return null;
  const found = fileName.replace(/\.xlsx$/i, "").match(/(?:^|[\s_-])v(\d+(?:\.\d+)?)(?=[\s_()-]|$)/i);
  return found ? dbVersion(found[1]) : null;
}

// ---------------------------------------------------------------------------
// How versions are numbered

export const VERSION_TERMS =
  "A record is one row: a contact or, from v11, a fund's Overview row. A firm is the records sharing a FirmID.";

/** Change → the version it makes. */
export const VERSION_RULES: readonly { change: string; version: string }[] = [
  { change: "Field added or removed (schema)", version: "Major. A removed column stays in older versions' files." },
  { change: "Provider refresh (new base workbook)", version: "Major" },
  { change: "Records added or removed", version: "10 or more: major. Under 10: point." },
  { change: "Firm-level change (stage, geography, sector, type, financing)", version: "10 or more firms: major. Under 10: point." },
  { change: "Bulk rule filling values", version: "10 or more records changed: major. Under 10: point." },
  { change: "Identity change (merge or split firms, person moves firm)", version: "10 or more: major. Under 10: point." },
  { change: "Taxonomy change", version: "Not a database version. The Taxonomy page has its own revision, recorded by each match run." },
  {
    change: "Contact-level fix (email swap, title, name) or status change (bounce, left firm)",
    version: "No version. Logged, applied immediately, listed as pending, folded into the next version.",
  },
];

export const VERSION_NOTES: readonly string[] = [
  "Mixed changes are split into separate versions, schema first: a new field and new records in one go is a major version for the field, then a separate version for the records.",
  "Each file's Changed In column names the version that last touched the record.",
];

// ---------------------------------------------------------------------------
// Fields: 65 columns from v11, all kept on import

export type FieldRow = { field: string; why: string };
export type FieldGroup = { title: string; note: string; required: boolean; fields: readonly FieldRow[] };

export const FIELDS_NOTE =
  "65 columns from v11, all kept on import. Two kinds of row: one Overview row per fund (Record Type = Overview) holding the fund's own data, and one Contact row per person. The firm's shared fields (type, stage, sector, geography, website, HQ) are on both and the Overview row is their source. Required fields first, then the ones that are not mandatory.";

export const FIELD_GROUPS: readonly FieldGroup[] = [
  {
    title: "Required: Every Contact",
    note: "A contact can't enter without these.",
    required: true,
    fields: [
      { field: "Work Email", why: "The person's ID: one contact per email." },
      { field: "First Name", why: "The greeting in every email." },
      { field: "Firm Name, Website", why: "Finds the firm. The website is the duplicate and site check. An individual angel needs no website." },
    ],
  },
  {
    title: "Required: New Fund",
    note: "Needed once per fund, on its Overview row. A contact at a fund already in the database takes them from the fund.",
    required: true,
    fields: [
      { field: "Firm Name", why: "The fund's name, shown everywhere." },
      { field: "Website", why: "The duplicate and site check, and where AI reads the rest. Not for an individual angel." },
      { field: "Type of Firm", why: "Decides which firms each stage looks at." },
      { field: "Stage", why: "A fund with no stage never matches." },
      { field: "Financing", why: "A blank is dropped by the instrument filter." },
      { field: "Industry or Vertical", why: "At least one. Industry is the broad sector, Vertical a theme tag." },
      { field: "Geography", why: "No geography and no office there means no match. No Global: use all six regions." },
      { field: "HQ Country", why: "Where the fund is based: shown to clients and used for location fit. New in v11." },
    ],
  },
  {
    title: "Recommended: New Fund",
    note: "Not mandatory. Fill All with AI looks for them; they sit on the Overview row.",
    required: false,
    fields: [
      { field: "Deals", why: "Recent rounds, newest first: \"Nov 2026, $4m Seed, Tano (lead); …\". The strongest matching signal: funds that back companies like the client." },
      { field: "Fund Description", why: "One or two sentences on what the fund invests in, for review and copy." },
      { field: "LinkedIn", why: "The fund's company page, for LinkedIn outreach." },
      { field: "Leads Rounds", why: "Yes or No: a lead investor is worth more to a client raising a round." },
      { field: "Cheque Min (GBP), Cheque Max (GBP)", why: "Typical cheque size, to fit the client's round." },
      { field: "Vertical, Year Founded, HQ City, Region", why: "Theme tags score higher than Industry; the rest is location and freshness." },
    ],
  },
  {
    title: "Recommended: Contact",
    note: "Not mandatory. The contact enters without them but matches worse.",
    required: false,
    fields: [
      { field: "Last Name", why: "Personalisation and the duplicate check." },
      { field: "Title", why: "Decision maker or scout: who gets emailed first." },
      { field: "Contact LinkedIn", why: "The person's profile, for LinkedIn outreach. Fill All with AI keeps it only when a page shows it." },
      { field: "City, State, Country", why: "The person's location." },
      { field: "Principal Contact, Office Lead Contact", why: "Ranking boost for the firm's lead people." },
    ],
  },
  {
    title: "Fund Data (Overview Row)",
    note: "The fund's own data, on its Overview row only. Most came from FundFinder and Rupert's research in v11.",
    required: false,
    fields: [
      { field: "Portfolio Sectors", why: "Sectors of the companies in the fund's researched deals, with counts." },
      { field: "Activity Status", why: "Active or not, where FundFinder covers the fund." },
      { field: "Business Model", why: "B2B or B2C, where known." },
      { field: "Avg Deals per Year, Deals Recorded", why: "How active the fund is; Deals Recorded counts the Deals column." },
      { field: "Last Fund Size, Last Fund Announced", why: "Fresh capital to deploy." },
      { field: "Notable Co-investors, Similar Firms", why: "From FundFinder. Similar Firms is FundFinder's profile match, not portfolio overlap." },
      { field: "Headcount, X / Twitter, FundFinder Profile, FundFinder Validated", why: "Reference." },
    ],
  },
  {
    title: "Set by the App",
    note: "Never entered by hand.",
    required: false,
    fields: [
      { field: "Record Type", why: "Overview (one per fund) or Contact. Anything that counts or emails contacts skips Overview rows." },
      { field: "FirmID", why: "F… provider, RUP-… Rupert, LND-… client landscapes; a new prefix per source." },
      { field: "Contact Status", why: "Blank = matchable. Set (bounced, left firm, bad mailbox) = blocked until fixed. Overview rows: Not a contact." },
      { field: "Website Check, Website Checked On", why: "The last check of the fund's site (ok, moved, broken…). Checked per client; redone when older than 30 days." },
      { field: "Email Check, Email Checked On", why: "The last check of the contact's address." },
      { field: "Source, Changed In", why: "Where the record came from and the version that last touched it." },
      { field: "Status Note, Firm Match, Notes", why: "Why a record is blocked, provider match quality, cleanup notes." },
      { field: "Person Research", why: "Facts found about the person during client research." },
    ],
  },
  {
    title: "Stored, Not Used",
    note: "Kept on every contact; nothing reads them today.",
    required: false,
    fields: [
      { field: "Prefix, Middle Initial, Suffix", why: "No email or score reads them." },
      { field: "Work Phone, Phone, Fax", why: "Outreach is email only." },
      { field: "Address 1, Address 2, Zip", why: "City and country carry the location." },
      { field: "Email, Office Type", why: "Email is the firm's general inbox; generic inboxes aren't contacted." },
    ],
  },
];

// ---------------------------------------------------------------------------
// Standing decisions (CEO)

export const DB_DECISIONS: readonly string[] = [
  "Email is the unique person ID: one record per email.",
  "Every field is kept on import. No column is dropped.",
  "Blocked contacts (Contact Status set) can't be matched until fixed.",
  "Early-stage with no named round means Pre-Seed, Seed and Series A.",
  "No Global geography: use all six regions (North America, Europe, Asia, Middle East, Africa, Latin America).",
  "Industry is the broad sector, Vertical a theme tag. A new firm needs at least one.",
  "From v11: one Overview row per fund holds the fund's own data and is the source of its shared fields; contacts copy them.",
  "A new fund needs Firm Name, Website (not an angel), Type of Firm, Stage, Financing, Industry or Vertical, Geography and HQ Country.",
  "A website check is done per client as funds come up, and redone when older than 30 days.",
];
