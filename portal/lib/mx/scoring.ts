// The new matching engine's scoring (Build Brief, section 5). Pure module.
// Every number lives in SCORING so the backtest (Phase 5) can tune one value
// at a time; a run stores the config it used (mx_runs.config) and its
// CONFIG_VERSION. Change CONFIG_VERSION whenever a value changes.
//
// Rules fixed by the brief: weight only ranks, it never removes a fund; a
// fund's evidence is the sum over its distinct rounds; adjustments multiply.

export const CONFIG_VERSION = "mx-5";

export const SCORING = {
  /** Comparable tier → weight (1 direct, 2 adjacent, 3 analog, 4 up/downstream). */
  tierWeight: { 1: 1.0, 2: 0.8, 3: 0.6, 4: 0.4 } as Record<1 | 2 | 3 | 4, number>,
  /** Months since the round → recency. Bands are upper bounds, in months. */
  recency: { bands: [[12, 1.0], [24, 0.7], [36, 0.4]] as [number, number][], older: 0.2, undated: 0.4 },
  /** Stage distance between the round and the client → closeness. */
  stage: { near: 1.0, twoAway: 0.6, further: 0.3, unknown: 0.6 },
  lead: { led: 1.5, other: 1.0 },
  verticalFit: { vertical: 1.0, sectorOnly: 0.7, neither: 0.4, unknown: 0.7 },
  /** Co-investor strength: min(1, shared rounds ÷ this). */
  coinvestorShared: 3,
  /** Score of a fund found several ways: best + this × the sum of the others. */
  otherWays: 0.1,
  /** Client needs a lead and the fund leads. */
  leadBoost: 1.1,
  /** Per filter whose value was unknown (kept, flagged). */
  unknownPenalty: 0.95,
  /**
   * Lookalikes (siblings) are taken by score, never by count (CEO, 2026-12-30):
   * every lookalike of a source fund at or above this similarity comes in, so a
   * busy vertical brings many and a quiet one few. The build step's slider
   * overrides it per run.
   */
  lookalikeCut: 0.5,
  /** The slider's range, and the settings the build step sizes in advance. */
  lookalikeRange: { min: 0.3, max: 0.8, ladder: [0.8, 0.75, 0.7, 0.65, 0.6, 0.55, 0.5, 0.45, 0.4, 0.35, 0.3] },
  /** Co-investors: every fund that shared at least this many other rounds with a source fund (no count cap). */
  coinvestorMinShared: 2,
  /**
   * A source fund with more other rounds on record than this is in so many deals that sharing a few
   * says little (CEO, 2026-12-30): its co-investors' strength is multiplied by this ÷ its other rounds.
   * 6 is the 90th percentile of rounds per fund in the Funds Database on that day. First value, to be tuned.
   */
  coinvestorBusy: 6,
  /**
   * An indirect link is worth less than solid direct evidence (CEO, 2026-12-31): what a co-investor
   * takes from its source (shared rounds × the source's score) stops at this, before the busy discount
   * and the fit, so those two still tell co-investors apart. 0.6 is one recent, same-stage round of an
   * analog (tier 3) comparable; a fund found through several sources still adds 0.1 × each further way. Found on Argentl: a fund with no deal in any comparable was rank 1 for sharing three
   * rounds with Y Combinator, because the database holds too few of a busy fund's rounds for
   * `coinvestorBusy` alone to tell. First value, to be tuned.
   */
  coinvestorCap: 0.6,
  /**
   * Profile match (CEO, 2026-12-30): a fund whose stage, sector and geography
   * fit the client, with no link to a comparable. Always the last wave (4).
   * Scored by vertical fit only, so the order inside the wave is meaningful.
   *
   * Stated specialists (CEO, 2026-12-30): a profile match that states the client's vertical among
   * at most `focusMax` verticals. They go after the ranked funds as Wave 3, ahead of the funds carried
   * over from the old plan, the most focused first before adjustments (the vertical score shrinks
   * towards `sectorOnly` with the square root of the verticals stated). `focusMax` is a first value, to be tuned.
   */
  profile: {
    vertical: 0.05,
    sectorOnly: 0.03,
    focusMax: 4,
    /**
     * Verticals that name a technology or a business model, not an industry: stating one says little
     * about what a fund backs, so nobody is a specialist in them (CEO, 2026-12-31; on Dex World "SaaS"
     * promoted a medical-devices fund). Their funds stay Wave 4 until the client's customer industry is matched.
     */
    broadVerticals: ["SaaS", "AI/ML", "Marketplace", "Data", "Cloud Computing", "Infrastructure"] as readonly string[],
  },
  /** Wave cuts as shares of the ranked list (after the client-named section). */
  waves: { first: 0.2, second: 0.3 },
  /**
   * Mandate Match (CEO, 22 Dec 2026): a fund whose mandate the client meets.
   * Its own way onto the list, scored by how firm the mandate is; `also`
   * multiplies the score of a fund found another way too. First values, to be
   * tuned by the backtest.
   */
  mandate: { exclusive: 0.8, priority: 0.5, also: 1.2 },
} as const;

export type ScoringConfig = typeof SCORING;

// ---------------------------------------------------------------------------
// Stages

/**
 * The stage ladder. Pre-Seed and Seed are one rung, as in live matching
 * (lib/match/tiers README: "Pre-Seed and Seed are one stage").
 */
const LADDER: [RegExp, number][] = [
  [/\b(pre[- ]?seed|seed|angel)\b/i, 0],
  [/\bseries\s*a\b/i, 1],
  [/\bseries\s*b\b/i, 2],
  [/\bseries\s*c\b/i, 3],
  [/\bseries\s*[d-k]\b|\bgrowth\b|\blate\b|\bpre[- ]?ipo\b/i, 4],
];

/** A stage or round type → its rung; null when it says nothing about stage ("Undisclosed round", "Debt"). */
export function stageRung(text: string | null | undefined): number | null {
  const t = (text ?? "").replace(/[_.]/g, " ").trim();
  if (!t) return null;
  for (const [pattern, rung] of LADDER) if (pattern.test(t)) return rung;
  return null;
}

/** Same or next stage (either way) 1.0; two away 0.6; further 0.3; unknown 0.6. */
export function stageCloseness(roundStage: string | null | undefined, clientStage: string | null | undefined, c: ScoringConfig = SCORING) {
  const a = stageRung(roundStage);
  const b = stageRung(clientStage);
  if (a === null || b === null) return c.stage.unknown;
  const d = Math.abs(a - b);
  return d <= 1 ? c.stage.near : d === 2 ? c.stage.twoAway : c.stage.further;
}

// ---------------------------------------------------------------------------
// Recency

/** Whole months from `date` (YYYY-MM-DD) to `asOf`; negative when the round is after asOf. */
export function monthsBetween(date: string, asOf: string): number {
  const [y1, m1, d1] = date.split("-").map(Number);
  const [y2, m2, d2] = asOf.split("-").map(Number);
  return (y2 - y1) * 12 + (m2 - m1) - (d2 < d1 ? 1 : 0);
}

export function recency(date: string | null | undefined, asOf: string, c: ScoringConfig = SCORING) {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return c.recency.undated;
  const months = monthsBetween(date, asOf);
  for (const [upTo, value] of c.recency.bands) if (months < upTo) return value;
  return c.recency.older;
}

// ---------------------------------------------------------------------------
// Evidence from step 3 deals

export type EvidenceRound = {
  roundId: string;
  /** The comparable's tier. */
  tier: 1 | 2 | 3 | 4;
  date: string | null;
  roundType: string | null;
  led: boolean;
};

export type RoundPart = { roundId: string; tier: number; recency: number; stage: number; lead: number; value: number };

export function roundEvidence(round: EvidenceRound, ctx: { clientStage: string | null; asOf: string }, c: ScoringConfig = SCORING): RoundPart {
  const tier = c.tierWeight[round.tier];
  const rec = recency(round.date, ctx.asOf, c);
  const stage = stageCloseness(round.roundType, ctx.clientStage, c);
  const lead = round.led ? c.lead.led : c.lead.other;
  return { roundId: round.roundId, tier, recency: rec, stage, lead, value: tier * rec * stage * lead };
}

/** A fund's evidence: the sum over its distinct rounds (a round counted twice counts once, keeping its best part). */
export function fundEvidence(rounds: EvidenceRound[], ctx: { clientStage: string | null; asOf: string }, c: ScoringConfig = SCORING) {
  const best = new Map<string, RoundPart>();
  for (const r of rounds) {
    const part = roundEvidence(r, ctx, c);
    const had = best.get(r.roundId);
    if (!had || part.value > had.value) best.set(r.roundId, part);
  }
  const parts = Array.from(best.values()).sort((a, b) => b.value - a.value || a.roundId.localeCompare(b.roundId));
  return { value: parts.reduce((sum, p) => sum + p.value, 0), parts };
}

// ---------------------------------------------------------------------------
// Siblings and co-investors

const norm = (s: string) => s.trim().toLowerCase();

/**
 * Vertical fit of a fund found without direct evidence. Verticals from deals
 * first, else stated; same for sectors. Nothing known at all = unknown.
 */
export function verticalFit(
  fund: { verticals: string[]; sectors: string[] },
  client: { vertical: string | null; sector: string | null },
  c: ScoringConfig = SCORING,
) {
  if (fund.verticals.length === 0 && fund.sectors.length === 0) return c.verticalFit.unknown;
  if (client.vertical && fund.verticals.some((v) => norm(v) === norm(client.vertical!))) return c.verticalFit.vertical;
  if (client.sector && fund.sectors.some((s) => norm(s) === norm(client.sector!))) return c.verticalFit.sectorOnly;
  return c.verticalFit.neither;
}

export function siblingScore(similarity: number, sourceScore: number, fit: number) {
  return Math.max(0, similarity) * sourceScore * fit;
}

/** A run stores the config it used; one stored before the stated specialists has no `focusMax`. */
export function profileConfig(c: ScoringConfig = SCORING): ScoringConfig["profile"] {
  return { ...SCORING.profile, ...((c as Partial<ScoringConfig>).profile ?? {}) };
}

/**
 * Profile match: its sector fits already (a filter); a fit on the client's vertical too scores higher,
 * and the fewer verticals the fund states the higher (a fund that states two is more of a specialist
 * than one that states ten). Never below a sector-only match before adjustments. `verticalsStated` absent = one.
 */
export function profileScore(verticalFits: boolean, c: ScoringConfig = SCORING, verticalsStated = 1): number {
  const p = profileConfig(c);
  if (!verticalFits) return p.sectorOnly;
  return p.sectorOnly + (p.vertical - p.sectorOnly) / Math.sqrt(Math.max(1, verticalsStated));
}

/** Stated specialist: states the client's vertical among at most `focusMax` verticals. Never for a broad vertical (`broadVerticals`). */
export function isSpecialist(verticalFits: boolean, verticalsStated: number, c: ScoringConfig = SCORING, vertical?: string | null): boolean {
  const p = profileConfig(c);
  const wanted = (vertical ?? "").trim().toLowerCase();
  if (wanted && p.broadVerticals.some((v) => v.toLowerCase() === wanted)) return false;
  return verticalFits && verticalsStated >= 1 && verticalsStated <= p.focusMax;
}

/**
 * Co-investor strength: shared rounds (full at `coinvestorShared`), times the source's score and the
 * fit. `sourceRounds` = the source fund's other rounds on record: above `coinvestorBusy` the strength
 * shrinks in proportion, so sharing two rounds with a fund that is in everything is worth little.
 * Absent = no discount. What comes from the source is capped at `coinvestorCap` first, so a very
 * strong source cannot lift a co-investor above funds with a solid deal of their own.
 */
export function coinvestorScore(sharedRounds: number, sourceScore: number, fit: number, c: ScoringConfig = SCORING, sourceRounds?: number) {
  const busyAt = (c as Partial<ScoringConfig>).coinvestorBusy ?? SCORING.coinvestorBusy;
  const busy = sourceRounds && sourceRounds > busyAt ? busyAt / sourceRounds : 1;
  const cap = (c as Partial<ScoringConfig>).coinvestorCap ?? SCORING.coinvestorCap;
  return Math.min(cap, Math.min(1, sharedRounds / c.coinvestorShared) * sourceScore) * busy * fit;
}

// ---------------------------------------------------------------------------
// Putting a fund's score together

/** Best + otherWays × the sum of the others. Empty = 0. */
export function combineWays(scores: number[], c: ScoringConfig = SCORING) {
  if (scores.length === 0) return 0;
  const sorted = [...scores].sort((a, b) => b - a);
  return sorted[0] + c.otherWays * sorted.slice(1).reduce((s, v) => s + v, 0);
}

export function adjust(
  score: number,
  input: { clientNeedsLead: boolean | null; fundLeads: boolean; unknownFilters: number; mandateAlso?: boolean },
  c: ScoringConfig = SCORING,
) {
  const lead = input.clientNeedsLead === true && input.fundLeads ? c.leadBoost : 1;
  const unknown = Math.pow(c.unknownPenalty, Math.max(0, input.unknownFilters));
  const mandate = input.mandateAlso ? mandateConfig(c).also : 1;
  return { value: score * lead * unknown * mandate, lead, unknown, mandate };
}

/** A run stores the config it used; one stored before Mandate Match has no mandate values. */
export function mandateConfig(c: ScoringConfig = SCORING): ScoringConfig["mandate"] {
  return (c as Partial<ScoringConfig>).mandate ?? SCORING.mandate;
}

/** The score of the mandate way: Exclusive above Priority; a mandate with no strength recorded counts as Priority. */
export function mandateScore(strength: "Exclusive" | "Priority" | null, c: ScoringConfig = SCORING) {
  const m = mandateConfig(c);
  return strength === "Exclusive" ? m.exclusive : m.priority;
}

/** Does the fund lead? Leads in DB > 0, or Leads Rounds = Yes. */
export function fundLeads(firm: { leads_in_db?: string | null; leads_rounds?: string | null }) {
  return Number(firm.leads_in_db ?? 0) > 0 || /^y(es)?$/i.test((firm.leads_rounds ?? "").trim());
}

/** The score shown to the client: 0–100, scaled to the run's top fund. */
export function shownScore(score: number, top: number) {
  if (!(top > 0) || !(score > 0)) return 0;
  return Math.max(1, Math.round((score / top) * 100));
}

// ---------------------------------------------------------------------------
// Waves

/**
 * Wave per position in the ranked list (after the client-named section,
 * which is Wave 1 and not counted here). Wave 1 = top 20%, Wave 2 = next 30%,
 * Wave 3 = the rest. Rounded so a short list still gets a Wave 1.
 */
export function waveCuts(count: number, c: ScoringConfig = SCORING) {
  if (count <= 0) return { first: 0, second: 0 };
  const first = Math.max(1, Math.round(count * c.waves.first));
  const second = Math.min(count, first + Math.round(count * c.waves.second));
  return { first, second };
}

/** Wave 1 / 2 / 3 by share of the ranked list. Wave 4 (profile matches) is set by the build, not here. */
export function waveOf(index: number, count: number, c: ScoringConfig = SCORING): 1 | 2 | 3 {
  const cuts = waveCuts(count, c);
  return index < cuts.first ? 1 : index < cuts.second ? 2 : 3;
}
