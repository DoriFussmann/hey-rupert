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

export const VERSION_TERMS = "A record is one row: one contact. A firm is the records sharing a FirmID.";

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
// Fields: 39 columns, all kept on import

export type FieldRow = { field: string; why: string };
export type FieldGroup = { title: string; note: string; required: boolean; fields: readonly FieldRow[] };

export const FIELD_GROUPS: readonly FieldGroup[] = [
  {
    title: "Required: Every Record",
    note: "A record can't enter without these.",
    required: true,
    fields: [
      { field: "Work Email", why: "The person's ID: one record per email." },
      { field: "First Name", why: "The greeting in every email." },
      { field: "Firm Name, Website", why: "Finds the firm. The website is the duplicate and site check. An individual angel needs no website." },
    ],
  },
  {
    title: "Required: New Firm Only",
    note: "Needed once per firm. A record at an existing firm takes them from the firm.",
    required: true,
    fields: [
      { field: "Type of Firm", why: "Decides which firms each stage looks at." },
      { field: "Stage", why: "A firm with no stage never matches." },
      { field: "Financing", why: "A blank is dropped by the instrument filter." },
      { field: "Industry or Vertical", why: "At least one. Industry is the broad sector (29 values), Vertical a theme tag (34)." },
      { field: "Geography", why: "No geography and no office there means no match. No Global: use all six regions." },
    ],
  },
  {
    title: "Recommended",
    note: "Not mandatory. The record enters without them but matches worse.",
    required: false,
    fields: [
      { field: "Last Name", why: "Personalisation and the duplicate check." },
      { field: "Title", why: "Decision maker or scout: who gets emailed first." },
      { field: "Vertical", why: "Theme tags score higher than Industry." },
      { field: "Year Founded", why: "Freshness and confidence." },
      { field: "City, State, Country", why: "The person's location." },
      { field: "HQ City, HQ Country, Region", why: "The firm's location, shown and filtered." },
      { field: "Principal Contact, Office Lead Contact", why: "Ranking boost for the firm's lead people." },
    ],
  },
  {
    title: "Set by the App",
    note: "Never entered by hand.",
    required: false,
    fields: [
      { field: "FirmID", why: "F… provider, RUP-… Rupert; a new prefix per source." },
      { field: "Contact Status", why: "Blank = matchable. Set (bounced, left firm, bad mailbox) = blocked until fixed." },
      { field: "Source, Changed In", why: "Where the record came from and the version that last touched it." },
      { field: "Status Note, Firm Match, Notes", why: "Why a record is blocked, provider match quality, cleanup notes." },
    ],
  },
  {
    title: "Stored, Not Used",
    note: "Kept on every record; nothing reads them today.",
    required: false,
    fields: [
      { field: "Prefix, Middle Initial, Suffix", why: "No email or score reads them." },
      { field: "Work Phone, Phone, Fax", why: "Outreach is email only." },
      { field: "Address 1, Address 2, Zip", why: "City and country carry the location." },
      { field: "Email (firm inbox), Office Type", why: "Generic inboxes aren't contacted." },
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
];
