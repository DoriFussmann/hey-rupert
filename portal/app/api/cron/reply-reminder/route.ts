import { NextResponse, type NextRequest } from "next/server";
import { isServiceRoleConfigured } from "@/lib/env";
import { sendPendingReminder } from "@/lib/outreach/reply-notify-server";
import { cronLogged } from "@/lib/cron-log";

// Vercel Cron, daily at 23:00 UTC (3pm Pacific in winter, 4pm in summer): Rupert's reminder of
// replies still waiting for him, by client. Nothing waiting: no email. Same CRON_SECRET check as the other crons.
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET is not configured." }, { status: 500 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (!isServiceRoleConfigured()) return NextResponse.json({ error: "Service role key is not configured." }, { status: 500 });
  return NextResponse.json(await cronLogged("reply-reminder", (supabase) => sendPendingReminder(supabase)));
}
