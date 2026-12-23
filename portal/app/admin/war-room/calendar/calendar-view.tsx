import Link from "next/link";
import { CARD, NOTE, chip } from "@/app/admin/war-room/ui";
import { monthOf, type CalCell, type DayTotal, type Pace } from "@/lib/outreach/ops-calendar";
import { saveCalendarAction } from "@/app/admin/war-room/actions";
import type { OpsCalendar } from "@/lib/outreach/ops-calendar-server";

// The operations calendar's grid: a month of Monday to Friday, every client or one. Server-rendered,
// no client script. A grey day doesn't send; amber is the Soft Launch, green is full pace; solid went out, tinted is planned.

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const dayNumber = (day: string) => String(Number(day.slice(8)));
const shortMonth = (day: string) => new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
const longDay = (day: string) => new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A client's off day in a word, for its line in the all-clients cell (the tooltip has the full reason). */
const SHORT: Record<string, string> = { weekend: "Weekend", holiday: "Holiday", off: "Off", "before-start": "Not started", break: "Break", paused: "Paused", "no-sends": "None sent" };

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

type Tone = Pace | "mixed" | null;

const BOX = "h-[14px] w-[14px] flex-none cursor-pointer accent-[rgb(var(--c-primary))] disabled:cursor-not-allowed disabled:opacity-50";
const NUMBER =
  "h-[20px] w-[40px] flex-none rounded-[4px] border border-border bg-surface px-[4px] text-right font-mono text-[11px] tabular-nums text-heading placeholder:text-secondary/60 focus:border-primary focus:outline-none disabled:cursor-not-allowed disabled:opacity-50";

/**
 * One client's controls for one day: sends or not, and the most emails that day (empty: the pace's
 * cap, shown faint). Plain form fields, read by saveCalendarAction with the state the page was drawn
 * with (`was`). A locked day shows them greyed with the reason; nothing of it is sent.
 */
function Controls({ clientId, company, cell, part }: { clientId: string; company: string; cell: CalCell; part: "on" | "cap" }) {
  const e = cell.edit;
  if (!e) return null;
  const key = `${clientId}|${cell.day}`;
  const locked = Boolean(e.lock);
  if (part === "on") {
    return (
      <>
        {locked ? null : <input type="hidden" name="was" value={`${key}|${e.on ? 1 : 0}|${e.own ?? ""}|${e.pace}`} />}
        <input type="checkbox" name={`on:${key}`} value="1" defaultChecked={e.on} disabled={locked} aria-label={`${company} sends on ${longDay(cell.day)}`} title={e.lock ?? `${company}: sends this day`} className={BOX} />
      </>
    );
  }
  return (
    <input
      type="number"
      name={`cap:${key}`}
      min={1}
      max={30}
      step={1}
      inputMode="numeric"
      defaultValue={e.own ?? ""}
      placeholder={e.pace ? String(e.pace) : ""}
      disabled={locked}
      aria-label={`${company}: most emails on ${longDay(cell.day)}`}
      title={e.lock ?? `Most emails this day. Empty: the pace (${e.pace}). It can only go below the pace.`}
      className={NUMBER}
    />
  );
}

/** A sending day's colours by pace: amber for the Soft Launch (15 a day), green for full pace (30). Solid: went out. Tinted: planned. */
const CHIP: Record<"soft" | "full" | "none", { sent: string; planned: string }> = {
  soft: { sent: "bg-warning text-surface", planned: "bg-warning/15 text-warning" },
  full: { sent: "bg-success text-surface", planned: "bg-success/15 text-success" },
  none: { sent: "bg-heading text-surface", planned: "bg-primary-tint text-primary-hover" },
};
const CELL: Record<"soft" | "full", string> = { soft: "bg-warning/[0.07]", full: "bg-success/[0.07]" };
/** A day nobody sends: grey, so the sending days stand out. */
const QUIET = "bg-secondary/[0.13]";

/** A day's number, as a chip: solid for what went out, tinted for what is planned, coloured by pace. */
function Count({ kind, value, tone = null }: { kind: "sent" | "planned"; value: number; tone?: Tone }) {
  const colours = CHIP[tone === "soft" || tone === "full" ? tone : "none"];
  return <span className={`rounded-[4px] px-[5px] py-[1px] font-mono tabular-nums ${kind === "sent" ? `font-medium ${colours.sent}` : colours.planned}`}>{value}</span>;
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
  const tone: Tone = mine ? mine.pace : total.pace;
  const fill = quiet ? QUIET : tone === "soft" || tone === "full" ? CELL[tone] : "";
  // A day some client can still be changed on: its lines show even when nobody sends (to turn a holiday on).
  const open = cal.clients.some((c) => c.cells[index]?.edit && !c.cells[index].edit?.lock);
  return (
    <td
      className={`h-[112px] w-1/5 border-l border-t border-border px-sm py-[6px] align-top first:border-l-0 ${fill} ${inMonth ? "" : "opacity-60"}`}
    >
      <div className="flex items-baseline justify-between gap-xs">
        <span className={`text-[12px] ${isToday ? "rounded-full bg-primary px-[7px] py-[1px] font-medium text-white" : inMonth ? "text-heading" : ""}`}>
          {inMonth ? dayNumber(day) : `${shortMonth(day)} ${dayNumber(day)}`}
          <span className="sr-only">
            {" "}
            {longDay(day)}
            {isToday ? " (today)" : ""}
            {mine ? `: ${cellText(mine, cal.today)}` : ""}
          </span>
        </span>
        {quiet ? null : (
          <span className="text-[15px] font-medium leading-none" title={mine ? cellText(mine, cal.today) : `${plural(total.total, "email")} across ${plural(total.sending, "client")}: ${plural(total.firsts, "new investor")}, ${plural(total.followups, "follow-up")}`}>
            <Count kind={mine ? (mine.kind === "sent" ? "sent" : "planned") : kind} value={shownTotal} tone={tone} />
          </span>
        )}
      </div>
      {why ? <p className="mt-[6px] text-[12px] leading-snug text-secondary">{why}</p> : null}
      {mine ? (
        <>
          {mine.kind === "off" ? null : (
            <p className="mt-[6px] text-[12px] leading-snug text-secondary">
              {mine.total === 0 && mine.kind === "planned" ? "Nothing due" : `${mine.firsts} new · ${plural(mine.followups, "follow-up")}`}
              {mine.kind === "planned" && mine.cap && !mine.edit ? <span className="block">up to {mine.cap} a day</span> : null}
              {mine.sentSoFar !== undefined ? <span className="block">{mine.sentSoFar} sent so far</span> : null}
            </p>
          )}
          {mine.edit && only ? (
            <p className="mt-[6px] flex items-center gap-[6px] text-[12px] text-secondary" title={mine.edit.lock ?? undefined}>
              <Controls clientId={only.id} company={only.company} cell={mine} part="on" />
              <span>Sends, up to</span>
              <Controls clientId={only.id} company={only.company} cell={mine} part="cap" />
            </p>
          ) : null}
        </>
      ) : total.why && !open ? null : (
        <ul className="mt-[6px] flex flex-col gap-[3px] text-[12px] leading-snug">
          {cal.clients.map((c) => {
            const cell = c.cells[index];
            return (
              <li key={c.id} className="flex items-center gap-[5px]" title={`${c.company}: ${cellText(cell, cal.today)}`}>
                <span className="sr-only">{cellText(cell, cal.today)}: </span>
                <Controls clientId={c.id} company={c.company} cell={cell} part="on" />
                <span className="min-w-0 flex-1 truncate text-secondary">{c.company}</span>
                {cell.kind === "off" ? <span className="flex-none text-[11px] text-secondary/80">{SHORT[cell.reason ?? ""] ?? "–"}</span> : <Count kind={cell.kind} value={cell.total} tone={cell.pace} />}
                <Controls clientId={c.id} company={c.company} cell={cell} part="cap" />
              </li>
            );
          })}
        </ul>
      )}
    </td>
  );
}

export function CalendarView({ cal, clientId, saved, error }: { cal: OpsCalendar; clientId?: string; saved?: string; error?: string }) {
  const editable = cal.clients.some((c) => c.cells.some((cell) => cell.edit && !cell.edit.lock));
  const only = cal.clients.find((c) => c.id === clientId) ?? null;
  const summary = only ? only.summary : cal.summary;
  // Every client with the same note (a shared break): said once.
  const noted = cal.clients.filter((c) => c.note);
  const shared = noted.length > 1 && noted.length === cal.clients.length && new Set(noted.map((c) => c.note)).size === 1;
  const notes = shared ? `All clients: ${noted[0].note}` : noted.map((c) => `${c.company}: ${c.note}`).join("; ");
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
        <span className="font-mono tabular-nums text-heading">{summary.sent}</span> sent · <Count kind="planned" value={summary.planned} /> planned ·{" "}
        {plural(summary.sendingDays, "sending day")}
        {only?.note ? <span className="text-secondary"> · {only.note}</span> : null}
        {!only && notes ? <span className="text-secondary"> · {notes}</span> : null}
      </p>

      {cal.errors.length ? (
        <p role="alert" className="mb-sm text-[13px] text-error">
          Couldn&apos;t load: {cal.errors.join("; ")}
        </p>
      ) : null}

      {saved ? (
        <p role="status" className="mb-sm rounded-[8px] border border-success/30 bg-success/10 px-md py-xs text-[13px] text-success">
          {saved}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mb-sm rounded-[8px] border border-error/30 bg-error/10 px-md py-xs text-[13px] text-error">
          {error}
        </p>
      ) : null}

      {/* Keyed by what was drawn: another month or client, or a fresh read after a Save, starts the fields again, so nothing typed for one client is ever left in another's boxes. */}
      <form key={`${cal.month}|${only?.id ?? "all"}|${cal.generatedAt}`} action={saveCalendarAction}>
      <input type="hidden" name="m" value={cal.month} />
      {only ? <input type="hidden" name="client" value={only.id} /> : null}
      {editable ? (
        <div className="mb-sm flex flex-wrap items-center gap-sm">
          <button type="submit" className="rounded-[8px] bg-primary px-md py-[6px] text-[13px] font-medium text-white hover:bg-primary-hover">
            Save changes
          </button>
          <span className="text-[12px] text-secondary">Tick a day on or off per client, and set the most emails for a day (empty: the pace). A day can be changed until 09:55 UTC that morning.</span>
        </div>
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
      </form>

      <ul aria-label="Colours" className="mt-sm flex flex-wrap items-center gap-x-md gap-y-xs text-[12px] text-secondary">
        <li className="flex items-center gap-xs">
          <span aria-hidden className={`inline-block h-[14px] w-[22px] rounded-[3px] border border-border ${QUIET}`} /> No sending
        </li>
        <li className="flex items-center gap-xs">
          <Count kind="sent" value={15} tone="soft" /> <Count kind="planned" value={15} tone="soft" /> Soft Launch, up to 15 a day
        </li>
        <li className="flex items-center gap-xs">
          <Count kind="sent" value={30} tone="full" /> <Count kind="planned" value={30} tone="full" /> Full pace, up to 30 a day
        </li>
        <li>Solid: went out. Tinted: planned.</li>
      </ul>
      <p className={`mt-xs max-w-[860px] ${NOTE}`}>
        Planned numbers are an estimate: follow-ups due and new investors within each day&apos;s cap (replies stop follow-ups, and Instantly picks the order). Emails held by a break, an off day or a holiday go on the first days that send,
        follow-ups first. A day&apos;s total is grey-blue when its clients run at different paces. Weekends never send and aren&apos;t shown. What is set here is what every sending job reads: the Send Day Guard, the evening push, Instantly&apos;s daily limit, This Week, Weekly Readiness and the client&apos;s plan.
      </p>
    </>
  );
}
