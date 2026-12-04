import { NextResponse, type NextRequest } from "next/server";
import { isServiceRoleConfigured } from "@/lib/env";
import { sendAdminEmail } from "@/lib/email";
import { cronLogged } from "@/lib/cron-log";
import { EASTERN, localDate } from "@/lib/outreach/live";
import { isMonday, isRunMode, isStepId, targetWeekStart, weeklyEmail } from "@/lib/outreach/readiness";
import { runReadiness } from "@/lib/outreach/readiness-server";
import { PORTAL_URL } from "@/lib/portal-url";

// Vercel Cron, Saturdays at 20:00 UTC (12:00 Pacific in winter): Weekly Readiness for the next
// Monday to Friday. Runs every step for every live client (a fresh week has nothing stored, so
// "recheck" runs everything; verify checks only contacts not verified yet), saves each step as it
// finishes, then emails the admin (ADMIN_NOTIFY_EMAIL) the summary. Never emails clients, never
// pushes to Instantly.
// With ?mode= (the admin page's buttons, through readiness-kick.ts): that run only, for ?week=,
// ?client= and ?step=, and no email.
// Same CRON_SECRET check as the other crons.
export const dynamic = "force-dynamic";
export const maxDuration = 800;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Stop starting steps this long before maxDuration. */
const MARGIN_MS = 40_000;

export async function GET(request: NextRequest) {
  const started = Date.now();
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET is not configured." }, { status: 500 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (!isServiceRoleConfigured()) return NextResponse.json({ error: "Service role key is not configured." }, { status: 500 });
  const deadline = started + maxDuration * 1000 - MARGIN_MS;
  const params = request.nextUrl.searchParams;
  const mode = params.get("mode");

  if (mode) {
    if (!isRunMode(mode) || mode === "preflight") return NextResponse.json({ error: "Unknown mode." }, { status: 400 });
    const week = params.get("week");
    const client = params.get("client");
    const step = params.get("step");
    if (week && !isMonday(week)) return NextResponse.json({ error: "week must be a Monday (YYYY-MM-DD)." }, { status: 400 });
    if (client && !UUID.test(client)) return NextResponse.json({ error: "Unknown client." }, { status: 400 });
    if (mode === "step" && !isStepId(step)) return NextResponse.json({ error: "Unknown step." }, { status: 400 });
    const run = await cronLogged("readiness-run", (supabase) =>
      runReadiness(supabase, { mode, weekStart: week, clientId: client, step: isStepId(step) ? step : null, deadline }).then((r) => ({
        weekStart: r.weekStart,
        mode: r.mode,
        clients: r.rows.length,
        skipped: r.skipped,
        errors: r.errors,
      })),
    );
    return NextResponse.json(run);
  }

  const result = await cronLogged("readiness", async (supabase) => {
    const weekStart = targetWeekStart(localDate(started, EASTERN));
    const run = await runReadiness(supabase, { mode: "recheck", weekStart, deadline });
    const email = weeklyEmail({ weekStart, rows: run.rows, portalUrl: PORTAL_URL });
    const extra = [
      ...(run.skipped.length ? [`Not run before the time limit (Run check continues): ${run.skipped.join("; ")}.`] : []),
      ...(run.errors.length ? ["Errors:", ...run.errors.slice(0, 10).map((e) => `- ${e}`)] : []),
    ];
    const sent = await sendAdminEmail(email.subject, extra.length ? `${email.text}\n\n${extra.join("\n")}` : email.text);
    return {
      weekStart,
      clients: run.rows.length,
      ready: run.rows.filter((r) => r.overall === "Ready").length,
      skipped: run.skipped,
      errors: run.errors,
      emailed: sent.ok,
      emailError: sent.ok ? null : sent.reason,
    };
  });
  return NextResponse.json(result);
}
