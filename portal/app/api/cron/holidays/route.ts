import { NextResponse, type NextRequest } from "next/server";
import { isServiceRoleConfigured } from "@/lib/env";
import { runHolidayGuard } from "@/lib/outreach/live-server";
import { cronLogged } from "@/lib/cron-log";

// Vercel Cron, daily at 10:00 UTC (before the sending window): the Send Day Guard. Pauses a live
// client's campaigns on a day it doesn't send (a US federal holiday, or a day turned off in Weekly
// Readiness step 3 or on the War Room's This Week tab) and starts them again on its next sending day.
// The path and the cron_runs job name ("holidays") stay as they were. Same CRON_SECRET check as the other crons.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET is not configured." }, { status: 500 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (!isServiceRoleConfigured()) return NextResponse.json({ error: "Service role key is not configured." }, { status: 500 });
  const result = await cronLogged("holidays", (supabase) => runHolidayGuard(supabase));
  return NextResponse.json(result);
}
