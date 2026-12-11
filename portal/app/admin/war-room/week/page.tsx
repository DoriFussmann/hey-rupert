import Link from "next/link";
import { WeekGrid } from "@/app/admin/war-room/week/week-grid";
import { chip } from "@/app/admin/war-room/ui";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { loadThisWeek } from "@/lib/outreach/send-day-guard-server";
import { createServiceClient } from "@/lib/supabase/admin";

// This Week (CEO, 2026-12-11): every live client's Monday to Friday, this week or next, each day on
// or off with its planned emails. Rupert switches a day off (or back on) and Submits; the Send Day
// Guard acts on it at 10:00 UTC that day. Rules in lib/outreach/send-day-guard.ts, data and Submit in
// send-day-guard-server.ts. Changes nothing in Instantly itself.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const metadata = { title: "This Week" };

const longDay = (day: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

export default async function ThisWeekPage({ searchParams }: { searchParams: { week?: string } }) {
  if (!isServiceRoleConfigured()) {
    return <p className="rounded-card border border-border bg-surface px-lg py-lg text-body-sm text-secondary">This Week needs the service role key.</p>;
  }
  await requireAdmin();
  const which = searchParams.week === "next" ? "next" : "this";
  const week = await loadThisWeek(createServiceClient(), which);
  return (
    <>
      <header className="mb-md flex flex-wrap items-end justify-between gap-md">
        <div>
          <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-secondary">This Week · Send Day Guard</p>
          <h1>
            {which === "next" ? "Next Week" : "This Week"} · {longDay(week.days[0])} – {longDay(week.days[4])}
          </h1>
        </div>
        <nav aria-label="Week" className="flex gap-xs">
          <Link prefetch={false} href="/admin/war-room/week" aria-current={which === "this" ? "page" : undefined} className={chip(which === "this")}>
            This week
          </Link>
          <Link prefetch={false} href="/admin/war-room/week?week=next" aria-current={which === "next" ? "page" : undefined} className={chip(which === "next")}>
            Next week
          </Link>
        </nav>
      </header>
      <p className="mb-sm max-w-[860px] text-[13px] text-secondary">
        Untick a day to send nothing for that client that day; tick a holiday to send anyway. Nothing changes until Submit. The Send Day Guard pauses the client&apos;s campaigns on an off day at 10:00 UTC
        (5 am ET, 2 am PT) and starts them again the next sending day, so a day can be changed until 09:55 UTC that day, even after its leads were loaded. Leads already in Instantly stay there: Instantly sends them on the
        following days within each day&apos;s limit. A day set here wins over Weekly Readiness step 3.
      </p>
      {week.tableNote ? (
        <p role="alert" className="mb-sm text-[13px] text-[#7A4E10]">
          {week.tableNote}
        </p>
      ) : null}
      {week.errors.length ? (
        <p role="alert" className="mb-sm text-[13px] text-error">
          Couldn&apos;t load: {week.errors.join("; ")}
        </p>
      ) : null}
      <WeekGrid key={week.weekStart} week={week} />
    </>
  );
}
