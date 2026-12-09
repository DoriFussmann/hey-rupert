import { NextResponse, type NextRequest } from "next/server";
import { loadDryMatch } from "@/app/admin/dry-match-actions";
import { loadLandscape } from "@/app/admin/landscape-actions";
import { loadManualFunds } from "@/app/admin/manual-fund-actions";
import { matchProfileStatus } from "@/app/admin/match-actions";
import { loadThePlan } from "@/app/admin/plan-actions";
import { loadFinalRoster } from "@/app/admin/roster-actions";
import { loadFinalization } from "@/app/admin/summary-actions";
import { MATCH_PARTS, type MatchPart } from "@/app/admin/matching/load-part";

// What the Matching page reads when it opens, one part per request. The page
// used to ask through server actions, and the browser sends those one at a
// time: the steps said they loaded together but each waited for the one
// before. Plain GETs go out side by side. Read only: every loader here checks
// the admin session itself and changes nothing.
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const loaders: Record<MatchPart, (clientId: string, kind: string | null) => Promise<unknown>> = {
  dry: (clientId) => loadDryMatch(clientId),
  landscape: (clientId, kind) => loadLandscape(clientId, kind ?? undefined),
  roster: (clientId) => loadFinalRoster(clientId),
  plan: (clientId) => loadThePlan(clientId),
  finalization: (clientId) => loadFinalization(clientId),
  funds: (clientId) => loadManualFunds(clientId),
  profile: (clientId) => matchProfileStatus(clientId),
};

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const part = params.get("part") as MatchPart | null;
  const clientId = params.get("client") ?? "";
  if (!part || !MATCH_PARTS.includes(part) || !/^[0-9a-f-]{36}$/i.test(clientId)) {
    return NextResponse.json({ ok: false, error: "Unknown request." }, { status: 400 });
  }
  try {
    const started = Date.now();
    const result = await loaders[part](clientId, params.get("kind"));
    // How long the server took, readable in the browser's network timings.
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store", "Server-Timing": `load;dur=${Date.now() - started}` } });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "That did not load." });
  }
}
