import { NextResponse, type NextRequest } from "next/server";
import { isServiceRoleConfigured } from "@/lib/env";
import { sendAdminEmail } from "@/lib/email";
import { cronLogged } from "@/lib/cron-log";
import { EASTERN, localDate } from "@/lib/outreach/live";
import { currentWeekStart, preflightChanges, preflightEmail, stepsForMode, type ReadinessRow } from "@/lib/outreach/readiness";
import { loadReadinessRows, readinessScope, runReadiness } from "@/lib/outreach/readiness-server";
import { PORTAL_URL } from "@/lib/portal-url";

// Vercel Cron, Mondays at 11:00 UTC (03:00 Pacific in winter), before the sending window: the
// Weekly Readiness pre-flight. Re-runs only the inbox and campaign steps for this week, and emails
// the admin (ADMIN_NOTIFY_EMAIL) only what turned not-ok since the Saturday run. Nothing changed:
// no email. Never emails clients, never pushes to Instantly.
// Same CRON_SECRET check as the other crons.
export const dynamic = "force-dynamic";
export const maxDuration = 800;

export async function GET(request: NextRequest) {
  const started = Date.now();
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET is not configured." }, { status: 500 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (!isServiceRoleConfigured()) return NextResponse.json({ error: "Service role key is not configured." }, { status: 500 });

  const result = await cronLogged("readiness-preflight", async (supabase) => {
    const weekStart = currentWeekStart(localDate(started, EASTERN));
    const [stored, scope] = await Promise.all([loadReadinessRows(supabase, weekStart), readinessScope(supabase)]);
    const names = new Map(scope.clients.map((c) => [c.id, c.company]));
    const before: ReadinessRow[] = stored.rows.map((r) => ({ clientId: r.clientId, company: names.get(r.clientId) ?? "Client", steps: r.steps, overall: r.overall ?? "Not checked" }));
    const run = await runReadiness(supabase, { mode: "preflight", weekStart, deadline: started + maxDuration * 1000 - 40_000 });
    const changes = preflightChanges({ before, after: run.rows, steps: stepsForMode("preflight") });
    const email = preflightEmail({ weekStart, changes, portalUrl: PORTAL_URL });
    let emailed = false;
    let emailError: string | null = null;
    if (email) {
      const sent = await sendAdminEmail(email.subject, email.text);
      emailed = sent.ok;
      emailError = sent.ok ? null : sent.reason;
    }
    return { weekStart, clients: run.rows.length, changed: changes.length, emailed, emailError, skipped: run.skipped, errors: [...(stored.error ? [stored.error] : []), ...run.errors] };
  });
  return NextResponse.json(result);
}
