import { NextResponse, type NextRequest } from "next/server";
import { isServiceRoleConfigured } from "@/lib/env";
import { runPresendChecks } from "@/lib/outreach/presend-report-server";
import { pushSwapToday, runDueWaves } from "@/lib/outreach/live-server";
import { checkSwaps, recoverPendingBounces } from "@/lib/outreach/presend-server";
import { cronLogged } from "@/lib/cron-log";

// Vercel Cron, daily at 01:00 UTC (5pm Pacific in winter, 6pm in summer): the
// evening run. 1) The pre-send email check for the next send day's batch:
// failures are replaced and the replacements checked. 2) The push: every live,
// running campaign gets that batch in Instantly now, to go out from the
// sending window's opening the next Business Day. 3) Rupert gets one summary
// email of both. ?client=<id>: the check for one client only (no push).
// ?client=<id>&swap=1: right after a bounce, the Web & Hunter Check on the
// client's Swapped-in contacts, then added today when the day allows.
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
  // ?client=<id>: one client only, started when they approve the launch. Always emails the summary.
  const client = request.nextUrl.searchParams.get("client");
  const clientId = client && /^[0-9a-f-]{36}$/i.test(client) ? client : undefined;
  if (clientId && request.nextUrl.searchParams.get("swap") === "1") {
    const swap = await cronLogged("presend-swap", async (supabase) => {
      const { data: row } = await supabase.from("outreach_campaigns").select("settings, paused_at").eq("client_id", clientId).maybeSingle();
      const settings = (row?.settings ?? {}) as { redirect_to_test_inbox?: boolean };
      const recovered = settings.redirect_to_test_inbox ? [] : await recoverPendingBounces(supabase, clientId);
      if (row?.paused_at) return { recovered, checked: 0, passed: 0, errors: [], pushed: { pushed: 0, reason: "paused" } };
      const checked = await checkSwaps(supabase, clientId);
      // Also when no Swap passed: the bounce's place is then filled by the next investor in line (pushSwapToday).
      const pushed = await pushSwapToday(supabase, clientId);
      return { recovered, ...checked, pushed: pushed?.ok ? pushed.value : pushed ? { pushed: 0, reason: pushed.error } : null };
    });
    return NextResponse.json(swap);
  }
  const result = await cronLogged("presend", (supabase) =>
    runPresendChecks(
      supabase,
      clientId
        ? { clientId, email: "always" }
        : {
            email: "always",
            after: async () => {
              const pushed = await runDueWaves(supabase);
              return [
                `Pushed to Instantly: ${pushed.added} contact${pushed.added === 1 ? "" : "s"} for ${pushed.started} client${pushed.started === 1 ? "" : "s"}, for the next send day.`,
                ...pushed.errors.map((e) => `Push problem: ${e}`),
              ];
            },
          },
    ),
  );
  return NextResponse.json({
    campaigns: result.campaigns.map((c) => ({ client: c.clientId, day: c.day, room: c.room, ready: c.ready, checked: c.outcomes.length, errors: c.errors.length })),
    delivered: result.delivered,
    emailed: result.emailed,
    error: result.error,
  });
}
