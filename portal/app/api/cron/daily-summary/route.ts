import { NextResponse, type NextRequest } from "next/server";
import { isServiceRoleConfigured } from "@/lib/env";
import { dayLooksFinished, sendClientDaySummary, sendDailySummary } from "@/lib/outreach/daily-summary-server";
import { cronLogged } from "@/lib/cron-log";
import { createServiceClient } from "@/lib/supabase/admin";

// Vercel Cron, weekdays at 22:00 UTC: Rupert's Day done email for every live
// campaign that hasn't had one today (one email per client).
// ?client=<id> (kicked by the Instantly webhook after a send or bounce): that
// client's Day done email, once its day has finished. 22:00 UTC is 5pm Eastern in winter (EST) and 6pm in summer (EDT);
// Vercel schedules in UTC only. Same CRON_SECRET check as the other crons.
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** After the day looks finished, wait this long so a last bounce (seconds after its send) is in. */
const SETTLE_MS = 90_000;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET is not configured." }, { status: 500 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (!isServiceRoleConfigured()) return NextResponse.json({ error: "Service role key is not configured." }, { status: 500 });
  const client = request.nextUrl.searchParams.get("client");
  if (client && /^[0-9a-f-]{36}$/i.test(client)) {
    const supabase = createServiceClient();
    // Cheap check first: most sends happen mid-day.
    if (!(await dayLooksFinished(supabase, client))) return NextResponse.json({ sent: false, reason: "not finished" });
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    const one = await cronLogged("day-summary", (s) => sendClientDaySummary(s, client, { softLaunch: true }));
    return NextResponse.json(one);
  }
  const result = await cronLogged("daily-summary", (supabase) => sendDailySummary(supabase));
  return NextResponse.json(result);
}
