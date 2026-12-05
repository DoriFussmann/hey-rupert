// Statistics from Rupert's fund database for a newsletter letter. Pure module
// (type-only imports, no server code) so tests load it directly and the
// issue page can show the result types.
//
// Two halves, kept apart on purpose:
// - fundDataProfile(db): what can be counted (dimensions, their values and
//   fund counts). This is all the AI ever sees of the database.
// - runDataSpec(db, spec): the table for one spec the AI proposed. The code
//   counts every number; the AI never writes one.
//
// Output is aggregate only. No fund or person name, website, email, city or
// single-fund row is ever produced: a value held by fewer than MIN_FUNDS funds
// is folded into "Other", a 2-D cell under MIN_FUNDS funds shows "<5", and a
// table whose cells would still match a name in the database is refused.
//
// Region (documented mapping, see REGION_OF_COUNTRY): derived from the fund's
// HQ country, not the provider's Region column, because the provider's
// "North America" cannot separate the United States from Canada. United
// States and Canada are their own regions; every European country (UK,
// Switzerland, Norway and the rest included) is "Europe"; then Asia-Pacific
// (Australia and New Zealand included), Middle East and Africa (Israel
// included), and Latin America. When the HQ country is empty or not on the
// list, the provider's Region is used if it names one of those regions
// unambiguously ("Europe", "Asia", "Latin America" ...); otherwise the fund
// is "Not stated".
import type { Firm, FundDb } from "../match/engine/index.mjs";

export const DIMENSIONS = ["region", "country", "stage", "type", "industry", "vertical", "geography", "founded"] as const;
export type Dimension = (typeof DIMENSIONS)[number];

export const DIMENSION_LABEL: Record<Dimension, string> = {
  region: "Region (HQ)",
  country: "Country (HQ)",
  stage: "Stage",
  type: "Type of Firm",
  industry: "Industry",
  vertical: "Vertical",
  geography: "Invests In",
  founded: "Founded",
};

/** Dimensions where a fund can hold several values: a fund counts once per value. */
export const MULTI_VALUE: ReadonlySet<Dimension> = new Set<Dimension>(["stage", "industry", "vertical", "geography"]);

export const DIMENSION_ABOUT: Record<Dimension, string> = {
  region: "where the fund is based, from its HQ country: United States, Canada, Europe (UK included), Asia-Pacific, Middle East and Africa, Latin America",
  country: "the country of the fund's headquarters",
  stage: "the stages the fund invests in (several per fund)",
  type: "the kind of firm (venture capital, private equity, family office, angel group)",
  industry: "the industries the fund invests in (several per fund)",
  vertical: "the verticals the fund invests in, such as Fintech or AI/ML (several per fund)",
  geography: "where the fund invests, as it states it (several per fund)",
  founded: "the decade the fund was founded",
};

export const MEASURES = ["funds", "contacts", "both"] as const;
export type Measure = (typeof MEASURES)[number];

export type DataFilter = { dimension: Dimension; values: string[] };
export type DataSpec = { group_by: [Dimension] | [Dimension, Dimension]; filters: DataFilter[]; measure: Measure; top: number };

export type DataResult = {
  columns: string[];
  rows: (string | number)[][];
  /** Funds that pass the filters (each counted once). */
  total_funds: number;
  /** Contacts at those funds. */
  total_contacts: number;
  /** Month and year of the database version, e.g. "December 2026". */
  as_of: string;
  /** How to read the table: multi-value counting, what was folded or left out. */
  note?: string;
};

export type DimensionProfile = { dimension: Dimension; label: string; about: string; multi: boolean; values: { value: string; funds: number }[] };
export type FundDataProfile = { total_funds: number; total_contacts: number; dimensions: DimensionProfile[] };

/** A value held by fewer funds than this is folded into "Other". */
export const MIN_FUNDS = 5;
/** Values per dimension in the profile. */
export const PROFILE_TOP = 25;
export const TOP_MIN = 3;
export const TOP_MAX = 12;
/** Columns of a two-dimension table, before "Other". */
export const MAX_COLUMNS = 6;
/** Too thin to publish: fewer value rows than this, or fewer funds in all. */
export const THIN_ROWS = 2;
export const THIN_FUNDS = 30;

export const OTHER = "Other";
export const NOT_STATED = "Not stated";
const UNDER = `<${MIN_FUNDS}`;

// ---------------------------------------------------------------------------
// Values per fund

const EUROPE = [
  "United Kingdom", "Ireland", "France", "Belgium", "Netherlands", "Luxembourg", "Germany", "Switzerland", "Austria", "Spain",
  "Portugal", "Italy", "Sweden", "Norway", "Denmark", "Finland", "Iceland", "Greece", "Cyprus", "Malta", "Monaco",
  "Liechtenstein", "Poland", "Czechia", "Czech Republic", "Slovakia", "Hungary", "Slovenia", "Croatia", "Romania", "Bulgaria",
  "Ukraine", "Russia", "Estonia", "Latvia", "Lithuania", "Serbia", "Belarus", "Moldova", "Bosnia and Herzegovina",
  "North Macedonia", "Albania", "Montenegro", "Kosovo", "Andorra", "San Marino", "Gibraltar", "Jersey", "Guernsey", "Isle of Man",
];
const ASIA_PACIFIC = [
  "China", "India", "Singapore", "Japan", "Korea (South)", "Indonesia", "Hong Kong", "Malaysia", "Vietnam", "Taiwan", "Thailand",
  "Philippines", "Pakistan", "Sri Lanka", "Myanmar", "Cambodia", "Bangladesh", "Nepal", "Mongolia", "Kazakhstan", "Uzbekistan",
  "Australia", "New Zealand",
];
const MIDDLE_EAST_AFRICA = [
  "Israel", "United Arab Emirates", "Saudi Arabia", "Turkey", "Qatar", "Bahrain", "Kuwait", "Oman", "Jordan", "Lebanon",
  "Egypt", "South Africa", "Kenya", "Nigeria", "Ethiopia", "Ghana", "Morocco", "Tunisia", "Rwanda", "Uganda", "Tanzania",
  "Senegal", "Ivory Coast", "Mauritius",
];
const LATIN_AMERICA = [
  "Brazil", "Mexico", "Colombia", "Chile", "Argentina", "Peru", "Uruguay", "Ecuador", "Costa Rica", "Panama", "Guatemala",
  "Dominican Republic", "Puerto Rico", "Venezuela", "Bolivia", "Paraguay", "Cayman Islands", "Bermuda", "Bahamas", "Barbados",
];

export const REGIONS = ["United States", "Canada", "Europe", "Asia-Pacific", "Middle East and Africa", "Latin America"] as const;

/** HQ country → region. The documented mapping for US vs Europe comparisons. */
export const REGION_OF_COUNTRY: ReadonlyMap<string, string> = new Map<string, string>([
  ["United States", "United States"],
  ["Canada", "Canada"],
  ...EUROPE.map((c) => [c, "Europe"] as [string, string]),
  ...ASIA_PACIFIC.map((c) => [c, "Asia-Pacific"] as [string, string]),
  ...MIDDLE_EAST_AFRICA.map((c) => [c, "Middle East and Africa"] as [string, string]),
  ...LATIN_AMERICA.map((c) => [c, "Latin America"] as [string, string]),
]);

/** Spellings of a country that mean the same place, lowercase → the database's own spelling. */
const COUNTRY_ALIAS = new Map<string, string>([
  ["usa", "United States"],
  ["us", "United States"],
  ["u.s.", "United States"],
  ["u.s.a.", "United States"],
  ["united states of america", "United States"],
  ["america", "United States"],
  ["uk", "United Kingdom"],
  ["u.k.", "United Kingdom"],
  ["great britain", "United Kingdom"],
  ["britain", "United Kingdom"],
  ["england", "United Kingdom"],
  ["scotland", "United Kingdom"],
  ["wales", "United Kingdom"],
  ["northern ireland", "United Kingdom"],
  ["south korea", "Korea (South)"],
  ["korea, south", "Korea (South)"],
  ["republic of korea", "Korea (South)"],
  ["korea", "Korea (South)"],
  ["czech republic", "Czechia"],
  ["uae", "United Arab Emirates"],
  ["the netherlands", "Netherlands"],
  ["holland", "Netherlands"],
  ["türkiye", "Turkey"],
  ["turkiye", "Turkey"],
]);

export function normalizeCountry(raw: string): string {
  const clean = String(raw ?? "").trim().replace(/\s+/g, " ");
  if (!clean) return "";
  return COUNTRY_ALIAS.get(clean.toLowerCase()) ?? clean;
}

/** Region from the HQ country; the provider's Region only when the country says nothing and the Region is unambiguous. */
export function regionOf(country: string, providerRegion: string): string {
  const c = normalizeCountry(country);
  const mapped = c ? REGION_OF_COUNTRY.get(c) : undefined;
  if (mapped) return mapped;
  if (c) return NOT_STATED;
  const r = String(providerRegion ?? "").trim().toLowerCase();
  if (!r) return NOT_STATED;
  if (/europe/.test(r)) return "Europe";
  if (/asia|pacific|oceania/.test(r)) return "Asia-Pacific";
  if (/latin|south america|central america|caribbean/.test(r)) return "Latin America";
  if (/middle east|africa/.test(r)) return "Middle East and Africa";
  if (/^(united states|usa|us)$/.test(r)) return "United States";
  if (r === "canada") return "Canada";
  // "North America" alone cannot tell the United States from Canada.
  return NOT_STATED;
}

function decade(year: number | null): string {
  if (!year || !Number.isFinite(year)) return NOT_STATED;
  if (year < 1980) return "Before 1980";
  return `${Math.floor(year / 10) * 10}s`;
}

function list(values: string[] | undefined): string[] {
  const out = Array.from(new Set((values ?? []).map((v) => String(v ?? "").trim()).filter(Boolean)));
  return out.length > 0 ? out : [NOT_STATED];
}

type FundRow = { values: Record<Dimension, string[]>; contacts: number };
type Prepared = { funds: FundRow[]; totalContacts: number; names: Set<string> };

const cache = new WeakMap<FundDb, Prepared>();

function nameKey(text: string) {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

function firmValues(firm: Firm): Record<Dimension, string[]> {
  const country = normalizeCountry(firm.country);
  return {
    region: [regionOf(firm.country, firm.region)],
    country: [country || NOT_STATED],
    stage: list(firm.stages),
    type: [String(firm.type ?? "").trim() || NOT_STATED],
    industry: list(firm.ind),
    vertical: list(firm.vert),
    geography: list(firm.geo),
    founded: [decade(firm.year)],
  };
}

/** Each fund once (by id), with its values and its contacts in the database; plus every name, website and email, to refuse any table that would show one. */
function prepare(db: FundDb): Prepared {
  const hit = cache.get(db);
  if (hit) return hit;
  const contactsPer = new Map<string, number>();
  const names = new Set<string>();
  for (const c of db.contacts ?? []) {
    contactsPer.set(c.fid, (contactsPer.get(c.fid) ?? 0) + 1);
    for (const n of [`${c.first} ${c.last}`, c.email]) if (n && n.trim()) names.add(nameKey(n));
  }
  const seen = new Set<string>();
  const funds: FundRow[] = [];
  let totalContacts = 0;
  for (const firm of db.firms ?? []) {
    if (!firm?.id || seen.has(firm.id)) continue;
    seen.add(firm.id);
    const contacts = contactsPer.get(firm.id) ?? 0;
    totalContacts += contacts;
    funds.push({ values: firmValues(firm), contacts });
    for (const n of [firm.name, firm.web, firm.email]) if (n && n.trim()) names.add(nameKey(n));
  }
  const prepared = { funds, totalContacts, names };
  cache.set(db, prepared);
  return prepared;
}

/** Values of a dimension with their fund counts, most funds first; "Not stated" last. */
function valueCounts(funds: FundRow[], dimension: Dimension): { value: string; funds: number; contacts: number }[] {
  const counts = new Map<string, { funds: number; contacts: number }>();
  for (const f of funds) {
    for (const v of f.values[dimension]) {
      const entry = counts.get(v) ?? { funds: 0, contacts: 0 };
      entry.funds += 1;
      entry.contacts += f.contacts;
      counts.set(v, entry);
    }
  }
  return Array.from(counts.entries())
    .map(([value, c]) => ({ value, ...c }))
    .sort((a, b) => Number(a.value === NOT_STATED) - Number(b.value === NOT_STATED) || b.funds - a.funds || a.value.localeCompare(b.value));
}

// ---------------------------------------------------------------------------
// The profile

/** What can be counted: totals and, per dimension, its top values with fund counts (values under 5 funds left out). Counts only. */
export function fundDataProfile(db: FundDb): FundDataProfile {
  const { funds, totalContacts } = prepare(db);
  return {
    total_funds: funds.length,
    total_contacts: totalContacts,
    dimensions: DIMENSIONS.map((dimension) => ({
      dimension,
      label: DIMENSION_LABEL[dimension],
      about: DIMENSION_ABOUT[dimension],
      multi: MULTI_VALUE.has(dimension),
      values: valueCounts(funds, dimension)
        .filter((v) => v.funds >= MIN_FUNDS)
        .slice(0, PROFILE_TOP)
        .map(({ value, funds: n }) => ({ value, funds: n })),
    })),
  };
}

/** The profile as text for the AI. */
export function profileText(profile: FundDataProfile): string {
  const lines = [`Funds: ${profile.total_funds.toLocaleString("en-US")}. Contacts: ${profile.total_contacts.toLocaleString("en-US")}.`];
  for (const d of profile.dimensions) {
    lines.push("");
    lines.push(`### ${d.dimension} (${d.label}): ${d.about}`);
    lines.push(d.values.length ? d.values.map((v) => `- ${v.value}: ${v.funds.toLocaleString("en-US")} funds`).join("\n") : "- (no value with enough funds)");
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Specs

function record(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

function asDimension(raw: unknown): Dimension | null {
  const v = String(raw ?? "").trim().toLowerCase();
  return (DIMENSIONS as readonly string[]).includes(v) ? (v as Dimension) : null;
}

/**
 * A spec from the AI (or from storage), checked against the profile: known
 * dimensions only, and filter values only from the profile (matched without
 * regard to case, then spelled as the database spells them). Unknown → an
 * error saying what, so the idea is dropped with a note.
 */
export function validateDataSpec(raw: unknown, profile: FundDataProfile): { ok: true; spec: DataSpec } | { ok: false; error: string } {
  const v = record(raw);
  const groupRaw = Array.isArray(v.group_by) ? v.group_by : typeof v.group_by === "string" ? [v.group_by] : [];
  if (groupRaw.length < 1 || groupRaw.length > 2) return { ok: false, error: "it must group by one or two dimensions" };
  const group: Dimension[] = [];
  for (const g of groupRaw) {
    const d = asDimension(g);
    if (!d) return { ok: false, error: `"${String(g).slice(0, 40)}" is not a dimension of the database` };
    if (group.includes(d)) return { ok: false, error: `it groups by ${d} twice` };
    group.push(d);
  }
  const known = new Map(profile.dimensions.map((d) => [d.dimension, new Map(d.values.map((x) => [x.value.toLowerCase(), x.value]))]));
  const filters: DataFilter[] = [];
  const filterRaw = Array.isArray(v.filters) ? v.filters : [];
  if (filterRaw.length > 4) return { ok: false, error: "it has more than 4 filters" };
  for (const f of filterRaw) {
    const fr = record(f);
    const d = asDimension(fr.dimension);
    if (!d) return { ok: false, error: `"${String(fr.dimension ?? "").slice(0, 40)}" is not a dimension of the database` };
    const valuesRaw = Array.isArray(fr.values) ? fr.values : typeof fr.values === "string" ? [fr.values] : [];
    if (valuesRaw.length === 0 || valuesRaw.length > 25) return { ok: false, error: `its ${d} filter has no values` };
    const values: string[] = [];
    for (const raw of valuesRaw) {
      const hit = known.get(d)?.get(String(raw ?? "").trim().toLowerCase());
      if (!hit) return { ok: false, error: `"${String(raw).slice(0, 60)}" is not a ${d} value in the database` };
      if (!values.includes(hit)) values.push(hit);
    }
    const same = filters.find((x) => x.dimension === d);
    if (same) same.values = same.values.filter((x) => values.includes(x));
    else filters.push({ dimension: d, values });
  }
  const measure = (MEASURES as readonly string[]).includes(String(v.measure)) ? (v.measure as Measure) : "funds";
  const topNum = Number(v.top);
  const top = Number.isFinite(topNum) ? Math.min(TOP_MAX, Math.max(TOP_MIN, Math.round(topNum))) : 8;
  return { ok: true, spec: { group_by: group as DataSpec["group_by"], filters, measure, top } };
}

// ---------------------------------------------------------------------------
// Running a spec

/** "December 2026" from an ISO date; today's month when there is none. */
export function asOfLabel(iso: string | null | undefined, now = new Date()): string {
  const d = iso ? new Date(iso) : now;
  const date = Number.isNaN(d.getTime()) ? now : d;
  return date.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

function passes(fund: FundRow, filters: DataFilter[]) {
  return filters.every((f) => fund.values[f.dimension].some((v) => f.values.includes(v)));
}

function sumContacts(funds: FundRow[]) {
  return funds.reduce((n, f) => n + f.contacts, 0);
}

/** The values kept as their own rows (or columns): the top ones with at least 5 funds, "Not stated" last; the rest are folded. */
function pickValues(funds: FundRow[], dimension: Dimension, top: number): { kept: string[]; folded: Set<string> } {
  const counts = valueCounts(funds, dimension);
  const real = counts.filter((c) => c.value !== NOT_STATED && c.funds >= MIN_FUNDS).slice(0, top).map((c) => c.value);
  const notStated = counts.find((c) => c.value === NOT_STATED && c.funds >= MIN_FUNDS);
  const kept = notStated ? [...real, NOT_STATED] : real;
  const folded = new Set(counts.map((c) => c.value).filter((v) => !kept.includes(v)));
  return { kept, folded };
}

/**
 * The table for one spec. Aggregate only. Returns null when the table would
 * show something that is not a count: a cell equal to a fund's or person's
 * name, website or email (a guard; the dimensions never hold those).
 */
export function runDataSpec(db: FundDb, spec: DataSpec, asOf = asOfLabel(null)): DataResult | null {
  const { funds: all, names } = prepare(db);
  const funds = all.filter((f) => passes(f, spec.filters));
  const notes: string[] = [];
  const [d1, d2] = spec.group_by;
  const multi = spec.group_by.filter((d) => MULTI_VALUE.has(d));
  if (multi.length > 0) {
    notes.push(`A fund can have several ${multi.map((d) => DIMENSION_LABEL[d].toLowerCase()).join(" and ")} values, so it is counted once under each; the rows add up to more than the total.`);
  }
  const rowsPick = pickValues(funds, d1, spec.top);
  const rowFunds = (value: string) => funds.filter((f) => f.values[d1].includes(value));
  const otherRowFunds = funds.filter((f) => f.values[d1].some((v) => rowsPick.folded.has(v)));
  const showOtherRow = otherRowFunds.length >= MIN_FUNDS;
  if (otherRowFunds.length > 0 && !showOtherRow) notes.push(`${otherRowFunds.length} ${otherRowFunds.length === 1 ? "fund" : "funds"} in smaller groups ${otherRowFunds.length === 1 ? "is" : "are"} left out of the rows.`);
  else if (showOtherRow) notes.push(`"${OTHER}" is every ${DIMENSION_LABEL[d1].toLowerCase()} value with fewer than ${MIN_FUNDS} funds or outside the top ${spec.top}, each fund counted once.`);

  const columns: string[] = [DIMENSION_LABEL[d1]];
  const rows: (string | number)[][] = [];
  const rowSets: { label: string; funds: FundRow[] }[] = [...rowsPick.kept.map((label) => ({ label, funds: rowFunds(label) })), ...(showOtherRow ? [{ label: OTHER, funds: otherRowFunds }] : [])];

  if (!d2) {
    if (spec.measure !== "contacts") columns.push("Funds");
    if (spec.measure !== "funds") columns.push("Contacts");
    for (const r of rowSets) {
      const row: (string | number)[] = [r.label];
      if (spec.measure !== "contacts") row.push(r.funds.length);
      if (spec.measure !== "funds") row.push(sumContacts(r.funds));
      rows.push(row);
    }
  } else {
    const colPick = pickValues(funds, d2, Math.min(spec.top, MAX_COLUMNS));
    const showOtherCol = funds.some((f) => f.values[d2].some((v) => colPick.folded.has(v)));
    const colLabels = [...colPick.kept, ...(showOtherCol ? [OTHER] : [])];
    const unit = spec.measure === "contacts" ? "contacts" : "funds";
    columns.push(...colLabels, spec.measure === "contacts" ? "All Contacts" : "All Funds");
    if (spec.measure === "both") columns.push("Contacts");
    let small = false;
    for (const r of rowSets) {
      const row: (string | number)[] = [r.label];
      for (const c of colLabels) {
        const cell = r.funds.filter((f) => (c === OTHER ? f.values[d2].some((v) => colPick.folded.has(v)) : f.values[d2].includes(c)));
        if (cell.length > 0 && cell.length < MIN_FUNDS) {
          small = true;
          row.push(unit === "contacts" ? `${UNDER} funds` : UNDER);
        } else row.push(unit === "contacts" ? sumContacts(cell) : cell.length);
      }
      row.push(spec.measure === "contacts" ? sumContacts(r.funds) : r.funds.length);
      if (spec.measure === "both") row.push(sumContacts(r.funds));
      rows.push(row);
    }
    notes.push(`Cells are ${unit} counted by ${DIMENSION_LABEL[d1].toLowerCase()} (rows) and ${DIMENSION_LABEL[d2].toLowerCase()} (columns).`);
    if (showOtherCol) notes.push(`The "${OTHER}" column is every ${DIMENSION_LABEL[d2].toLowerCase()} value outside the columns shown.`);
    if (small) notes.push(`"${UNDER}" marks a cell with fewer than ${MIN_FUNDS} funds; the number is not shown.`);
  }
  if (spec.filters.length > 0) notes.push(`Only funds where ${spec.filters.map((f) => `${DIMENSION_LABEL[f.dimension].toLowerCase()} is ${f.values.join(" or ")}`).join(", and ")}.`);

  // The guard: nothing in the table may be a name, website or email from the database.
  for (const cell of [...columns, ...rows.flat()]) {
    if (typeof cell === "string" && names.has(nameKey(cell))) return null;
  }
  return {
    columns,
    rows,
    total_funds: funds.length,
    total_contacts: sumContacts(funds),
    as_of: asOf,
    ...(notes.length ? { note: notes.join(" ") } : {}),
  };
}

/** Value rows, not counting "Other" and "Not stated". */
export function valueRowCount(result: DataResult): number {
  return result.rows.filter((r) => r[0] !== OTHER && r[0] !== NOT_STATED).length;
}

/** Too thin to publish: fewer than 2 value rows, or fewer than 30 funds in all. */
export function isThin(result: DataResult): boolean {
  return valueRowCount(result) < THIN_ROWS || result.total_funds < THIN_FUNDS;
}

/** The table as markdown, for the draft request and the download. */
export function resultMarkdown(result: DataResult): string {
  const esc = (cell: string | number) => (typeof cell === "number" ? cell.toLocaleString("en-US") : cell.replace(/\|/g, "/"));
  const head = `| ${result.columns.map(esc).join(" | ")} |`;
  const rule = `| ${result.columns.map((_, i) => (i === 0 ? "---" : "---:")).join(" | ")} |`;
  const body = result.rows.map((r) => `| ${r.map(esc).join(" | ")} |`);
  return [head, rule, ...body].join("\n");
}

/** A short plain description of a spec, for the page. */
export function specLabel(spec: DataSpec): string {
  const by = spec.group_by.map((d) => DIMENSION_LABEL[d]).join(" by ");
  const what = spec.measure === "both" ? "Funds and contacts" : spec.measure === "contacts" ? "Contacts" : "Funds";
  const where = spec.filters.length ? `, only ${spec.filters.map((f) => `${DIMENSION_LABEL[f.dimension]}: ${f.values.join(", ")}`).join("; ")}` : "";
  return `${what} by ${by}${where}`;
}
