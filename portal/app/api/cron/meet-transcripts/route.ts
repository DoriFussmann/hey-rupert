import { NextResponse, type NextRequest } from "next/server";
import { isServiceRoleConfigured } from "@/lib/env";
import { fetchMeetTranscripts } from "@/lib/calls/meet-server";
import { cronLogged } from "@/lib/cron-log";

// Vercel Cron, every 30 minutes from 13:00 to 04:30 UTC (two entries in vercel.json: 8am ET to
// about 9pm PT): reads the Google Meet transcript of each accepted sales call that ended 10 minutes
// to 29 days ago and has none, saves it as the call's transcript (a pasted one is never replaced)
// and runs its review in this same invocation. At most 5 calls a run; no new call after ~60 s and
// no Google request after 240 s; the reviews (up to 240 s each, side by side) come after.
// Off, with nothing failing, until GOOGLE_MEET_SA_EMAIL, GOOGLE_MEET_SA_PRIVATE_KEY and
// GOOGLE_MEET_IMPERSONATE are set. A refused service account or a failed review is listed in the
// result's `errors` (read as "had errors"). Sends nothing. Same CRON_SECRET check as the other crons.
export const dynamic = "force-dynamic";
export const maxDuration = 800;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET is not configured." }, { status: 500 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (!isServiceRoleConfigured()) return NextResponse.json({ error: "Service role key is not configured." }, { status: 500 });
  return NextResponse.json(await cronLogged("meet-transcripts", (supabase) => fetchMeetTranscripts(supabase, { limit: 5, budgetMs: 60_000, deadlineMs: 240_000 })));
}
