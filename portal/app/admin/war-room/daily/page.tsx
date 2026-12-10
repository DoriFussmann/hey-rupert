import Link from "next/link";
import { readiness } from "@/app/admin/war-room/next-day";
import { StateIcon } from "@/app/admin/war-room/state-icon";
import { CARD, CARD_HEAD, COUNT, H2, NOTE, ROW, TABLE, TD, TD_NUM, THEAD_ROW, TH, TH_NUM } from "@/app/admin/war-room/ui";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { loadDailyCheck, type DailyRow } from "@/lib/outreach/daily-check-server";
import type { StripDay } from "@/lib/outreach/daily-check";
import type { CellState } from "@/lib/outreach/war-room";
import { createServiceClient } from "@/lib/supabase/admin";

// The Daily Check (CEO, 2026-12-08; redesigned Dec 10): Today on the left (so far while sending runs,
// the day's summary once the window closes) and the next sending day on the right. Under them, per
// client, what the weekly push planned against what Instantly sent, with a fix now and a lesson for
// the next Weekly Readiness.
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

const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const clock = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m || 0).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
};

/** How far through the sending window `now` is, 0 to 1, on the window's own clock. */
function windowShare(generatedAt: string, from: string, to: string) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(generatedAt)).split(":").map(Number);
  const mins = (t: string) => t.split(":").map(Number).reduce((h, m) => h * 60 + m);
  const now = parts[0] * 60 + parts[1];
  return Math.max(0, Math.min(1, (now - mins(from)) / Math.max(1, mins(to) - mins(from))));
}

export default async function DailyCheckPage() {
  if (!isServiceRoleConfigured()) {
    return <p className="rounded-card border border-border bg-surface px-lg py-lg text-body-sm text-secondary">The Daily Check needs the service role key.</p>;
  }
  await requireAdmin();
  const check = await loadDailyCheck(createServiceClient());
  const rows = [...check.rows].sort((a, b) => a.company.localeCompare(b.company));
  const live = rows.filter((r) => !r.off);
  const bad = check.rows.filter((r) => r.result.verdict !== "ok").length;
  const closed = check.isToday && live.length > 0 && live.every((r) => r.window.closed);
  const planned = live.reduce((n, r) => n + r.plan.total, 0);
  const sent = live.reduce((n, r) => n + r.sent.sent, 0);
  const notReady = rows.filter((r) => !readiness(r.next, r.running).ok).length;
  const next = rows.map((r) => r.next?.day).filter((d): d is string => Boolean(d)).sort()[0] ?? null;
  const nextRows = rows.filter((r) => r.next && r.next.day === next);
  const nextTotal = nextRows.reduce((n, r) => n + (r.next ? r.next.firsts + r.next.followups : 0), 0);
  const nextNew = nextRows.reduce((n, r) => n + (r.next?.firsts ?? 0), 0);
  const window = live[0]?.window ?? rows[0]?.window ?? { from: "09:00", to: "17:00", closed: false };
  const share = check.isToday ? windowShare(check.generatedAt, window.from, window.to) : 0;

  const todayLine = !check.isToday
    ? "No sending today."
    : closed
      ? bad === 0
        ? "Today went out as planned."
        : `${plural(bad, "client")} ${bad === 1 ? "needs" : "need"} a look today.`
      : `Today so far: ${sent} of ${planned} sent.`;
  const nextLine = next ? (notReady === 0 ? "The next sending day is set." : `${plural(notReady, "client")} not ready yet for the next sending day.`) : "";

  return (
    <>
      <header className="mb-md flex flex-wrap items-end justify-between gap-md">
        <div>
          <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-secondary">
            Daily Check · {eastern(check.generatedAt, { weekday: "long", month: "short", day: "numeric" })} · {eastern(check.generatedAt, { hour: "numeric", minute: "2-digit" })} ET
          </p>
          <h1>{rows.length === 0 ? "No live client" : `${todayLine} ${nextLine}`}</h1>
        </div>
        <Link href={`/admin/war-room/daily?at=${Date.parse(check.generatedAt)}`} prefetch={false} className="text-[13px] text-secondary underline-offset-2 hover:text-heading hover:underline">
          Refresh
        </Link>
      </header>
      {check.errors.length ? (
        <p role="alert" className="mb-sm text-[13px] text-error">
          Couldn&apos;t load: {check.errors.join("; ")}
        </p>
      ) : null}

      <div className="flex flex-wrap items-start gap-md">
        <section aria-labelledby="today" className={`min-w-0 flex-[1_1_520px] ${CARD}`}>
          <div className="border-b border-border px-md py-sm">
            <div className="flex flex-wrap items-center gap-sm">
              <h2 id="today" className="text-[17px] text-heading">
                Today · {dayShort(check.today)}
              </h2>
              {check.isToday ? (
                <span className={`rounded-full px-[10px] py-[2px] text-[12px] ${closed ? "bg-primary-tint text-[#2F5A3F]" : "bg-[#EAF1F7] text-[#3E5A73]"}`}>
                  {closed ? `Day closed at ${clock(window.to)} ET` : `Sending until ${clock(window.to)} ET`}
                </span>
              ) : null}
            </div>
            {check.isToday ? (
              <p className={`mt-[2px] ${NOTE}`}>
                {sent} sent · {live.reduce((n, r) => n + r.split.opened, 0)} opened · {plural(live.reduce((n, r) => n + r.split.bounced, 0), "bounce")}
              </p>
            ) : null}
          </div>
          {!check.isToday ? (
            <p className="px-md py-md text-[13px] text-[#2D2D2D]">{check.note}</p>
          ) : closed ? (
            <div className="overflow-x-auto">
              <table className={`${TABLE} min-w-[520px]`}>
                <thead>
                  <tr className={THEAD_ROW}>
                    <th scope="col" className={TH}>Client</th>
                    <th scope="col" className={TH}>Sent</th>
                    <th scope="col" className={TH}>New</th>
                    <th scope="col" className={TH}>Follow-Ups</th>
                    <th scope="col" className={TH}>Opened</th>
                    <th scope="col" className={TH}>Bounced</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className={ROW}>
                      <th scope="row" className={`${TD} text-left font-medium`}>
                        <Link prefetch={false} href={r.href} className="text-heading hover:text-primary">{r.company}</Link>
                      </th>
                      <td className={TD}>{r.off ? r.off : `${r.sent.sent} of ${r.plan.total}`}</td>
                      <td className={TD}>{r.off ? "–" : r.split.firsts}</td>
                      <td className={TD}>{r.off ? "–" : r.split.followups}</td>
                      <td className={TD}>{r.off ? "–" : r.split.opened}</td>
                      <td className={`${TD} ${r.split.bounced ? "text-[#7A4E10]" : ""}`}>{r.off ? "–" : r.split.bounced}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <ul className="flex flex-col gap-sm px-md py-md">
              {rows.map((r) => {
                const total = r.plan.total;
                const expected = Math.floor(total * share);
                const behind = !r.off && total > 0 && r.sent.sent < expected - 2;
                const width = total ? Math.min(100, Math.round((r.sent.sent / total) * 100)) : 0;
                return (
                  <li key={r.id} className="text-[13px]">
                    <div className="flex flex-wrap justify-between gap-sm">
                      <Link prefetch={false} href={r.href} className="font-medium text-heading hover:text-primary">{r.company}</Link>
                      <span className={behind ? "text-[#7A4E10]" : "text-secondary"}>
                        {r.off ? r.off : `${r.sent.sent} of ${total} sent · ${behind ? "behind pace" : "on pace"}`}
                        {r.sent.last ? ` · last ${eastern(r.sent.last, { hour: "numeric", minute: "2-digit" })}` : ""}
                      </span>
                    </div>
                    <div className="mt-[5px] h-[6px] rounded-full bg-border/60" aria-hidden>
                      <div className={`h-[6px] rounded-full ${behind ? "bg-warning" : "bg-primary"}`} style={{ width: `${width}%` }} />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {check.isToday && check.rows.some((r) => r.result.verdict !== "ok") ? (
            <div className="border-t border-border px-md py-sm text-[13px]">
              <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-secondary">Worth knowing</p>
              <ul className="mt-xs flex flex-col gap-xs">
                {check.rows
                  .filter((r) => r.result.verdict !== "ok")
                  .map((r) => (
                    <li key={r.id}>
                      <span className="font-medium text-heading">{r.company}:</span> {r.result.label}. {r.result.fixNow ?? ""}
                    </li>
                  ))}
              </ul>
            </div>
          ) : null}
        </section>

        <section aria-labelledby="next" className={`min-w-0 flex-[1_1_520px] ${CARD}`}>
          <div className="border-b border-border px-md py-sm">
            <div className="flex flex-wrap items-center gap-sm">
              <h2 id="next" className="text-[17px] text-heading">Next Sending Day{next ? ` · ${dayShort(next)}` : ""}</h2>
              <span className="rounded-full bg-[#EAF1F7] px-[10px] py-[2px] text-[12px] text-[#3E5A73]">
                {clock(window.from)}–{clock(window.to)} ET
              </span>
            </div>
            <p className={`mt-[2px] ${NOTE}`}>
              {nextTotal} planned · {plural(nextNew, "new investor")} · {plural(nextTotal - nextNew, "follow-up")}
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className={`${TABLE} min-w-[520px]`}>
              <thead>
                <tr className={THEAD_ROW}>
                  <th scope="col" className={TH}>Client</th>
                  <th scope="col" className={TH}>Planned</th>
                  <th scope="col" className={TH}>New</th>
                  <th scope="col" className={TH}>Follow-Ups</th>
                  <th scope="col" className={TH}>Ready?</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const n = r.next;
                  const ready = readiness(n, r.running);
                  return (
                    <tr key={r.id} className={ROW}>
                      <th scope="row" className={`${TD} text-left font-medium`}>
                        <Link prefetch={false} href={r.href} className="text-heading hover:text-primary">{r.company}</Link>
                        {n && n.day !== next ? <span className={`block ${NOTE}`}>{dayShort(n.day)}</span> : null}
                      </th>
                      <td className={TD}>{n ? `${n.firsts + n.followups} of ${n.cap}` : "–"}</td>
                      <td className={TD}>{n ? n.firsts : "–"}</td>
                      <td className={TD}>{n ? n.followups : "–"}</td>
                      <td className={`${TD} ${ready.ok ? "text-[#2F5A3F]" : "text-[#7A4E10]"}`}>{ready.text}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="border-t border-border px-md py-sm text-[13px] text-[#2D2D2D]">
            <p className="text-[11px] font-medium uppercase tracking-[0.06em] text-secondary">Before it starts</p>
            <p className="mt-xs">The pre-send check runs tonight and emails its report; this page shows the result once it&apos;s done.</p>
            {rows
              .filter((r) => r.planNote)
              .map((r) => (
                <p key={r.id} className="mt-xs">
                  <span className="font-medium text-heading">{r.company}:</span> {r.planNote}
                </p>
              ))}
          </div>
        </section>
      </div>

      <details className="mt-md">
        <summary className="cursor-pointer text-[13px] text-secondary hover:text-heading">
          Planned against Instantly, with fixes and lessons ({check.isToday ? "today" : dayShort(check.day)})
        </summary>
        <section className={`mt-sm ${CARD}`}>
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
      </details>
    </>
  );
}
