import { NextResponse, type NextRequest } from "next/server";
import { isServiceRoleConfigured } from "@/lib/env";
import { cronLogged } from "@/lib/cron-log";
import { isMonday } from "@/lib/outreach/readiness";
import { REPLACE_STEP, VERIFY_STEP } from "@/lib/outreach/readiness-flow";
import { nightlyGate, readinessRunInProgress, runStageChunk } from "@/lib/outreach/readiness-server";
import { createServiceClient } from "@/lib/supabase/admin";

// Weekly Readiness, guided flow: one chunk of Email verification (internal step 8: the web, Hunter
// and Swap stages, client by client, a few names at a time) for ?week=<Monday>&step=<8|9|10>, or of
// Replacements (internal step 20: the same checks on the replacements, adding the next for any that fail). Started by the admin page (readiness-kick.ts) while
// the stage is incomplete and the page is open; the page starts the next chunk when this one ends.
// Not scheduled (CEO, 2026-12-04: no scheduled runs). One chunk at a time (the run lock, logged in
// cron_runs as readiness-run). No chunk starts from 00:30 to 01:30 UTC or while the nightly check
// runs: a chunk lasts at most ~13 minutes, so one started before 00:30 ends before 00:45, well
// ahead of the 01:00 UTC nightly run. Never emails, never pushes to Instantly.
// Same CRON_SECRET check as the crons.
export const dynamic = "force-dynamic";
export const maxDuration = 800;

/** Stop starting checks this long before maxDuration (verifyBudget keeps a further 200 s free). */
const MARGIN_MS = 40_000;

export async function GET(request: NextRequest) {
  const started = Date.now();
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET is not configured." }, { status: 500 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (!isServiceRoleConfigured()) return NextResponse.json({ error: "Service role key is not configured." }, { status: 500 });
  const week = request.nextUrl.searchParams.get("week");
  const step = Number(request.nextUrl.searchParams.get("step"));
  if (!week || !isMonday(week)) return NextResponse.json({ error: "week must be a Monday (YYYY-MM-DD)." }, { status: 400 });
  // Email verification (8); a page from before 2026-12-06 may still ask for the retired 9 or 10: the same work.
  if (![VERIFY_STEP, 9, 10, REPLACE_STEP].includes(step)) return NextResponse.json({ error: "step must be 8 (Email verification) or 20 (Replacements)." }, { status: 400 });
  const service = createServiceClient();
  const busy = await readinessRunInProgress(service);
  if (busy) return NextResponse.json({ error: "A chunk is already running." }, { status: 409 });
  // Not during the nightly check (00:30 to 01:30 UTC, or while it runs): checked before any cron_runs row is written.
  const night = await nightlyGate(service);
  if (night) return NextResponse.json({ error: night.reason, retryAt: night.retryAt }, { status: 409 });
  const result = await cronLogged("readiness-run", (supabase) => runStageChunk(supabase, { weekStart: week, n: step, deadline: started + maxDuration * 1000 - MARGIN_MS }));
  return NextResponse.json(result);
}
