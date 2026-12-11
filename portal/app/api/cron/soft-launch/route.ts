import { NextResponse, type NextRequest } from "next/server";
import { isServiceRoleConfigured } from "@/lib/env";
import { cronLogged } from "@/lib/cron-log";
import { runSoftLaunch } from "@/lib/outreach/soft-launch-server";

// Vercel Cron, weekdays at 22:15 UTC (5:15pm Eastern in winter, 6:15pm in summer), after the day's sending
// window: the Soft Launch run (soft-launch-server.ts runSoftLaunch). Rupert's gate email once a
// client's Send Day 10 is done (catching up a missed run while Go Live isn't approved), and a released
// client summary that is due. Every email is claimed, so a second run sends nothing twice. Same
// CRON_SECRET check as the other crons.
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET is not configured." }, { status: 500 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (!isServiceRoleConfigured()) return NextResponse.json({ error: "Service role key is not configured." }, { status: 500 });
  const result = await cronLogged("soft-launch", (supabase) => runSoftLaunch(supabase));
  return NextResponse.json(result);
}
