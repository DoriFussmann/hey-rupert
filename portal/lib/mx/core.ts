// The new matching engine, steps 4 to 8 (Build Brief, section 4). Pure module:
// every input is passed in (rounds, funds, the client's profile, and the
// checks that need the taxonomy as functions), so the same inputs always give
// the same list. The server layer (lib/mx/server.ts) loads the inputs from the
// Funds Database and the live profile, and saves the result in mx_*.
//
// Words: "tier" = a comparable's tier (1 direct … 4 up/downstream) only.
// "wave" = the list's Wave 1 / 2 / 3 (shares of the ranked list; stated
// specialists and carried-over funds close Wave 3) and Wave 4 (the other
// profile matches, always last), not outreach's first/second contact.

import {
  SCORING,
  adjust,
  combineWays,
  coinvestorScore,
  fundEvidence,
  fundLeads,
  isSpecialist,
  mandateScore,
  profileScore,
  shownScore,
  siblingScore,
  verticalFit,
  waveOf,
  type EvidenceRound,
  type RoundPart,
  type ScoringConfig,
} from "./scoring.ts";
import { mandateMatch } from "../fdb/mandates.ts";

// ---------------------------------------------------------------------------
// Inputs

export type Tier = 1 | 2 | 3 | 4;

export type ClientProfile = {
  /** Taxonomy node id (the resolvers read it). */
  sector: string;
  /** Labels, as funds' sectors and verticals from deals are stored (vertical fit reads them). */
  sectorLabel?: string;
  vertical: string;
  /** Taxonomy node id (the resolvers read it). */
  stage: string;
  /** Its label, for stage closeness. */
  stageLabel?: string;
  /** Where the company sells now or plans to (step 1); the geography filter reads these. */
  markets: string[];
  financing: "equity" | "debt";
  /** GBP; null = no cheque-size filter. */
  roundSizeGbp: number | null;
  needsLead: boolean | null;
  /**
   * Mandate Match: the boxes confirmed at Step 1 (lib/fdb/mandates.ts).
   * Undefined = the run's profile predates the boxes (nothing is concluded from it).
   */
  mandates?: string[];
  /** The client is a startup (funds of funds are dropped). */
  startup: boolean;
};

export type Comparable = { companyId: string; name: string; tier: Tier; status: "active" | "acquired" | "shut_down" };

export type DealInvestor = { firmId: string | null; name: string; lead: boolean; boardSeat: boolean };
export type DealRound = { roundId: string; companyId: string; roundType: string | null; date: string | null; investors: DealInvestor[] };

/** A fund as the engine reads it (from fdb_firms_bulk). Lists are already split on "; ". */
export type Fund = {
  firmId: string;
  name: string;
  geography: string[];
  stages: string[];
  /** From deals first, else stated industry/vertical. Empty = unknown. */
  sectors: string[];
  verticals: string[];
  /**
   * The verticals the fund states itself, whether or not it has deals on record. `verticals` reads
   * deals first, so one recorded deal would otherwise hide what the fund says it invests in.
   */
  statedVerticals?: string[];
  financingType: "Equity" | "Debt" | "Equity & Debt" | null;
  investsInFunds: boolean;
  chequeMinGbp: number | null;
  chequeMaxGbp: number | null;
  leads: boolean;
  domain: string | null;
  siblings: { firmId: string; score: number }[];
  /** Usable contacts, partners first (from the database). */
  contacts: { id: string; name: string; title: string | null; email: string; partner: boolean; emailCheck: string | null }[];
  /** Mandate Match (lib/fdb/mandates.ts). Empty = unknown. */
  mandates?: string[];
  mandateStrength?: "Exclusive" | "Priority" | null;
  /** Sectors the fund limits its mandate to, in its own words. Empty = any industry. */
  mandateSectors?: string[];
  /** Marked inactive, or merged into another firm: never on a list, whatever way it was found. */
  inactive?: boolean;
};

export type Check = "pass" | "fail" | "unknown";

/**
 * The checks that need the taxonomy, passed in by the server: they wrap the
 * live engine's approved mappings (geography hierarchy, stage mappings with
 * Pre-Seed and Seed as one, sector groups).
 */
export type Resolvers = {
  /** Does the fund's geography cover this market? Blank fund geography counts as Global (CEO, 18 Dec 2026). */
  geographyCovers(fundGeography: string[], market: string): Check;
  stageIncludes(fundStages: string[], clientStage: string): Check;
  sectorIncludes(fundSectors: string[], clientSector: string): Check;
};

/** Why a fund is off this client's list before scoring (never removed from the database). */
export type Exclusions = {
  /** FirmIDs: the client's exclusions, existing investors, already pitched, earlier rejections, hidden for all clients. */
  firmIds: Map<string, string>;
  /** Email domains blocked after bounces (shared firm block). */
  blockedDomains: Set<string>;
};

// ---------------------------------------------------------------------------
// Step 4D: the filters

export type FilterResult = {
  passed: boolean;
  /** The first filter that failed. */
  failedBy: string | null;
  checks: Record<string, Check>;
  /** Filters whose value was unknown: kept, flagged, ×0.95 each. */
  unknown: string[];
};

const DEBT_ROUND = /\b(debt|loan|credit|venture debt|convertible debt)\b/i;

export function isDebtRound(roundType: string | null) {
  return DEBT_ROUND.test(roundType ?? "");
}

/**
 * The fund filters. With `dealProof` (the fund was found through a comparable's
 * round), sector always passes: the deal is the proof (CEO, 2026-12-20).
 * With `mandate` (the client meets the fund's mandate), the fund is taken as
 * industry-agnostic: sector passes unless the fund states a sector limit
 * (Mandate Sectors), which is then what is checked (CEO, 2026-12-22). Every
 * other filter applies as usual.
 *
 * A fund that states the client's vertical fits the sector, whatever its sector
 * list says (CEO, 2026-12-30): "Fintech" among its verticals is the fund saying
 * it invests there, though its sectors read Software and IT Services. Only what
 * the fund states itself counts (CEO, 2026-12-31): one deal on record in the
 * vertical let a restaurateur angel in as a Fintech fund.
 */
export function filterFund(fund: Fund, client: ClientProfile, r: Resolvers, options: { dealProof?: boolean; mandate?: boolean } = {}): FilterResult {
  const checks: Record<string, Check> = {};

  // Geography: covers at least one market. Blank fund geography = Global (passes).
  if (fund.geography.length === 0) checks.geography = "pass";
  else {
    const results = client.markets.map((m) => r.geographyCovers(fund.geography, m));
    checks.geography = results.includes("pass") ? "pass" : results.includes("unknown") ? "unknown" : "fail";
  }

  checks.stage = fund.stages.length === 0 ? "unknown" : r.stageIncludes(fund.stages, client.stage);
  if (options.dealProof) checks.sector = "pass";
  else if (options.mandate) checks.sector = (fund.mandateSectors ?? []).length === 0 ? "pass" : r.sectorIncludes(fund.mandateSectors ?? [], client.sector);
  else if (statesVertical(fund, client)) checks.sector = "pass";
  else checks.sector = fund.sectors.length === 0 ? "unknown" : r.sectorIncludes(fund.sectors, client.sector);

  // Financing: equity client drops Debt-only; debt client keeps Debt and Equity & Debt.
  if (!fund.financingType) checks.financing = "unknown";
  else if (client.financing === "equity") checks.financing = fund.financingType === "Debt" ? "fail" : "pass";
  else checks.financing = fund.financingType === "Equity" ? "fail" : "pass";

  // Funds of funds: dropped for a startup client (exceptions are applied by the server through `investsInFunds`).
  checks.fund_of_funds = client.startup && fund.investsInFunds ? "fail" : "pass";

  // Cheque size: only when both sides are known.
  if (client.roundSizeGbp === null || (fund.chequeMinGbp === null && fund.chequeMaxGbp === null)) checks.cheque = "pass";
  else {
    const min = fund.chequeMinGbp ?? 0;
    const max = fund.chequeMaxGbp ?? Infinity;
    // A fund fits when its cheque could be a part of the round: min ≤ round size.
    checks.cheque = min <= client.roundSizeGbp && max > 0 ? "pass" : "fail";
  }

  const order = ["geography", "stage", "sector", "financing", "fund_of_funds", "cheque"];
  const failedBy = order.find((k) => checks[k] === "fail") ?? null;
  // Fund of funds and cheque are never "unknown".
  const unknown = order.filter((k) => checks[k] === "unknown");
  return { passed: failedBy === null, failedBy, checks, unknown };
}

/** The verticals a fund is known for: those of its deals on record and those it states, each once. */
export function knownVerticals(fund: Pick<Fund, "verticals" | "statedVerticals">): string[] {
  const seen = new Map<string, string>();
  for (const v of [...fund.verticals, ...(fund.statedVerticals ?? [])]) {
    const key = v.trim().toLowerCase();
    if (key && !seen.has(key)) seen.set(key, v.trim());
  }
  return Array.from(seen.values());
}

/** The verticals the fund states itself. A fund built without them (tests, older callers) is read as stating what it has. */
export function statedVerticals(fund: Pick<Fund, "verticals" | "statedVerticals">): string[] {
  return fund.statedVerticals ?? fund.verticals;
}

/** Does the fund itself state the client's vertical? A deal on record in the vertical is not the fund saying so. */
export function statesVertical(fund: Pick<Fund, "verticals" | "statedVerticals">, client: Pick<ClientProfile, "vertical">): boolean {
  const wanted = (client.vertical ?? "").trim().toLowerCase();
  return wanted !== "" && statedVerticals(fund).some((v) => v.trim().toLowerCase() === wanted);
}

/**
 * Profile match (CEO, 2026-12-30): the fund's stated stage, sector and
 * geography all fit the client, and it fits the client's vertical or sector.
 * Positive evidence only: an unknown stage or sector, or a blank geography, is
 * not a match. Returns the way's score (higher when the vertical fits too, and
 * the fewer verticals the fund states; the usual adjustments, such as the lead
 * boost, still apply on top), whether it is a stated specialist, or null.
 */
export function profileMatch(fund: Fund, client: ClientProfile, r: Resolvers, c: ScoringConfig = SCORING): { score: number; fit: number; specialist: boolean } | null {
  if (fund.inactive || fund.geography.length === 0) return null;
  const filter = filterFund(fund, client, r);
  if (!filter.passed || filter.checks.stage !== "pass" || filter.checks.sector !== "pass" || filter.checks.geography !== "pass") return null;
  // A stated vertical counts as a fit here too, though the fund's deals on record are elsewhere.
  const statesIt = statesVertical(fund, client);
  const fit = statesIt ? c.verticalFit.vertical : verticalFit({ verticals: fund.verticals, sectors: fund.sectors }, { vertical: client.vertical, sector: client.sectorLabel ?? client.sector }, c);
  const verticalFits = fit >= c.verticalFit.vertical;
  // A specialist is a fund that says so itself: the vertical is among the few it states. One deal on
  // record in the vertical is a fit (when its sector passes), but thin data is not focus.
  const stated = statedVerticals(fund).length;
  return { score: profileScore(verticalFits, c, statesIt ? stated : knownVerticals(fund).length), fit, specialist: isSpecialist(statesIt, stated, c, client.vertical) };
}

export function excludedBy(fund: Fund, ex: Exclusions): string | null {
  const reason = ex.firmIds.get(fund.firmId);
  if (reason) return reason;
  if (fund.inactive) return "Inactive or merged fund";
  if (fund.domain && ex.blockedDomains.has(fund.domain.toLowerCase())) return "Email domain blocked after bounces";
  return null;
}

// ---------------------------------------------------------------------------
// The candidate list

export type FoundHow = "deal" | "sibling" | "coinvestor" | "client_named" | "mandate" | "legacy" | "profile";

/** Why a fund that would be on the list is off it: the client's live campaign has emailed it, or has it queued to send. */
export const ALREADY_EMAILED = "Already emailed in the current campaign";
/** The note on a fund carried over from the client's current plan. */
export const CARRIED_OVER = "On the current plan, not emailed yet";

export type Way = {
  how: FoundHow;
  score: number;
  /** Deal: the rounds; sibling / co-investor: the source fund. */
  rounds?: RoundPart[];
  sourceFirmId?: string;
  sourceName?: string;
  similarity?: number;
  sharedRounds?: number;
  fit?: number;
  /** Mandate: the fund's mandates the client meets, and how firm the mandate is. */
  mandates?: string[];
  strength?: "Exclusive" | "Priority" | null;
  /** Profile: a stated specialist (the client's vertical among the few it states): Wave 3, not Wave 4. */
  specialist?: boolean;
  /** Co-investor: the source fund's other rounds on record (many = each shared round says less). */
  sourceRounds?: number;
};

export type Conflict =
  | { kind: "removed"; role: "lead" | "board"; competitorId: string; competitor: string; roundId: string; roundType: string | null; date: string | null }
  | { kind: "follower"; competitors: string[] };

export type Candidate = {
  firmId: string;
  name: string;
  ways: Way[];
  filter: FilterResult | null;
  excludedBy: string | null;
  conflict: Conflict | null;
  broughtBack: boolean;
  removedByClient: boolean;
  clientNamed: boolean;
  /** The fund invests only in founders or businesses the client did not tick: kept, flagged for a look. */
  mandateMismatch: boolean;
  /** On the client's current (legacy) plan and not emailed yet: carried over, whether or not this engine found it too. */
  carried: boolean;
  /** Before adjustments: best way + 0.1 × the others. */
  base: number;
  score: number;
  adjustments: { lead: number; unknown: number; mandate?: number };
  reasons: string[];
  /** Shown to the client, 0–100. */
  shown: number;
  rank: number;
  wave: 1 | 2 | 3 | 4 | null;
  contact: Fund["contacts"][number] | null;
};

function candidate(firmId: string, name: string): Candidate {
  return {
    firmId,
    name,
    ways: [],
    filter: null,
    excludedBy: null,
    conflict: null,
    broughtBack: false,
    removedByClient: false,
    clientNamed: false,
    mandateMismatch: false,
    carried: false,
    base: 0,
    score: 0,
    adjustments: { lead: 1, unknown: 1 },
    reasons: [],
    shown: 0,
    rank: 0,
    wave: null,
    contact: null,
  };
}

// ---------------------------------------------------------------------------
// Step 4A–B: every investor in the step 3 rounds, with its evidence

export type MegaList = {
  /** firmId → its deal evidence. */
  evidence: Map<string, { value: number; parts: RoundPart[] }>;
  /** Investors without a FirmID: to be linked or added (step 4C), not scored yet. */
  nameOnly: { name: string; roundIds: string[] }[];
};

export function megaList(
  rounds: DealRound[],
  comparables: Comparable[],
  client: ClientProfile,
  asOf: string,
  c: ScoringConfig = SCORING,
): MegaList {
  const tierOf = new Map(comparables.map((x) => [x.companyId, x.tier]));
  const perFund = new Map<string, EvidenceRound[]>();
  const nameOnly = new Map<string, { name: string; roundIds: string[] }>();
  for (const round of rounds) {
    const tier = tierOf.get(round.companyId);
    if (!tier) continue;
    // Debt rounds count as evidence only for a debt client.
    if (isDebtRound(round.roundType) && client.financing !== "debt") continue;
    for (const inv of round.investors) {
      if (!inv.firmId) {
        const key = inv.name.trim().toLowerCase();
        const had = nameOnly.get(key) ?? { name: inv.name.trim(), roundIds: [] };
        had.roundIds.push(round.roundId);
        nameOnly.set(key, had);
        continue;
      }
      const list = perFund.get(inv.firmId) ?? [];
      list.push({ roundId: round.roundId, tier, date: round.date, roundType: round.roundType, led: inv.lead });
      perFund.set(inv.firmId, list);
    }
  }
  const evidence = new Map<string, { value: number; parts: RoundPart[] }>();
  perFund.forEach((list, firmId) => evidence.set(firmId, fundEvidence(list, { clientStage: client.stageLabel ?? client.stage, asOf }, c)));
  return { evidence, nameOnly: Array.from(nameOnly.values()) };
}

// ---------------------------------------------------------------------------
// Step 5: conflicts with direct (tier 1) competitors

/** A board seat known from outside the rounds (e.g. SEC Form D): a fund's partner on a direct competitor's board. */
export type KnownBoardSeat = { companyId: string; firmId: string; person: string; date: string | null; source: string };

export function conflictsOf(rounds: DealRound[], comparables: Comparable[], boards: KnownBoardSeat[] = []): Map<string, Conflict> {
  const direct = new Map(comparables.filter((x) => x.tier === 1).map((x) => [x.companyId, x]));
  const out = new Map<string, Conflict>();
  // Newest first, so a removal names the latest round.
  const sorted = [...rounds].sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
  for (const round of sorted) {
    const comp = direct.get(round.companyId);
    if (!comp) continue; // a blank status counts as active; any status still counts as a competitor
    for (const inv of round.investors) {
      if (!inv.firmId) continue;
      const had = out.get(inv.firmId);
      if (inv.lead || inv.boardSeat) {
        if (had?.kind === "removed") continue;
        out.set(inv.firmId, {
          kind: "removed",
          role: inv.boardSeat ? "board" : "lead",
          competitorId: comp.companyId,
          competitor: comp.name,
          roundId: round.roundId,
          roundType: round.roundType,
          date: round.date,
        });
      } else if (!had) {
        out.set(inv.firmId, { kind: "follower", competitors: [comp.name] });
      } else if (had.kind === "follower" && !had.competitors.includes(comp.name)) {
        had.competitors.push(comp.name);
      }
    }
  }
  // Board seats from filings: removed, whatever the rounds say.
  for (const b of boards) {
    const comp = direct.get(b.companyId);
    if (!comp || out.get(b.firmId)?.kind === "removed") continue;
    out.set(b.firmId, { kind: "removed", role: "board", competitorId: comp.companyId, competitor: comp.name, roundId: `board:${b.person}`, roundType: `board (${b.person})`, date: b.date });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Steps 4 to 7 together

export type BuildInput = {
  client: ClientProfile;
  comparables: Comparable[];
  /** Step 3 rounds (the comparables' deals). */
  rounds: DealRound[];
  /** Other rounds of the step 4–6 funds (for co-investors, step 7A). */
  coRounds: DealRound[];
  /** Every fund the build may meet: mega list, siblings, co-investors, client-named. */
  funds: Map<string, Fund>;
  /** FirmIDs of funds the client named (added last, step 7B). */
  clientNamed: string[];
  /**
   * Each source fund's lookalikes, computed live with no count limit (server).
   * Absent for a fund = its stored siblings. Either way only those at or above
   * `lookalikeCut` come in.
   */
  lookalikes?: Map<string, { firmId: string; score: number }[]>;
  /** The similarity at or above which a lookalike comes in (the build step's slider). Default: the config's. */
  lookalikeCut?: number;
  /** Funds pre-selected as fitting the client's profile on paper; tried as profile matches (Wave 4). */
  profileFunds?: string[];
  /**
   * Funds the client's live campaign has already emailed or queued. They stay
   * sources for lookalikes and co-investors (the evidence holds), but are kept
   * off the list: nobody is emailed twice as if new.
   */
  contacted?: Set<string>;
  /**
   * Funds on the client's current (legacy) plan that were not emailed yet, in
   * that plan's order. They are carried over: one this engine also found keeps
   * its own rank; one only the old plan had goes after Wave 3's ranked funds
   * and before the profile matches.
   */
  carried?: { firmId: string; rank: number }[];
  /** Board seats at direct competitors found outside the rounds (SEC Form D, Companies House). */
  boardSeats?: KnownBoardSeat[];
  /** The client's choices from the review screen. */
  broughtBack: Set<string>;
  removedByClient: Set<string>;
  exclusions: Exclusions;
  resolvers: Resolvers;
  asOf: string;
  config?: ScoringConfig;
};

export type BuildResult = {
  /** On the list, in order: client-named section first, then ranked. */
  list: Candidate[];
  /** Removed by step 5 (lead or board seat at a direct competitor), not brought back. */
  removedConflicts: Candidate[];
  /** Did not pass a filter or an exclusion (this client only). */
  filteredOut: Candidate[];
  /** Removed by the client on the review screen. */
  removedByClient: Candidate[];
  /** Would be on the list, but the live campaign has emailed or queued them already. */
  alreadyContacted: Candidate[];
  nameOnly: MegaList["nameOnly"];
  /** FirmIDs referenced but not in `funds` (the server must load or add them). */
  missingFunds: string[];
  counts: Record<string, number>;
};

const fmtDate = (d: string | null) => {
  if (!d) return "undated";
  const [y, m] = d.split("-");
  return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m) - 1] ?? ""} ${y}`.trim();
};

export function build(input: BuildInput): BuildResult {
  const c = input.config ?? SCORING;
  const { client, funds } = input;
  const missing = new Set<string>();
  const cands = new Map<string, Candidate>();
  const get = (firmId: string) => {
    let x = cands.get(firmId);
    if (!x) {
      const f = funds.get(firmId);
      if (!f) missing.add(firmId);
      x = candidate(firmId, f?.name ?? firmId);
      cands.set(firmId, x);
    }
    return x;
  };
  const roundById = new Map([...input.rounds, ...input.coRounds].map((r) => [r.roundId, r]));
  const companyName = new Map(input.comparables.map((x) => [x.companyId, x.name]));

  // Step 4: evidence from the comparables' deals.
  const mega = megaList(input.rounds, input.comparables, client, input.asOf, c);
  mega.evidence.forEach((ev, firmId) => {
    const x = get(firmId);
    x.ways.push({ how: "deal", score: ev.value, rounds: ev.parts });
    for (const p of ev.parts.slice(0, 3)) {
      const r = roundById.get(p.roundId);
      if (!r) continue;
      const led = r.investors.some((i) => i.firmId === firmId && i.lead);
      x.reasons.push(`${led ? "Led" : "In"} ${r.roundType ?? "a round"} of ${companyName.get(r.companyId) ?? r.companyId}, ${fmtDate(r.date)}`);
    }
    if (ev.parts.length > 3) x.reasons.push(`+${ev.parts.length - 3} more rounds of comparables`);
  });

  // Filters and exclusions for the step 4 funds.
  const check = (x: Candidate) => {
    const f = funds.get(x.firmId);
    if (!f) return;
    x.filter = filterFund(f, client, input.resolvers, { dealProof: x.ways.some((w) => w.how === "deal"), mandate: x.ways.some((w) => w.how === "mandate") });
    x.excludedBy = excludedBy(f, input.exclusions);
  };
  cands.forEach(check);
  const passes = (x: Candidate) => Boolean(x.filter?.passed) && !x.excludedBy;

  // Step 5: conflicts (direct competitors).
  const conflicts = conflictsOf(input.rounds, input.comparables, input.boardSeats ?? []);
  conflicts.forEach((conf, firmId) => {
    const x = cands.get(firmId);
    if (x) x.conflict = conf;
  });

  // The step 4 sources' scores (deal evidence), for siblings and co-investors.
  const dealScore = (x: Candidate) => x.ways.find((w) => w.how === "deal")?.score ?? 0;
  // Step 6: siblings (lookalikes) of every step 4 fund that passed the filters, including conflicted ones.
  const lookalikeCut = input.lookalikeCut ?? c.lookalikeCut ?? SCORING.lookalikeCut;
  const step4Sources = Array.from(cands.values()).filter(passes);
  const fitOf = (f: Fund | undefined) => (f ? verticalFit({ verticals: f.verticals, sectors: f.sectors }, { vertical: client.vertical, sector: client.sectorLabel ?? client.sector }, c) : c.verticalFit.unknown);
  for (const src of step4Sources) {
    const f = funds.get(src.firmId);
    if (!f) continue;
    const scored = (input.lookalikes?.get(src.firmId) ?? f.siblings)
      .filter((s) => s.firmId !== src.firmId && s.score >= lookalikeCut)
      .map((s) => {
        const fit = fitOf(funds.get(s.firmId));
        if (!funds.get(s.firmId)) missing.add(s.firmId);
        return { firmId: s.firmId, similarity: s.score, fit, score: siblingScore(s.score, dealScore(src), fit) };
      });
    // Every lookalike at or above the cut that passes the filters and exclusions: taken by score, never by count.
    const eligible = scored.filter((s) => {
      const sf = funds.get(s.firmId);
      return sf && filterFund(sf, client, input.resolvers).passed && !excludedBy(sf, input.exclusions);
    });
    for (const s of eligible) {
      const x = get(s.firmId);
      x.ways.push({ how: "sibling", score: s.score, sourceFirmId: src.firmId, sourceName: src.name, similarity: s.similarity, fit: s.fit });
    }
  }

  // Score so far, per fund (several ways: best + 0.1 × the rest), used as source scores for co-investors.
  const waysScore = (x: Candidate) => combineWays(x.ways.filter((w) => w.how !== "client_named").map((w) => w.score), c);

  // Step 7A: co-investors of step 4, 5 and 6 funds in their other deals.
  const comparableRounds = new Set(input.rounds.map((r) => r.roundId));
  const sources = Array.from(cands.values()).filter((x) => x.ways.length > 0 && (x.ways.some((w) => w.how === "sibling") || passes(x)));
  const sourceIds = new Set(sources.map((s) => s.firmId));
  const shared = new Map<string, Map<string, number>>(); // source → co-investor → shared rounds
  const otherRounds = new Map<string, number>(); // source → its other rounds on record
  const seenRounds = new Set<string>();
  for (const r of input.coRounds) {
    if (comparableRounds.has(r.roundId) || seenRounds.has(r.roundId)) continue;
    seenRounds.add(r.roundId);
    const ids = Array.from(new Set(r.investors.map((i) => i.firmId).filter((v): v is string => Boolean(v))));
    for (const s of ids) {
      if (!sourceIds.has(s)) continue;
      otherRounds.set(s, (otherRounds.get(s) ?? 0) + 1);
      for (const o of ids) {
        if (o === s) continue;
        const m = shared.get(s) ?? new Map<string, number>();
        m.set(o, (m.get(o) ?? 0) + 1);
        shared.set(s, m);
      }
    }
  }
  const coWays: { firmId: string; way: Way }[] = [];
  for (const src of sources) {
    const m = shared.get(src.firmId);
    if (!m) continue;
    const srcScore = waysScore(src);
    const scored = Array.from(m.entries()).map(([firmId, n]) => {
      const fit = fitOf(funds.get(firmId));
      if (!funds.get(firmId)) missing.add(firmId);
      return { firmId, sharedRounds: n, fit, score: coinvestorScore(n, srcScore, fit, c, otherRounds.get(src.firmId)) };
    });
    // Co-investors by strength (shared rounds), never by count.
    const minShared = c.coinvestorMinShared ?? SCORING.coinvestorMinShared;
    const eligible = scored.filter((s) => {
      const sf = funds.get(s.firmId);
      return s.sharedRounds >= minShared && sf && filterFund(sf, client, input.resolvers).passed && !excludedBy(sf, input.exclusions);
    });
    for (const s of eligible) {
      coWays.push({ firmId: s.firmId, way: { how: "coinvestor", score: s.score, sourceFirmId: src.firmId, sourceName: src.name, sharedRounds: s.sharedRounds, fit: s.fit, sourceRounds: otherRounds.get(src.firmId) } });
    }
  }
  for (const { firmId, way } of coWays) get(firmId).ways.push(way);

  // Step 7C: Mandate Match (CEO, 2026-12-22). A fund whose mandate the client
  // meets gets a way of its own, whatever its industry; it is not a source for
  // siblings or co-investors (its mandate says nothing about their sector).
  // A fund already on the list another way whose mandate is limited to sectors
  // the client is not in gains nothing from it and is judged on its other ways.
  const clientMandates = client.mandates ?? [];
  if (clientMandates.length) {
    Array.from(funds.values())
      .sort((a, b) => a.firmId.localeCompare(b.firmId))
      .forEach((f) => {
        const met = mandateMatch(f.mandates ?? [], clientMandates);
        if (!met.length) return;
        const limit = f.mandateSectors ?? [];
        const outside = limit.length > 0 && input.resolvers.sectorIncludes(limit, client.sector) === "fail";
        const had = cands.get(f.firmId);
        if (outside && had && had.ways.length > 0) return;
        const x = get(f.firmId);
        x.ways.push({ how: "mandate", score: mandateScore(f.mandateStrength ?? null, c), mandates: met, strength: f.mandateStrength ?? null });
        check(x);
      });
  }

  // Carried over from the client's current plan (CEO, 2026-12-30): added after the sibling and co-investor
  // steps, so a fund only the old plan had is not a source for them.
  const carriedRank = new Map((input.carried ?? []).map((k) => [k.firmId, k.rank]));
  carriedRank.forEach((_, firmId) => {
    if (!funds.get(firmId) || input.clientNamed.includes(firmId) || input.contacted?.has(firmId)) return;
    const x = get(firmId);
    x.carried = true;
    if (x.ways.length === 0) {
      x.ways.push({ how: "legacy", score: 0 });
      check(x);
    }
  });

  // Profile match (CEO, 2026-12-30): a fund with no link to a comparable whose
  // stated stage, sector and geography all fit the client. Positive evidence
  // only: an unknown stage or sector, or a blank geography, is not a match.
  // It is not a source for siblings or co-investors. A stated specialist (the
  // client's vertical among the few it states) is Wave 3, after the ranked
  // funds; every other profile match is Wave 4.
  for (const firmId of input.profileFunds ?? []) {
    const f = funds.get(firmId);
    // A fund found any other way, or named by the client, keeps that reason and its wave.
    if (!f || (cands.get(firmId)?.ways.length ?? 0) > 0 || input.clientNamed.includes(firmId)) continue;
    const match = profileMatch(f, client, input.resolvers, c);
    if (!match || excludedBy(f, input.exclusions)) continue;
    const x = get(firmId);
    x.ways.push({ how: "profile", score: match.score, fit: match.fit, specialist: match.specialist });
    check(x);
  }

  // Filters for funds first met as siblings or co-investors (they passed already; record the checks).
  cands.forEach((x) => {
    if (!x.filter) check(x);
  });

  // Reasons for siblings and co-investors; conflict marks on new candidates.
  cands.forEach((x) => {
    for (const w of x.ways) {
      if (w.how === "sibling") x.reasons.push(`Sibling of ${w.sourceName}`);
      if (w.how === "profile" && w.specialist) x.reasons.push(`Stated specialist: invests at ${client.stageLabel ?? client.stage} in ${client.vertical}`);
      else if (w.how === "profile")
        x.reasons.push(`Profile match: invests at ${client.stageLabel ?? client.stage} in ${(w.fit ?? 0) >= c.verticalFit.vertical ? (client.vertical ?? "the client's vertical") : (client.sectorLabel ?? client.sector)}`);
      if (w.how === "coinvestor") x.reasons.push(`Co-invested with ${w.sourceName} in ${w.sharedRounds} round${w.sharedRounds === 1 ? "" : "s"}`);
      if (w.how === "mandate") x.reasons.push(`Mandate Match: ${(w.mandates ?? []).join(", ")} (${w.strength === "Exclusive" ? "invests only in them" : "a priority"})`);
    }
    if (x.carried) x.reasons.push(CARRIED_OVER);
    const conf = conflicts.get(x.firmId);
    if (conf && !x.conflict) x.conflict = conf;
    if (x.conflict?.kind === "follower") x.reasons.push(`Follower of ${x.conflict.competitors.join(", ")}`);
  });

  // Score: ways combined, then adjustments (multiply, never remove).
  cands.forEach((x) => {
    x.base = waysScore(x);
    const f = funds.get(x.firmId);
    const byMandate = x.ways.some((w) => w.how === "mandate");
    const mandateAlso = byMandate && x.ways.some((w) => w.how !== "mandate" && w.how !== "client_named");
    const adj = adjust(x.base, { clientNeedsLead: client.needsLead, fundLeads: f?.leads ?? false, unknownFilters: x.filter?.unknown.length ?? 0, mandateAlso }, c);
    x.score = adj.value;
    x.adjustments = { lead: adj.lead, unknown: adj.unknown, mandate: adj.mandate };
  });

  // A fund that invests only in founders or businesses the client did not tick
  // is kept and flagged for a look (never removed). Only when the run has the boxes.
  const flagMismatch = (x: Candidate) => {
    const f = funds.get(x.firmId);
    if (!client.mandates || !f || x.mandateMismatch || f.mandateStrength !== "Exclusive" || !(f.mandates ?? []).length) return;
    // Met, but limited to sectors the client is not in: not a mismatch of founders.
    if (x.ways.some((w) => w.how === "mandate") || mandateMatch(f.mandates ?? [], client.mandates).length) return;
    x.mandateMismatch = true;
    x.reasons.push(`Check: invests only in ${(f.mandates ?? []).join(", ")}`);
  };
  cands.forEach(flagMismatch);

  // Step 7B: funds the client named, added last; they don't change anyone else's score.
  const named = new Set(input.clientNamed);
  for (const firmId of input.clientNamed) {
    const x = get(firmId);
    x.clientNamed = true;
    if (!x.filter) check(x);
    const conf = conflicts.get(firmId);
    if (conf) x.conflict = conf;
    flagMismatch(x);
    x.reasons.unshift("Named by the client");
  }

  // Client choices.
  cands.forEach((x) => {
    x.broughtBack = input.broughtBack.has(x.firmId);
    x.removedByClient = input.removedByClient.has(x.firmId);
  });

  const list: Candidate[] = [];
  const removedConflicts: Candidate[] = [];
  const filteredOut: Candidate[] = [];
  const removedByClient: Candidate[] = [];
  const alreadyContacted: Candidate[] = [];
  // Only the old plan had it: legacy matching chose it, so this engine's stage and geography filters are not
  // applied a second time. Exclusions and conflicts with direct competitors are.
  const legacyOnly = (x: Candidate) => x.ways.length > 0 && x.ways.every((w) => w.how === "legacy");
  const emailed = (x: Candidate) => {
    if (!input.contacted?.has(x.firmId)) return false;
    x.excludedBy = ALREADY_EMAILED;
    alreadyContacted.push(x);
    return true;
  };
  cands.forEach((x) => {
    if (x.removedByClient) return removedByClient.push(x);
    // Funds the client named stay on the list (marked), whatever the filters say; exclusions still apply.
    if (x.clientNamed) return x.excludedBy ? filteredOut.push(x) : emailed(x) || list.push(x);
    if (legacyOnly(x) ? Boolean(x.excludedBy) : !passes(x)) return filteredOut.push(x);
    if (emailed(x)) return;
    if (x.conflict?.kind === "removed" && !x.broughtBack) return removedConflicts.push(x);
    list.push(x);
  });

  const byScore = (a: Candidate, b: Candidate) => b.score - a.score || a.firmId.localeCompare(b.firmId);
  const namedSection = list.filter((x) => named.has(x.firmId)).sort(byScore);
  // Profile matches (no other way onto the list): stated specialists follow the ranked funds as Wave 3;
  // the rest always come after everything else, as Wave 4.
  const profileOnly = (x: Candidate) => x.ways.length > 0 && x.ways.every((w) => w.how === "profile");
  const specialistOnly = (x: Candidate) => profileOnly(x) && x.ways.some((w) => w.specialist);
  const ranked = list.filter((x) => !named.has(x.firmId) && !profileOnly(x) && !legacyOnly(x)).sort(byScore);
  // Carried over and found no other way: after Wave 3's ranked funds, in the old plan's order.
  const carriedTail = list.filter((x) => !named.has(x.firmId) && legacyOnly(x)).sort((a, b) => (carriedRank.get(a.firmId) ?? 0) - (carriedRank.get(b.firmId) ?? 0) || a.firmId.localeCompare(b.firmId));
  const specialists = list.filter((x) => !named.has(x.firmId) && specialistOnly(x)).sort(byScore);
  const tail = list.filter((x) => !named.has(x.firmId) && profileOnly(x) && !specialistOnly(x)).sort(byScore);
  // Scaled to the run's top fund, the client-named section included, so no score passes 100.
  const top = [...namedSection, ...ranked, ...specialists, ...tail].reduce((max, x) => Math.max(max, x.score), 0);
  namedSection.forEach((x, i) => {
    x.rank = i + 1;
    x.wave = 1;
    x.shown = shownScore(x.score, top);
  });
  ranked.forEach((x, i) => {
    x.rank = namedSection.length + i + 1;
    x.wave = waveOf(i, ranked.length, c);
    x.shown = shownScore(x.score, top);
  });
  specialists.forEach((x, i) => {
    x.rank = namedSection.length + ranked.length + i + 1;
    x.wave = 3;
    x.shown = shownScore(x.score, top);
  });
  carriedTail.forEach((x, i) => {
    x.rank = namedSection.length + ranked.length + specialists.length + i + 1;
    x.wave = 3;
    x.shown = 0;
  });
  tail.forEach((x, i) => {
    x.rank = namedSection.length + ranked.length + specialists.length + carriedTail.length + i + 1;
    x.wave = 4;
    x.shown = shownScore(x.score, top);
  });
  [...removedConflicts, ...filteredOut, ...removedByClient, ...alreadyContacted].forEach((x) => (x.shown = shownScore(x.score, top)));
  // How each fund on the list got there, one way per fund (the strongest kind of evidence it has).
  const mainWay = (x: Candidate): FoundHow => (["deal", "sibling", "coinvestor", "mandate", "legacy", "profile"] as FoundHow[]).find((how) => x.ways.some((w) => w.how === how)) ?? "client_named";
  const onList = [...namedSection, ...ranked, ...specialists, ...carriedTail, ...tail];
  const via = (how: FoundHow) => onList.filter((x) => mainWay(x) === how).length;
  for (const x of removedConflicts) {
    const conf = x.conflict as Extract<Conflict, { kind: "removed" }>;
    x.reasons.unshift(
      conf.roundId.startsWith("board:")
        ? `Board seat at ${conf.competitor} (${conf.roundId.slice(6)}), filing of ${fmtDate(conf.date)}`
        : `${conf.role === "board" ? "Board seat at" : "Led"} ${conf.roundType ?? "a round"} of ${conf.competitor}, ${fmtDate(conf.date)}`,
    );
  }

  return {
    list: onList,
    removedConflicts: removedConflicts.sort(byScore),
    filteredOut: filteredOut.sort(byScore),
    removedByClient: removedByClient.sort(byScore),
    alreadyContacted: alreadyContacted.sort(byScore),
    nameOnly: mega.nameOnly,
    missingFunds: Array.from(missing).sort(),
    counts: {
      megaList: mega.evidence.size,
      nameOnly: mega.nameOnly.length,
      onList: onList.length,
      viaLegacy: via("legacy"),
      carried: onList.filter((x) => x.carried).length,
      alreadyContacted: alreadyContacted.length,
      viaDeal: via("deal"),
      viaLookalike: via("sibling"),
      viaCoinvestor: via("coinvestor"),
      viaMandate: via("mandate"),
      viaProfile: via("profile"),
      specialists: specialists.length,
      viaNamedOnly: via("client_named"),
      clientNamed: namedSection.length,
      mandate: [...namedSection, ...ranked].filter((x) => x.ways.some((w) => w.how === "mandate")).length,
      mandateOnly: [...namedSection, ...ranked].filter((x) => x.ways.length > 0 && x.ways.every((w) => w.how === "mandate")).length,
      removedConflicts: removedConflicts.length,
      filteredOut: filteredOut.length,
      removedByClient: removedByClient.length,
      wave1: ranked.filter((x) => x.wave === 1).length + namedSection.length,
      wave2: ranked.filter((x) => x.wave === 2).length,
      wave3: ranked.filter((x) => x.wave === 3).length + specialists.length + carriedTail.length,
      wave4: tail.length,
    },
  };
}

// ---------------------------------------------------------------------------
// Step 8: one contact per fund

/** Email check values that rule a contact out. */
const BAD_EMAIL = /^(bad|invalid|bounced|left|not.?found)/i;

export function chooseContact(fund: Fund | undefined): Fund["contacts"][number] | null {
  if (!fund) return null;
  const usable = fund.contacts.filter((x) => x.email && !BAD_EMAIL.test(x.emailCheck ?? ""));
  // The database gives partners first; keep its order.
  return usable[0] ?? null;
}

export function assignContacts(list: Candidate[], funds: Map<string, Fund>) {
  for (const x of list) x.contact = chooseContact(funds.get(x.firmId));
  return { noContact: list.filter((x) => !x.contact).map((x) => x.firmId) };
}

export { fundLeads };
