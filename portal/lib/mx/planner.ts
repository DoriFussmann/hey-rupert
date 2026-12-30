// The build step's planner (Step 4): the choices that set how wide the list
// is cast, the numbers a build came to, and the estimates for settings not
// built yet. Pure module, shared by the server and the screen.
//
// The point (CEO, 2026-12-30): the list is planned against the service, not
// in isolation. Moving the similarity setting answers "how many funds, and how
// long is the client live?" before anything is saved.

import { sizeForFunds, type PlanSize } from "./plan.ts";

/** How wide the list is cast. Kept on the run, so every rebuild uses the same settings. */
export type BuildSettings = {
  /** A lookalike comes in at or above this similarity (0 to 1). */
  lookalikeCut: number;
  /** Add funds that fit the client's profile with no link to a comparable, as Wave 4. */
  profile: boolean;
};

/** What a build (or a Recalculate, which saves nothing) came to. */
export type BuildSummary = {
  settings: BuildSettings;
  counts: Record<string, number>;
  /** The plan with one contact found for every fund that has none, and with today's contacts only. */
  size: { all: PlanSize; contactsOnly: PlanSize };
  /** Funds on the list with no usable contact yet. */
  noContact: number;
  /** Lookalike funds (not already direct investors) at other settings, before the stage and geography filters. */
  ladder: { cut: number; funds: number }[];
  /** The first sending day the plan assumed. */
  start: string;
  at: string;
};

export type LadderRow = {
  cut: number;
  /** Lookalike funds at this setting, before the filters. */
  lookalikes: number;
  /** Funds on the list at this setting: exact for the built setting, estimated for the others. */
  funds: number;
  size: PlanSize;
  /** The setting the summary was built with. */
  built: boolean;
};

/**
 * The other settings, sized. The built setting is exact. For another one, the
 * lookalikes that would join are scaled by the share that passed the filters
 * at the built setting; everything else on the list is taken as unchanged
 * (co-investors of the added lookalikes are not counted, so it leans low).
 */
export function ladderRows(summary: BuildSummary): LadderRow[] {
  const builtCut = summary.settings.lookalikeCut;
  const atBuilt = summary.ladder.find((row) => row.cut === builtCut)?.funds ?? 0;
  const viaLookalike = summary.counts.viaLookalike ?? 0;
  const passRate = atBuilt > 0 ? viaLookalike / atBuilt : 0;
  const others = (summary.counts.onList ?? 0) - viaLookalike;
  return [...summary.ladder]
    .sort((a, b) => b.cut - a.cut)
    .map((row) => {
      const built = row.cut === builtCut;
      const funds = built ? (summary.counts.onList ?? 0) : others + Math.round(row.funds * passRate);
      return { cut: row.cut, lookalikes: row.funds, funds, size: built ? summary.size.all : sizeForFunds(funds, summary.start), built };
    });
}

/**
 * The setting to try for a client that should be live `months` months: the
 * highest similarity (the tightest list) whose plan lasts at least that long.
 * Null when even the widest setting sized falls short.
 */
export function cutForMonths(rows: LadderRow[], months: number): LadderRow | null {
  if (!(months > 0)) return null;
  return [...rows].sort((a, b) => b.cut - a.cut).find((row) => row.size.months >= months) ?? null;
}
