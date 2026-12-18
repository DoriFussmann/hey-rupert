// The Guide's section 9 integrity checks, run on a workbook before anything is
// written, and the derived-field formulas (the same as fdb_derived_diff in SQL).
// Pure: no I/O.

import type { Book, Cell, Sheet } from "./workbook.ts";

export type Check = { check: string; expected: number; found: number; ok: boolean; sample?: string[] };

function col(sheet: Sheet | undefined, header: string): number {
  return sheet ? sheet.header.indexOf(header) : -1;
}

function values(sheet: Sheet | undefined, header: string): Cell[] {
  const index = col(sheet, header);
  return sheet && index >= 0 ? sheet.rows.map((row) => row[index]) : [];
}

function duplicates(keys: string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) dup.add(key);
    seen.add(key);
  }
  return Array.from(dup);
}

function check(name: string, bad: string[]): Check {
  return { check: name, expected: 0, found: bad.length, ok: bad.length === 0, sample: bad.slice(0, 10) };
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** The build date of the workbook: its last Changelog row's Date, else today. */
export function buildDateOf(book: Book): string {
  const dates = values(book.Changelog, "Date").filter((date): date is string => !!date && ISO.test(date));
  return dates.length ? dates[dates.length - 1] : new Date().toISOString().slice(0, 10);
}

/** One year before an ISO date (same day and month). */
export function yearBefore(iso: string): string {
  return `${String(Number(iso.slice(0, 4)) - 1).padStart(4, "0")}${iso.slice(4)}`;
}

type Derived = { tab: string; key: string; column: string; current: Cell; computed: Cell };

/** Every derived value that differs from its recomputation (Guide 5.1, 5.3, 5.4). */
export function derivedDiff(book: Book, build: string): Derived[] {
  const firms = book.Firms;
  const contacts = book.Contacts;
  const companies = book.Companies;
  const rounds = book.Rounds;
  const investors = book["Round Investors"];
  if (!firms || !contacts || !companies || !rounds || !investors) return [];
  const diff: Derived[] = [];
  const count = (n: number) => (n === 0 ? null : String(n));
  const lastYear = yearBefore(build);

  const roundById = new Map<string, { company: string; date: Cell }>();
  const rId = col(rounds, "RoundID");
  const rCompany = col(rounds, "CompanyID");
  const rDate = col(rounds, "Date");
  for (const row of rounds.rows) roundById.set(String(row[rId]), { company: String(row[rCompany]), date: row[rDate] });

  const iRound = col(investors, "RoundID");
  const iFirm = col(investors, "FirmID");
  const iLead = col(investors, "Lead");
  const byFirm = new Map<string, { rounds: Set<string>; leads: Set<string> }>();
  const byRound = new Map<string, { inDb: number; named: number }>();
  for (const row of investors.rows) {
    const round = String(row[iRound]);
    const firm = row[iFirm];
    const entry = byRound.get(round) ?? { inDb: 0, named: 0 };
    entry.named += 1;
    if (firm) entry.inDb += 1;
    byRound.set(round, entry);
    if (!firm) continue;
    const f = byFirm.get(firm) ?? { rounds: new Set(), leads: new Set() };
    f.rounds.add(round);
    if (row[iLead] === "Yes") f.leads.add(round);
    byFirm.set(firm, f);
  }
  const contactCount = new Map<string, number>();
  for (const firm of values(contacts, "FirmID")) if (firm) contactCount.set(firm, (contactCount.get(firm) ?? 0) + 1);

  const fId = col(firms, "FirmID");
  const fCols = ["Rounds in DB", "Companies in DB", "Last Deal Date", "Deals Last 12m", "Leads in DB", "Contacts"].map((h) => [h, col(firms, h)] as const);
  for (const row of firms.rows) {
    const id = String(row[fId]);
    const f = byFirm.get(id);
    const roundIds = f ? Array.from(f.rounds) : [];
    const dates = roundIds.map((r) => roundById.get(r)?.date).filter((d): d is string => !!d);
    const computed: Record<string, Cell> = {
      "Rounds in DB": count(roundIds.length),
      "Companies in DB": count(new Set(roundIds.map((r) => roundById.get(r)?.company)).size),
      "Last Deal Date": dates.length ? dates.reduce((a, b) => (a > b ? a : b)) : null,
      "Deals Last 12m": count(dates.filter((d) => ISO.test(d) && d > lastYear && d <= build).length),
      "Leads in DB": count(f ? f.leads.size : 0),
      Contacts: String(contactCount.get(id) ?? 0),
    };
    for (const [header, index] of fCols) {
      if ((row[index] ?? null) !== computed[header]) diff.push({ tab: "Firms", key: id, column: header, current: row[index], computed: computed[header] });
    }
  }

  for (const row of rounds.rows) {
    const id = String(row[rId]);
    const entry = byRound.get(id) ?? { inDb: 0, named: 0 };
    for (const [header, value] of [["Investors in DB", String(entry.inDb)], ["Investors Named", String(entry.named)]] as const) {
      const index = col(rounds, header);
      if ((row[index] ?? null) !== value) diff.push({ tab: "Rounds", key: id, column: header, current: row[index], computed: value });
    }
  }

  const roundsByCompany = new Map<string, string[]>();
  for (const [id, round] of Array.from(roundById)) roundsByCompany.set(round.company, [...(roundsByCompany.get(round.company) ?? []), id]);
  const firmsByRound = new Map<string, Cell[]>();
  for (const row of investors.rows) {
    const round = String(row[iRound]);
    firmsByRound.set(round, [...(firmsByRound.get(round) ?? []), row[iFirm]]);
  }
  const cId = col(companies, "CompanyID");
  for (const row of companies.rows) {
    const id = String(row[cId]);
    const its = roundsByCompany.get(id) ?? [];
    const dates = its.map((r) => roundById.get(r)?.date).filter((d): d is string => !!d);
    const named = its.flatMap((r) => firmsByRound.get(r) ?? []);
    const computed: Record<string, Cell> = {
      Rounds: String(its.length),
      "Last Round Date": dates.length ? dates.reduce((a, b) => (a > b ? a : b)) : null,
      "Investors in DB": String(new Set(named.filter((f) => !!f)).size),
      "Investors Named": String(named.length),
    };
    for (const header of Object.keys(computed)) {
      const index = col(companies, header);
      if ((row[index] ?? null) !== computed[header]) diff.push({ tab: "Companies", key: id, column: header, current: row[index], computed: computed[header] });
    }
  }
  return diff;
}

/** Section 9 checks on a workbook, plus the columns the tables require. */
export function fileChecks(book: Book): Check[] {
  const checks: Check[] = [];
  const firmIds = new Set(values(book.Firms, "FirmID").filter((v): v is string => !!v));
  const contactIds = new Set(values(book.Contacts, "ContactID").filter((v): v is string => !!v));
  const companyIds = new Set(values(book.Companies, "CompanyID").filter((v): v is string => !!v));
  const roundIds = new Set(values(book.Rounds, "RoundID").filter((v): v is string => !!v));
  const clientIds = new Set(values(book.Clients, "ClientID").filter((v): v is string => !!v));

  const dup = [
    ...duplicates(values(book.Firms, "FirmID").map(String)).map((id) => `Firms ${id}`),
    ...duplicates(values(book.Contacts, "ContactID").map(String)).map((id) => `Contacts ${id}`),
    ...duplicates(values(book.Companies, "CompanyID").map(String)).map((id) => `Companies ${id}`),
    ...duplicates(values(book.Rounds, "RoundID").map(String)).map((id) => `Rounds ${id}`),
    ...duplicates(values(book.Clients, "ClientID").map(String)).map((id) => `Clients ${id}`),
    ...duplicates(values(book.Changelog, "Version").map(String)).map((id) => `Changelog ${id}`),
  ];
  const sim = book["Firm Similarity"];
  if (sim) {
    const a = col(sim, "FirmID A");
    const b = col(sim, "FirmID B");
    dup.push(...duplicates(sim.rows.map((row) => `${row[a]}>${row[b]}`)).map((id) => `Firm Similarity ${id}`));
  }
  const comp = book["Client Comparables"];
  if (comp) {
    const a = col(comp, "ClientID");
    const b = col(comp, "CompanyID");
    dup.push(...duplicates(comp.rows.map((row) => `${row[a]}|${row[b]}`)).map((id) => `Client Comparables ${id}`));
  }
  checks.push(check("Every ID unique in its tab", dup));

  const orphanFirms = [
    ...values(book.Contacts, "FirmID").filter((id) => !id || !firmIds.has(id)).map((id) => `Contacts → ${id ?? "(blank)"}`),
    ...values(book["Round Investors"], "FirmID").filter((id) => !!id && !firmIds.has(id)).map((id) => `Round Investors → ${id}`),
    ...values(sim, "FirmID A").filter((id) => !id || !firmIds.has(id)).map((id) => `Firm Similarity A → ${id}`),
    ...values(sim, "FirmID B").filter((id) => !id || !firmIds.has(id)).map((id) => `Firm Similarity B → ${id}`),
    ...values(book["Match Log"], "FirmID").filter((id) => !id || !firmIds.has(id)).map((id) => `Match Log → ${id}`),
    ...values(book.Outcomes, "FirmID").filter((id) => !id || !firmIds.has(id)).map((id) => `Outcomes → ${id}`),
  ];
  checks.push(check("Contacts, Round Investors and Firm Similarity FirmIDs exist in Firms", orphanFirms));

  checks.push(
    check("Rounds.CompanyID in Companies; Round Investors.RoundID in Rounds", [
      ...values(book.Rounds, "CompanyID").filter((id) => !id || !companyIds.has(id)).map((id) => `Rounds → ${id ?? "(blank)"}`),
      ...values(book["Round Investors"], "RoundID").filter((id) => !id || !roundIds.has(id)).map((id) => `Round Investors → ${id ?? "(blank)"}`),
      ...values(book["Round Investors"], "Partner ContactID").filter((id) => !!id && !contactIds.has(id)).map((id) => `Partner → ${id}`),
    ]),
  );
  checks.push(
    check("Client Comparables IDs exist in Clients and Companies", [
      ...values(comp, "ClientID").filter((id) => !id || !clientIds.has(id)).map((id) => `Client → ${id ?? "(blank)"}`),
      ...values(comp, "CompanyID").filter((id) => !id || !companyIds.has(id)).map((id) => `Company → ${id ?? "(blank)"}`),
      ...values(book["Match Log"], "ClientID").filter((id) => !id || !clientIds.has(id)).map((id) => `Match Log → ${id ?? "(blank)"}`),
      ...values(book.Outcomes, "ClientID").filter((id) => !id || !clientIds.has(id)).map((id) => `Outcomes → ${id ?? "(blank)"}`),
    ]),
  );

  const ri = book["Round Investors"];
  if (ri) {
    const r = col(ri, "RoundID");
    const f = col(ri, "FirmID");
    const n = col(ri, "Firm Name");
    checks.push(check("Duplicate RoundID + FirmID (or name) in Round Investors", duplicates(ri.rows.map((row) => `${row[r]}|${row[f] ?? `name:${String(row[n] ?? "").toLowerCase()}`}`))));
  }

  const build = buildDateOf(book);
  const derived = derivedDiff(book, build);
  checks.push(check(`Derived fields equal their recomputation (build date ${build})`, derived.map((d) => `${d.tab} ${d.key} ${d.column}: ${d.current ?? "(blank)"} → ${d.computed ?? "(blank)"}`)));

  const rounds = book.Rounds;
  const badDates: string[] = [];
  if (rounds) {
    const id = col(rounds, "RoundID");
    const date = col(rounds, "Date");
    const precision = col(rounds, "Date Precision");
    for (const row of rounds.rows) {
      const d = row[date];
      const p = row[precision];
      const ok = d ? ISO.test(d) && !!p && ["Day", "Month", "Year"].includes(p) && (p !== "Month" || d.endsWith("-01")) && (p !== "Year" || d.endsWith("-01-01")) : !p;
      if (!ok) badDates.push(`${row[id]}: ${d ?? "(blank)"} / ${p ?? "(blank)"}`);
    }
  }
  checks.push(check("Dates parse as YYYY-MM-DD; Date Precision set when Date is set", badDates));

  const required: [string, string][] = [
    ["Firms", "Firm Name"], ["Firms", "Source"], ["Contacts", "Source"], ["Companies", "Company Name"], ["Companies", "Source"],
    ["Rounds", "Round Type"], ["Rounds", "Source"], ["Round Investors", "Firm Name"], ["Round Investors", "Source"],
    ["Firm Similarity", "FirmID A"], ["Firm Similarity", "FirmID B"],
  ];
  const blanks: string[] = [];
  for (const [tabName, header] of required) {
    const blank = values(book[tabName], header).filter((v) => !v).length;
    if (blank) blanks.push(`${tabName} › ${header}: ${blank} blank`);
  }
  checks.push(check("Columns the tables require are filled", blanks));
  return checks;
}
