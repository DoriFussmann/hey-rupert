import type { loadDryMatch } from "@/app/admin/dry-match-actions";
import type { loadLandscape } from "@/app/admin/landscape-actions";
import type { loadManualFunds } from "@/app/admin/manual-fund-actions";
import type { matchProfileStatus } from "@/app/admin/match-actions";
import type { loadThePlan } from "@/app/admin/plan-actions";
import type { loadFinalRoster } from "@/app/admin/roster-actions";
import type { loadFinalization } from "@/app/admin/summary-actions";

/** What each part of the Matching page reads when it opens (see `load/route.ts`). */
type Parts = {
  dry: Awaited<ReturnType<typeof loadDryMatch>>;
  landscape: Awaited<ReturnType<typeof loadLandscape>>;
  roster: Awaited<ReturnType<typeof loadFinalRoster>>;
  plan: Awaited<ReturnType<typeof loadThePlan>>;
  finalization: Awaited<ReturnType<typeof loadFinalization>>;
  funds: Awaited<ReturnType<typeof loadManualFunds>>;
  profile: Awaited<ReturnType<typeof matchProfileStatus>>;
};

export type MatchPart = keyof Parts;

export const MATCH_PARTS: MatchPart[] = ["dry", "landscape", "roster", "plan", "finalization", "funds", "profile"];

// The results travel as JSON, so they must be plain data: a Date, Map or Set in
// one of them fails the build here instead of arriving changed in the browser.
type NotPlain<T> = T extends Date | Map<unknown, unknown> | Set<unknown> | bigint
  ? true
  : T extends (infer U)[]
    ? NotPlain<U>
    : T extends object
      ? { [K in keyof T]-?: NotPlain<T[K]> }[keyof T]
      : never;
const plain: [NotPlain<Parts>] extends [never] ? true : false = true;
void plain;

/**
 * Reads one part of the Matching page. Unlike a server action, several of
 * these run at the same time. Same result as the action of the same name.
 */
export async function loadPart<P extends MatchPart>(part: P, clientId: string, kind?: string): Promise<Parts[P]> {
  const failed = { ok: false, error: "That did not load. Reload the page to try again." } as Parts[P];
  try {
    const query = new URLSearchParams({ part, client: clientId, ...(kind ? { kind } : {}) });
    const response = await fetch(`/admin/matching/load?${query}`, { cache: "no-store", credentials: "same-origin" });
    const body = (await response.json()) as Parts[P] | null;
    return body && typeof body === "object" && "ok" in body ? body : failed;
  } catch {
    return failed;
  }
}
