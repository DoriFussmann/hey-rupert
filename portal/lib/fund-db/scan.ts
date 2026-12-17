// Checking update lines against the database, and building the next version
// from them. Pure module: the database arrives as its index (built once per
// version from the workbook), never as the live matching data.

import {
  ADDITIONAL,
  CARRIED_COLUMNS,
  CONTACT_ROW,
  FIRM_COLUMNS,
  FUND_COLUMNS,
  KEY_COLUMNS,
  LIST_COLUMNS,
  MULTI_COLUMNS,
  OVERVIEW_NAME,
  OVERVIEW_ROW,
  PERSON_COLUMNS,
  RECOMMENDED_FUND,
  RECORD_TYPE,
  REQUIRED_NEW_FIRM,
  type DbColumn,
  type LineValues,
  type ValueLists,
  domainOf,
  emailDomain,
  firmNameKey,
  hasRecordType,
  isEmail,
  isFirmId,
  looseKey,
  splitStored,
  standardize,
  websiteValue,
} from "./schema.ts";
import type { DbTable } from "./workbook.ts";

// ---------------------------------------------------------------------------
// The index: what a scan needs to know about a version

export type IndexFirm = { id: string; name: string; domain: string; values: LineValues };

/** The firm-level columns: shared ones (on every row) and, from v11, the fund's own (Overview row only). */
const FIRM_LEVEL: readonly DbColumn[] = [...FIRM_COLUMNS, ...FUND_COLUMNS];

/** Whether a workbook row is a fund's Overview row (v11 on). */
export function isOverviewRow(row: string[], recordTypeIndex: number | undefined) {
  return recordTypeIndex !== undefined && row[recordTypeIndex] === OVERVIEW_ROW;
}

export type DbHealth = {
  /** Every row of the workbook: contacts and, from v11, Overview rows. The version's record count. */
  records: number;
  /** Contact rows (records without Overview rows). */
  contacts: number;
  /** Overview rows: one per fund from v11, 0 before. */
  overviews: number;
  /** Firms with no Overview row, in a workbook that has them. */
  firmsWithoutOverview: number;
  firms: number;
  columns: number;
  /** Key columns the workbook's header lacks. Not empty = the version can't be updated. */
  missingColumns: string[];
  /** Records whose email already appeared on an earlier record. */
  duplicateEmails: number;
  noEmail: number;
  noFirstName: number;
  /** Contact Status set. */
  blocked: number;
  /** Firms lacking a type, stage, financing, geography, or both industry and vertical. */
  firmsMissingRequired: number;
};

export type DbIndex = {
  label: string;
  header: string[];
  emails: string[];
  firms: IndexFirm[];
  /** "firmId|firstlast" of every record, to spot the same person under another email. */
  people: string[];
  lists: ValueLists;
  health: DbHealth;
};

function personKey(firmId: string, first: string, last: string) {
  return `${firmId}|${looseKey(`${first}${last}`)}`;
}

function missingFirmFields(values: LineValues): string[] {
  const missing: string[] = [];
  for (const column of REQUIRED_NEW_FIRM) {
    if (column === "Industry") {
      if (!values.Industry && !values.Vertical) missing.push("Industry or Vertical");
    } else if (!values[column]) missing.push(column);
  }
  return missing;
}

export function buildIndex(label: string, table: DbTable): DbIndex {
  const at = new Map(table.header.map((name, index) => [name, index]));
  const cell = (row: string[], column: DbColumn) => {
    const index = at.get(column);
    return index === undefined ? "" : (row[index] ?? "");
  };
  const emails = new Set<string>();
  const firms = new Map<string, IndexFirm>();
  const people: string[] = [];
  const lists = new Map<DbColumn, Set<string>>(LIST_COLUMNS.map((column) => [column, new Set<string>()]));
  const health: DbHealth = {
    records: table.rows.length,
    contacts: 0,
    overviews: 0,
    firmsWithoutOverview: 0,
    firms: 0,
    columns: table.header.length,
    missingColumns: KEY_COLUMNS.filter((column) => !at.has(column)),
    duplicateEmails: 0,
    noEmail: 0,
    noFirstName: 0,
    blocked: 0,
    firmsMissingRequired: 0,
  };

  const recordType = at.get(RECORD_TYPE);
  const withOverview = new Set<string>();
  const firmValues = (row: string[]) => {
    const values: LineValues = {};
    for (const column of FIRM_LEVEL) {
      const value = cell(row, column);
      if (value) values[column] = value;
    }
    return values;
  };
  for (const row of table.rows) {
    const firmId = cell(row, "FirmID");
    if (isOverviewRow(row, recordType)) {
      // The fund's Overview row is the source of its fields, wherever it sits.
      health.overviews += 1;
      if (firmId) {
        withOverview.add(firmId);
        const values = firmValues(row);
        firms.set(firmId, { id: firmId, name: values["Firm Name"] ?? "", domain: domainOf(values.Website ?? ""), values });
      }
      continue;
    }
    health.contacts += 1;
    const email = cell(row, "Work Email").toLowerCase();
    if (!email) health.noEmail += 1;
    else if (emails.has(email)) health.duplicateEmails += 1;
    else emails.add(email);
    if (!cell(row, "First Name")) health.noFirstName += 1;
    if (cell(row, "Contact Status")) health.blocked += 1;

    people.push(personKey(firmId, cell(row, "First Name"), cell(row, "Last Name")));
    if (firmId && !firms.has(firmId)) {
      const values = firmValues(row);
      firms.set(firmId, { id: firmId, name: values["Firm Name"] ?? "", domain: domainOf(values.Website ?? ""), values });
    }
  }
  for (const firm of Array.from(firms.values())) {
    for (const column of LIST_COLUMNS) {
      const value = firm.values[column];
      if (!value) continue;
      for (const token of MULTI_COLUMNS.includes(column) ? splitStored(value) : [value]) lists.get(column)!.add(token);
    }
  }
  health.firms = firms.size;
  if (recordType !== undefined) health.firmsWithoutOverview = firms.size - withOverview.size;
  for (const firm of Array.from(firms.values())) if (missingFirmFields(firm.values).length > 0) health.firmsMissingRequired += 1;

  const listObject: ValueLists = {};
  for (const [column, values] of Array.from(lists.entries())) listObject[column] = Array.from(values).sort((a, b) => a.localeCompare(b, "en"));
  return { label, header: table.header, emails: Array.from(emails), firms: Array.from(firms.values()), people, lists: listObject, health };
}

// ---------------------------------------------------------------------------
// Scanning an update's lines

export type UpdateLine = {
  values: LineValues;
  /** Columns AI filled, with where the value came from. */
  ai?: Partial<Record<DbColumn, string>>;
  /** The admin's choice for a line that can be added; unset = the default. */
  include?: boolean;
};

export type LineStatus = "ready" | "missing" | "in_db" | "repeated";

export type LineScan = {
  index: number;
  status: LineStatus;
  /** Whether Add will take it. */
  included: boolean;
  /** A new firm's `id` is the FirmID the upload brought for it, when it brought one. */
  firm: { kind: "existing"; id: string; name: string } | { kind: "new"; key: string; name: string; id: string | null };
  /** The line as it would be stored: standardized, with its firm's fields. */
  resolved: LineValues;
  missingRequired: string[];
  /** Values that are not in the database's lists, e.g. "Stage: Seed+". */
  unknown: string[];
  missingAdditional: string[];
  /** Same name already at this firm under another email. */
  possibleDuplicate: boolean;
  /** How the firm was found when that deserves a look, e.g. "Found by email domain". */
  firmNote: string | null;
};

export type ScanCounts = { lines: number; ready: number; missing: number; inDb: number; repeated: number; toAdd: number; newFirms: number };

export function scanLines(lines: UpdateLine[], index: DbIndex): { scans: LineScan[]; counts: ScanCounts } {
  const emails = new Set(index.emails);
  const people = new Set(index.people);
  const byId = new Map(index.firms.map((firm) => [firm.id.toLowerCase(), firm]));
  // A website or a name that several firms share does not say which firm is meant.
  const byDomain = new Map<string, IndexFirm[]>();
  const byName = new Map<string, IndexFirm[]>();
  for (const firm of index.firms) {
    if (firm.domain) byDomain.set(firm.domain, [...(byDomain.get(firm.domain) ?? []), firm]);
    const key = firmNameKey(firm.name);
    if (key) byName.set(key, [...(byName.get(key) ?? []), firm]);
  }
  const ids = (firms: IndexFirm[]) => firms.slice(0, 4).map((firm) => firm.id).join(", ") + (firms.length > 4 ? "…" : "");

  // 1. Standardize each line and find its firm.
  const drafts = lines.map((line) => {
    const values: LineValues = {};
    const unknown: string[] = [];
    for (const column of [...FIRM_LEVEL, ...PERSON_COLUMNS, ...CARRIED_COLUMNS]) {
      const raw = line.values[column];
      if (!raw) continue;
      const result = standardize(column, column === "Website" ? websiteValue(raw) : raw, index.lists);
      if (result.value) values[column] = result.value;
      for (const token of result.unknown) unknown.push(`${column}: ${token}`);
    }
    const website = domainOf(values.Website ?? "");
    const mail = emailDomain(values["Work Email"] ?? "");
    const nameKey = firmNameKey(values["Firm Name"] ?? "");
    const givenId = (line.values.FirmID ?? "").trim();

    let existing: IndexFirm | null = null;
    /** Stops the line until the admin says which firm (FirmID in Edit). */
    let firmProblem: string | null = null;
    /** Leaves the line out until the admin includes it. */
    let hold = false;
    let firmNote: string | null = null;
    const several = (firms: IndexFirm[], what: string) => {
      firmProblem = `Firm unclear: ${firms.length} firms share this ${what} (${ids(firms)}). Set the FirmID`;
    };
    const byWebsite = website ? (byDomain.get(website) ?? []) : [];
    const sameName = nameKey ? (byName.get(nameKey) ?? []) : [];
    const byMail = mail ? (byDomain.get(mail) ?? []) : [];
    /** A FirmID that is not in the database: the upload's own ID for a new firm. */
    let newId: string | null = null;
    if (givenId && byId.has(givenId.toLowerCase())) existing = byId.get(givenId.toLowerCase())!;
    else if (givenId) {
      if (!isFirmId(givenId)) firmProblem = `FirmID ${givenId} is not in the database and is not a usable ID`;
      else {
        newId = givenId;
        // A new ID for a firm the database may already hold is the admin's call.
        const twins = byWebsite.length > 0 ? byWebsite : sameName;
        if (twins.length > 0) {
          hold = true;
          firmNote = `New FirmID, but ${ids(twins)} in the database has the same ${byWebsite.length > 0 ? "website" : "name"}`;
        }
      }
    } else if (byWebsite.length === 1) existing = byWebsite[0];
    else if (byWebsite.length > 1) several(byWebsite, "website");
    else if (sameName.length > 0) {
      // The line's own website, when it has one, must not point somewhere else.
      const agree = sameName.filter((firm) => !website || !firm.domain || firm.domain === website);
      if (agree.length === 1 && sameName.length === 1) existing = agree[0];
      else if (agree.length === 0) {
        hold = true;
        firmNote = `New firm, but ${ids(sameName)} has the same name and another website`;
      } else several(sameName, "name");
    } else if (byMail.length > 0 && (!website || website === mail)) {
      if (byMail.length === 1) {
        existing = byMail[0];
        if (nameKey) firmNote = "Firm found by the email's domain; the name given is different";
      } else several(byMail, "email domain");
    }
    return {
      values,
      unknown,
      existing,
      newId,
      firmProblem: firmProblem as string | null,
      hold,
      firmNote,
      groupKey: newId ? `id:${newId.toLowerCase()}` : website || mail || nameKey,
    };
  });

  // 2. Lines at the same new firm share its fields: the first value given wins.
  const groups = new Map<string, LineValues>();
  drafts.forEach((draft, position) => {
    if (draft.existing) return;
    const key = draft.groupKey || `line-${position}`;
    const merged = groups.get(key) ?? {};
    for (const column of FIRM_LEVEL) if (!merged[column] && draft.values[column]) merged[column] = draft.values[column];
    groups.set(key, merged);
  });

  const seen = new Set<string>();
  const counts: ScanCounts = { lines: lines.length, ready: 0, missing: 0, inDb: 0, repeated: 0, toAdd: 0, newFirms: 0 };
  const newFirmsAdded = new Set<string>();

  const scans = drafts.map((draft, position): LineScan => {
    const key = draft.groupKey || `line-${position}`;
    const firmValues = draft.existing ? draft.existing.values : (groups.get(key) ?? {});
    const resolved: LineValues = {};
    for (const column of [...PERSON_COLUMNS, ...CARRIED_COLUMNS]) if (draft.values[column]) resolved[column] = draft.values[column];
    for (const column of FIRM_LEVEL) if (firmValues[column]) resolved[column] = firmValues[column];

    const email = resolved["Work Email"] ?? "";
    const missingRequired: string[] = [];
    if (!email) missingRequired.push("Work Email");
    else if (!isEmail(email)) missingRequired.push("Work Email (not an address)");
    if (!resolved["First Name"]) missingRequired.push("First Name");
    if (!resolved["Firm Name"]) missingRequired.push("Firm Name");
    // A person investing on their own has no firm website.
    if (!resolved.Website && !draft.existing && resolved["Type of Firm"] !== "Individual Angel") missingRequired.push("Website");
    if (draft.firmProblem) missingRequired.push(draft.firmProblem);
    else if (!draft.existing) missingRequired.push(...missingFirmFields(resolved));

    // Flags (Principal Contact, Office Lead Contact) are blank for most people, so they are not counted as missing.
    const missingAdditional = ADDITIONAL.filter(
      (column) => column !== "Principal Contact" && column !== "Office Lead Contact" && !resolved[column],
    );

    let status: LineStatus;
    if (email && emails.has(email)) status = "in_db";
    else if (email && seen.has(email)) status = "repeated";
    else status = missingRequired.length > 0 ? "missing" : "ready";
    if (email && status !== "in_db") seen.add(email);

    const possibleDuplicate = Boolean(
      draft.existing && people.has(personKey(draft.existing.id, resolved["First Name"] ?? "", resolved["Last Name"] ?? "")),
    );
    const included = status === "ready" && (lines[position].include ?? !(possibleDuplicate || draft.hold));

    if (status === "ready") counts.ready += 1;
    else if (status === "missing") counts.missing += 1;
    else if (status === "in_db") counts.inDb += 1;
    else counts.repeated += 1;
    if (included) {
      counts.toAdd += 1;
      if (!draft.existing) newFirmsAdded.add(key);
    }

    return {
      index: position,
      status,
      included,
      firm: draft.existing
        ? { kind: "existing", id: draft.existing.id, name: draft.existing.name }
        : { kind: "new", key, name: resolved["Firm Name"] ?? "", id: draft.newId },
      resolved,
      missingRequired,
      // A firm already in the database keeps its own fields, so the line's firm values are not judged.
      unknown: draft.existing ? draft.unknown.filter((item) => !FIRM_LEVEL.some((column) => item.startsWith(`${column}:`))) : draft.unknown,
      missingAdditional,
      possibleDuplicate,
      firmNote: draft.firmNote,
    };
  });
  counts.newFirms = newFirmsAdded.size;
  return { scans, counts };
}

// ---------------------------------------------------------------------------
// The next version

/** Records added: 10 or more is a major version, fewer a point version. */
export function nextVersion(latest: string, added: number): { label: string; kind: "Major" | "Point" } {
  const [major, minor] = latest.split(".").map((part) => Number(part));
  if (added >= 10) return { label: String(major + 1), kind: "Major" };
  return { label: `${major}.${(minor || 0) + 1}`, kind: "Point" };
}

/** "Israel VC Forum" → "IVF"; "angels" → "ANG". The prefix of the FirmIDs a source's new firms get. */
export function firmPrefix(source: string): string {
  const words = source.toUpperCase().replace(/[^A-Z0-9 ]+/g, " ").split(/\s+/).filter((word) => /[A-Z]/.test(word));
  const letters = words.length >= 2 ? words.map((word) => word[0]).join("").slice(0, 4) : (words[0] ?? "").replace(/[^A-Z]/g, "").slice(0, 3);
  // "F" alone is the provider's prefix.
  return letters.length >= 2 ? letters : "NEW";
}

/**
 * The records to append, aligned to the header, and the firms created. In a
 * v11 workbook (Record Type column) a new firm gets its Overview row first,
 * holding the fund's own fields; its contacts carry the shared firm fields.
 */
export function buildRows(
  scans: LineScan[],
  index: DbIndex,
  version: string,
  source: string,
): { rows: string[][]; newFirms: number; overviews: number } {
  const layered = hasRecordType(index.header);
  const prefix = firmPrefix(source);
  const pattern = new RegExp(`^${prefix}-(\\d+)$`);
  let last = 0;
  for (const firm of index.firms) {
    const found = firm.id.match(pattern);
    if (found) last = Math.max(last, Number(found[1]));
  }
  const ids = new Map<string, string>();
  const rows: string[][] = [];
  let overviews = 0;
  const changedIn = `v${version}`;
  for (const scan of scans) {
    if (!scan.included) continue;
    let firmId: string;
    if (scan.firm.kind === "existing") firmId = scan.firm.id;
    else {
      const known = ids.get(scan.firm.key);
      firmId = known ?? scan.firm.id ?? `${prefix}-${String((last += 1)).padStart(4, "0")}`;
      ids.set(scan.firm.key, firmId);
      if (layered && !known) {
        const fund: LineValues = { FirmID: firmId, Source: scan.resolved.Source || source, "Changed In": changedIn };
        for (const column of FIRM_LEVEL) if (scan.resolved[column]) fund[column] = scan.resolved[column];
        Object.assign(fund, { "First Name": OVERVIEW_NAME, Title: OVERVIEW_NAME, [RECORD_TYPE]: OVERVIEW_ROW, "Contact Status": "Not a contact" });
        rows.push(index.header.map((column) => fund[column as DbColumn] ?? ""));
        overviews += 1;
      }
    }
    // A Source the upload brought for the line wins over the update's.
    const values: LineValues = { ...scan.resolved, FirmID: firmId, Source: scan.resolved.Source || source, "Changed In": changedIn };
    if (layered) {
      // The fund's own fields stay on its Overview row.
      for (const column of FUND_COLUMNS) delete values[column];
      values[RECORD_TYPE] = CONTACT_ROW;
    }
    rows.push(index.header.map((column) => values[column as DbColumn] ?? ""));
  }
  return { rows, newFirms: ids.size, overviews };
}

/** Appended rows that lack what every row needs: a contact needs email, first name, firm and FirmID; an Overview row a firm and FirmID. */
export function rowsMissingKey(header: string[], rows: string[][]): number {
  const at = (column: string) => header.indexOf(column);
  const recordType = at(RECORD_TYPE);
  const contactKeys = [at("FirmID"), at("Firm Name"), at("First Name"), at("Work Email")];
  const fundKeys = [at("FirmID"), at("Firm Name")];
  return rows.filter((row) => {
    const keys = recordType >= 0 && row[recordType] === OVERVIEW_ROW ? fundKeys : contactKeys;
    return keys.some((column) => column < 0 || !row[column]);
  }).length;
}

/**
 * What must hold for a new version to be saved, checked on the file as
 * written and read back. Empty = sound.
 */
export function versionProblems(input: {
  base: { header: string[]; records: number; duplicateEmails: number; digest: string };
  written: { header: string[]; records: number; duplicateEmails: number; baseDigest: string; newRowsMissingKey: number };
  added: number;
}): string[] {
  const { base, written, added } = input;
  const problems: string[] = [];
  if (written.header.join("\u0001") !== base.header.join("\u0001")) problems.push("The columns changed.");
  if (written.records !== base.records + added) {
    problems.push(`Record count is ${written.records}, expected ${base.records} + ${added}.`);
  }
  if (written.baseDigest !== base.digest) problems.push("Existing records changed.");
  if (written.duplicateEmails !== base.duplicateEmails) {
    problems.push(`Duplicate emails went from ${base.duplicateEmails} to ${written.duplicateEmails}.`);
  }
  if (written.newRowsMissingKey > 0) problems.push(`${written.newRowsMissingKey} new records lack an email, first name, firm or FirmID.`);
  return problems;
}

// ---------------------------------------------------------------------------
// AI enrichment: what to ask for, and where the answers go

export type EnrichScope = "required" | "all";

export type EnrichTarget = {
  /** "new:<firm key>" or "old:<FirmID>". */
  key: string;
  /** The update lines at this firm, in order. */
  lines: number[];
  firm: LineValues;
  fields: DbColumn[];
  people: { line: number; email: string; name: string }[];
};

const FIRM_EXTRAS: DbColumn[] = ["Industry", "Vertical", "Year Founded", "HQ City", "Region"];

/**
 * The firms worth asking AI about. "required": what a new firm needs to
 * enter. "all": also the additional firm fields, and titles of people who
 * have none. Lines that are duplicates, or lack an email or first name, are
 * not helped by AI and are left out. Stops once `maxLines` lines are covered.
 */
export function enrichTargets(scans: LineScan[], scope: EnrichScope, maxLines: number, fundFields = false): EnrichTarget[] {
  const groups = new Map<string, LineScan[]>();
  for (const scan of scans) {
    if (scan.status === "in_db" || scan.status === "repeated") continue;
    const key = scan.firm.kind === "new" ? `new:${scan.firm.key}` : `old:${scan.firm.id}`;
    groups.set(key, [...(groups.get(key) ?? []), scan]);
  }
  const targets: EnrichTarget[] = [];
  let covered = 0;
  for (const [key, members] of Array.from(groups.entries())) {
    const firm = members[0].resolved;
    const fields: DbColumn[] = [];
    if (members[0].firm.kind === "new") {
      const identified = Boolean(firm["Firm Name"] || firm.Website || emailDomain(firm["Work Email"] ?? ""));
      if (!identified) continue;
      for (const column of ["Firm Name", "Website", "Type of Firm", "Stage", "Financing", "Geography", "HQ Country"] as DbColumn[]) {
        // An individual angel has no firm website to find.
        if (column === "Website" && firm["Type of Firm"] === "Individual Angel") continue;
        if (!firm[column]) fields.push(column);
      }
      if (!firm.Industry && !firm.Vertical) fields.push("Industry");
      if (scope === "all") {
        for (const column of FIRM_EXTRAS) if (!firm[column] && !fields.includes(column)) fields.push(column);
        // The fund's own fields go on its Overview row, so they are asked for only where the workbook has one.
        if (fundFields) for (const column of RECOMMENDED_FUND) if (!firm[column] && !fields.includes(column)) fields.push(column);
      }
    }
    const people =
      scope === "all"
        ? members
            .filter(
              (scan) =>
                (!scan.resolved.Title || (fundFields && !scan.resolved["Contact LinkedIn"])) &&
                scan.resolved["Work Email"] &&
                scan.resolved["First Name"],
            )
            .map((scan) => ({
              line: scan.index,
              email: scan.resolved["Work Email"]!,
              name: `${scan.resolved["First Name"]} ${scan.resolved["Last Name"] ?? ""}`.trim(),
            }))
        : [];
    if (fields.length === 0 && people.length === 0) continue;
    if (covered + members.length > maxLines && targets.length > 0) break;
    covered += members.length;
    const known: LineValues = {};
    for (const column of FIRM_COLUMNS) if (firm[column]) known[column] = firm[column];
    if (!known.Website && emailDomain(firm["Work Email"] ?? "")) known.Website = emailDomain(firm["Work Email"] ?? "");
    targets.push({ key, lines: members.map((scan) => scan.index), firm: known, fields, people });
  }
  return targets;
}

/** Writes AI's answer onto the lines (only the fields asked for), marking where each value came from. */
export function applyEnrichment(
  lines: UpdateLine[],
  target: EnrichTarget,
  answer: { values: LineValues; titles: Record<string, string>; linkedins?: Record<string, string>; source: string },
): UpdateLine[] {
  const next = lines.map((line) => ({ ...line, values: { ...line.values }, ai: { ...(line.ai ?? {}) } }));
  const first = next[target.lines[0]];
  for (const column of target.fields) {
    const value = answer.values[column];
    if (!value || !first) continue;
    // The firm's fields are read from its first line that has them; lines after it are cleared so this one counts.
    for (const position of target.lines) delete next[position].values[column];
    first.values[column] = value;
    first.ai[column] = answer.source;
  }
  for (const person of target.people) {
    const title = answer.titles[person.email.toLowerCase()];
    const linkedin = answer.linkedins?.[person.email.toLowerCase()];
    const line = next[person.line];
    if (title && line && !line.values.Title) {
      line.values.Title = title;
      line.ai.Title = answer.source;
    }
    if (linkedin && line && !line.values["Contact LinkedIn"]) {
      line.values["Contact LinkedIn"] = linkedin;
      line.ai["Contact LinkedIn"] = answer.source;
    }
  }
  return next;
}
