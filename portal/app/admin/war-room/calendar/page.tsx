import Link from "next/link";
import { CARD, NOTE, chip } from "@/app/admin/war-room/ui";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { monthOf, type CalCell, type DayTotal } from "@/lib/outreach/ops-calendar";
import { loadOpsCalendar, type OpsCalendar } from "@/lib/outreach/ops-calendar-server";
import { createServiceClient } from "@/lib/supabase/admin";

// The operations calendar (CEO, 2026-12-22): a month of sending, in total and per client. Past days
// are what went out; today and later days are what is set to go. Which days send, and why not, is the
// one calendar rule (lib/outreach/live.ts dayStatus), so this grid, This Week, Weekly Readiness and
// the Overview's week agree. Rules in lib/outreach/ops-calendar.ts, data in ops-calendar-server.ts.
// Reads only.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const metadata = { title: "Calendar" };

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const dayNumber = (day: string) => String(Number(day.slice(8)));
const shortMonth = (day: string) => new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
const longDay = (day: string) => new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A cell's emails in words, for the tooltip and screen readers. */
function cellText(c: CalCell, today: string): string {
  if (c.kind === "off") return c.why ?? "Nothing goes out";
  const parts = `${plural(c.firsts, "new investor")}, ${plural(c.followups, "follow-up")}`;
  if (c.kind === "sent") return `${plural(c.total, "email")} sent: ${parts}`;
  const cap = c.cap ? ` (up to ${c.cap} a day)` : "";
  if (c.day === today) return `${plural(c.total, "email")} set for today${cap}: ${parts}. ${c.sentSoFar ?? 0} sent so far.`;
  return `${plural(c.total, "email")} planned${cap}: ${parts}`;
}

function href(month: string, client: string | null) {
  const q = new URLSearchParams({ m: month });
  if (client) q.set("client", client);
  return `/admin/war-room/calendar?${q.toString()}`;
}

/** A day's number: solid for what went out, blue for what is planned. */
function Count({ kind, value }: { kind: "sent" | "planned"; value: number }) {
  return <span className={`font-mono tabular-nums ${kind === "sent" ? "text-heading" : "text-primary"}`}>{value}</span>;
}

function DayCell({ cal, index, total, only }: { cal: OpsCalendar; index: number; total: DayTotal; only: OpsCalendar["clients"][number] | null }) {
  const day = total.day;
  const inMonth = monthOf(day) === cal.month;
  const isToday = day === cal.today;
  const kind = day < cal.today ? "sent" : "planned";
  const mine = only ? only.cells[index] : null;
  const shownTotal = mine ? mine.total : total.total;
  const quiet = mine ? mine.kind === "off" : total.sending === 0;
  const why = mine ? mine.why : total.why;
  return (
    <td
      aria-label={longDay(day)}
      className={`h-[104px] w-1/5 border-l border-t border-border px-sm py-[6px] align-top first:border-l-0 ${inMonth ? "" : "bg-background/60 text-secondary/70"} ${quiet && inMonth ? "bg-background/40" : ""}`}
    >
      <div className="flex items-baseline justify-between gap-xs">
        <span className={`text-[12px] ${isToday ? "rounded-full bg-primary px-[7px] py-[1px] font-medium text-white" : inMonth ? "text-heading" : ""}`}>
          {inMonth ? dayNumber(day) : `${shortMonth(day)} ${dayNumber(day)}`}
          {isToday ? <span className="sr-only"> (today)</span> : null}
        </span>
        {quiet ? null : (
          <span className="text-[15px] font-medium leading-none" title={mine ? cellText(mine, cal.today) : `${plural(total.total, "email")} across ${plural(total.sending, "client")}: ${plural(total.firsts, "new investor")}, ${plural(total.followups, "follow-up")}`}>
            <Count kind={mine ? (mine.kind === "sent" ? "sent" : "planned") : kind} value={shownTotal} />
          </span>
        )}
      </div>
      {why ? <p className="mt-[6px] text-[12px] leading-snug text-secondary">{why}</p> : null}
      {mine ? (
        mine.kind === "off" ? null : (
          <p className="mt-[6px] text-[12px] leading-snug text-secondary">
            {mine.firsts} new · {plural(mine.followups, "follow-up")}
            {mine.kind === "planned" && mine.cap ? <span className="block">up to {mine.cap} a day</span> : null}
            {mine.sentSoFar !== undefined ? <span className="block">{mine.sentSoFar} sent so far</span> : null}
          </p>
        )
      ) : total.why ? null : (
        <ul className="mt-[6px] flex flex-col gap-[1px] text-[12px] leading-snug">
          {cal.clients.map((c) => {
            const cell = c.cells[index];
            return (
              <li key={c.id} className="flex items-baseline justify-between gap-xs" title={`${c.company}: ${cellText(cell, cal.today)}`}>
                <span className="min-w-0 truncate text-secondary">{c.company}</span>
                {cell.kind === "off" ? <span className="flex-none text-[11px] text-secondary/80">{cell.reason === "break" ? "Break" : cell.reason === "no-sends" ? "None sent" : (cell.why ?? "–")}</span> : <Count kind={cell.kind} value={cell.total} />}
              </li>
            );
          })}
        </ul>
      )}
    </td>
  );
}

export default async function OpsCalendarPage({ searchParams }: { searchParams: { m?: string; client?: string } }) {
  if (!isServiceRoleConfigured()) {
    return <p className="rounded-card border border-border bg-surface px-lg py-lg text-body-sm text-secondary">The calendar needs the service role key.</p>;
  }
  await requireAdmin();
  const cal = await loadOpsCalendar(createServiceClient(), searchParams.m);
  const only = cal.clients.find((c) => c.id === searchParams.client) ?? null;
  const summary = only ? only.summary : cal.summary;
  return (
    <>
      <header className="mb-md flex flex-wrap items-end justify-between gap-md">
        <div>
          <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-secondary">Operations Calendar</p>
          <h1>{cal.label}</h1>
        </div>
        <nav aria-label="Month" className="flex items-center gap-xs">
          {cal.prev ? (
            <Link prefetch={false} href={href(cal.prev, only?.id ?? null)} className={chip(false)}>
              ← Earlier
            </Link>
          ) : null}
          <Link prefetch={false} href={href(monthOf(cal.today), only?.id ?? null)} aria-current={cal.month === monthOf(cal.today) ? "page" : undefined} className={chip(cal.month === monthOf(cal.today))}>
            This month
          </Link>
          {cal.next ? (
            <Link prefetch={false} href={href(cal.next, only?.id ?? null)} className={chip(false)}>
              Later →
            </Link>
          ) : null}
        </nav>
      </header>

      <nav aria-label="Client" className="mb-sm flex flex-wrap gap-xs">
        <Link prefetch={false} href={href(cal.month, null)} aria-current={only ? undefined : "page"} className={chip(!only)}>
          All clients
        </Link>
        {cal.clients.map((c) => (
          <Link key={c.id} prefetch={false} href={href(cal.month, c.id)} aria-current={only?.id === c.id ? "page" : undefined} className={chip(only?.id === c.id)}>
            {c.company}
          </Link>
        ))}
      </nav>

      <p className="mb-sm text-[13px] text-[#2D2D2D]">
        <span className="font-mono tabular-nums text-heading">{summary.sent}</span> sent · <span className="font-mono tabular-nums text-primary">{summary.planned}</span> planned ·{" "}
        {plural(summary.sendingDays, "sending day")}
        {only?.note ? <span className="text-secondary"> · {only.note}</span> : null}
        {!only && cal.clients.some((c) => c.note) ? <span className="text-secondary"> · {cal.clients.filter((c) => c.note).map((c) => `${c.company}: ${c.note}`).join("; ")}</span> : null}
      </p>

      {cal.errors.length ? (
        <p role="alert" className="mb-sm text-[13px] text-error">
          Couldn&apos;t load: {cal.errors.join("; ")}
        </p>
      ) : null}

      <section className={CARD} aria-label={`${cal.label}, ${only ? only.company : "all clients"}`}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] table-fixed border-collapse text-left">
            <thead>
              <tr className="bg-background text-[11px] font-medium uppercase tracking-[0.06em] text-secondary">
                {WEEKDAYS.map((d) => (
                  <th key={d} scope="col" className="border-l border-border px-sm py-[7px] font-medium first:border-l-0">
                    {d}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {cal.weeks.map((week, w) => (
                <tr key={week[0]}>
                  {week.map((day, d) => (
                    <DayCell key={day} cal={cal} index={w * 5 + d} total={cal.totals[w * 5 + d]} only={only} />
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <p className={`mt-sm max-w-[860px] ${NOTE}`}>
        <span className="font-mono text-heading">Dark</span> numbers are emails that went out. <span className="font-mono text-primary">Blue</span> numbers are planned: follow-ups due and new investors within each day&apos;s cap, an estimate
        (replies stop follow-ups, and Instantly picks the order). Emails held by a break, an off day or a holiday go on the first days that send, follow-ups first. Weekends never send and aren&apos;t shown. To turn a day off or on, use{" "}
        <Link prefetch={false} href="/admin/war-room/week" className="text-primary hover:underline">
          This Week
        </Link>
        .
      </p>
    </>
  );
}
