import { NextResponse, type NextRequest } from "next/server";
import { isServiceRoleConfigured } from "@/lib/env";
import { fetchMeetTranscripts, reviewFetchedTranscript } from "@/lib/calls/meet-server";
import { cronLogged } from "@/lib/cron-log";

// Vercel Cron, every 30 minutes from 13:10 to 04:40 UTC (8am ET to 9pm PT): reads the Google Meet
// transcript of each sales call that ended 10 minutes to 29 days ago and has none, saves it as the
// call's transcript (a pasted one is never replaced) and starts its review in its own request
// (?review=<transcript id>, the same route). At most 5 calls a run, stopping after about 60 s.
// Off, with nothing failing, until GOOGLE_MEET_SA_EMAIL, GOOGLE_MEET_SA_PRIVATE_KEY and
// GOOGLE_MEET_IMPERSONATE are set. Sends nothing. Same CRON_SECRET check as the other crons.
export const dynamic = "force-dynamic";
// The review request runs the call review (up to 240 s).
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET is not configured." }, { status: 500 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (!isServiceRoleConfigured()) return NextResponse.json({ error: "Service role key is not configured." }, { status: 500 });
  const review = request.nextUrl.searchParams.get("review");
  if (review != null) {
    if (!/^[0-9a-f-]{36}$/i.test(review)) return NextResponse.json({ error: "Which transcript?" }, { status: 400 });
    return NextResponse.json(await cronLogged("meet-review", (supabase) => reviewFetchedTranscript(supabase, review)));
  }
  return NextResponse.json(await cronLogged("meet-transcripts", (supabase) => fetchMeetTranscripts(supabase, { limit: 5, budgetMs: 60_000 })));
}
