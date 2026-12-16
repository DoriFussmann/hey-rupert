// Conversion estimates: the admin's guess, in percent, of how likely each
// person in the Sales Pipeline is to become a client, and how good those
// guesses turned out to be. Pure module, safe in the browser and in tests:
// the facts about each person come in as plain data. The table is
// supabase/conversion_estimates.sql; the database side is in ./server.ts.
//
// One person: a prospect before the onboarding link, a client after it. When
// the link goes out the prospect's estimates move to the client (server.ts);
// an estimate still on a prospect that has a client counts for that client.

import { isKickoffReady } from "../service-order.ts";

export type Estimate = {
  id: string;
  prospectId: string | null;
  clientId: string | null;
  /** Whole number, 0 to 100. */
  percent: number;
  createdBy: string | null;
  createdAt: string;
};

export type ProspectFacts = {
  id: string;
  name: string;
  status: string;
  archived: boolean;
  /** Set once the prospect became a client: they are that client from then on. */
  clientId: string | null;
  /** The last time anything changed on the prospect (ISO). */
  lastMovementAt?: string | null;
};

export type ClientFacts = {
  id: string;
  name: string;
  archived: boolean;
  service_order_agreed_at?: string | null;
  payment_received_at?: string | null;
  /** When the onboarding link went out: the client row was created (ISO). */
  linkSentAt?: string | null;
  /** The client's last activity (ISO). */
  lastMovementAt?: string | null;
};

/** What the pipeline knows about a person besides their own row, keyed by personKey. */
export type PersonActivity = {
  /** The newest note or follow-up written for them (ISO). */
  last?: string | null;
  /** A next step still ahead: an open follow-up's day or an upcoming call, "YYYY-MM-DD". */
  nextStepOn?: string | null;
};

/** A deal with no movement for this many days, and no next step ahead, counts as lost (CEO, 2026-12-16). */
export const QUIET_DAYS = 45;

export type ScoringOptions = {
  /** Now (ISO). Without it nobody is judged quiet. */
  now?: string;
  activity?: Record<string, PersonActivity>;
};

export type Outcome = "converted" | "lost" | "open";

export type PersonEstimates = {
  /** "client:<id>" or "prospect:<id>", as personKey in ./core.ts. */
  key: string;
  name: string;
  outcome: Outcome;
  /** Lost only because nothing moved for QUIET_DAYS. Back to open if something moves. */
  quiet?: boolean;
  /** Newest first. */
  estimates: Estimate[];
  /**
   * The estimates the scorecard may judge: for a client, only those made
   * before the onboarding link went out (CEO, 2026-12-16: later ones already
   * know too much). Absent: all of them.
   */
  scoring?: Estimate[];
};

/** A whole number from 0 to 100, or null. */
export function cleanPercent(value: unknown): number | null {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value.trim()) : value;
  return typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 100 ? n : null;
}

const newestFirst = (a: Estimate, b: Estimate) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id);

/** The person an estimate belongs to: a prospect that became a client is that client. */
export function estimateOwner(estimate: Pick<Estimate, "prospectId" | "clientId">, prospectClient: Map<string, string>): string | null {
  if (estimate.clientId) return `client:${estimate.clientId}`;
  if (!estimate.prospectId) return null;
  const clientId = prospectClient.get(estimate.prospectId);
  return clientId ? `client:${clientId}` : `prospect:${estimate.prospectId}`;
}

/** Prospect id to client id, for prospects that became clients. */
export function prospectClients(prospects: Pick<ProspectFacts, "id" | "clientId">[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const p of prospects) if (p.clientId) map.set(p.id, p.clientId);
  return map;
}

/** Each person's estimates, newest first, keyed as personKey. */
export function estimatesByPerson(estimates: Estimate[], prospects: Pick<ProspectFacts, "id" | "clientId">[] = []): Map<string, Estimate[]> {
  const links = prospectClients(prospects);
  const map = new Map<string, Estimate[]>();
  for (const estimate of estimates) {
    const key = estimateOwner(estimate, links);
    if (!key) continue;
    const list = map.get(key);
    if (list) list.push(estimate);
    else map.set(key, [estimate]);
  }
  map.forEach((list) => list.sort(newestFirst));
  return map;
}

/** The estimate that stands now: the newest. */
export const currentEstimate = (estimates: Estimate[]): Estimate | null => [...estimates].sort(newestFirst)[0] ?? null;

/** The first estimate ever made for the person: the honest one, before anything was known. */
export function firstEstimate(estimates: Estimate[]): Estimate | null {
  const sorted = [...estimates].sort(newestFirst);
  return sorted[sorted.length - 1] ?? null;
}

/** Converted = signed and paid (the pipeline's own rule); lost = archived; open = still in the pipeline. */
export function clientOutcome(client: ClientFacts): Outcome {
  if (isKickoffReady(client)) return "converted";
  return client.archived ? "lost" : "open";
}

/** Lost = archived or Not a Fit. A prospect that became a client is judged as that client. */
export function prospectOutcome(prospect: Pick<ProspectFacts, "status" | "archived">): Outcome {
  return prospect.archived || prospect.status === "not_a_fit" ? "lost" : "open";
}

/** Quiet: open, nothing moved for QUIET_DAYS, and no next step or call still ahead. */
export function isQuiet(lastMovementAt: string | null | undefined, activity: PersonActivity | undefined, now: string | undefined): boolean {
  if (!now) return false;
  const nowMs = Date.parse(now);
  const last = Math.max(Date.parse(lastMovementAt ?? "") || 0, Date.parse(activity?.last ?? "") || 0);
  if (!nowMs || !last) return false;
  if (activity?.nextStepOn && activity.nextStepOn >= now.slice(0, 10)) return false;
  return nowMs - last > QUIET_DAYS * 24 * 60 * 60 * 1000;
}

/**
 * Everyone the facts describe, each with an outcome and their estimates.
 * Prospects that became clients are folded into the client. Estimates on a
 * person with no facts (a test pilot, say) are left out. With `options.now`,
 * an open person who went quiet counts as lost.
 */
export function peopleWithEstimates(estimates: Estimate[], prospects: ProspectFacts[], clients: ClientFacts[], options: ScoringOptions = {}): PersonEstimates[] {
  const byPerson = estimatesByPerson(estimates, prospects);
  const people: PersonEstimates[] = [];
  const seen = new Set<string>();
  const settle = (outcome: Outcome, key: string, lastMovementAt: string | null | undefined) => {
    const quiet = outcome === "open" && isQuiet(lastMovementAt, options.activity?.[key], options.now);
    return quiet ? { outcome: "lost" as const, quiet: true } : { outcome };
  };
  for (const client of clients) {
    const key = `client:${client.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const mine = byPerson.get(key) ?? [];
    const sent = client.linkSentAt ? Date.parse(client.linkSentAt) : NaN;
    people.push({
      key,
      name: client.name,
      ...settle(clientOutcome(client), key, client.lastMovementAt),
      estimates: mine,
      ...(Number.isNaN(sent) ? {} : { scoring: mine.filter((e) => Date.parse(e.createdAt) < sent) }),
    });
  }
  for (const prospect of prospects) {
    if (prospect.clientId) continue;
    const key = `prospect:${prospect.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    people.push({ key, name: prospect.name, ...settle(prospectOutcome(prospect), key, prospect.lastMovementAt), estimates: byPerson.get(key) ?? [] });
  }
  return people;
}

// ---------------------------------------------------------------------------
// The scorecard

/** Below this many closed people with an estimate the sample is too small to judge. */
export const MIN_SCORED = 10;

export const BUCKETS = [
  { label: "0–20%", min: 0, max: 20 },
  { label: "21–40%", min: 21, max: 40 },
  { label: "41–60%", min: 41, max: 60 },
  { label: "61–80%", min: 61, max: 80 },
  { label: "81–100%", min: 81, max: 100 },
] as const;

export type BucketScore = {
  label: string;
  people: number;
  converted: number;
  /** Percent, null when the bucket is empty. */
  averageEstimate: number | null;
  /** Percent of the bucket that became clients, null when empty. */
  actualRate: number | null;
};

export type Score = {
  basis: "first" | "latest";
  /** Closed people (converted or lost) with at least one estimate. */
  people: number;
  converted: number;
  averageEstimate: number | null;
  actualRate: number | null;
  /** averageEstimate minus actualRate, in points: above 0 is too optimistic. */
  gap: number | null;
  /** Mean of (estimate - outcome)², estimate as 0..1 and outcome 1 or 0. 0 is perfect; always saying 50% scores 0.25. */
  brier: number | null;
  tooFew: boolean;
  buckets: BucketScore[];
};

const mean = (values: number[]) => (values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null);

export function score(people: PersonEstimates[], basis: "first" | "latest"): Score {
  const scored = people
    .map((person) => ({ person, judged: person.scoring ?? person.estimates }))
    .filter(({ person, judged }) => person.outcome !== "open" && judged.length > 0)
    .map(({ person, judged }) => {
      const estimate = basis === "first" ? firstEstimate(judged) : currentEstimate(judged);
      return { percent: estimate!.percent, won: person.outcome === "converted" ? 1 : 0 };
    });
  const converted = scored.filter((s) => s.won).length;
  const averageEstimate = mean(scored.map((s) => s.percent));
  const actualRate = scored.length ? (converted / scored.length) * 100 : null;
  return {
    basis,
    people: scored.length,
    converted,
    averageEstimate,
    actualRate,
    gap: averageEstimate === null || actualRate === null ? null : averageEstimate - actualRate,
    brier: mean(scored.map((s) => (s.percent / 100 - s.won) ** 2)),
    tooFew: scored.length < MIN_SCORED,
    buckets: BUCKETS.map((bucket) => {
      const mine = scored.filter((s) => s.percent >= bucket.min && s.percent <= bucket.max);
      const won = mine.filter((s) => s.won).length;
      return {
        label: bucket.label,
        people: mine.length,
        converted: won,
        averageEstimate: mean(mine.map((s) => s.percent)),
        actualRate: mine.length ? (won / mine.length) * 100 : null,
      };
    }),
  };
}

export type Coverage = {
  /** People still in the pipeline. */
  open: number;
  /** Of those, how many have an estimate. */
  withEstimate: number;
  /** Names of open people with no estimate yet. */
  missing: string[];
};

export function coverage(people: PersonEstimates[]): Coverage {
  const open = people.filter((person) => person.outcome === "open");
  return {
    open: open.length,
    withEstimate: open.filter((person) => person.estimates.length > 0).length,
    missing: open.filter((person) => person.estimates.length === 0).map((person) => person.name),
  };
}

export type Scorecard = { first: Score; latest: Score; coverage: Coverage };

export function scorecard(people: PersonEstimates[]): Scorecard {
  return { first: score(people, "first"), latest: score(people, "latest"), coverage: coverage(people) };
}

const pct = (value: number) => `${Math.round(value)}%`;

/** The overall line in plain words. */
export function scoreSentence(s: Score): string {
  if (s.tooFew) return `Too few closed deals to judge yet (${s.people} of ${MIN_SCORED}).`;
  const which = s.basis === "first" ? "first" : "latest";
  const head = `Across ${s.people} closed deals your ${which} estimates averaged ${pct(s.averageEstimate!)} and ${pct(s.actualRate!)} became clients`;
  const gap = Math.round(s.gap!);
  if (gap === 0) return `${head}: your estimates match the outcomes.`;
  const points = `${Math.abs(gap)} ${Math.abs(gap) === 1 ? "point" : "points"}`;
  return `${head}: you are ${points} too ${gap > 0 ? "optimistic" : "pessimistic"}.`;
}

/** "Brier score 0.18": 0 is perfect, 0.25 is what always saying 50% scores. */
export const brierText = (brier: number | null) => (brier === null ? "–" : brier.toFixed(2));
