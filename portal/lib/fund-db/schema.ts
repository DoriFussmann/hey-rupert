// The Fund Database schema: the columns of the version workbook, what each is
// for, and how messy input is brought to it. Pure module.
//
// The stored workbook's header row is the source of truth; this file names the
// columns the update flow needs to understand. A stored version whose header
// lacks one of KEY_COLUMNS is refused.
//
// From v11 the workbook has two kinds of row (column Record Type): one Overview
// row per fund, holding the fund's own data, and one Contact row per person.
// Older versions (v1 to v10) have contact rows only and no Record Type column.

/** The 39 columns every version has (the v7.2 schema). */
export const BASE_COLUMNS = [
  "FirmID", "Firm Name", "Type of Firm", "Region", "Year Founded", "Stage", "Financing", "Industry", "Vertical",
  "Geography", "Principal Contact", "Office Lead Contact", "Prefix", "First Name", "Middle Initial", "Last Name",
  "Suffix", "Title", "Work Email", "Work Phone", "Office Type", "Address 1", "Address 2", "City", "State", "Zip",
  "Country", "Phone", "Fax", "Email", "Website", "HQ City", "HQ Country", "Notes", "Firm Match", "Source",
  "Contact Status", "Status Note", "Changed In",
] as const;

/** "Overview" or "Contact". Set by the app. */
export const RECORD_TYPE = "Record Type" as const;
export const OVERVIEW_ROW = "Overview";
export const CONTACT_ROW = "Contact";
/** First Name and Title of an Overview row, so a list read by name still says what the row is. */
export const OVERVIEW_NAME = "Fund Overview";

/** The fund's own data: on its Overview row only (v11 on). */
export const FUND_COLUMNS = [
  "LinkedIn", "X / Twitter", "Business Model", "Cheque Min (GBP)", "Cheque Max (GBP)", "Leads Rounds", "Avg Deals per Year",
  "Deals Recorded", "Last Fund Size", "Last Fund Announced", "Headcount", "Activity Status", "Fund Description", "Deals",
  "Notable Co-investors", "Similar Firms", "FundFinder Profile", "FundFinder Validated", "Website Check",
  "Website Checked On", "Portfolio Sectors",
] as const;

/** The person's own extra data: on Contact rows only (v11 on). */
export const CONTACT_EXTRA_COLUMNS = ["Contact LinkedIn", "Email Check", "Email Checked On", "Person Research"] as const;

/** Every column the app knows, in the v11 workbook's order of groups. */
export const DB_COLUMNS = [...BASE_COLUMNS, RECORD_TYPE, ...FUND_COLUMNS, ...CONTACT_EXTRA_COLUMNS] as const;

export type DbColumn = (typeof DB_COLUMNS)[number];
export type FundColumn = (typeof FUND_COLUMNS)[number];

/** Whether a workbook's header is the v11 layout (Overview and Contact rows). */
export function hasRecordType(header: readonly string[]) {
  return header.includes(RECORD_TYPE);
}

/** Columns the update flow cannot work without. */
export const KEY_COLUMNS: readonly DbColumn[] = [
  "FirmID", "Firm Name", "Type of Firm", "Stage", "Financing", "Industry", "Vertical", "Geography", "First Name",
  "Last Name", "Work Email", "Website", "Source", "Contact Status", "Changed In",
];

/** Describe the firm; identical on every record of a firm. */
export const FIRM_COLUMNS: readonly DbColumn[] = [
  "Firm Name", "Type of Firm", "Region", "Year Founded", "Stage", "Financing", "Industry", "Vertical", "Geography",
  "Website", "HQ City", "HQ Country",
];

/** Describe the person (and their office). */
export const PERSON_COLUMNS: readonly DbColumn[] = [
  "Principal Contact", "Office Lead Contact", "Prefix", "First Name", "Middle Initial", "Last Name", "Suffix", "Title",
  "Work Email", "Work Phone", "Office Type", "Address 1", "Address 2", "City", "State", "Zip", "Country", "Phone",
  "Fax", "Email", "Contact LinkedIn",
];

/** Set by the app, never taken from an upload. */
export const APP_COLUMNS: readonly DbColumn[] = [
  "FirmID", "Notes", "Firm Match", "Source", "Contact Status", "Status Note", "Changed In", RECORD_TYPE,
  "Website Check", "Website Checked On", "Email Check", "Email Checked On",
];

/** Hold several values, written "A; B; C" in alphabetical order. */
export const MULTI_COLUMNS: readonly DbColumn[] = ["Stage", "Financing", "Industry", "Vertical", "Geography"];

/** Take only values already used in the database. Geography is open (any country), so it is not here. */
export const LIST_COLUMNS: readonly DbColumn[] = ["Type of Firm", "Region", "Stage", "Financing", "Industry", "Vertical"];

export const REQUIRED_RECORD: readonly DbColumn[] = ["Work Email", "First Name", "Firm Name", "Website"];
/** Needed once per new firm. "Industry" stands for Industry or Vertical (at least one). */
export const REQUIRED_NEW_FIRM: readonly DbColumn[] = ["Type of Firm", "Stage", "Financing", "Industry", "Geography", "HQ Country"];
export const ADDITIONAL: readonly DbColumn[] = [
  "Last Name", "Title", "Vertical", "Year Founded", "City", "State", "Country", "HQ City", "Region",
  "Principal Contact", "Office Lead Contact",
];
/** A new fund's own fields worth having (on its Overview row). Not mandatory; Fill All with AI looks for them. */
export const RECOMMENDED_FUND: readonly DbColumn[] = [
  "Fund Description", "Deals", "LinkedIn", "Leads Rounds", "Cheque Min (GBP)", "Cheque Max (GBP)",
];

export const SIX_REGIONS = ["Africa", "Asia", "Europe", "Latin America", "Middle East", "North America"];
export const EARLY_STAGE = ["Pre-Seed", "Seed", "Series A"];

/** A line of an update: column → text, only schema columns. */
export type LineValues = Partial<Record<DbColumn, string>>;

// ---------------------------------------------------------------------------
// Reading messy headers

export function looseKey(value: string) {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/** "name": a full name, split into First Name and Last Name. */
export type HeaderTarget = DbColumn | "name";

const ALIASES: Record<string, HeaderTarget> = {};
function alias(target: HeaderTarget, names: string[]) {
  for (const name of names) ALIASES[looseKey(name)] = target;
}
for (const column of DB_COLUMNS) alias(column, [column]);
alias("name", ["name", "full name", "contact", "contact name", "person", "investor name", "partner"]);
alias("First Name", ["first", "firstname", "given name", "forename"]);
alias("Last Name", ["last", "lastname", "surname", "family name"]);
alias("Work Email", ["email", "e-mail", "email address", "work e-mail", "business email", "contact email", "mail"]);
alias("Title", ["job title", "position", "role"]);
alias("Firm Name", ["firm", "fund", "fund name", "company", "company name", "organization", "organisation", "investor", "vc", "vc firm"]);
alias("Website", ["firm website", "fund website", "url", "web", "site", "domain", "company website", "homepage"]);
alias("Type of Firm", ["firm type", "type", "investor type", "fund type"]);
alias("Stage", ["stages", "investment stage", "investment stages", "stage focus", "round", "rounds"]);
alias("Financing", ["financing type", "instrument", "instruments"]);
alias("Industry", ["industries", "sector", "sectors", "industry focus", "sector focus"]);
alias("Vertical", ["verticals", "themes", "theme", "focus"]);
alias("Geography", ["geographies", "geo", "geographic focus", "investment geography", "regions"]);
alias("Year Founded", ["founded", "year", "founded year", "founding year"]);
alias("Work Phone", ["direct phone", "mobile", "cell"]);
alias("Phone", ["telephone", "tel", "firm phone", "office phone"]);
alias("Zip", ["zip code", "postal code", "postcode"]);
alias("Address 1", ["address", "street", "street address"]);
alias("HQ City", ["headquarters city", "hq"]);
alias("HQ Country", ["headquarters country"]);
alias("Office Lead Contact", ["office lead"]);
alias("Email", ["firm email", "general email", "firm inbox"]);
alias("Middle Initial", ["middle", "middle name", "mi"]);
alias("Prefix", ["salutation"]);
alias("Country", ["person country"]);
alias("LinkedIn", ["linkedin url", "firm linkedin", "fund linkedin", "company linkedin", "linkedin page"]);
alias("X / Twitter", ["twitter", "x", "twitter url"]);
alias("Fund Description", ["description", "about", "thesis", "investment thesis", "fund description"]);
alias("Deals", ["recent deals", "portfolio", "investments", "recent investments", "portfolio companies"]);
alias("Cheque Min (GBP)", ["cheque min", "check min", "min cheque", "min check", "minimum ticket"]);
alias("Cheque Max (GBP)", ["cheque max", "check max", "max cheque", "max check", "maximum ticket"]);
alias("Leads Rounds", ["leads", "lead investor", "leads deals"]);
alias("Contact LinkedIn", ["person linkedin", "contact linkedin", "linkedin profile", "profile url"]);

/** App columns a file already in the database's layout may carry. Changed In is always the app's. */
export const CARRIED_COLUMNS: readonly DbColumn[] = ["Notes", "Firm Match", "Source", "Contact Status", "Status Note"];

/**
 * The schema column a header means, or null. A header spelled exactly as a
 * column is that column. Changed In is never taken from an upload.
 */
export function headerTarget(header: string): HeaderTarget | null {
  const exact = DB_COLUMNS.find((column) => column.toLowerCase() === header.trim().toLowerCase());
  const target = exact ?? ALIASES[looseKey(header)] ?? null;
  return target === "Changed In" || target === RECORD_TYPE ? null : target;
}

/** A FirmID an upload may bring for a new firm: letters, then digits or letters, e.g. LND-0001, RUP-8ACE1A8F. */
export function isFirmId(value: string) {
  return /^[A-Za-z]{1,6}-?[A-Za-z0-9]{2,12}$/.test(value.trim());
}

export function splitName(full: string): { first: string; last: string } {
  const clean = full.replace(/\s+/g, " ").trim();
  if (clean.includes(",")) {
    const [last, first] = clean.split(",", 2).map((part) => part.trim());
    if (first && last) return { first, last };
  }
  const parts = clean.split(" ");
  return { first: parts[0] ?? "", last: parts.slice(1).join(" ") };
}

// ---------------------------------------------------------------------------
// Standardizing values

/** Stored values: separated by ";" only (a value may hold a comma). */
export function splitStored(value: string): string[] {
  return value.split(";").map((token) => token.trim()).filter(Boolean);
}

/** Typed or pasted values: ";", "|" or a new line where there is one; commas only when there is none of those. */
export function splitMulti(value: string): string[] {
  const parts = /[;|\n]/.test(value) ? value.split(/[;|\n]/) : value.split(/,(?![^()]*\))/);
  return parts.map((token) => token.trim()).filter(Boolean);
}

export function joinMulti(tokens: string[]): string {
  return Array.from(new Set(tokens)).sort((a, b) => a.localeCompare(b, "en")).join("; ");
}

const SYNONYMS: Partial<Record<DbColumn, Record<string, string[]>>> = {
  Stage: {
    preseed: ["Pre-Seed"],
    earlystage: EARLY_STAGE,
    early: EARLY_STAGE,
    seriesc: ["Series C and Beyond"],
    seriesd: ["Series C and Beyond"],
    seriese: ["Series C and Beyond"],
    latestage: ["Series C and Beyond"],
    growth: ["Growth Equity"],
    growthstage: ["Growth Equity"],
    lbo: ["Buyout"],
  },
  "Type of Firm": {
    vc: ["Venture Capital Investment Firm"],
    venturecapital: ["Venture Capital Investment Firm"],
    venturecapitalfirm: ["Venture Capital Investment Firm"],
    pe: ["Private Equity Investment Firm"],
    privateequity: ["Private Equity Investment Firm"],
    privateequityfirm: ["Private Equity Investment Firm"],
    familyoffice: ["Family Investment Office"],
    angelgroup: ["Angel Investor Group"],
    angelnetwork: ["Angel Investor Group"],
    angel: ["Individual Angel"],
    angelinvestor: ["Individual Angel"],
  },
  Geography: {
    global: SIX_REGIONS,
    worldwide: SIX_REGIONS,
    international: SIX_REGIONS,
    borderless: SIX_REGIONS,
    us: ["United States"],
    usa: ["United States"],
    uk: ["United Kingdom"],
    mena: ["Africa", "Middle East"],
    latam: ["Latin America"],
    emea: ["Africa", "Europe", "Middle East"],
  },
  Vertical: { ai: ["AI/ML"], ml: ["AI/ML"], artificialintelligence: ["AI/ML"], crypto: ["Web3"], climate: ["Climate Tech"] },
  Financing: { venturedebt: ["Debt"], loan: ["Debt"], loans: ["Debt"] },
};

/** The database's allowed values per list column, by loose key → exact spelling. */
export type ValueLists = Partial<Record<DbColumn, string[]>>;

export type Standardized = { value: string; unknown: string[] };

/**
 * One field brought to the database's spelling. List columns keep only allowed
 * values; anything else is returned in `unknown` and left out of `value`.
 */
export function standardize(column: DbColumn, raw: string, lists: ValueLists): Standardized {
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text) return { value: "", unknown: [] };
  const multi = MULTI_COLUMNS.includes(column);
  const allowed = lists[column];
  const isList = LIST_COLUMNS.includes(column) && Boolean(allowed?.length);
  if (!multi && !isList) {
    if (column === "Work Email" || column === "Email") {
      return { value: text.toLowerCase().replace(/^mailto:/, "").replace(/^<|>$/g, ""), unknown: [] };
    }
    if (column === "Principal Contact" || column === "Office Lead Contact") {
      return { value: /^(yes|y|true|1|x)$/i.test(text) ? "Yes" : "", unknown: [] };
    }
    return { value: text, unknown: [] };
  }
  const byKey = new Map((allowed ?? []).map((item) => [looseKey(item), item]));
  const known = (token: string) => byKey.has(looseKey(token)) || Boolean(SYNONYMS[column]?.[looseKey(token)]);
  // In a list column, a piece that is not a value but holds commas is several values.
  const tokens = (multi ? splitMulti(text) : [text]).flatMap((token) =>
    multi && isList && !known(token) && token.includes(",") ? token.split(",").map((part) => part.trim()).filter(Boolean) : [token],
  );
  const kept: string[] = [];
  const unknown: string[] = [];
  for (const token of tokens) {
    const key = looseKey(token);
    const exact = byKey.get(key);
    const synonym = SYNONYMS[column]?.[key];
    const meant = synonym && isList ? synonym.filter((item) => byKey.has(looseKey(item))) : synonym;
    if (exact) kept.push(exact);
    else if (meant?.length) kept.push(...meant);
    else if (isList) unknown.push(token);
    else kept.push(token);
  }
  return { value: multi ? joinMulti(kept) : (kept[0] ?? ""), unknown };
}

const GENERIC_MAIL = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "hotmail.com", "outlook.com", "icloud.com", "me.com", "aol.com",
  "proton.me", "protonmail.com", "live.com", "msn.com", "mac.com", "pm.me", "hey.com",
]);

/** Hosts many people or firms share: a page there does not identify a firm. */
const SHARED_HOSTS = new Set([
  "linkedin.com", "angel.co", "wellfound.com", "crunchbase.com", "twitter.com", "x.com", "facebook.com", "instagram.com",
  "medium.com", "substack.com", "github.com", "linktr.ee", "about.me", "notion.site", "notion.so", "google.com",
  "sites.google.com", "youtube.com", "pitchbook.com", "signal.nfx.com", "t.me", "wixsite.com", "carrd.co",
]);

/** "http://www.Acme.vc/team" → "acme.vc". "" when there is no domain in it, or the host is one many firms share. */
export function domainOf(website: string): string {
  const clean = website.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^www\./, "");
  const host = clean.split(/[/?#\s]/, 1)[0] ?? "";
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return "";
  return SHARED_HOSTS.has(host) || SHARED_HOSTS.has(host.split(".").slice(-2).join(".")) ? "" : host;
}

/** The firm's domain an email suggests; "" for personal mail providers. */
export function emailDomain(email: string): string {
  const domain = email.trim().toLowerCase().split("@")[1] ?? "";
  return GENERIC_MAIL.has(domain) ? "" : domainOf(domain);
}

export function isEmail(value: string) {
  return /^[^\s@,;<>()]+@[^\s@,;<>()]+\.[^\s@,;<>()]{2,}$/.test(value.trim());
}

/** A bare domain becomes the database's style: http://www.acme.vc/ */
export function websiteValue(raw: string): string {
  const text = raw.trim();
  if (!text) return "";
  if (/^[a-z]+:\/\//i.test(text)) return text;
  const domain = domainOf(text);
  return domain && domain === text.toLowerCase().replace(/^www\./, "").replace(/\/$/, "") ? `http://www.${domain}/` : text;
}

export function firmNameKey(name: string) {
  return looseKey(name.replace(/&/g, " and "));
}
