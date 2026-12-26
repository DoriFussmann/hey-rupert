import { NextResponse, type NextRequest } from "next/server";
import { isServiceRoleConfigured } from "@/lib/env";
import { runLinkedinLookup } from "@/lib/linkedin/lookup-server";
import { cronLogged } from "@/lib/cron-log";

// Vercel Cron, daily at 02:00 UTC, after presend: for clients on Signal+, looks up the LinkedIn
// profiles of approved contacts not emailed yet, on the funds' own websites (lib/linkedin/
// lookup-server.ts). Sends nothing. With no Signal+ client there is nothing to do.
// Same CRON_SECRET check as the other crons.
export const dynamic = "force-dynamic";
export const maxDuration = 800;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET is not configured." }, { status: 500 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (!isServiceRoleConfigured()) return NextResponse.json({ error: "Service role key is not configured." }, { status: 500 });
  return NextResponse.json(await cronLogged("linkedin-lookup", (supabase) => runLinkedinLookup(supabase)));
}
