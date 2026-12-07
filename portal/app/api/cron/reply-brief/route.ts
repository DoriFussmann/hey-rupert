import { NextResponse, type NextRequest } from "next/server";
import { isServiceRoleConfigured } from "@/lib/env";
import { prepareReply } from "@/lib/outreach/reply-brief-server";
import { cronLogged } from "@/lib/cron-log";

// Not on a schedule: the Instantly webhook calls this for each real investor reply
// (?reply=<id>), so the label and the brief (fund, contact, recommendation, suggested answer) are
// drafted in their own request while the webhook answers Instantly. Sends nothing. Same
// CRON_SECRET check as the crons.
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET is not configured." }, { status: 500 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (!isServiceRoleConfigured()) return NextResponse.json({ error: "Service role key is not configured." }, { status: 500 });
  const reply = request.nextUrl.searchParams.get("reply");
  if (!reply || !/^[0-9a-f-]{36}$/i.test(reply)) return NextResponse.json({ error: "Which reply?" }, { status: 400 });
  const result = await cronLogged("reply-brief", (supabase) => prepareReply(supabase, reply));
  return NextResponse.json(result);
}
