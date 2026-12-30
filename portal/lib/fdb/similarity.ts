// Firm Similarity (lookalike firms), Guide 5.6 and process doc Part B:
// score = 0.5 × thematic + 0.3 × network + 0.2 × profile, top 20 per firm,
// score above 0.2, directional. Pure.
//
// Profile is the same as v13's: cosine of the firm's Stage values, Region and
// Type of Firm as a set (it reproduces every v13 Profile value).
// Thematic: TF-IDF cosine over self-declared Industry and Vertical (as tags)
// and the words of Fund Description, Portfolio Sectors and the names of the
// firm's portfolio companies.
// Network: cosine over the companies the two firms backed, each company
// weighted 1 / ln(1 + number of firms in it), so a company everyone is in
// counts little.
// v12/v13's own Thematic and Network values came from a script that is not
// kept; these two come close but are not identical, so rows written by this
// code carry Source "computed".

export type SimFirm = {
  id: string;
  name: string;
  stage: string | null;
  region: string | null;
  type: string | null;
  industry: string | null;
  vertical: string | null;
  description: string | null;
  portfolioSectors: string | null;
  /** False for a firm merged away: it is neither scored nor listed. */
  active: boolean;
};
export type SimInvestment = { firmId: string; companyId: string; companyName: string };
export type SimRow = {
  firm_id_a: string;
  firm_a: string;
  firm_id_b: string;
  firm_b: string;
  score: string;
  thematic: string;
  network: string;
  profile: string;
  computed_on: string;
};

export const TOP = 20;
export const MIN_SCORE = 0.2;
export const WEIGHTS = { thematic: 0.5, network: 0.3, profile: 0.2 } as const;

const STOP = new Set(
  "and the for with from that this are our its into their they them have has was were will can all any not but more most also over under within across including such which who what when where how about only other into fund funds firm firms invest invests investing investment investments investor investors company companies capital ventures venture partners management".split(
    " ",
  ),
);

function list(value: string | null): string[] {
  return (value ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);
}

function words(text: string): string[] {
  return (text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").match(/[a-z0-9]{2,}/g) ?? []).filter((word) => !STOP.has(word) && !/^\d+$/.test(word));
}

type Sparse = { keys: Int32Array; values: Float64Array };

function normalize(map: Map<number, number>): Sparse {
  const keys = Int32Array.from(Array.from(map.keys()).sort((a, b) => a - b));
  const values = new Float64Array(keys.length);
  let norm = 0;
  keys.forEach((key, index) => {
    values[index] = map.get(key)!;
    norm += values[index] * values[index];
  });
  norm = Math.sqrt(norm);
  if (norm > 0) for (let index = 0; index < values.length; index += 1) values[index] /= norm;
  return { keys, values };
}

export type SimModel = {
  firms: SimFirm[];
  index: Map<string, number>;
  thematic: Sparse[];
  network: Sparse[];
  profile: Set<string>[];
  /** term → [firm, weight] postings, for fast dot products. */
  thematicPostings: Map<number, [number, number][]>;
  networkPostings: Map<number, [number, number][]>;
};

export function buildModel(firms: SimFirm[], investments: SimInvestment[]): SimModel {
  const index = new Map(firms.map((firm, position) => [firm.id, position]));
  const portfolio = new Map<string, { companies: Set<string>; names: string[] }>();
  for (const investment of investments) {
    const entry = portfolio.get(investment.firmId) ?? { companies: new Set(), names: [] };
    if (!entry.companies.has(investment.companyId)) entry.names.push(investment.companyName);
    entry.companies.add(investment.companyId);
    portfolio.set(investment.firmId, entry);
  }

  // Thematic: TF-IDF.
  const termIds = new Map<string, number>();
  const docs: Map<number, number>[] = firms.map((firm) => {
    const counts = new Map<number, number>();
    const add = (term: string) => {
      let id = termIds.get(term);
      if (id === undefined) {
        id = termIds.size;
        termIds.set(term, id);
      }
      counts.set(id, (counts.get(id) ?? 0) + 1);
    };
    for (const tag of [...list(firm.industry), ...list(firm.vertical)]) add(`tag:${tag.toLowerCase()}`);
    const text = [firm.description ?? "", (firm.portfolioSectors ?? "").replace(/\(\d+\)/g, " "), ...(portfolio.get(firm.id)?.names ?? [])].join(" ");
    for (const word of words(text)) add(word);
    return counts;
  });
  const df = new Map<number, number>();
  for (const doc of docs) for (const term of Array.from(doc.keys())) df.set(term, (df.get(term) ?? 0) + 1);
  const n = firms.length;
  const thematic = docs.map((doc) => {
    const weighted = new Map<number, number>();
    for (const [term, count] of Array.from(doc)) weighted.set(term, (1 + Math.log(count)) * (Math.log((1 + n) / (1 + df.get(term)!)) + 1));
    return normalize(weighted);
  });

  // Network: companies, weighted down by how many firms are in them.
  const companyIds = new Map<string, number>();
  const companyFirms = new Map<number, number>();
  const firmCompanies: number[][] = firms.map((firm) => {
    const ids: number[] = [];
    for (const company of Array.from(portfolio.get(firm.id)?.companies ?? [])) {
      let id = companyIds.get(company);
      if (id === undefined) {
        id = companyIds.size;
        companyIds.set(company, id);
      }
      ids.push(id);
      companyFirms.set(id, (companyFirms.get(id) ?? 0) + 1);
    }
    return ids;
  });
  const network = firmCompanies.map((ids) => normalize(new Map(ids.map((id) => [id, 1 / Math.log(1 + companyFirms.get(id)!)]))));

  const profile = firms.map((firm) => {
    const set = new Set<string>();
    for (const stage of list(firm.stage)) set.add(`stage:${stage}`);
    if (firm.region) set.add(`region:${firm.region}`);
    if (firm.type) set.add(`type:${firm.type}`);
    return set;
  });

  const postings = (vectors: Sparse[]) => {
    const map = new Map<number, [number, number][]>();
    vectors.forEach((vector, firm) => {
      if (!firms[firm].active) return;
      vector.keys.forEach((key, position) => {
        const entry = map.get(key) ?? [];
        entry.push([firm, vector.values[position]]);
        map.set(key, entry);
      });
    });
    return map;
  };
  return { firms, index, thematic, network, profile, thematicPostings: postings(thematic), networkPostings: postings(network) };
}

function dots(vector: Sparse, postings: Map<number, [number, number][]>, size: number): Float64Array {
  const out = new Float64Array(size);
  vector.keys.forEach((key, position) => {
    const weight = vector.values[position];
    for (const [firm, other] of postings.get(key) ?? []) out[firm] += weight * other;
  });
  return out;
}

function cosineSets(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  a.forEach((item) => {
    if (b.has(item)) shared += 1;
  });
  return shared / Math.sqrt(a.size * b.size);
}

/** v13's number format: up to 3 decimals, no trailing zeros ("0.894", "1", "0"). */
export function fmt(value: number): string {
  return String(Number(Math.min(1, Math.max(0, value)).toFixed(3)));
}

type Scored = { b: number; score: number; t: number; nw: number; p: number };

/** Every active firm's score against `a`, above `floor` (exclusive), strongest first. No count limit. */
function scoresOf(model: SimModel, a: number, floor: number): Scored[] {
  const size = model.firms.length;
  const thematic = dots(model.thematic[a], model.thematicPostings, size);
  const network = dots(model.network[a], model.networkPostings, size);
  const scored: Scored[] = [];
  for (let b = 0; b < size; b += 1) {
    if (b === a || !model.firms[b].active) continue;
    const p = cosineSets(model.profile[a], model.profile[b]);
    const t = thematic[b];
    const nw = network[b];
    const score = WEIGHTS.thematic * t + WEIGHTS.network * nw + WEIGHTS.profile * p;
    if (score > floor) scored.push({ b, score, t, nw, p });
  }
  scored.sort((x, y) => y.score - x.score || model.firms[x.b].name.localeCompare(model.firms[y.b].name));
  return scored;
}

/** The firm's top lookalikes (at most TOP, score above MIN_SCORE): what the Firm Similarity tab stores. */
export function lookalikesOf(model: SimModel, firmId: string, computedOn: string): SimRow[] {
  const a = model.index.get(firmId);
  if (a === undefined || !model.firms[a].active) return [];
  const firm = model.firms[a];
  return scoresOf(model, a, MIN_SCORE)
    .slice(0, TOP)
    .map((entry) => ({
      firm_id_a: firm.id,
      firm_a: firm.name,
      firm_id_b: model.firms[entry.b].id,
      firm_b: model.firms[entry.b].name,
      score: fmt(entry.score),
      thematic: fmt(entry.t),
      network: fmt(entry.nw),
      profile: fmt(entry.p),
      computed_on: computedOn,
    }));
}

/**
 * Every lookalike of the firm at or above `minScore`, with no count limit
 * (the matching engine, CEO 2026-12-30: a count cap cuts busy verticals short).
 * Scores are rounded as the tab stores them, so a cut at 0.5 means the same
 * here and there.
 */
export function lookalikesAbove(model: SimModel, firmId: string, minScore: number): { firmId: string; score: number }[] {
  const a = model.index.get(firmId);
  if (a === undefined || !model.firms[a].active) return [];
  return scoresOf(model, a, Math.max(0, minScore - 0.001))
    .map((entry) => ({ firmId: model.firms[entry.b].id, score: Number(fmt(entry.score)) }))
    .filter((entry) => entry.score >= minScore);
}
