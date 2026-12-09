import Link from "next/link";
import { StateIcon } from "@/app/admin/war-room/state-icon";
import { CARD, CARD_HEAD, COUNT, H2, NOTE, ROW, TABLE, TD, TD_NUM, THEAD_ROW, TH, TH_NUM } from "@/app/admin/war-room/ui";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { loadDailyCheck, type DailyRow } from "@/lib/outreach/daily-check-server";
import type { StripDay } from "@/lib/outreach/daily-check";
import type { CellState } from "@/lib/outreach/war-room";
import { createServiceClient } from "@/lib/supabase/admin";

// The Daily Check (CEO, 2026-12-08): one row per live client for today, from what the weekly push
// planned to what Instantly sent. All good, or a fix now and a lesson for the next Weekly Readiness.
// Computed when opened (no cron); opening or refreshing saves the day's row (daily_checks) for the
// lessons. Rules in lib/outreach/daily-check.ts. Changes nothing in a campaign or in Instantly.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const metadata = { title: "Daily Check" };

const eastern = (at: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", ...options }).format(new Date(at));
const longDay = (day: string) => new Intl.DateTimeFormat("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
const dayShort = (day: string) => new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

const DOT: Record<StripDay["verdict"], string> = { ok: "bg-[#2F6B4F]", watch: "bg-[#C98A1B]", problem: "bg-error", none: "bg-border" };

/** The last 5 sending days: a dot per day, coloured by its verdict, with planned vs sent on hover. */
function Strip({ days }: { days: StripDay[] }) {
  return (
    <span className="mt-[3px] flex items-center gap-[3px]" aria-label="Last 5 sending days">
      {days.map((d) => (
        <span key={d.day} title={`${dayShort(d.day)}: ${d.planned} planned, ${d.sent} sent${d.checkedAt ? ` · checked ${eastern(d.checkedAt, { weekday: "short", hour: "numeric", minute: "2-digit" })} ET` : " · not checked that day"}`} className={`inline-block h-[8px] w-[8px] rounded-full ${DOT[d.verdict]}`} />
      ))}
    </span>
  );
}

const verdictState = (r: DailyRow): CellState => (r.off ? "na" : r.result.verdict);

const SWAP_TEXT = { pushed: "Swap pushed", waiting: "Swap waits (day full or window closed)", corrected: "back with a new address", none: "no one left at the fund", handling: "being handled" } as const;

function Row({ r, isToday }: { r: DailyRow; isToday: boolean }) {
  const p = r.plan;
  const muted = r.off ? "text-secondary" : "";
  return (
    <>
      <tr className={ROW}>
        <td className={TD}>
          <Link prefetch={false} href={r.href} className="font-medium text-heading hover:underline">
            {r.company}
          </Link>
          <Strip days={r.strip} />
        </td>
        <td className={`${TD_NUM} ${muted}`} title={`${p.plannedNew} new (${p.plannedBy === "weekly" ? "the week's plan, stored by Weekly Readiness's push" : "no weekly plan stored for this week: planned = what was loaded"}) + ${p.followupsDue} follow-ups`}>
          {r.off ? "—" : `${p.plannedNew} + ${p.followupsDue} = ${p.total}`}
          {r.off ? null : <span className="text-secondary"> / {p.cap}</span>}
          {!r.off && p.plannedBy === "loaded" ? <span className="block text-[11px] text-secondary">planned = what was loaded</span> : null}
        </td>
        <td className={`${TD_NUM} ${muted}`}>
          {r.off ? "—" : p.loaded}
          {r.off ? null : <span className="block text-[11px] text-secondary">limit {r.limit ?? "unread"}</span>}
        </td>
        <td className={`${TD_NUM} ${muted}`}>
          {!isToday || r.off ? "—" : r.sent.sent}
          {isToday && r.sent.last ? <span className="block text-[11px] text-secondary">last {eastern(r.sent.last, { hour: "numeric", minute: "2-digit" })}</span> : null}
        </td>
        <td className={TD}>
          {r.bounces.length === 0 ? (
            <span className="text-secondary">{isToday ? "None" : "—"}</span>
          ) : (
            <ul>
              {r.bounces.map((b) => (
                <li key={b.id} className={b.swap === "waiting" ? "text-[#7A4E10]" : ""}>
                  {b.fund}: {SWAP_TEXT[b.swap]}
                  {b.swap === "pushed" && b.replacement ? ` (${b.replacement})` : ""}
                </li>
              ))}
            </ul>
          )}
        </td>
        <td className={TD}>
          <span className="inline-flex items-center gap-xs" title={r.inbox.detail}>
            <StateIcon state={r.inbox.state as CellState} size={14} /> {r.inbox.value}
          </span>
          <span className="mt-[2px] flex items-center gap-xs" title={r.running.detail}>
            <StateIcon state={r.running.state as CellState} size={14} /> {r.running.value}
          </span>
        </td>
        <td className={TD}>
          <span className="inline-flex items-center gap-xs font-medium text-heading">
            <StateIcon state={verdictState(r)} size={16} /> {r.off ?? r.result.label}
          </span>
        </td>
      </tr>
      {r.result.verdict !== "ok" ? (
        <tr>
          <td colSpan={7} className="px-md pb-[9px] pt-0 text-[13px]">
            <p>
              <span className="font-medium text-heading">Fix now:</span> {r.result.fixNow ?? "Nothing to do today."}
            </p>
            <p className="text-secondary">
              <span className="font-medium text-heading">For next weekly:</span> {r.result.lessons.length ? r.result.lessons.join("; ") : "nothing to change."}
            </p>
            {r.result.findings.length > 1 ? <p className={NOTE}>Also: {r.result.findings.slice(1).map((f) => f.what).join(" ")}</p> : null}
          </td>
        </tr>
      ) : null}
    </>
  );
}

export default async function DailyCheckPage() {
  if (!isServiceRoleConfigured()) {
    return <p className="rounded-card border border-border bg-surface px-lg py-lg text-body-sm text-secondary">The Daily Check needs the service role key.</p>;
  }
  await requireAdmin();
  const check = await loadDailyCheck(createServiceClient());
  const bad = check.rows.filter((r) => r.result.verdict !== "ok").length;
  return (
    <>
      <header className="mb-md flex flex-wrap items-end justify-between gap-md">
        <div>
          <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-secondary">
            {eastern(check.generatedAt, { weekday: "long", month: "short", day: "numeric" })} · {eastern(check.generatedAt, { hour: "numeric", minute: "2-digit" })} ET
          </p>
          <h1>{check.rows.length === 0 ? "No live client" : bad === 0 ? "All good today" : `${bad} of ${check.rows.length} ${check.rows.length === 1 ? "client needs" : "clients need"} a look`}</h1>
        </div>
        <Link href={`/admin/war-room/daily?at=${Date.parse(check.generatedAt)}`} prefetch={false} className="text-[13px] text-secondary underline-offset-2 hover:text-heading hover:underline">
          Refresh
        </Link>
      </header>
      {check.note ? <p className="mb-sm text-[13px] text-[#7A4E10]">{check.note}</p> : null}
      {check.errors.length ? (
        <p role="alert" className="mb-sm text-[13px] text-error">
          Couldn&apos;t load: {check.errors.join("; ")}
        </p>
      ) : null}
      <section className={CARD}>
        <div className={CARD_HEAD}>
          <h2 className={H2}>
            {check.isToday ? "Today" : "Next sending day"}, {longDay(check.day)}
            <span className={COUNT}>{check.rows.length}</span>
          </h2>
          <span className={NOTE}>Planned: new + follow-ups = total / the day&apos;s cap. Dots: the last 5 sending days.</span>
        </div>
        <div className="overflow-x-auto">
          <table className={TABLE}>
            <thead>
              <tr className={THEAD_ROW}>
                <th className={TH}>Client</th>
                <th className={TH_NUM}>Planned Today</th>
                <th className={TH_NUM}>Loaded in Instantly</th>
                <th className={TH_NUM}>Sent So Far</th>
                <th className={TH}>Bounces / Swaps</th>
                <th className={TH}>Inbox and Campaign</th>
                <th className={TH}>Verdict</th>
              </tr>
            </thead>
            <tbody>
              {check.rows.map((r) => (
                <Row key={r.id} r={r} isToday={check.isToday} />
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {check.historyNote ? <p className={`mt-sm ${NOTE}`}>{check.historyNote}</p> : null}
    </>
  );
}
