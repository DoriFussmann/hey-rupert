import { NextResponse, type NextRequest } from "next/server";
import { isServiceRoleConfigured } from "@/lib/env";
import { sendDueDigests } from "@/lib/outreach/reply-notify-server";
import { cronLogged } from "@/lib/cron-log";

// Vercel Cron, daily at 01:00 UTC (5pm Pacific in winter, 6pm in summer; Vercel has no time zones):
// each client's "new in your Investor Inbox" email and Desk note, when the email is switched on and
// Rupert has passed replies to their Investor Inbox since the last one. Replies still waiting for him
// don't hold it. Same CRON_SECRET check as the other crons.
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET is not configured." }, { status: 500 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (!isServiceRoleConfigured()) return NextResponse.json({ error: "Service role key is not configured." }, { status: 500 });
  return NextResponse.json(await cronLogged("reply-digest", (supabase) => sendDueDigests(supabase)));
}
