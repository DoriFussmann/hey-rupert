import { NextResponse, type NextRequest } from "next/server";
import { isServiceRoleConfigured } from "@/lib/env";
import { sendDailySummary } from "@/lib/outreach/daily-summary-server";
import { cronLogged } from "@/lib/cron-log";

// Vercel Cron, 00:45 UTC Tue–Sat (4:45 pm Pacific, 7:45 pm Eastern, Mon–Fri; an hour later by the
// clock in summer): Rupert's evening email, one for every live client (daily-summary-server.ts). Also
// saves each client's Daily Check row for the day. Once per Eastern day (claimed). Vercel schedules in
// UTC only. Same CRON_SECRET check as the other crons. (The per-client ?client= Day done email is gone.)
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET is not configured." }, { status: 500 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (!isServiceRoleConfigured()) return NextResponse.json({ error: "Service role key is not configured." }, { status: 500 });
  const result = await cronLogged("daily-summary", (supabase) => sendDailySummary(supabase));
  return NextResponse.json(result);
}
