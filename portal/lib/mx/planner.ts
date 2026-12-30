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
  /**
   * Other settings, sized against this build. `funds`: lookalike funds (not
   * already direct investors) at that setting, before the filters. `estimate`:
   * funds on the list at that setting (exact for the built one).
   */
  ladder: { cut: number; funds: number; estimate: number }[];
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
 * How many funds another setting would put on the list, from what this build
 * met (the server calls it with the build's own sets). A lower setting adds
 * the lookalikes between the two settings that are not on the list already
 * (a fund that is there as a profile match or a co-investor only changes its
 * reason), scaled by the share of lookalikes that passed the filters. A higher
 * setting drops the funds that are on the list only as lookalikes below it.
 * Co-investors that added or dropped lookalikes would bring or take with them
 * are not counted.
 */
export function estimateAtCut(input: {
  cut: number;
  builtCut: number;
  onList: number;
  /** Lookalikes between this setting and the built one that are not on the list (a lower setting). */
  extra: number;
  /** Funds on the list only as lookalikes, all below this setting (a higher setting). */
  dropped: number;
  /** Share of the built setting's lookalikes that are on the list; null when it had none. */
  passRate: number | null;
  /** The share to use then: how many of the funds in the comparables' rounds passed the filters. */
  fallbackRate: number;
}): number {
  if (input.cut === input.builtCut) return input.onList;
  if (input.cut > input.builtCut) return Math.max(0, input.onList - input.dropped);
  const rate = Math.min(1, Math.max(0, input.passRate ?? input.fallbackRate));
  return input.onList + Math.round(input.extra * rate);
}

/** The other settings, with the length of the campaign each would give. The built setting is exact. */
export function ladderRows(summary: BuildSummary): LadderRow[] {
  const builtCut = summary.settings.lookalikeCut;
  return [...summary.ladder]
    .sort((a, b) => b.cut - a.cut)
    .map((row) => {
      const built = row.cut === builtCut;
      const funds = built ? (summary.counts.onList ?? 0) : row.estimate;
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
