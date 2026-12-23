import { NextResponse, type NextRequest } from "next/server";
import { isServiceRoleConfigured } from "@/lib/env";
import { runInboxCheck } from "@/lib/outreach/inbox-health-server";
import { cronLogged } from "@/lib/cron-log";
import { runCopyChecks } from "@/lib/outreach/copy-sync-server";
import { createServiceClient } from "@/lib/supabase/admin";

// Vercel Cron, daily at 12:30 UTC, before the sending window: asks Instantly whether every client's
// sending inbox is still connected. One that dropped: the client is emailed how to reconnect it
// (once per outage). Rupert gets one summary email a day: "all N inboxes connected", or which are
// down. Same CRON_SECRET check as the other crons.
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET is not configured." }, { status: 500 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (!isServiceRoleConfigured()) return NextResponse.json({ error: "Service role key is not configured." }, { status: 500 });
  const result = await cronLogged("inbox-check", (supabase) => runInboxCheck(supabase));
  // Also daily: each live client's emails in Instantly against the portal's (copy-sync-server.ts). Stored only; read-only.
  const copy = await runCopyChecks(createServiceClient()).catch((err: unknown) => ({ checked: 0, differing: [] as string[], errors: [err instanceof Error ? err.message : "copy check failed"] }));
  return NextResponse.json({ ...result, copy });
}
