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
// single-fund row is ever produced, and no number shown, alone or subtracted
// from another shown number, is a count of 1 to 4 funds (see runDataSpec):
// nothing in scope is left out, every row, column and cell holds 0 or at
// least MIN_FUNDS funds (small values and cells are folded into "Other"), and
// a table whose cells would still match a name in the database is refused.
//
// Region (documented mapping, see REGION_OF_COUNTRY): derived from the fund's
// HQ country, not the provider's Region column, because the provider's
// "North America" cannot separate the United States from Canada. United
// States (with Puerto Rico) and Canada are their own regions; every European
// country (UK, Switzerland, Norway and the South Caucasus included) is
// "Europe"; then Asia-Pacific (Australia and New Zealand included), Middle
// East and Africa (Israel and Iran included), and Latin America. Offshore
// domiciles (Bermuda, Cayman Islands, BVI, Bahamas, Jersey, Guernsey, Isle of
// Man) and unknown countries are "Not stated". When the HQ country is empty,
// the provider's Region is used only if it names exactly one region
// ("Europe", "Asia" ...; not "Europe & Middle East", "EMEA" or "North
// America"); otherwise the fund is "Not stated".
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
  /** Two-dimension tables: how many columns are values of their own (not "Other" or "Not stated"). */
  value_columns?: number;
  /** How to read the table: what was counted, multi-value counting, what "Other" holds. */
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

// ---------------------------------------------------------------------------
// Values per fund

const EUROPE = [
  "United Kingdom", "Ireland", "France", "Belgium", "Netherlands", "Luxembourg", "Germany", "Switzerland", "Austria", "Spain",
  "Portugal", "Italy", "Sweden", "Norway", "Denmark", "Finland", "Iceland", "Greece", "Cyprus", "Malta", "Monaco",
  "Liechtenstein", "Poland", "Czechia", "Slovakia", "Hungary", "Slovenia", "Croatia", "Romania", "Bulgaria",
  "Ukraine", "Russia", "Estonia", "Latvia", "Lithuania", "Serbia", "Belarus", "Moldova", "Bosnia and Herzegovina",
  "North Macedonia", "Albania", "Montenegro", "Kosovo", "Andorra", "San Marino", "Gibraltar", "Faroe Islands", "Vatican City",
  // The South Caucasus: Council of Europe members, and grouped with Eastern Europe in most venture data.
  "Georgia", "Armenia", "Azerbaijan",
];
const ASIA_PACIFIC = [
  "China", "India", "Singapore", "Japan", "Korea (South)", "Korea (North)", "Indonesia", "Hong Kong", "Macao", "Malaysia", "Vietnam",
  "Taiwan", "Thailand", "Philippines", "Pakistan", "Sri Lanka", "Myanmar", "Cambodia", "Laos", "Brunei", "Bangladesh", "Nepal",
  "Bhutan", "Maldives", "Afghanistan", "Mongolia", "Kazakhstan", "Uzbekistan", "Kyrgyzstan", "Tajikistan", "Turkmenistan",
  "Timor-Leste", "Australia", "New Zealand", "Papua New Guinea", "Fiji", "Samoa", "Tonga", "Vanuatu", "Solomon Islands",
];
const MIDDLE_EAST_AFRICA = [
  "Israel", "United Arab Emirates", "Saudi Arabia", "Turkey", "Qatar", "Bahrain", "Kuwait", "Oman", "Jordan", "Lebanon", "Iran",
  "Iraq", "Syria", "Yemen", "Palestine",
  "Egypt", "South Africa", "Kenya", "Nigeria", "Ethiopia", "Ghana", "Morocco", "Tunisia", "Algeria", "Libya", "Sudan", "Rwanda",
  "Uganda", "Tanzania", "Senegal", "Ivory Coast", "Cameroon", "Zambia", "Zimbabwe", "Botswana", "Namibia", "Mozambique", "Angola",
  "Democratic Republic of the Congo", "Republic of the Congo", "Madagascar", "Malawi", "Benin", "Togo", "Mali", "Burkina Faso",
  "Niger", "Somalia", "Seychelles", "Cape Verde", "Gabon", "Mauritius", "Sierra Leone", "Liberia", "Guinea", "Eswatini", "Lesotho",
];
const LATIN_AMERICA = [
  "Brazil", "Mexico", "Colombia", "Chile", "Argentina", "Peru", "Uruguay", "Ecuador", "Costa Rica", "Panama", "Guatemala",
  "Honduras", "El Salvador", "Nicaragua", "Belize", "Dominican Republic", "Cuba", "Haiti", "Jamaica", "Trinidad and Tobago",
  "Barbados", "Venezuela", "Bolivia", "Paraguay", "Guyana", "Suriname",
];
/**
 * Offshore domiciles: a fund registered there says nothing about where it
 * works, so these are "Not stated" for region (they stay as countries).
 */
export const OFFSHORE = ["Bermuda", "Cayman Islands", "British Virgin Islands", "Bahamas", "Jersey", "Guernsey", "Isle of Man"];

export const REGIONS = ["United States", "Canada", "Europe", "Asia-Pacific", "Middle East and Africa", "Latin America"] as const;

/** HQ country → region. The documented mapping for US vs Europe comparisons. */
export const REGION_OF_COUNTRY: ReadonlyMap<string, string> = new Map<string, string>([
  ["United States", "United States"],
  // A US territory: its funds are US funds.
  ["Puerto Rico", "United States"],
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
  ["u.s", "United States"],
  ["u.s.", "United States"],
  ["u.s.a", "United States"],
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
  ["united kingdom of great britain and northern ireland", "United Kingdom"],
  ["republic of ireland", "Ireland"],
  ["south korea", "Korea (South)"],
  ["korea, south", "Korea (South)"],
  ["korea, republic of", "Korea (South)"],
  ["republic of korea", "Korea (South)"],
  ["korea", "Korea (South)"],
  ["north korea", "Korea (North)"],
  ["viet nam", "Vietnam"],
  ["czech republic", "Czechia"],
  ["russian federation", "Russia"],
  ["iran, islamic republic of", "Iran"],
  ["syrian arab republic", "Syria"],
  ["lao people's democratic republic", "Laos"],
  ["brunei darussalam", "Brunei"],
  ["taiwan, province of china", "Taiwan"],
  ["hong kong sar", "Hong Kong"],
  ["macau", "Macao"],
  ["côte d'ivoire", "Ivory Coast"],
  ["cote d'ivoire", "Ivory Coast"],
  ["cabo verde", "Cape Verde"],
  ["swaziland", "Eswatini"],
  ["moldova, republic of", "Moldova"],
  ["palestine, state of", "Palestine"],
  ["tanzania, united republic of", "Tanzania"],
  ["bolivia, plurinational state of", "Bolivia"],
  ["venezuela, bolivarian republic of", "Venezuela"],
  ["macedonia", "North Macedonia"],
  ["holy see", "Vatican City"],
  ["virgin islands, british", "British Virgin Islands"],
  ["bvi", "British Virgin Islands"],
  ["uae", "United Arab Emirates"],
  ["the netherlands", "Netherlands"],
  ["holland", "Netherlands"],
  ["türkiye", "Turkey"],
  ["turkiye", "Turkey"],
]);

/** A value as it may be shown or sent: no control characters, single spaces, at most 80 characters. */
export function cleanValue(raw: unknown): string {
  return String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80)
    .trim();
}

export function normalizeCountry(raw: string): string {
  const clean = cleanValue(raw);
  if (!clean) return "";
  return COUNTRY_ALIAS.get(clean.toLowerCase()) ?? clean;
}

const PROVIDER_REGIONS: [RegExp, string][] = [
  [/europe/, "Europe"],
  [/asia|pacific|oceania|apac/, "Asia-Pacific"],
  [/latin|south america|central america|caribbean|latam/, "Latin America"],
  [/middle east|africa|mena|emea/, "Middle East and Africa"],
];

/** Region from the HQ country; the provider's Region only when the country says nothing and the Region names exactly one region. */
export function regionOf(country: string, providerRegion: string): string {
  const c = normalizeCountry(country);
  const mapped = c ? REGION_OF_COUNTRY.get(c) : undefined;
  if (mapped) return mapped;
  if (c) return NOT_STATED;
  const r = cleanValue(providerRegion).toLowerCase();
  if (!r) return NOT_STATED;
  if (/^(united states|usa|us|u\.s\.?)$/.test(r)) return "United States";
  if (r === "canada") return "Canada";
  // "Europe & Middle East" or "EMEA" names two regions; "North America" cannot tell the United States from Canada.
  const hits = new Set(PROVIDER_REGIONS.filter(([re]) => re.test(r)).map(([, region]) => region));
  if (/emea/.test(r)) hits.add("Europe");
  return hits.size === 1 ? Array.from(hits)[0] : NOT_STATED;
}

function decade(year: number | null): string {
  if (!year || !Number.isFinite(year)) return NOT_STATED;
  if (year < 1980) return "Before 1980";
  return `${Math.floor(year / 10) * 10}s`;
}

function list(values: string[] | undefined): string[] {
  const out = Array.from(new Set((values ?? []).map(cleanValue).filter(Boolean)));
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
    type: [cleanValue(firm.type) || NOT_STATED],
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

/** A count that may be published: none, or at least MIN_FUNDS funds. */
const safe = (n: number) => n === 0 || n >= MIN_FUNDS;

/**
 * The rows (or columns) for one dimension. `allowed`: a filter on the same
 * dimension limits them to its values. Kept: the top values held by at
 * least 5 funds ("Not stated" last); every other value is folded into
 * "Other". Nothing is ever left out: when "Other" would hold 1 to 4 funds,
 * the smallest kept value is folded into it too, until it holds none or at
 * least 5. Every fund in scope has at least one value here (a missing value
 * is "Not stated"; a filtered dimension only lets in funds with a filter
 * value), so every fund appears in at least one row.
 */
class Axis {
  kept: string[];
  folded: Set<string>;
  readonly funds: FundRow[];
  readonly dimension: Dimension;
  readonly allowed: string[] | null;
  constructor(funds: FundRow[], dimension: Dimension, allowed: string[] | null, top: number) {
    this.funds = funds;
    this.dimension = dimension;
    this.allowed = allowed;
    const counts = valueCounts(funds, dimension).filter((c) => !allowed || allowed.includes(c.value));
    const real = counts.filter((c) => c.value !== NOT_STATED && c.funds >= MIN_FUNDS).slice(0, top).map((c) => c.value);
    const notStated = counts.some((c) => c.value === NOT_STATED && c.funds >= MIN_FUNDS);
    this.kept = notStated ? [...real, NOT_STATED] : real;
    this.folded = new Set(counts.map((c) => c.value).filter((v) => !this.kept.includes(v)));
    this.settleOther();
  }
  values(fund: FundRow): string[] {
    const all = fund.values[this.dimension];
    return this.allowed ? all.filter((v) => this.allowed!.includes(v)) : all;
  }
  /** Whether a fund belongs under a label. */
  has(fund: FundRow, label: string): boolean {
    const values = this.values(fund);
    return label === OTHER ? values.some((v) => this.folded.has(v)) : values.includes(label);
  }
  otherFunds(): FundRow[] {
    return this.funds.filter((f) => this.values(f).some((v) => this.folded.has(v)));
  }
  labels(): string[] {
    return this.otherFunds().length > 0 ? [...this.kept, OTHER] : [...this.kept];
  }
  count(label: string): number {
    return this.funds.filter((f) => this.has(f, label)).length;
  }
  fold(label: string) {
    this.kept = this.kept.filter((v) => v !== label);
    this.folded.add(label);
  }
  foldSmallest() {
    const smallest = [...this.kept].sort((a, b) => this.count(a) - this.count(b))[0];
    if (smallest !== undefined) this.fold(smallest);
  }
  /** Folds kept values into "Other" until it holds none or at least 5 funds. */
  settleOther() {
    while (this.kept.length > 0 && !safe(this.otherFunds().length)) this.foldSmallest();
  }
  valueLabels(): number {
    return this.kept.filter((v) => v !== NOT_STATED).length;
  }
}

/**
 * For a dimension with several values per fund and exactly two labels, the
 * funds under both: the two counts minus the total would show this number,
 * so it must be none or at least 5.
 */
function overlapSafe(axis: Axis, slice: FundRow[]): boolean {
  if (!MULTI_VALUE.has(axis.dimension)) return true;
  const labels = axis.labels();
  if (labels.length !== 2) return true;
  return safe(slice.filter((f) => axis.has(f, labels[0]) && axis.has(f, labels[1])).length);
}

/**
 * The table for one spec. Aggregate only, and no published number, alone or
 * subtracted from another number in this table or in the one-dimension
 * table of either field under the same filters, is a count of 1 to 4 funds:
 * - every fund in scope appears in the table (nothing is left out), so the
 *   totals are the totals of what is shown;
 * - every row and column holds 0 or at least 5 funds ("Other" included);
 * - in a two-dimension table a cell of 1 to 4 funds is not hidden but folded
 *   away: its column goes into "Other" (or, for the "Other" column, its row),
 *   until every cell is 0 or at least 5. No hidden cell is left to recover;
 * - where a field with several values per fund has exactly two labels, the
 *   funds under both must be 0 or at least 5, or the table is refused.
 * Returns null when the table is refused: by the overlap rule, or because a
 * cell would equal a fund's or person's name, website or email.
 */
export function runDataSpec(db: FundDb, spec: DataSpec, asOf = asOfLabel(null)): DataResult | null {
  const { funds: all, names } = prepare(db);
  const funds = all.filter((f) => passes(f, spec.filters));
  const allowedFor = (d: Dimension) => spec.filters.find((f) => f.dimension === d)?.values ?? null;
  const notes: string[] = [];
  const [d1, d2] = spec.group_by;
  const rowsAxis = new Axis(funds, d1, allowedFor(d1), spec.top);
  const colsAxis = d2 ? new Axis(funds, d2, allowedFor(d2), Math.min(spec.top, MAX_COLUMNS)) : null;

  if (colsAxis) {
    // Fold away every cell of 1 to 4 funds. Each pass folds one label, so this ends; with every
    // column folded, the one "Other" column is each row's own count, which is 0 or at least 5.
    for (let pass = 0; pass < 500; pass += 1) {
      let small: [string, string] | null = null;
      for (const r of rowsAxis.labels()) {
        const inRow = funds.filter((f) => rowsAxis.has(f, r));
        const c = colsAxis.labels().find((label) => !safe(inRow.filter((f) => colsAxis.has(f, label)).length));
        if (c !== undefined) {
          small = [r, c];
          break;
        }
      }
      if (!small) break;
      // Fold the label that loses least: the smaller of the cell's row and column. Where one of them
      // is "Other", the choice is the other one or the smallest kept label on the "Other" side.
      const [r, c] = small;
      const smallestKept = (axis: Axis) => [...axis.kept].sort((a, b) => axis.count(a) - axis.count(b))[0];
      const rowPick = r !== OTHER ? r : smallestKept(rowsAxis);
      const colPick = c !== OTHER ? c : smallestKept(colsAxis);
      if (rowPick === undefined && colPick === undefined) break;
      if (colPick === undefined || (rowPick !== undefined && rowsAxis.count(rowPick) <= colsAxis.count(colPick))) rowsAxis.fold(rowPick!);
      else colsAxis.fold(colPick);
      rowsAxis.settleOther();
      colsAxis.settleOther();
    }
  }

  // The safety net: every row, column and cell holds 0 or at least 5 funds, or nothing is published.
  for (const r of rowsAxis.labels()) {
    const inRow = funds.filter((f) => rowsAxis.has(f, r));
    if (!safe(inRow.length)) return null;
    if (colsAxis && colsAxis.labels().some((c) => !safe(inRow.filter((f) => colsAxis.has(f, c)).length))) return null;
  }
  if (colsAxis && colsAxis.labels().some((c) => !safe(colsAxis.count(c)))) return null;

  // The overlap rule, for the whole scope and for each row and column.
  if (!overlapSafe(rowsAxis, funds)) return null;
  if (colsAxis) {
    if (!overlapSafe(colsAxis, funds)) return null;
    for (const r of rowsAxis.labels()) if (!overlapSafe(colsAxis, funds.filter((f) => rowsAxis.has(f, r)))) return null;
    for (const c of colsAxis.labels()) if (!overlapSafe(rowsAxis, funds.filter((f) => colsAxis.has(f, c)))) return null;
  }

  const multi = spec.group_by.filter((d) => MULTI_VALUE.has(d));
  if (multi.length > 0) {
    notes.push(`A fund can have several ${multi.map((d) => DIMENSION_LABEL[d].toLowerCase()).join(" and ")} values, so it is counted once under each; the rows add up to more than the total.`);
  }
  const rowLabels = rowsAxis.labels();
  if (rowLabels.includes(OTHER)) notes.push(`"${OTHER}" is every ${DIMENSION_LABEL[d1].toLowerCase()} value not shown as its own row, each fund counted once.`);

  const columns: string[] = [DIMENSION_LABEL[d1]];
  const rows: (string | number)[][] = [];
  const rowSets = rowLabels.map((label) => ({ label, funds: funds.filter((f) => rowsAxis.has(f, label)) }));

  if (!colsAxis) {
    if (spec.measure !== "contacts") columns.push("Funds");
    if (spec.measure !== "funds") columns.push("Contacts");
    for (const r of rowSets) {
      const row: (string | number)[] = [r.label];
      if (spec.measure !== "contacts") row.push(r.funds.length);
      if (spec.measure !== "funds") row.push(sumContacts(r.funds));
      rows.push(row);
    }
  } else {
    const colLabels = colsAxis.labels();
    const unit = spec.measure === "contacts" ? "contacts" : "funds";
    columns.push(...colLabels, spec.measure === "contacts" ? "All Contacts" : "All Funds");
    if (spec.measure === "both") columns.push("Contacts");
    for (const r of rowSets) {
      const row: (string | number)[] = [r.label];
      for (const c of colLabels) {
        const cell = r.funds.filter((f) => colsAxis.has(f, c));
        row.push(unit === "contacts" ? sumContacts(cell) : cell.length);
      }
      row.push(spec.measure === "contacts" ? sumContacts(r.funds) : r.funds.length);
      if (spec.measure === "both") row.push(sumContacts(r.funds));
      rows.push(row);
    }
    notes.push(`Cells are ${unit} counted by ${DIMENSION_LABEL[d1].toLowerCase()} (rows) and ${DIMENSION_LABEL[d2!].toLowerCase()} (columns).`);
    if (colLabels.includes(OTHER)) notes.push(`The "${OTHER}" column is every ${DIMENSION_LABEL[d2!].toLowerCase()} value not shown as its own column.`);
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
    ...(colsAxis ? { value_columns: colsAxis.valueLabels() } : {}),
    ...(notes.length ? { note: notes.join(" ") } : {}),
  };
}

/** Value rows, not counting "Other" and "Not stated". */
export function valueRowCount(result: DataResult): number {
  return result.rows.filter((r) => r[0] !== OTHER && r[0] !== NOT_STATED).length;
}

/** Too thin to publish: fewer than 2 value rows (or, in a two-dimension table, value columns), or fewer than 30 funds in all. */
export function isThin(result: DataResult): boolean {
  return valueRowCount(result) < THIN_ROWS || result.total_funds < THIN_FUNDS || (result.value_columns !== undefined && result.value_columns < THIN_ROWS);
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
