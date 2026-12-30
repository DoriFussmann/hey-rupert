// Materials: raw files waiting to enter the Funds Database. A file's columns
// are mapped to the database's fields once (aliases, then AI for the rest);
// every version of the file is then read and checked by code, so a re-scan
// costs nothing and a large file works. Pure: no I/O. Nothing here writes to
// the database: the audit only says what would happen.

import { domainOf, isEmail } from "../fund-db/schema.ts";
import { CONTACT_REQUIRED, firmMissing, readAmount, readDate } from "./flows.ts";
import { listValues, matchSector, matchVertical, type SectorLists } from "./lists.ts";
import type { Cell, Sheet } from "./workbook.ts";

export type IntakeKind = "firms" | "contacts" | "deals";

/** The fields a file's column can be mapped to (workbook header names). */
export const FIRM_FIELDS = [
  "Firm Name", "Website", "Type of Firm", "Stage", "Financing", "Geography", "HQ Country", "HQ City", "Region",
  "Industry (self-declared)", "Vertical (self-declared)", "Year Founded", "LinkedIn", "X / Twitter", "Cheque Min", "Cheque Max",
  "Cheque Currency", "Leads Rounds", "Last Fund Size", "Fund Description", "Notes", "FirmID", "Different Fund",
] as const;
export const CONTACT_FIELDS = ["Full Name", "First Name", "Last Name", "Title", "Work Email", "Work Phone", "Contact LinkedIn", "City", "Country"] as const;
export const DEAL_FIELDS = [
  "Company Name", "Company Website", "Company Sector", "Company Vertical", "Company Description", "Round Type", "Date", "Amount",
  "Currency", "Investors", "Lead Investors",
] as const;
export const ALL_FIELDS: readonly string[] = [...FIRM_FIELDS, ...CONTACT_FIELDS, ...DEAL_FIELDS, "Source"];

/** Fields worth having on a firm beyond the required ones: the choices for "also require". */
export const FIRM_ENRICH = ["HQ City", "Region", "Year Founded", "LinkedIn", "Cheque Min", "Cheque Max", "Leads Rounds", "Fund Description"] as const;
export const CONTACT_ENRICH = ["Contact LinkedIn", "Work Phone"] as const;

/** Fields holding "; "-separated lists: several file columns mapped to one are joined. */
const LIST_FIELDS = new Set(["Stage", "Financing", "Geography", "Industry (self-declared)", "Vertical (self-declared)", "Investors", "Lead Investors"]);
/** Firm fields whose values must already be in use in the database (spelling drift). */
export const CLOSED_LISTS = ["Type of Firm", "Stage", "Financing", "Region"] as const;
/** Firm fields where a new spelling is allowed but worth a look (a typo, or a second name for something the database has). */
export const SOFT_LISTS = ["Geography", "Industry (self-declared)", "Vertical (self-declared)"] as const;

export type Mapping = {
  /** The tab read (a workbook can hold several). */
  sheet: string;
  /** File header → database field; null = not used. */
  columns: Record<string, string | null>;
};

export type Rules = {
  /** Usable contacts a firm needs (in the file plus already in the database). */
  minContacts: number;
  /** Fields required on a new firm on top of the standing ones. */
  extraFirm: string[];
  /** Fields required on a new contact on top of the standing ones. */
  extraContact: string[];
  /** Rows already in the database: "fill" their empty fields, or "skip" them. */
  existing: "fill" | "skip";
  /** Where the file and the database disagree on a filled field: "keep" the database's value, or send the file's to "review". */
  conflicts: "keep" | "review";
};
/** No contact is needed to go in (CEO, 2026-12-28): a firm can be matched without one and lands in Needs Contacts; contacts are found when a match makes it worth it. */
export const DEFAULT_RULES: Rules = { minContacts: 0, extraFirm: [], extraContact: [], existing: "fill", conflicts: "keep" };

export function cleanRules(input: unknown): Rules {
  const raw = (input && typeof input === "object" ? input : {}) as Partial<Rules>;
  const min = Number(raw.minContacts);
  const pick = (list: unknown, allowed: readonly string[]) => (Array.isArray(list) ? allowed.filter((field) => list.includes(field)) : []);
  return {
    minContacts: Number.isInteger(min) && min >= 0 && min <= 5 ? min : DEFAULT_RULES.minContacts,
    extraFirm: pick(raw.extraFirm, FIRM_ENRICH),
    extraContact: pick(raw.extraContact, CONTACT_ENRICH),
    existing: raw.existing === "skip" ? "skip" : "fill",
    conflicts: raw.conflicts === "review" ? "review" : "keep",
  };
}

const norm = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Words that say what kind of company it is, not which one. */
const FORM_WORDS = new Set(["the", "group", "fund", "funds", "llc", "lp", "llp", "inc", "ltd", "limited", "co", "company", "holdings", "management", "vc"]);
/** Words a firm's name often carries or drops (Sequoia / Sequoia Capital). */
const KIND_WORDS = ["capital", "ventures", "venture", "partners", "investments", "advisors"];

/** A firm's name without the words that say what kind of company it is: "Alumni Ventures Group" → "alumni ventures". */
export function nameCore(name: string): string {
  return norm(name).split(" ").filter((word) => word && !FORM_WORDS.has(word)).join(" ");
}

const bare = (core: string) => {
  const words = core.split(" ");
  return words.length > 1 && KIND_WORDS.includes(words[words.length - 1]) ? words.slice(0, -1).join(" ") : core;
};

/**
 * True when two different names look like one firm: the same once company
 * words are dropped (Alumni Ventures Group / Alumni Ventures), or one is the
 * other plus Capital, Ventures or Partners (Sequoia / Sequoia Capital). Two
 * names that each carry such a word are different firms (Atlas Venture /
 * Atlas Capital).
 */
export function namesClose(a: string, b: string): boolean {
  const [x, y] = [nameCore(a), nameCore(b)];
  if (!x || !y || norm(a) === norm(b)) return false;
  if (x === y) return true;
  return bare(x) === bare(y) && (bare(x) === x || bare(y) === y);
}

/** Other spellings to ask the database for, so a close name can be found by an exact lookup. */
export function nameVariants(name: string): string[] {
  const core = nameCore(name);
  if (!core) return [];
  const root = bare(core);
  return Array.from(new Set([core, root, ...["group", "fund", "management", ...KIND_WORDS].flatMap((word) => [`${core} ${word}`, `${root} ${word}`])])).filter((entry) => entry !== name.trim().toLowerCase());
}
const clean = (value: unknown) => (value == null ? "" : String(value).replace(/\s+/g, " ").trim());

/** Header spellings read without AI. Checked in order: the first field whose alias fits wins. */
const ALIASES: [string, string[]][] = [
  ["FirmID", ["firmid", "firm id"]],
  ["Different Fund", ["different fund"]],
  ["Work Email", ["work email", "email", "e mail", "email address", "contact email", "person email"]],
  ["Full Name", ["full name", "name", "contact name", "contact", "person", "investor name"]],
  ["First Name", ["first name", "firstname", "given name"]],
  ["Last Name", ["last name", "lastname", "surname", "family name"]],
  ["Title", ["title", "job title", "position", "role"]],
  ["Work Phone", ["work phone", "phone", "telephone", "mobile"]],
  ["Contact LinkedIn", ["contact linkedin", "person linkedin", "linkedin profile", "linkedin url person"]],
  ["City", ["city"]],
  ["Country", ["country"]],
  ["Company Name", ["company name", "company", "startup", "portfolio company"]],
  ["Company Website", ["company website", "company url", "company domain"]],
  ["Company Sector", ["company sector", "sector"]],
  ["Company Vertical", ["company vertical"]],
  ["Company Description", ["company description"]],
  ["Round Type", ["round type", "round", "series", "funding round", "funding type"]],
  ["Date", ["date", "announced", "announced date", "round date", "deal date"]],
  ["Amount", ["amount", "round size", "amount raised", "money raised", "raised"]],
  ["Currency", ["currency"]],
  ["Lead Investors", ["lead investors", "lead investor", "lead", "leads"]],
  ["Investors", ["investors", "investor", "investor names", "all investors"]],
  ["Firm Name", ["firm name", "firm", "fund", "fund name", "investor firm", "organization", "organisation", "vc", "vc firm"]],
  ["Website", ["website", "firm website", "url", "web", "site", "domain", "website domain", "firm url"]],
  ["Type of Firm", ["type of firm", "firm type", "type", "investor type"]],
  ["Stage", ["stage", "stages", "investment stage", "stage focus"]],
  ["Financing", ["financing", "financing type"]],
  ["Geography", ["geography", "geographies", "invests in", "investment geography", "geo focus"]],
  ["HQ Country", ["hq country", "headquarters country"]],
  ["HQ City", ["hq city", "headquarters city", "hq"]],
  ["Region", ["region"]],
  ["Industry (self-declared)", ["industry self declared", "industry", "industries", "sectors"]],
  ["Vertical (self-declared)", ["vertical self declared", "vertical", "verticals", "themes"]],
  ["Year Founded", ["year founded", "founded"]],
  ["LinkedIn", ["linkedin", "firm linkedin", "company linkedin"]],
  ["X / Twitter", ["x twitter", "twitter", "x"]],
  ["Cheque Min", ["cheque min", "check min", "min cheque", "min check", "ticket min", "min ticket", "cheque min gbp"]],
  ["Cheque Max", ["cheque max", "check max", "max cheque", "max check", "ticket max", "max ticket", "cheque max gbp"]],
  ["Cheque Currency", ["cheque currency", "check currency", "ticket currency"]],
  ["Leads Rounds", ["leads rounds", "leads"]],
  ["Last Fund Size", ["last fund size", "fund size", "aum"]],
  ["Fund Description", ["fund description", "description", "about", "thesis"]],
  ["Notes", ["notes", "note", "comments"]],
  ["Source", ["source"]],
];

/** The mapping aliases alone give. A field is used once, except list fields. */
export function aliasMapping(header: string[]): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  const used = new Set<string>();
  const names = header.filter(Boolean);
  const hasDeal = names.some((name) => ["round type", "round", "funding round", "investors", "lead investors"].includes(norm(name)));
  for (const name of names) {
    if (name in out) continue;
    const key = norm(name);
    let field = ALL_FIELDS.find((candidate) => norm(candidate) === key) ?? ALIASES.find(([, aliases]) => aliases.includes(key))?.[0] ?? null;
    // In a deals file "Company" is the startup and "Website" its site; elsewhere a "Company" column is the firm.
    if (!hasDeal && field === "Company Name") field = "Firm Name";
    if (hasDeal && field === "Website") field = "Company Website";
    if (hasDeal && field === "Industry (self-declared)" && key === "sectors") field = "Company Sector";
    if (field && used.has(field) && !LIST_FIELDS.has(field)) field = null;
    if (field) used.add(field);
    out[name] = field;
  }
  return out;
}

/** What the mapped columns make the file: deals, contacts (with or without their firm's columns) or firms. */
export function kindOf(columns: Record<string, string | null>): IntakeKind | null {
  const fields = new Set(Object.values(columns).filter(Boolean) as string[]);
  if (fields.has("Company Name") && (fields.has("Round Type") || fields.has("Investors") || fields.has("Date"))) return "deals";
  if (fields.has("Work Email") || fields.has("Last Name") || fields.has("Full Name")) return "contacts";
  if (fields.has("Firm Name") || fields.has("Website") || fields.has("FirmID")) return "firms";
  return null;
}

export type ColumnProfile = { header: string; field: string | null; filled: number; sample: string[] };
export type Profile = { sheet: string; rows: number; columns: ColumnProfile[]; otherSheets: { name: string; rows: number }[] };

export function profileOf(sheetName: string, sheet: Sheet, mapping: Mapping, others: { name: string; rows: number }[] = []): Profile {
  return {
    sheet: sheetName,
    rows: sheet.rows.length,
    otherSheets: others,
    columns: sheet.header.map((header, index) => {
      const values = sheet.rows.map((row) => clean(row[index])).filter(Boolean);
      return { header, field: mapping.columns[header] ?? null, filled: values.length, sample: Array.from(new Set(values)).slice(0, 3).map((value) => value.slice(0, 60)) };
    }).filter((column) => column.header),
  };
}

export const CHECK_HEADER = "Rupert Check";

/**
 * A sheet as the audit reads it: repeated headers told apart ("Email",
 * "Email (2)"), the check column of an earlier download dropped, blank rows
 * at the end cut. Blank rows in the middle stay, so row numbers are the file's.
 */
export function tidySheet(sheet: Sheet): Sheet {
  const keep = sheet.header.map((header) => header !== CHECK_HEADER);
  const seen = new Map<string, number>();
  const header = sheet.header.filter((_, index) => keep[index]).map((name) => {
    if (!name) return name;
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    return count === 1 ? name : `${name} (${count})`;
  });
  const rows = sheet.rows.map((cells) => cells.filter((_, index) => keep[index]));
  while (rows.length && rows[rows.length - 1].every((cell) => !clean(cell))) rows.pop();
  return { header, rows };
}

/** Most tabs one workbook is split into. */
export const MAX_TABS = 12;

/**
 * The tabs of a workbook that hold data (a named column and at least one
 * row), each as the material it becomes: one tab, one material, so two kinds
 * of record never share a to-do list. Fewer than two = the file stays whole.
 */
export function tabParts(book: Partial<Record<string, Sheet>>, fileName: string): { tab: string; title: string; fileName: string; sheet: Sheet }[] {
  const base = fileName.replace(/\.[a-z]+$/i, "").trim().slice(0, 150) || "Workbook";
  return Object.entries(book)
    .filter(([, sheet]) => sheet && sheet.header.some(Boolean) && sheet.rows.some((row) => row.some((cell) => clean(cell))))
    .map(([tab, sheet]) => ({ tab, title: `${base} › ${tab}`.slice(0, 200), fileName: `${base} - ${tab.replace(/[\\/:*?"<>|]/g, " ").trim()}.xlsx`, sheet: sheet! }));
}

/** One file row in the database's fields. `row` is the row number in the file (the header is row 1). `blank`: nothing in any cell. */
export type Rec = { row: number; values: Record<string, string>; blank?: boolean };

export function splitName(full: string): { first: string; last: string } {
  const parts = clean(full).replace(/,\s*(jr|sr|ii|iii|phd|md|cfa)\.?$/i, "").split(" ").filter(Boolean);
  if (parts.length < 2) return { first: parts[0] ?? "", last: "" };
  return { first: parts[0], last: parts.slice(1).join(" ") };
}

export function readRecords(sheet: Sheet, mapping: Mapping): Rec[] {
  const targets = sheet.header.map((header) => mapping.columns[header] ?? null);
  return sheet.rows.map((cells, index) => {
    const values: Record<string, string> = {};
    cells.forEach((cell: Cell, column) => {
      const field = targets[column];
      const value = clean(cell);
      if (!field || !value) return;
      if (!values[field]) values[field] = value;
      else if (LIST_FIELDS.has(field) && !values[field].split("; ").includes(value)) values[field] = `${values[field]}; ${value}`;
    });
    if (values["Full Name"]) {
      const { first, last } = splitName(values["Full Name"]);
      if (!values["First Name"] && first) values["First Name"] = first;
      if (!values["Last Name"] && last) values["Last Name"] = last;
      delete values["Full Name"];
    }
    return cells.every((cell) => !clean(cell)) ? { row: index + 2, values, blank: true } : { row: index + 2, values };
  });
}

/** What the database already holds for the file's firms, emails and companies (from fdb_intake_match). */
export type Known = {
  firms: { id: string; name: string | null; domain: string | null; country: string | null; contacts: number; staged: boolean }[];
  contacts: { id: string; email: string; firmId: string | null; staged: boolean }[];
  companies: { id: string; name: string | null; domain: string | null; variants: string | null; staged: boolean }[];
  /** Contacts of the firms found, by name: key = "first|last", lower case. */
  people?: { id: string; firmId: string | null; key: string }[];
};
export const NOTHING_KNOWN: Known = { firms: [], contacts: [], companies: [] };

export type Keys = { firmIds: string[]; domains: string[]; names: string[]; emails: string[]; companyDomains: string[]; companyNames: string[]; people: string[] };

const uniq = (list: string[]) => Array.from(new Set(list.filter(Boolean)));
const lower = (value: string | undefined | null) => clean(value).toLowerCase();
/** List separators in files: ; | and new lines (a comma is kept: "Sequoia Capital, LLC"). */
const listOf = (value: string | undefined) => clean(value).split(/\s*[;|]\s*/).map((part) => part.trim()).filter(Boolean);

/** What to look up in the database for these records. */
export function keysOf(records: Rec[]): Keys {
  const investors = records.flatMap((rec) => [...listOf(rec.values.Investors), ...listOf(rec.values["Lead Investors"])]);
  return {
    firmIds: uniq(records.map((rec) => clean(rec.values.FirmID))),
    domains: uniq(records.map((rec) => (rec.values.Website ? domainOf(rec.values.Website) : ""))),
    // With each firm's close spellings, so a likely duplicate under a slightly different name can be pointed out.
    names: uniq([...records.flatMap((rec) => (rec.values["Firm Name"] ? [lower(rec.values["Firm Name"]), ...nameVariants(rec.values["Firm Name"])] : [])), ...investors.map(lower)]),
    emails: uniq(records.map((rec) => lower(rec.values["Work Email"]))),
    companyDomains: uniq(records.map((rec) => (rec.values["Company Website"] ? domainOf(rec.values["Company Website"]) : ""))),
    companyNames: uniq(records.map((rec) => lower(rec.values["Company Name"]))),
    people: uniq(records.map((rec) => (rec.values["First Name"] && rec.values["Last Name"] ? `${lower(rec.values["First Name"])}|${lower(rec.values["Last Name"])}` : ""))),
  };
}

export type RowState = "ok" | "fail" | "skip";
export type RowVerdict = {
  row: number;
  /** What the row is, for lists: the firm, the person or the round. */
  label: string;
  state: RowState;
  /** Task keys of what stops the row. */
  problems: string[];
  /** In plain words: what would happen, or what is wrong. */
  note: string;
  /** Non-blocking task keys the row belongs to (e.g. already in the database). */
  info?: string[];
};

export type Task = {
  key: string;
  title: string;
  /** Blocking tasks keep rows out; the others are worth doing but stop nothing. */
  blocking: boolean;
  /** Rows, firms or columns (as `unit` says) still affected. */
  count: number;
  unit: "rows" | "firms" | "columns";
  /** How to fix it. */
  how: string;
  /** Up to 200 affected rows. */
  rows: { row: number; label: string; note?: string }[];
  /** Rows the system can remove for you (duplicates, empty rows, rows already in the database). */
  removable: boolean;
};

export type Verdict = {
  kind: IntakeKind | null;
  total: number;
  ok: number;
  fail: number;
  skip: number;
  /** Every row passes. */
  ready: boolean;
  firms: { new: number; existing: number };
  contacts: { new: number; existing: number };
  deals: { new: number; existing: number };
};

/** A person of a passing row: `id` = the contact already in the database (its empty fields are filled), null = new. */
export type PlanPerson = { row: number; id: string | null; fields: Record<string, string> };
/** What Send to Database does with the passing rows: one item per firm (with its people) or per round. */
export type PlanItem =
  | { kind: "firm"; rows: number[]; label: string; firmId: string | null; fields: Record<string, string>; people: PlanPerson[]; source?: string; /** A new firm the file says is a different fund from one of the same name. */ confirmNew?: boolean }
  | { kind: "deal"; rows: number[]; label: string; record: Record<string, unknown>; source?: string };

export type Audit = { verdict: Verdict; rows: RowVerdict[]; tasks: Task[]; plan: PlanItem[] };

type Problem = { key: string; note: string };
const ROWS_KEPT = 200;

class TaskList {
  /** Rows listed per task: 200 for the page, all of them for a download. */
  limit = ROWS_KEPT;
  private readonly map = new Map<string, Task & { seen: Set<number>; order: number }>();
  add(order: number, key: string, row: number, label: string, base: Omit<Task, "key" | "count" | "rows">, note?: string) {
    let task = this.map.get(key);
    if (!task) {
      task = { key, ...base, count: 0, rows: [], seen: new Set(), order };
      this.map.set(key, task);
    }
    if (task.seen.has(row)) return;
    task.seen.add(row);
    task.count += 1;
    if (task.rows.length < this.limit) task.rows.push(note ? { row, label, note } : { row, label });
  }
  setCount(key: string, count: number) {
    const task = this.map.get(key);
    if (task) task.count = count;
  }
  column(order: number, key: string, base: Omit<Task, "key" | "count" | "rows" | "unit">) {
    this.map.set(key, { key, ...base, unit: "columns", count: 1, rows: [], seen: new Set(), order });
  }
  list(): Task[] {
    return Array.from(this.map.values())
      .sort((a, b) => a.order - b.order || Number(b.blocking) - Number(a.blocking) || b.count - a.count)
      .map((task): Task => ({ key: task.key, title: task.title, blocking: task.blocking, count: task.count, unit: task.unit, how: task.how, rows: task.rows, removable: task.removable }));
  }
}

const FIELD_HOW: Record<string, string> = {
  "Firm Name": "Every row needs the firm's name.",
  Website: "The firm's own website (not LinkedIn or Crunchbase). Not needed for an Individual Angel.",
  "Type of Firm": "One of the types the database already uses.",
  Stage: "The stages it invests in, separated by “; ” (Pre-Seed; Seed; Series A; …). “Early-stage” = Pre-Seed; Seed; Series A.",
  Financing: "What it provides, separated by “; ” (Equity, Debt, …).",
  Geography: "Where it invests, separated by “; ”. No “Global”: list the six regions.",
  "HQ Country": "The country the firm is based in.",
  "Industry or Vertical": "At least one of Industry and Vertical. A sector-agnostic fund is “Diversified”.",
  "First Name": "The person's first name.",
  "Last Name": "The person's last name.",
  Title: "The person's job title.",
  "Work Email": "The person's own work address (not info@ or a colleague's).",
  "Company Name": "The company that raised the round.",
  "Round Type": "Pre-Seed, Seed, Series A, … as announced.",
  Date: "YYYY-MM-DD, YYYY-MM or YYYY: at least the year.",
  Currency: "ISO code of the amount (USD, EUR, GBP…).",
  "Company Vertical": "A company not yet in the database needs its vertical (e.g. Fintech, Healthtech).",
};

const has = (rec: Rec, field: string) => !!rec.values[field];
const firmLabel = (rec: Rec) => rec.values["Firm Name"] || rec.values.Website || rec.values.FirmID || "(no firm)";
const personLabel = (rec: Rec) => [rec.values["First Name"], rec.values["Last Name"]].filter(Boolean).join(" ") || rec.values["Work Email"] || "(no name)";

/**
 * Checks every record the way the Add forms would, against what the database
 * already holds, and turns what it finds into rows' verdicts and a to-do list.
 */
export function audit(allRecords: Rec[], mapping: Mapping, known: Known, rules: Rules, lists: Partial<Record<string, string[]>> = {}, sectors: SectorLists | null = null, rowsKept = ROWS_KEPT): Audit {
  const records = allRecords.filter((rec) => !rec.blank);
  const kind = kindOf(mapping.columns);
  const tasks = new TaskList();
  tasks.limit = rowsKept;
  const rows: RowVerdict[] = [];
  const plan: PlanItem[] = [];
  const mapped = new Set(Object.values(mapping.columns).filter(Boolean) as string[]);
  const counts = { firms: { new: 0, existing: 0 }, contacts: { new: 0, existing: 0 }, deals: { new: 0, existing: 0 } };
  const live = records.filter((rec) => Object.keys(rec.values).length > 0);

  // Structure first.
  const unread = Object.entries(mapping.columns).filter(([, field]) => !field).map(([header]) => header);
  if (!kind) {
    tasks.column(0, "structure", {
      title: "The file's columns aren't recognised",
      blocking: true,
      how: "Name the columns under Columns below, or give the file a header row with a Firm Name (firms), a Work Email (contacts) or a Company Name and Round Type (deals).",
      removable: false,
    });
  }
  if (unread.length) {
    tasks.column(90, "unread", {
      title: `${unread.length} column${unread.length === 1 ? "" : "s"} not used`,
      blocking: false,
      how: `Not read into the database: ${unread.join(", ")}. Point a column at a field under Columns if it belongs to one; otherwise nothing to do.`,
      removable: false,
    });
    tasks.setCount("unread", unread.length);
  }
  for (const rec of records) {
    if (Object.keys(rec.values).length > 0) continue;
    tasks.add(1, "empty", rec.row, "(empty row)", { title: "Rows with nothing in the columns read", blocking: true, unit: "rows", how: "Remove them.", removable: true });
    rows.push({ row: rec.row, label: "(empty row)", state: "fail", problems: ["empty"], note: "Nothing in the columns read." });
  }

  if (kind === "deals") auditDeals(live, mapped, known, sectors, tasks, rows, counts, plan);
  else if (kind) auditFirms(kind, live, mapped, known, rules, lists, tasks, rows, counts, plan);
  else for (const rec of live) rows.push({ row: rec.row, label: firmLabel(rec), state: "fail", problems: ["structure"], note: "Columns not recognised." });

  rows.sort((a, b) => a.row - b.row);
  const ok = rows.filter((row) => row.state === "ok").length;
  const fail = rows.filter((row) => row.state === "fail").length;
  const skip = rows.filter((row) => row.state === "skip").length;
  return { verdict: { kind, total: rows.length, ok, fail, skip, ready: fail === 0 && ok > 0, ...counts }, rows, tasks: tasks.list(), plan };
}

type Counts = { firms: { new: number; existing: number }; contacts: { new: number; existing: number }; deals: { new: number; existing: number } };

function auditFirms(
  kind: IntakeKind,
  records: Rec[],
  mapped: Set<string>,
  known: Known,
  rules: Rules,
  lists: Partial<Record<string, string[]>>,
  tasks: TaskList,
  rows: RowVerdict[],
  counts: Counts,
  plan: PlanItem[],
) {
  const byId = new Map(known.firms.map((firm) => [firm.id, firm]));
  const byDomain = new Map<string, Known["firms"]>();
  const byName = new Map<string, Known["firms"]>();
  for (const firm of known.firms) {
    if (firm.domain) byDomain.set(firm.domain.toLowerCase(), [...(byDomain.get(firm.domain.toLowerCase()) ?? []), firm]);
    if (firm.name) byName.set(lower(firm.name), [...(byName.get(lower(firm.name)) ?? []), firm]);
  }
  const emails = new Map(known.contacts.map((contact) => [contact.email.toLowerCase(), contact]));
  const hasContactColumns = kind === "contacts";
  const firmColumns = (["Stage", "Type of Firm", "Financing", "Geography", "HQ Country"] as const).filter((field) => !mapped.has(field));
  const needIndustry = !mapped.has("Industry (self-declared)") && !mapped.has("Vertical (self-declared)");

  // Rows of one firm, in file order: by FirmID, else website domain, else name.
  // A row with only the firm's name joins the one FirmID / website group of that name.
  const sureKey = (rec: Rec) => (clean(rec.values.FirmID) ? `id:${clean(rec.values.FirmID)}` : rec.values.Website && domainOf(rec.values.Website) ? `d:${domainOf(rec.values.Website)}` : "");
  const keysOfName = new Map<string, Set<string>>();
  for (const rec of records) {
    const name = lower(rec.values["Firm Name"]);
    if (name && sureKey(rec)) keysOfName.set(name, (keysOfName.get(name) ?? new Set<string>()).add(sureKey(rec)));
  }
  const groups = new Map<string, Rec[]>();
  for (const rec of records) {
    const name = lower(rec.values["Firm Name"]);
    const named = keysOfName.get(name);
    const key = sureKey(rec) || (name ? (named?.size === 1 ? Array.from(named)[0] : `n:${name}`) : `row:${rec.row}`);
    const list = groups.get(key);
    if (list) list.push(rec);
    else groups.set(key, [rec]);
  }
  const peopleByName = new Map((known.people ?? []).map((person) => [`${person.firmId}|${person.key}`, person]));
  const newNames = new Map<string, number>();
  const seenEmail = new Map<string, number>();
  const seenPerson = new Map<string, number>();
  let anyNewFirm = false;

  for (const [groupKey, group] of Array.from(groups.entries())) {
    const first = group[0];
    const fields: Record<string, string> = {};
    for (const rec of group) for (const field of FIRM_FIELDS) if (!fields[field] && rec.values[field]) fields[field] = rec.values[field];
    const label = fields["Firm Name"] || fields.Website || fields.FirmID || "(no firm)";
    const firmProblems: Problem[] = [];
    // A removable problem lists every row of the group (they are what Remove takes out); the others count firms.
    const flag = (order: number, key: string, note: string, base: Omit<Task, "key" | "count" | "rows">) => {
      firmProblems.push({ key, note });
      if (base.removable) for (const rec of group) tasks.add(order, key, rec.row, label, { ...base, unit: "rows" }, note);
      else tasks.add(order, key, first.row, label, { ...base, unit: "firms" }, note);
    };
    const different = /^(y|yes|true|1)$/i.test(fields["Different Fund"] ?? "");

    // Which firm is it?
    let existing: Known["firms"][number] | null = null;
    let isNew = false;
    const domain = fields.Website ? domainOf(fields.Website) : "";
    if (groupKey.startsWith("row:") && !fields["Firm Name"]) {
      flag(10, "no_firm", "No firm on the row.", {
        title: hasContactColumns ? "People with no firm" : "Rows with no firm name",
        blocking: true, unit: "rows",
        how: hasContactColumns ? "Give each person's firm: a Firm Name, the firm's Website, or its FirmID when it is already in the database. Or remove the rows." : "Give the firm's name, or remove the rows.",
        removable: true,
      });
    } else if (fields.FirmID) {
      existing = byId.get(fields.FirmID) ?? null;
      if (!existing) flag(20, "firm_id_unknown", `FirmID ${fields.FirmID} isn't in the database.`, { title: "FirmIDs the database doesn't hold", blocking: true, unit: "rows", how: "Correct the FirmID, or clear it so the firm is found by its website or name.", removable: false });
    } else {
      const domainHits = domain ? (byDomain.get(domain) ?? []) : [];
      const nameHits = fields["Firm Name"] ? (byName.get(lower(fields["Firm Name"])) ?? []) : [];
      const strong = domainHits.length ? domainHits : nameHits.filter((firm) => fields["HQ Country"] && lower(firm.country) === lower(fields["HQ Country"]));
      // A person's firm given by name alone: one firm of that name is taken (as Add a Contact does).
      const lone = hasContactColumns && !strong.length && !different && nameHits.length === 1 && (!domain || !nameHits[0].domain);
      const sure = lone ? nameHits : strong;
      if (sure.length > 1) {
        flag(20, "firm_ambiguous", `${sure.length} firms fit: ${sure.slice(0, 4).map((firm) => `${firm.name} ${firm.id}`).join(", ")}.`, { title: "Rows that fit several firms in the database", blocking: true, unit: "rows", how: "Offices of one fund share a website. Add a FirmID column and give the right firm's ID on these rows.", removable: false });
      } else if (sure.length === 1) existing = sure[0];
      else if (nameHits.length && !different) {
        flag(21, "name_match", `Same name as ${nameHits.slice(0, 3).map((firm) => `${firm.name} (${firm.id}${firm.country ? `, ${firm.country}` : ""})`).join("; ")}.`, { title: "Firms with the same name as one in the database", blocking: true, unit: "rows", how: "If it is the same fund, add a FirmID column with its ID. If it is a different fund, add a Different Fund column and put Yes.", removable: false });
      } else if (fields["Firm Name"]) isNew = true;
      else flag(10, "no_firm", "A website but no firm name.", { title: "Rows with no firm name", blocking: true, unit: "rows", how: "Give the firm's name, or remove the rows.", removable: true });
    }
    if (existing?.staged) {
      flag(22, "staged", `${existing.name} is staged, not yet published.`, { title: "Firms waiting in Staged & Publish", blocking: true, unit: "rows", how: "Publish (or discard) what is staged, then audit again.", removable: false });
    }

    const names = uniq(group.map((rec) => rec.values["Firm Name"] ?? "").filter(Boolean).map((name) => name.toLowerCase()));
    if (names.length > 1) {
      tasks.add(93, "mixed_names", first.row, label, { title: "Different firm names on one website", blocking: false, unit: "firms", how: "Rows sharing a website (or FirmID) are read as one firm, under the first name. If they are separate funds, give each its own website or FirmID.", removable: false }, `Names: ${uniq(group.map((rec) => rec.values["Firm Name"] ?? "")).slice(0, 4).join(", ")}.`);
    }

    // A new firm needs what Add a Firm needs.
    if (isNew) {
      anyNewFirm = true;
      // A firm under a slightly different name may be this one: shown, never stopped (exact name and website are what decide).
      const close = different ? [] : known.firms.filter((firm) => firm.name && namesClose(fields["Firm Name"], firm.name));
      if (close.length) {
        tasks.add(91, "possible_dup", first.row, label, { title: "New firms with a name close to one in the database", blocking: false, unit: "firms", how: "These go in as new firms unless you say otherwise. If one is the same fund under another name or an old website, add a FirmID column with the database firm's ID on its row: its empty fields are then filled instead. If it is a different fund, nothing to do.", removable: false }, `Close to ${close.slice(0, 3).map((firm) => `${firm.name} (${firm.id}${firm.domain ? `, ${firm.domain}` : ""})`).join("; ")}.`);
      }
      const nameKey = lower(fields["Firm Name"]);
      if (newNames.has(nameKey) && !different) {
        flag(21, "name_repeat", `Same firm name as row ${newNames.get(nameKey)}, with another website.`, { title: "The same new firm name with different websites", blocking: true, unit: "rows", how: "If it is one fund, give its rows the same website. If they are different funds, add a Different Fund column and put Yes on the second.", removable: false });
      } else if (!newNames.has(nameKey)) newNames.set(nameKey, first.row);
      for (const field of firmMissing(fields)) {
        const wholeColumn = field === "Industry or Vertical" ? needIndustry : (firmColumns as readonly string[]).includes(field);
        flag(wholeColumn ? 30 : 31, `missing:${field}`, `${field} missing.`, {
          title: wholeColumn ? `No ${field} column: every new firm needs it` : `${field} missing on new firms`,
          blocking: true, unit: "rows",
          how: `${FIELD_HOW[field] ?? ""}${lists[field]?.length ? ` Use the database's spellings: ${lists[field]!.slice(0, 40).join(", ")}.` : ""} Fill it on each row of the firm (one row is enough when a firm has several).`.trim(),
          removable: false,
        });
      }
      for (const field of rules.extraFirm) {
        if (!fields[field]) flag(60, `extra:${field}`, `${field} missing.`, { title: `${field} missing (required for this file)`, blocking: true, unit: "rows", how: `You asked for ${field} on every new firm in this file. Fill it, or drop the requirement under Options.`, removable: false });
      }
    }

    // Closed lists hold for a firm already there too, when its empty fields are filled from this row (not when it is left out).
    if (isNew || (existing && rules.existing !== "skip")) {
      for (const field of CLOSED_LISTS) {
      const allowed = lists[field];
      if (!allowed?.length || !fields[field]) continue;
      const set = new Set(allowed.map(lower));
      const odd = listOf(fields[field]).filter((value) => !set.has(lower(value)));
      if (odd.length) flag(40, `value:${field}`, `${field}: ${odd.map((value) => `“${value}”`).join(", ")} not in the database's list.`, { title: `${field}: values the database doesn't use`, blocking: true, unit: "rows", how: `Use the database's spellings, separated by “; ”: ${allowed.join(", ")}.`, removable: false });
    }
    }

    // Spellings the database doesn't have yet: allowed, but shown.
    if (isNew || existing) {
      for (const field of SOFT_LISTS) {
        const allowed = lists[field];
        if (!allowed?.length || !fields[field]) continue;
        const set = new Set(allowed.map(lower));
        const odd = listOf(fields[field]).filter((value) => !set.has(lower(value)));
        const short = field.replace(" (self-declared)", "");
        if (odd.length) {
          tasks.add(92, `spelling:${field}`, first.row, label, { title: `${short}: values new to the database`, blocking: false, unit: "firms", how: `These don't stop the file, but each would add a new value to the database. Check for typos and for another name of something it already has${short === "Geography" ? " (and no “Global”: list the six regions)" : ""}. Its values: ${allowed.slice(0, 90).join(", ")}.`, removable: false }, odd.map((value) => `“${value}”`).join(", "));
        }
      }
    }

    // Its people in the file.
    const people = hasContactColumns ? group.filter((rec) => CONTACT_FIELDS.some((field) => has(rec, field))) : [];
    const personProblems = new Map<number, Problem[]>();
    const personNew = new Map<number, boolean>();
    const personId = new Map<number, string | null>();
    let usable = 0;
    for (const rec of people) {
      const problems: Problem[] = [];
      const who = personLabel(rec);
      const note = (order: number, key: string, text: string, base: Omit<Task, "key" | "count" | "rows">) => {
        problems.push({ key, note: text });
        tasks.add(order, key, rec.row, `${who} · ${label}`, base, text);
      };
      const email = lower(rec.values["Work Email"]);
      const byEmail = email ? emails.get(email) : undefined;
      const sameName = !byEmail && existing && has(rec, "First Name") && has(rec, "Last Name") ? peopleByName.get(`${existing.id}|${lower(rec.values["First Name"])}|${lower(rec.values["Last Name"])}`) : undefined;
      const inDb = byEmail ?? sameName;
      if (byEmail && (isNew || (existing && byEmail.firmId !== existing.id))) {
        note(53, "email_elsewhere", `${email} already belongs to a contact at firm ${byEmail.firmId ?? "?"}.`, { title: "Emails that belong to a contact at another firm", blocking: true, unit: "rows", how: "The email is the person's ID, so this row would update that record instead of adding a person here. If the person moved, correct the record on its firm page; otherwise correct the email or remove the row.", removable: true });
      }
      if (email && !isEmail(email)) note(51, "bad_email", `“${rec.values["Work Email"]}” isn't an email address.`, { title: "Work Emails that aren't addresses", blocking: true, unit: "rows", how: "Correct the address, or remove the row.", removable: true });
      else if (email && seenEmail.has(email)) note(11, "dup_email", `Same email as row ${seenEmail.get(email)}.`, { title: "The same email on more than one row", blocking: true, unit: "rows", how: "One record per email. Remove keeps the first row and takes out the later ones: check the first is the complete one.", removable: true });
      if (email && !seenEmail.has(email)) seenEmail.set(email, rec.row);
      // One record per person at a firm, whatever the email (as Add a Contact finds a person by name and firm).
      // Not asked of someone the database already knows by this email: two namesakes there are two people.
      if (has(rec, "First Name") && has(rec, "Last Name")) {
        const samePerson = `${existing?.id ?? groupKey}|${lower(rec.values["First Name"])}|${lower(rec.values["Last Name"])}`;
        if (!byEmail && seenPerson.has(samePerson) && !problems.some((problem) => problem.key === "dup_email")) note(12, "dup_person", `Same person as row ${seenPerson.get(samePerson)}.`, { title: "The same person at a firm on more than one row", blocking: true, unit: "rows", how: "One row per person. Keep the row with the right email and remove the others (Remove keeps the first).", removable: true });
        else if (!seenPerson.has(samePerson)) seenPerson.set(samePerson, rec.row);
      }
      if (byEmail?.staged) note(22, "staged", "This person is staged, not yet published.", { title: "Firms waiting in Staged & Publish", blocking: true, unit: "rows", how: "Publish (or discard) what is staged, then audit again.", removable: false });
      if (!inDb) {
        for (const field of CONTACT_REQUIRED) {
          if (has(rec, field)) continue;
          const wholeColumn = !mapped.has(field) && !(mapped.has("Full Name") && (field === "First Name" || field === "Last Name"));
          note(wholeColumn ? 50 : 52, `missing:${field}`, `${field} missing.`, { title: wholeColumn ? `No ${field} column: every new contact needs it` : `${field} missing on new contacts`, blocking: true, unit: "rows", how: FIELD_HOW[field] ?? "", removable: false });
        }
        for (const field of rules.extraContact) {
          if (!has(rec, field)) note(61, `extra:${field}`, `${field} missing.`, { title: `${field} missing (required for this file)`, blocking: true, unit: "rows", how: `You asked for ${field} on every new contact in this file. Fill it, or drop the requirement under Options.`, removable: false });
        }
      }
      personProblems.set(rec.row, problems);
      personNew.set(rec.row, !inDb);
      personId.set(rec.row, inDb?.id ?? null);
      // People already in the database are in the firm's own count.
      if (!problems.length && !inDb) usable += 1;
    }

    // Enough people? (A firm that is only being left out isn't asked.)
    const total = usable + (existing?.contacts ?? 0);
    const leftOut = !!existing && rules.existing === "skip" && !people.some((rec) => personNew.get(rec.row));
    // Asked of every firm from the first audit, whatever else it still misses, so the count doesn't grow as other to-dos are done.
    if ((isNew || existing) && !leftOut && total < rules.minContacts) {
      flag(55, "contacts_min", `${total} usable contact${total === 1 ? "" : "s"}, needs ${rules.minContacts}.`, {
        title: `Firms with fewer than ${rules.minContacts} contact${rules.minContacts === 1 ? "" : "s"}`,
        blocking: true, unit: "rows",
        how: `${hasContactColumns ? "Add a row per person" : "This file has no contact columns: add First Name, Last Name, Title and Work Email, one row per person,"} (name, title and their own work email) until each firm has ${rules.minContacts}. Contacts already in the database count. Only real addresses found in a source: never build one from a pattern (first.last@…). The number is set under Options.`,
        removable: false,
      });
    }

    if (!firmProblems.length) {
      if (isNew) counts.firms.new += 1;
      else if (existing) counts.firms.existing += 1;
    }
    const sendRows: number[] = [];
    const sendPeople: PlanPerson[] = [];
    for (const rec of group) {
      const own = personProblems.get(rec.row) ?? [];
      const all = [...firmProblems, ...own];
      const isPerson = personProblems.has(rec.row);
      const rowLabel = isPerson ? `${personLabel(rec)} · ${label}` : label;
      if (all.length) {
        rows.push({ row: rec.row, label: rowLabel, state: "fail", problems: uniq(all.map((problem) => problem.key)), note: uniq(all.map((problem) => problem.note)).join(" ") });
        continue;
      }
      const newPerson = isPerson && personNew.get(rec.row);
      if (isPerson) counts.contacts[newPerson ? "new" : "existing"] += 1;
      const nothingNew = !isNew && !newPerson;
      if (nothingNew && rules.existing === "skip") {
        rows.push({ row: rec.row, label: rowLabel, state: "skip", problems: [], note: `Already in the database (${existing?.id}): left out.` });
        continue;
      }
      const firmPart = isNew ? "New firm" : `${existing?.name ?? label} (${existing?.id}) is in the database: its empty fields are filled`;
      const personPart = !isPerson ? "" : newPerson ? "; new contact" : "; contact already there: empty fields filled";
      rows.push({ row: rec.row, label: rowLabel, state: "ok", problems: [], note: `${firmPart}${personPart}.`, ...(nothingNew ? { info: ["in_db"] } : {}) });
      sendRows.push(rec.row);
      if (isPerson) sendPeople.push({ row: rec.row, id: personId.get(rec.row) ?? null, fields: Object.fromEntries(CONTACT_FIELDS.filter((field) => field !== "Full Name" && rec.values[field]).map((field) => [field, rec.values[field]])) });
      if (nothingNew) tasks.add(95, "in_db", rec.row, rowLabel, { title: "Rows already in the database", blocking: false, unit: "rows", how: "Nothing is added twice: these rows only fill fields that are empty in the database, and a different value goes to Review. Set Options › Already in the database to Leave Out to skip them instead.", removable: true });
    }
    if (sendRows.length && (isNew || existing)) {
      // A firm already there that is only left out gives its fields to nobody: just its new people go in.
      // List fields go in the database's form: parts joined by "; ", in its spelling where it has one.
      const tidy = (field: string, value: string) => {
        if (!LIST_FIELDS.has(field) && !(CLOSED_LISTS as readonly string[]).includes(field)) return value;
        const spelt = new Map((lists[field] ?? []).map((entry) => [lower(entry), entry]));
        return uniq(listOf(value).map((part) => spelt.get(lower(part)) ?? part)).join("; ");
      };
      const firmFields = existing && rules.existing === "skip" ? {} : Object.fromEntries(Object.entries(fields).filter(([field]) => field !== "FirmID" && field !== "Different Fund").map(([field, value]) => [field, tidy(field, value)]));
      const source = group.map((rec) => rec.values.Source).find(Boolean);
      plan.push({ kind: "firm", rows: sendRows, label, firmId: existing?.id ?? null, fields: firmFields, people: sendPeople, ...(source ? { source } : {}), ...(isNew && different ? { confirmNew: true } : {}) });
    }
  }

  // Worth having, never blocking.
  if (anyNewFirm) {
    const thin = [...FIRM_ENRICH, ...(hasContactColumns ? CONTACT_ENRICH : [])].filter((field) => !rules.extraFirm.includes(field) && !rules.extraContact.includes(field));
    const lines = thin.map((field) => ({ field, filled: records.filter((rec) => has(rec, field)).length })).filter((entry) => entry.filled < records.length);
    if (lines.length) {
      tasks.column(96, "enrich", {
        title: "Enrichment: fields worth adding",
        blocking: false,
        how: `Not required, but the database has a place for them: ${lines.map((entry) => `${entry.field} (${entry.filled} of ${records.length} rows)`).join(", ")}. Make any of them required for this file under Options.`,
        removable: false,
      });
      tasks.setCount("enrich", lines.length);
    }
  }
}

function auditDeals(records: Rec[], mapped: Set<string>, known: Known, sectors: SectorLists | null, tasks: TaskList, rows: RowVerdict[], counts: Counts, plan: PlanItem[]) {
  const companies = new Map<string, Known["companies"][number]>();
  for (const company of known.companies) {
    if (company.domain) companies.set(`d:${company.domain.toLowerCase()}`, company);
    for (const name of [company.name ?? "", ...String(company.variants ?? "").split(";")]) if (clean(name)) companies.set(`n:${lower(name)}`, company);
  }
  const firmNames = new Map<string, number>();
  for (const firm of known.firms) if (firm.name && !firm.staged) firmNames.set(lower(firm.name), (firmNames.get(lower(firm.name)) ?? 0) + 1);
  const firmIdOf = new Map(known.firms.filter((firm) => firm.name && !firm.staged).map((firm) => [lower(firm.name), firm.id]));
  const seen = new Map<string, number>();
  let nameOnly = 0;
  let linked = 0;
  for (const rec of records) {
    const label = [rec.values["Company Name"], rec.values["Round Type"]].filter(Boolean).join(" · ") || "(no company)";
    const problems: Problem[] = [];
    const flag = (order: number, key: string, note: string, title: string, how: string, removable = false) => {
      problems.push({ key, note });
      tasks.add(order, key, rec.row, label, { title, blocking: true, unit: "rows", how, removable }, note);
    };
    for (const field of ["Company Name", "Round Type", "Date"] as const) {
      if (has(rec, field)) continue;
      const wholeColumn = !mapped.has(field);
      flag(wholeColumn ? 30 : 31, `missing:${field}`, `${field} missing.`, wholeColumn ? `No ${field} column: every deal needs it` : `${field} missing`, FIELD_HOW[field]);
    }
    const date = readDate(rec.values.Date);
    if (has(rec, "Date") && !date.date) flag(41, "bad_date", `“${rec.values.Date}” isn't a date the database reads.`, "Dates not in YYYY-MM-DD, YYYY-MM or YYYY", "Retype them as YYYY-MM-DD, YYYY-MM or YYYY (set the column to text in Excel so it keeps the format).");
    if (has(rec, "Amount") && !readAmount(rec.values.Amount)) flag(42, "bad_amount", `“${rec.values.Amount}” isn't a number.`, "Amounts that aren't numbers", "A plain number (2500000, or 2.5M). Put the currency in its own Currency column.");
    if (readAmount(rec.values.Amount) && !has(rec, "Currency")) flag(43, "missing:Currency", "Amount without a currency.", "Amounts with no currency", FIELD_HOW.Currency);
    const investors = uniq([...listOf(rec.values["Lead Investors"]), ...listOf(rec.values.Investors)]);
    if (!investors.length) flag(32, "no_investors", "No investors named.", "Deals with no investor named", "A deal needs at least one investor. Name them in an Investors column, separated by “;”. Or remove the rows.", true);
    const company = companies.get(`d:${rec.values["Company Website"] ? domainOf(rec.values["Company Website"]) : ""}`) ?? companies.get(`n:${lower(rec.values["Company Name"])}`) ?? null;
    if (company?.staged) flag(22, "staged", `${company.name} is staged, not yet published.`, "Companies waiting in Staged & Publish", "Publish (or discard) what is staged, then audit again.");
    if (has(rec, "Company Name") && !company && !has(rec, "Company Vertical")) flag(44, "missing:Company Vertical", "New company without a vertical.", "New companies with no vertical", FIELD_HOW["Company Vertical"]);
    if (sectors && has(rec, "Company Vertical")) {
      const unknown = listValues(rec.values["Company Vertical"]).filter((text) => !matchVertical(text, sectors));
      if (unknown.length && !matchSector(rec.values["Company Sector"], sectors)) {
        flag(45, "vertical_unknown", `Vertical ${unknown.map((text) => `“${text}”`).join(", ")} isn't in the list and no sector is given.`, "Verticals not in the list, with no sector", `Use a vertical from the list, or add a Company Sector column (${sectors.sectors.map((entry) => entry.label).join(", ")}) so the new vertical can be proposed.`);
      }
    }
    if (/,/.test(`${rec.values.Investors ?? ""}${rec.values["Lead Investors"] ?? ""}`) && !/[;|]/.test(`${rec.values.Investors ?? ""}${rec.values["Lead Investors"] ?? ""}`)) {
      tasks.add(93, "comma_investors", rec.row, label, { title: "Investor cells with commas", blocking: false, unit: "rows", how: "A cell is split on “;” only, so “Sequoia, Accel” is read as one investor. Put “;” between investors.", removable: false }, rec.values.Investors ?? rec.values["Lead Investors"]);
    }
    const key = `${lower(rec.values["Company Name"])}|${lower(rec.values["Round Type"])}|${date.date ?? ""}`;
    if (has(rec, "Company Name") && has(rec, "Round Type") && seen.has(key)) flag(11, "dup_deal", `Same round as row ${seen.get(key)}.`, "The same round on more than one row", "One row per round, every investor in its Investors cell. Merge the investors into the first row and remove the repeats.", true);
    else seen.set(key, rec.row);
    if (problems.length) {
      rows.push({ row: rec.row, label, state: "fail", problems: uniq(problems.map((problem) => problem.key)), note: problems.map((problem) => problem.note).join(" ") });
      continue;
    }
    const known_ = investors.filter((name) => firmNames.get(lower(name)) === 1).length;
    linked += known_;
    nameOnly += investors.length - known_;
    counts.deals[company ? "existing" : "new"] += 1;
    const leads = new Set(listOf(rec.values["Lead Investors"]).map(lower));
    plan.push({
      kind: "deal",
      rows: [rec.row],
      label,
      record: {
        ...Object.fromEntries(DEAL_FIELDS.filter((field) => field !== "Investors" && field !== "Lead Investors" && rec.values[field]).map((field) => [field, rec.values[field]])),
        Investors: investors.map((name) => ({ name, firmId: firmNames.get(lower(name)) === 1 ? (firmIdOf.get(lower(name)) ?? null) : null, lead: leads.has(lower(name)) })),
      },
      ...(rec.values.Source ? { source: rec.values.Source } : {}),
    });
    rows.push({ row: rec.row, label, state: "ok", problems: [], note: `${company ? `${company.name} (${company.id}) is in the database` : "New company"}; ${known_} of ${investors.length} investors found in the database, the rest stay name only.` });
  }
  if (nameOnly) {
    tasks.column(94, "name_only", {
      title: "Investors not found in the database",
      blocking: false,
      how: `${nameOnly} investor mention${nameOnly === 1 ? "" : "s"} (of ${nameOnly + linked}) match no firm by exact name: they go in as name only and can be linked later (Firm page › Link Investor). Use the database's firm names to link them now.`,
      removable: false,
    });
    tasks.setCount("name_only", nameOnly);
  }
}

/** The file's rows without the rows named (row numbers as in the file). */
export function withoutRows(sheet: Sheet, remove: Set<number>): Sheet {
  return { header: sheet.header, rows: sheet.rows.filter((_, index) => !remove.has(index + 2)) };
}

/** The sheet with a first column saying what the audit found on each row. */
export function withCheckColumn(sheet: Sheet, rows: RowVerdict[]): Sheet {
  const notes = new Map(rows.map((row) => [row.row, `${row.state === "ok" ? "OK" : row.state === "skip" ? "LEFT OUT" : "FIX"}: ${row.note}`]));
  const at = sheet.header.indexOf(CHECK_HEADER);
  const strip = <T,>(cells: T[]): T[] => (at < 0 ? cells : cells.filter((_, index) => index !== at));
  return { header: [CHECK_HEADER, ...strip(sheet.header)], rows: sheet.rows.map((cells, index) => [notes.get(index + 2) ?? "", ...strip(cells)]) };
}

/** The verdict in one line. */
export function verdictLine(verdict: Verdict): string {
  if (!verdict.kind) return "Not ready: the columns aren't recognised.";
  if (!verdict.total) return "Not ready: no rows.";
  const parts = [`${verdict.ok} of ${verdict.total} rows pass`];
  if (verdict.fail) parts.push(`${verdict.fail} need work`);
  if (verdict.skip) parts.push(`${verdict.skip} left out (already in the database)`);
  return `${verdict.ready ? "Ready" : "Not ready"}: ${parts.join(", ")}.`;
}

const mdCell = (text: string) => text.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

export type TodoItem = { task: Pick<Task, "key" | "title" | "blocking" | "unit" | "count" | "how">; done: boolean; rows: { row: number; label: string; note?: string }[] };
export type TodoDoc = { title: string; source: string; version: number; fileName: string; audited: string; verdict: string };

/** One to-do as Markdown: what it is, how to fix it, every row it covers. */
export function taskMarkdown(item: TodoItem, heading = "#"): string {
  const { task } = item;
  const units = { rows: ["row", "rows"], firms: ["firm", "firms"], columns: ["column", "columns"] }[task.unit];
  const lines = [
    `${heading} ${task.title}`,
    "",
    `- Status: ${item.done ? "ticked as done" : "not ticked"}; the audit ${task.count ? `still finds ${task.count} ${units[task.count === 1 ? 0 : 1]}` : "finds nothing left"}`,
    `- ${task.blocking ? "Required: rows with this stay out of the database" : "Optional: nothing here stops the file"}`,
    "",
    `**How to fix:** ${task.how}`,
  ];
  if (item.rows.length) {
    lines.push("", `| Row | What | Found |`, `| --- | --- | --- |`, ...item.rows.map((row) => `| ${row.row} | ${mdCell(row.label)} | ${mdCell(row.note ?? "")} |`));
  }
  return lines.join("\n");
}

function docHeader(doc: TodoDoc): string[] {
  return [`- Material: ${doc.title}`, `- File: ${doc.fileName} (version ${doc.version})`, ...(doc.source ? [`- Source: ${doc.source}`] : []), `- Audited: ${doc.audited}`, `- ${doc.verdict}`];
}

/** The firm columns whose values the reference lists, with the workbook header and what the field means. */
export const REFERENCE_FIELDS: { column: string; header: string; means: string }[] = [
  { column: "type_of_firm", header: "Type of Firm", means: "One value. A corporate venture arm is a Venture Capital Investment Firm." },
  { column: "stage", header: "Stage", means: "The rounds it invests in, one or more. “Early-stage” with no round named = Pre-Seed; Seed; Series A." },
  { column: "financing", header: "Financing", means: "What it provides, one or more." },
  { column: "geography", header: "Geography", means: "Where the firm INVESTS (not where it is based: that is HQ Country), one or more regions or countries. Never “Global”: list North America; Europe; Asia; Middle East; Africa; Latin America." },
  { column: "hq_country", header: "HQ Country", means: "The one country the firm is based in, by its plain English name." },
  { column: "industry_self_declared", header: "Industry", means: "Broad sector, one or more. A sector-agnostic fund is Diversified. A firm needs at least one of Industry and Vertical." },
  { column: "vertical_self_declared", header: "Vertical", means: "Theme, one or more." },
];

/** The values each reference field uses in the database, most used first. A value on fewer than `min` firms is a stray spelling and is left out. */
export function referenceLists(firms: Record<string, string | null>[], min = 6): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const { column, header } of REFERENCE_FIELDS) {
    const counts = new Map<string, number>();
    for (const firm of firms) for (const value of uniq(String(firm[column] ?? "").split(";").map((part) => part.trim()))) counts.set(value, (counts.get(value) ?? 0) + 1);
    out[header] = Array.from(counts.entries()).filter(([, count]) => count >= min).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([value]) => value);
  }
  return out;
}

/**
 * What whoever works on the file needs besides the to-dos: the database's
 * own values and what each field means, so nothing has to be asked or guessed.
 */
export function referenceMarkdown(kind: IntakeKind | null, lists: Record<string, string[]>, sectors: SectorLists | null): string {
  const lines = ["## Reference: The Database's Values", "", "Use these exact spellings. Several values in one cell are separated by “; ”. If a value can't be found, leave the cell empty: do not guess.", ""];
  if (kind === "deals") {
    lines.push("- **Date:** YYYY-MM-DD, YYYY-MM or YYYY (at least the year).", "- **Amount:** a plain number; the currency goes in its own Currency column as an ISO code (USD, EUR, GBP).", "- **Investors:** one cell, names separated by “;”. Use the database's firm names where you know them.");
    if (sectors?.sectors.length) lines.push(`- **Company Sector:** ${sectors.sectors.map((entry) => entry.label).join(" | ")}`);
    if (sectors?.verticals.length) lines.push(`- **Company Vertical** (a new company needs one): ${sectors.verticals.filter((entry) => entry.status === "active").map((entry) => entry.label).join(" | ")}`);
    return lines.join("\n");
  }
  for (const { header, means } of REFERENCE_FIELDS) {
    const values = lists[header] ?? [];
    // Country lists are long and obvious: the meaning and a few examples are enough.
    const shown = header === "HQ Country" ? values.slice(0, 12) : values;
    lines.push(`### ${header}`, "", means, "", shown.length ? `${shown.join(" | ")}${shown.length < values.length ? " | …" : ""}` : "(no list available)", "");
  }
  if (kind === "contacts") lines.push("### Contacts", "", "Each person needs First Name, Last Name, Title and their own Work Email (not info@ or a colleague's). One row per person; one record per email.", "");
  return lines.join("\n");
}

/**
 * The brief that opens every to-do download: what the attached file is, what
 * the reader is asked to do and how to hand it back. The files are given to
 * another chat together with the latest version of the data, with no other
 * explanation.
 */
export function briefMarkdown(doc: TodoDoc, kind: IntakeKind | null, tasks: number, hasReference = true, openTotal = tasks): string {
  const holds = kind === "deals" ? "funding rounds and their investors" : kind === "contacts" ? "investor firms and the people at them" : "investor firms (funds and investors)";
  const given = tasks === 0 ? "Nothing is left that stops its rows; what follows is for reference." : tasks === 1 ? "You have been given one of those tasks, below." : "You have been given those tasks, below: do them in order.";
  const scope =
    tasks === 0
      ? ""
      : tasks < openTotal
        ? ` This is ${tasks} of the ${openTotal} open tasks for this version. The “Rupert Check” column also shows the problems of the other tasks, sometimes on the same rows: leave those alone, they are handled separately.`
        : " These are all the open tasks for this version.";
  return [
    "## Brief",
    "",
    `You are helping clean a data file for Rupert's Funds Database, a database of ${holds}. The spreadsheet given to you with this note is **version ${doc.version}** of “${doc.title}” (${doc.fileName}). It is being cleaned in steps: the database audits each version and lists what still stops its rows from going in. ${given}${scope}`,
    "",
    "How to work:",
    "",
    "- You have what you need to start: this note and the spreadsheet. Don't ask for confirmation first. If part of a task can't be done as written, do the rest and say why.",
    "- Do what the task asks and nothing else. Keep every other row, column and value, and the row order, as they are. Remove a row only when a task says to.",
    "- Keep the header names. Add a column only when a task asks for one, named exactly as the task names it.",
    `- ${hasReference ? "Use the exact values under Reference at the end. " : ""}When a fact can't be established, leave the cell empty and say so: do not guess.`,
    "- Sources: the firm's own website first, then reputable public sources (LinkedIn, Crunchbase, press). In your list, name the source behind each firm's values.",
    "- You can't look into the database. If a task needs a FirmID it doesn't give you (a firm that was renamed or merged, say), don't choose one: name the firm that needs looking up.",
    "- “Row” in the tables is the row in the spreadsheet (the header is row 1). If the file has a first column “Rupert Check”, it holds the audit's note for each row: use it, leave it as it is.",
    "- Hand back the whole file as .xlsx (every row, not only the changed ones). Then list: what you changed, with a count per column; the rows you could not fix and why; anything that looked wrong but was outside the task.",
    "",
    `Audit of this version: ${doc.verdict}`,
  ].join("\n");
}

/** One to-do of one material, as a file of its own. `reference`: the database's values, appended. */
export function oneTodoMarkdown(doc: TodoDoc, item: TodoItem, reference = "", kind: IntakeKind | null = null, openTotal = 1): string {
  return [`# Task for “${doc.title}”, version ${doc.version}`, "", briefMarkdown(doc, kind, 1, !!reference, Math.max(1, openTotal)), "", taskMarkdown(item, "##"), "", ...(reference ? [reference, ""] : []), "---", "", ...docHeader(doc), ""].join("\n");
}

/** The material's whole to-do list, in order: required first, then what is only worth knowing. */
export function todoMarkdown(doc: TodoDoc, items: TodoItem[], reference = "", kind: IntakeKind | null = null, openTotal?: number): string {
  const required = items.filter((item) => item.task.blocking);
  const optional = items.filter((item) => !item.task.blocking);
  const lines = [`# To Do: ${doc.title}`, "", ...docHeader(doc), "", briefMarkdown(doc, kind, required.filter((item) => item.task.count > 0).length, !!reference, openTotal), ""];
  if (required.length) lines.push("## Checklist", "", ...required.map((item, index) => `${index + 1}. [${item.done ? "x" : " "}] ${item.task.title} (${item.task.count})`), "");
  else lines.push("Nothing left to do: every row passes.", "");
  required.forEach((item, index) => lines.push(taskMarkdown({ ...item, task: { ...item.task, title: `${index + 1}. ${item.task.title}` } }, "##"), ""));
  if (optional.length) lines.push("## Worth Knowing", "", ...optional.flatMap((item) => [taskMarkdown(item, "###"), ""]));
  if (reference) lines.push(reference, "");
  return lines.join("\n");
}

/** Columns two versions share, as a share of the narrower one: a low number means a different file. */
export function headerOverlap(before: string[], after: string[]): number {
  const a = new Set(before.map((header) => header.toLowerCase().trim()).filter(Boolean));
  const b = new Set(after.map((header) => header.toLowerCase().trim()).filter(Boolean));
  if (!a.size || !b.size) return 1;
  // Of the narrower one, so columns added (what the to-do list asks for) or dropped don't count against it.
  return Array.from(a).filter((header) => b.has(header)).length / Math.min(a.size, b.size);
}

/** What a new version changed, against the version before it: the required to-dos only. */
export type Delta = {
  /** The version compared with. */
  from: number;
  pass: { before: number; after: number; total: number };
  cleared: string[];
  /** No longer found, but only because the file is read differently now (a column lost its field, or the kind changed): not counted as done. */
  unchecked: string[];
  down: { title: string; before: number; after: number }[];
  up: { title: string; before: number; after: number }[];
  added: { title: string; count: number }[];
  same: number;
  /** What else differs between the two files, whatever the to-dos asked. */
  content?: ContentDiff;
};

export type ContentDiff = {
  rows: { before: number; after: number };
  /** Records of the version before that the new one no longer has. */
  removed: { count: number; sample: string[] };
  added: number;
  /** Cells that held a value and now hold another, per field. */
  changed: { field: string; count: number; sample: string }[];
  /** Cells that held a value and are now empty, per field. */
  emptied: { field: string; count: number }[];
};

/** The ways two rows can be the same record, strongest first: a fix may change one of them (a website added, an email corrected). */
function recordKeys(rec: Rec, level: "firm" | "person" | "deal"): string[] {
  const name = lower(rec.values["Firm Name"]);
  const firm = [clean(rec.values.FirmID) && `id:${clean(rec.values.FirmID)}`, rec.values.Website && domainOf(rec.values.Website) && `d:${domainOf(rec.values.Website)}`, name && `n:${name}`];
  if (level === "deal") {
    const round = rec.values["Company Name"] ? `${lower(rec.values["Company Name"])}|${lower(rec.values["Round Type"])}` : "";
    return [round && rec.values.Date ? `${round}|${lower(rec.values.Date)}` : "", round];
  }
  if (level === "firm") return firm.map((key) => key || "");
  const person = rec.values["Last Name"] ? `${lower(rec.values["First Name"])} ${lower(rec.values["Last Name"])}` : "";
  return [lower(rec.values["Work Email"]) && `e:${lower(rec.values["Work Email"])}`, person && name ? `p:${person}|${name}` : "", person ? `p:${person}` : ""];
}

/** One record per firm: the firm's fields from all its rows (a firm's fields may sit on any of them). */
function firmView(list: Rec[]): Rec[] {
  const groups = new Map<string, Rec>();
  for (const rec of list) {
    const key = lower(rec.values["Firm Name"]) || (rec.values.Website ? domainOf(rec.values.Website) : "") || clean(rec.values.FirmID) || `row:${rec.row}`;
    const group = groups.get(key) ?? { row: rec.row, values: {} };
    for (const field of FIRM_FIELDS) if (!group.values[field] && rec.values[field]) group.values[field] = rec.values[field];
    groups.set(key, group);
  }
  return Array.from(groups.values());
}

/**
 * Compares two versions record by record in the columns the database reads:
 * records gone or new, values replaced, values emptied. Filling an empty cell
 * is the work itself and is not listed. Records are paired in passes (firms
 * by FirmID, then website, then name; people by email, then name; rounds by
 * company, type and date, then company and type), so a fix to one of those
 * doesn't make a record look gone. When either version has no people, the
 * firms are compared.
 */
export function contentDiff(before: Rec[], after: Rec[], kind: IntakeKind | null): ContentDiff {
  const live = (list: Rec[]) => list.filter((rec) => !rec.blank && Object.keys(rec.values).length > 0);
  const hasPeople = (list: Rec[]) => list.some((rec) => rec.values["Work Email"] || rec.values["Last Name"]);
  const level = kind === "deals" ? "deal" : hasPeople(before) && hasPeople(after) ? "person" : "firm";
  const was = level === "firm" ? firmView(live(before)) : live(before);
  const now = level === "firm" ? firmView(live(after)) : live(after);
  const label = (rec: Rec) => (level === "deal" ? [rec.values["Company Name"], rec.values["Round Type"]].filter(Boolean).join(" · ") : level === "person" ? `${personLabel(rec)} · ${firmLabel(rec)}` : firmLabel(rec));
  const pairs: [Rec, Rec][] = [];
  let left = was;
  let right = now;
  for (let pass = 0; pass < 3; pass += 1) {
    const open = new Map<string, Rec>();
    for (const rec of right) {
      const key = recordKeys(rec, level)[pass];
      if (key && !open.has(key)) open.set(key, rec);
    }
    const taken = new Set<Rec>();
    const rest: Rec[] = [];
    for (const rec of left) {
      const key = recordKeys(rec, level)[pass];
      const match = key ? open.get(key) : undefined;
      if (match && !taken.has(match)) {
        taken.add(match);
        pairs.push([rec, match]);
      } else rest.push(rec);
    }
    left = rest;
    right = right.filter((rec) => !taken.has(rec));
  }
  const changed = new Map<string, { count: number; sample: string }>();
  const emptied = new Map<string, number>();
  for (const [old, rec] of pairs) {
    for (const [field, value] of Object.entries(old.values)) {
      const next = rec.values[field] ?? "";
      if (!next) emptied.set(field, (emptied.get(field) ?? 0) + 1);
      else if (next !== value) {
        const entry = changed.get(field) ?? { count: 0, sample: `${label(old)}: “${value.slice(0, 60)}” → “${next.slice(0, 60)}”` };
        entry.count += 1;
        changed.set(field, entry);
      }
    }
  }
  return {
    rows: { before: live(before).length, after: live(after).length },
    removed: { count: left.length, sample: left.slice(0, 8).map(label) },
    added: right.length,
    changed: Array.from(changed.entries()).map(([field, entry]) => ({ field, ...entry })).sort((a, b) => b.count - a.count),
    emptied: Array.from(emptied.entries()).map(([field, count]) => ({ field, count })).sort((a, b) => b.count - a.count),
  };
}

/** True when the diff holds something a person should look at. */
export function contentWorthALook(diff: ContentDiff | undefined): boolean {
  return !!diff && (diff.removed.count > 0 || diff.changed.length > 0 || diff.emptied.length > 0);
}

export function versionDelta(from: number, before: { key: string; title: string; blocking: boolean; count: number }[], after: Task[], passBefore: number, verdict: Verdict, sameReading = true): Delta {
  const now = new Map(after.filter((task) => task.blocking).map((task) => [task.key, task]));
  const delta: Delta = { from, pass: { before: passBefore, after: verdict.ok, total: verdict.total }, cleared: [], unchecked: [], down: [], up: [], added: [], same: 0 };
  for (const old of before.filter((task) => task.blocking && task.count > 0)) {
    const task = now.get(old.key);
    if (!task) (sameReading ? delta.cleared : delta.unchecked).push(old.title);
    else if (task.count < old.count) delta.down.push({ title: task.title, before: old.count, after: task.count });
    else if (task.count > old.count) delta.up.push({ title: task.title, before: old.count, after: task.count });
    else delta.same += 1;
  }
  const had = new Set(before.filter((task) => task.blocking && task.count > 0).map((task) => task.key));
  for (const task of Array.from(now.values())) if (!had.has(task.key)) delta.added.push({ title: task.title, count: task.count });
  return delta;
}

/** The delta in one or two sentences, for the notice after an upload. */
export function deltaLine(delta: Delta): string {
  const parts = [`Rows passing: ${delta.pass.before} → ${delta.pass.after} of ${delta.pass.total}.`];
  const bits: string[] = [];
  if (delta.cleared.length) bits.push(`${delta.cleared.length} to-do${delta.cleared.length === 1 ? "" : "s"} cleared and ticked`);
  if (delta.unchecked.length) bits.push(`${delta.unchecked.length} no longer checked (the columns are read differently)`);
  if (delta.down.length) bits.push(`${delta.down.length} smaller`);
  if (delta.up.length) bits.push(`${delta.up.length} larger`);
  if (delta.added.length) bits.push(`${delta.added.length} new`);
  if (delta.same) bits.push(`${delta.same} unchanged`);
  if (bits.length) parts.push(`${bits.join(", ")}.`);
  const content = delta.content;
  if (content && contentWorthALook(content)) {
    const also: string[] = [];
    if (content.removed.count) also.push(`${content.removed.count} record${content.removed.count === 1 ? "" : "s"} gone`);
    const replaced = content.changed.reduce((sum, entry) => sum + entry.count, 0);
    if (replaced) also.push(`${replaced} existing value${replaced === 1 ? "" : "s"} replaced`);
    const blank = content.emptied.reduce((sum, entry) => sum + entry.count, 0);
    if (blank) also.push(`${blank} emptied`);
    parts.push(`Also changed in the file: ${also.join(", ")} (see What This Version Changed).`);
  }
  return parts.join(" ");
}

/** True when the file is read the same way as before: the same kind, and no field that had a column has lost it. Only then does a to-do that disappears count as done. */
export function sameReading(before: Mapping | null, kindBefore: IntakeKind | null | undefined, now: Mapping): boolean {
  const kind = kindOf(now.columns);
  if (!kind || (kindBefore !== undefined && kindBefore !== kind)) return false;
  const fields = new Set(Object.values(now.columns).filter(Boolean));
  return Object.values(before?.columns ?? {}).every((field) => !field || fields.has(field));
}

export type FileStatus = "new" | "in_work" | "ready" | "sent" | "archived";
export const STATUS_LABEL: Record<FileStatus, string> = { new: "New", in_work: "In Work", ready: "Ready", sent: "In the Database", archived: "Archived" };

export const INTAKE_MAX_BYTES = 40 * 1024 * 1024;
export const INTAKE_MAX_ROWS = 30_000;

export function intakeFileProblem(file: { name: string; size: number }): string | null {
  if (!/\.(xlsx|csv|tsv)$/i.test(file.name)) return "Upload a .xlsx, .csv or .tsv file.";
  if (file.size <= 0) return "The file is empty.";
  if (file.size > INTAKE_MAX_BYTES) return "The file must be under 40 MB.";
  return null;
}
