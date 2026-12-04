import Link from "next/link";
import { ReadinessGrid, type ReadinessViewRow } from "@/app/admin/readiness/readiness-grid";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { EASTERN, localDate } from "@/lib/outreach/live";
import { byOverall, currentWeekStart, dayLabel, isMonday, lockMessage, monthDay, overallOf, targetWeekStart, weekHolidays } from "@/lib/outreach/readiness";
import { latestReadinessWeek, loadReadinessRows, readinessRunInProgress, readinessScope } from "@/lib/outreach/readiness-server";
import { createServiceClient } from "@/lib/supabase/admin";

// Weekly Readiness: per live client, whether next week's (Mon–Fri) campaign is ready. Results are
// stored step by step (lib/outreach/readiness-server.ts) by the Saturday run, the Monday pre-flight
// and the buttons here; this page only reads them. Rules: lib/outreach/readiness.ts.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const metadata = { title: "Weekly Readiness" };

type Row = Record<string, unknown>;

const eastern = (at: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(at));

export default async function ReadinessPage({ searchParams }: { searchParams: { week?: string } }) {
  if (!isServiceRoleConfigured()) {
    return <p className="rounded-card border border-border bg-surface px-lg py-lg text-body-sm text-secondary">Weekly Readiness needs the service role key.</p>;
  }
  await requireAdmin();
  const supabase = createServiceClient();
  const today = localDate(Date.now(), EASTERN);
  const thisWeek = currentWeekStart(today);
  const nextWeek = targetWeekStart(today);
  const latest = await latestReadinessWeek(supabase);
  const requested = searchParams.week && isMonday(searchParams.week) ? searchParams.week : null;
  const weekStart = requested ?? (latest && latest >= thisWeek ? latest : nextWeek);

  const [scope, stored, runs, busy] = await Promise.all([
    readinessScope(supabase),
    loadReadinessRows(supabase, weekStart),
    supabase.from("cron_runs").select("job, started_at, finished_at, ok, detail").in("job", ["readiness", "readiness-run", "readiness-preflight"]).order("started_at", { ascending: false }).limit(30),
    readinessRunInProgress(supabase),
  ]);
  const errors = [scope.error, stored.error].filter((e): e is string => Boolean(e));
  const lastOf = (job: string) => ((runs.data ?? []) as Row[]).find((r) => r.job === job) ?? null;
  const weekly = lastOf("readiness");
  const preflight = lastOf("readiness-preflight");
  const detailWeek = (run: Row | null) => {
    const d = run?.detail as { weekStart?: unknown } | null | undefined;
    return typeof d?.weekStart === "string" ? d.weekStart : null;
  };
  // The same 15-minute lock the buttons and the cron obey: a killed run stops showing as running after it.
  const running = busy ? lockMessage(busy) : null;

  const rows: ReadinessViewRow[] = scope.clients.map((c) => {
    const row = stored.rows.find((r) => r.clientId === c.id);
    const steps = row?.steps ?? {};
    const startDay = c.campaign.send_start_day ? String(c.campaign.send_start_day) : null;
    return {
      clientId: c.id,
      company: c.company,
      href: `/admin/clients/${c.id}/analytics`,
      startLine: startDay && startDay > today ? `Starts ${dayLabel(startDay)}` : "Live",
      steps,
      overall: overallOf(steps),
      updatedAt: row?.updatedAt ?? null,
    };
  });
  const sorted = byOverall(rows);
  const ready = rows.filter((r) => r.overall === "Ready").length;
  const updated = rows.map((r) => r.updatedAt).filter((v): v is string => Boolean(v)).sort().pop() ?? null;
  const holidays = weekHolidays(weekStart);

  return (
    <>
      <header className="mb-lg flex flex-wrap items-end justify-between gap-md">
        <div>
          <p className="text-label uppercase tracking-label text-secondary">Weekly Readiness · week of {monthDay(weekStart)}</p>
          <h1 className="mt-xs text-h1 font-light">
            {rows.length === 0 ? "No campaign is live." : `${ready} of ${rows.length} ${rows.length === 1 ? "client is" : "clients are"} ready.`}
          </h1>
          <p className="mt-xs text-[13px] text-secondary">
            Saturday run: {weekly?.started_at ? `${eastern(String(weekly.started_at))} ET, for the week of ${detailWeek(weekly) ? monthDay(detailWeek(weekly)!) : "?"}` : "no run recorded"}
            {" · "}Pre-flight: {preflight?.started_at ? `${eastern(String(preflight.started_at))} ET` : "no run recorded"}
            {" · "}This week updated: {updated ? `${eastern(updated)} ET` : "never"}
          </p>
          {holidays.length ? <p className="mt-xs text-[13px] text-[#7A4E10]">Holidays this week: {holidays.map((h) => `${dayLabel(h.day)}, ${h.name}`).join("; ")}.</p> : null}
        </div>
        <nav aria-label="Week" className="flex gap-md text-body-sm">
          <Link href={`/admin/readiness?week=${thisWeek}`} prefetch={false} className={weekStart === thisWeek ? "text-heading" : "text-primary hover:text-primary-hover"}>
            This week
          </Link>
          <Link href={`/admin/readiness?week=${nextWeek}`} prefetch={false} className={weekStart === nextWeek ? "text-heading" : "text-primary hover:text-primary-hover"}>
            Next week
          </Link>
          <Link href={`/admin/readiness?week=${weekStart}`} prefetch={false} className="text-primary hover:text-primary-hover">
            Refresh
          </Link>
        </nav>
      </header>

      {errors.length ? (
        <p role="alert" className="mb-md rounded-card border border-error/40 bg-surface px-lg py-sm text-body-sm text-error">
          Couldn&apos;t load: {errors.join("; ")}
        </p>
      ) : null}

      <ReadinessGrid rows={sorted} weekStart={weekStart} running={running} />
    </>
  );
}
