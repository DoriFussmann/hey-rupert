// The operations calendar (CEO, 2026-12-22): a month of sending, every live client on one grid.
// Past days show what went out (the email_sent events); today and later days show what is set to go
// (war-room.ts forecastDays). Which days send, and why not, is live.ts dayStatus: the one calendar
// rule every sending view reads. Pure: the loader is ops-calendar-server.ts, the page
// app/admin/war-room/calendar.

import { DAY_CAP_MAX, DAY_CAP_MIN, addDays, breakDayText, dayReasonText, dayStatus, isWeekendDay, type DayReason, type SendDayHolds } from "./live.ts";
import { cellLock, dayName, sendsOn } from "./send-day-guard.ts";
import type { WeekDay } from "./war-room.ts";

/** "2027-01". */
export type Month = string;

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
const pad = (n: number) => String(n).padStart(2, "0");

/** The month a day falls in. */
export const monthOf = (day: string): Month => day.slice(0, 7);

/** A month `n` months from `month` (n may be negative). */
export function addMonths(month: Month, n: number): Month {
  const [y, m] = month.split("-").map(Number);
  const at = y * 12 + (m - 1) + n;
  return `${Math.floor(at / 12)}-${pad((at % 12) + 1)}`;
}

/** How far ahead the calendar looks: the forecast is an estimate, and it thins with distance. */
export const MONTHS_AHEAD = 2;

/**
 * The month to show: the one asked for when it is a real month no later than MONTHS_AHEAD after
 * today's and no earlier than `earliest` (the first client's first month); otherwise today's.
 */
export function pickMonth(asked: string | undefined, today: string, earliest?: string | null): Month {
  const current = monthOf(today);
  if (!asked || !MONTH.test(asked)) return current;
  if (asked > addMonths(current, MONTHS_AHEAD)) return current;
  if (earliest && asked < monthOf(earliest)) return current;
  return asked;
}

export const monthLabel = (month: Month) => new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T12:00:00Z`));

/**
 * The month as weeks of Monday to Friday (nothing is ever sent at a weekend): from the week holding
 * the month's first weekday to the week holding its last, so the first and last rows can carry a
 * few days of the neighbouring months (`weeks` has them; the page dims them).
 */
export function monthWeeks(month: Month): string[][] {
  const [y, m] = month.split("-").map(Number);
  const last = `${month}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
  let first = `${month}-01`;
  while (isWeekendDay(first)) first = addDays(first, 1);
  let end = last;
  while (isWeekendDay(end)) end = addDays(end, -1);
  const mondayOf = (day: string) => addDays(day, -((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7));
  const weeks: string[][] = [];
  for (let monday = mondayOf(first); monday <= end; monday = addDays(monday, 7)) weeks.push([0, 1, 2, 3, 4].map((i) => addDays(monday, i)));
  return weeks;
}

/** The Soft Launch or full pace: what the calendar colours a sending day by. */
export type Pace = "soft" | "full";

/** What a day's emails were: first emails and follow-ups. */
export type DayCount = { firsts: number; followups: number };

/**
 * One client, one day.
 * - `sent`: a past day (or today so far): what went out.
 * - `planned`: today or later, a day the client is set to send: what is due (an estimate).
 * - `off`: nothing goes or went, for `reason`.
 */
export type CalCell = {
  day: string;
  kind: "sent" | "planned" | "off";
  reason: DayReason | null;
  /** The reason in words ("Christmas Day", "On a break until Mon, Jan 4"); null on a day with emails. */
  why: string | null;
  firsts: number;
  followups: number;
  /** firsts + followups. */
  total: number;
  /** The day's cap, on a planned day (and on a past day when the pace is given). */
  cap: number | null;
  /** The pace the day ran or runs at: `soft` (the Soft Launch, 15 a day) or `full` (full pace, 30). Null: no emails, or the pace wasn't given. */
  pace: Pace | null;
  /** Today: what has gone out so far, beside what is planned. */
  sentSoFar?: number;
  /** The day's controls (today and later, when the pace and the clock are given); absent on a past day. */
  edit?: CellEdit;
};

/**
 * What the Calendar lets Rupert set for one client and day (CEO, 2026-12-23: the Calendar is where
 * sending is controlled). `on`: the day choice as it stands (send_day_choices over Weekly Readiness
 * step 3, else weekdays that aren't holidays). `own`: the day's own email cap, null for the pace's.
 * `pace`: the pace's cap that day (what `own` can only go below). `lock`: why it can't be changed now.
 */
export type CellEdit = { on: boolean; own: number | null; pace: number; lock: string | null };

/** A client's campaign is paused and the calendar can't say when it sends again. */
export type OpenPause = { since: string | null; wasDue: string | null };

/**
 * A client's cells for `days`. `sent`: its emails by day (campaign time zone). `forecast`:
 * forecastDays from the holds' today (absent or short: later days show no numbers). `startDay`: the
 * client's first sending day.
 *
 * A campaign paused with no return day still ahead (none given, or one that has come and nobody
 * resumed) has no calendar after today: every later weekday is `off`, reason `paused`, rather than a
 * forecast that assumes it restarts tomorrow.
 */
export function clientCells(input: {
  days: string[];
  holds: SendDayHolds;
  startDay: string | null;
  sent: ReadonlyMap<string, DayCount>;
  forecast: WeekDay[];
  /**
   * The client's pace: each day's cap by the pace alone (live.ts capForWeek of its pace week, before
   * the day's own cap) and the cap at full pace. Absent: cells carry no pace.
   */
  pace?: { capOf: (day: string) => number; full: number };
  /** The clock, to say which days can still be changed (send-day-guard.ts cellLock). Absent: no controls. */
  now?: number;
}): CalCell[] {
  const { holds } = input;
  const paceOf = (day: string): Pace | null => {
    const cap = input.pace ? input.pace.capOf(day) : 0;
    return input.pace && cap ? (cap >= input.pace.full ? "full" : "soft") : null;
  };
  const sentCell = (day: string, went: DayCount): CalCell => {
    const pace = input.pace ? input.pace.capOf(day) : null;
    const own = holds.caps?.get(day);
    const cap = pace === null ? null : own === undefined ? pace : Math.min(pace, own);
    return { day, kind: "sent", reason: null, why: null, ...went, total: went.firsts + went.followups, cap, pace: paceOf(day) };
  };
  const offToday = !sendsOn(holds.today, holds.choices.get(holds.today), input.startDay);
  /** The controls for a day from today on. */
  const editOf = (day: string): { edit: CellEdit } | Record<string, never> => {
    if (input.now === undefined || !input.pace || day < holds.today || day > lastCalendarDay(holds.today)) return {};
    const status = dayStatus(day, holds, { startDay: input.startDay });
    const held =
      status.reason === "break"
        ? `${dayReasonText(status)}: resume the campaign to send before then.`
        : holds.pausedFrom && !holds.pausedUntil
          ? "The campaign is paused: resume it first."
          : null;
    const lock = cellLock({ day, now: input.now, startDay: input.startDay, today: holds.today, offToday }) ?? held;
    return { edit: { on: sendsOn(day, holds.choices.get(day), input.startDay), own: holds.caps?.get(day) ?? null, pace: input.pace.capOf(day), lock } };
  };
  const ahead = new Map(input.forecast.map((d) => [d.day, d]));
  const openPause = Boolean(holds.pausedFrom) && !holds.pausedUntil;
  return input.days.map((day): CalCell => ({ ...cellOf(day), ...editOf(day) }));

  function cellOf(day: string): CalCell {
    const status = dayStatus(day, holds, { startDay: input.startDay });
    const went = input.sent.get(day) ?? { firsts: 0, followups: 0 };
    const wentTotal = went.firsts + went.followups;
    const off = (reason: DayReason | null, why: string | null): CalCell => ({ day, kind: "off", reason, why, firsts: 0, followups: 0, total: 0, cap: null, pace: null });
    if (day < holds.today) {
      // What went out is the record, whatever the day was meant to be.
      if (wentTotal > 0) return sentCell(day, went);
      // Nothing went. A day inside the pause that is still on reads as the pause does, not as a failure.
      if (status.reason === "no-sends" && holds.pausedFrom && day >= holds.pausedFrom) {
        return holds.pausedUntil ? off("break", `On a break until ${breakDayText(holds.pausedUntil)}`) : off("paused", "Paused");
      }
      return off(status.reason ?? "no-sends", dayReasonText(status) ?? "Nothing was sent");
    }
    if (!status.planned) return day === holds.today && wentTotal > 0 ? sentCell(day, went) : off(status.reason, dayReasonText(status));
    // Today once the window has closed is a day like any past one: what went, or nothing.
    if (day === holds.today && holds.windowClosed) {
      return wentTotal > 0 ? sentCell(day, went) : off("no-sends", "Nothing was sent");
    }
    if (openPause && day > holds.today) return off("paused", holds.pausedBack ? `Paused: was due back ${breakDayText(holds.pausedBack)}` : "Paused, no return day");
    const plan = ahead.get(day);
    if (!plan || !plan.sending) return { day, kind: "planned", reason: null, why: null, firsts: 0, followups: 0, total: 0, cap: null, pace: null, ...(day === holds.today ? { sentSoFar: wentTotal } : {}) };
    // Today once emails have gone: never less than what already went.
    const firsts = day === holds.today ? Math.max(plan.firsts, went.firsts) : plan.firsts;
    const followups = day === holds.today ? Math.max(plan.followups, went.followups) : plan.followups;
    return { day, kind: "planned", reason: null, why: null, firsts, followups, total: firsts + followups, cap: plan.cap, pace: paceOf(day), ...(day === holds.today ? { sentSoFar: wentTotal } : {}) };
  }
}

export type CalClient = { id: string; company: string; href: string; cells: CalCell[] };

export type DayTotal = {
  day: string;
  /** Every client's emails that day: sent on a past day, planned from today on. */
  total: number;
  firsts: number;
  followups: number;
  /** Clients with emails that day. */
  sending: number;
  /** When no client sends and they all give the same reason: that reason, once ("Christmas Day"). */
  why: string | null;  /** The pace of the clients with emails that day, when they share one; `mixed` when they don't; null when none has emails or a pace. */
  pace: Pace | "mixed" | null;
};

/** The All Clients row: each day's sum, and the shared reason when nobody sends. */
export function dayTotals(days: string[], clients: CalClient[]): DayTotal[] {
  return days.map((day, i) => {
    const cells = clients.map((c) => c.cells[i]).filter(Boolean);
    const live = cells.filter((c) => c.kind !== "off");
    const paces = new Set(live.filter((c) => c.total > 0 && c.pace).map((c) => c.pace as Pace));
    const whys = Array.from(new Set(cells.filter((c) => c.kind === "off").map((c) => c.why ?? "")));
    return {
      day,
      total: live.reduce((n, c) => n + c.total, 0),
      firsts: live.reduce((n, c) => n + c.firsts, 0),
      followups: live.reduce((n, c) => n + c.followups, 0),
      sending: live.filter((c) => c.total > 0).length,
      why: live.length === 0 && whys.length === 1 && whys[0] ? whys[0] : null,
      pace: paces.size === 0 ? null : paces.size === 1 ? Array.from(paces)[0] : "mixed",
    };
  });
}

export type MonthSummary = {
  /** Emails that went out on the month's past days (and today so far). */
  sent: number;
  /** Emails set to go from today to the month's end (today's whole plan, less what already went). */
  planned: number;
  /** Days in the month with emails, past and planned. */
  sendingDays: number;
};

/** A client's month in three numbers (only the days inside `month`). */
export function monthSummary(month: Month, cells: CalCell[], today: string): MonthSummary {
  let sent = 0;
  let planned = 0;
  let sendingDays = 0;
  for (const c of cells) {
    if (monthOf(c.day) !== month || c.kind === "off") continue;
    if (c.kind === "sent") sent += c.total;
    else if (c.day === today) {
      sent += c.sentSoFar ?? 0;
      planned += Math.max(0, c.total - (c.sentSoFar ?? 0));
    } else planned += c.total;
    if (c.total > 0) sendingDays += 1;
  }
  return { sent, planned, sendingDays };
}

// ---------------------------------------------------------------------------
// Saving from the Calendar: a day on or off, and a day's own email cap.

/** One change asked for: the day's choice (absent: as it is) and its own cap (absent: as it is; null: back to the pace). */
export type CalEdit = { clientId: string; day: string; sending?: boolean; cap?: number | null };

/** A change to write: the day's row as it will stand, and what it was. */
export type CalSave = { clientId: string; day: string; sending: boolean; cap: number | null; was: { sending: boolean; cap: number | null } };

/**
 * Checks a Save against the rules as they stand now. A day must be a weekday from the client's today
 * to the last day the Calendar shows for it (lastCalendarDay) that can still be changed (send-day-guard.ts cellLock: open until 09:55 UTC that morning, not
 * before the start) and not held by a break or a pause. A cap is a whole number from 1 to 30, only on
 * a day that sends; turning a day off clears its cap. Changes that change nothing are dropped. Any
 * refused edit refuses the whole Save, so a stale page writes nothing.
 */
export function checkCalendarEdits(input: {
  edits: CalEdit[];
  now: number;
  clients: Map<string, { startDay: string | null; today: string; on: (day: string) => boolean; own: (day: string) => number | null; held: (day: string) => string | null }>;
}): { save: CalSave[]; refused: (CalEdit & { reason: string })[] } {
  const save: CalSave[] = [];
  const refused: (CalEdit & { reason: string })[] = [];
  const seen = new Set<string>();
  for (const e of input.edits) {
    const key = `${e.clientId}|${e.day}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const client = input.clients.get(e.clientId);
    if (!client) {
      refused.push({ ...e, reason: "Not a live client." });
      continue;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(e.day) || isWeekendDay(e.day) || e.day < client.today || e.day > lastCalendarDay(client.today)) {
      refused.push({ ...e, reason: "Not a weekday the Calendar can change." });
      continue;
    }
    const was = { sending: client.on(e.day), cap: client.own(e.day) };
    const sending = e.sending ?? was.sending;
    // Off: the day's cap goes with it.
    const cap = !sending ? null : e.cap === undefined ? was.cap : e.cap;
    if (sending === was.sending && cap === was.cap) continue;
    const lock = cellLock({ day: e.day, now: input.now, startDay: client.startDay, today: client.today, offToday: !client.on(client.today) }) ?? client.held(e.day);
    if (lock) {
      refused.push({ ...e, reason: lock });
      continue;
    }
    if (cap !== null && (!Number.isInteger(cap) || cap < DAY_CAP_MIN || cap > DAY_CAP_MAX)) {
      refused.push({ ...e, reason: `Emails for a day: a whole number from ${DAY_CAP_MIN} to ${DAY_CAP_MAX}, or empty for the pace.` });
      continue;
    }
    save.push({ clientId: e.clientId, day: e.day, sending, cap, was });
  }
  return { save, refused };
}

/** A change in words, for the admin email and the page: "Argentl off Mon Jan 4", "Argentl Tue Jan 5: up to 10 emails (was the pace)". */
export function calChangeLines(company: string, change: CalSave): string[] {
  const lines: string[] = [];
  if (change.sending !== change.was.sending) lines.push(`${company} ${change.sending ? "on" : "off"} ${dayName(change.day)}`);
  if (change.sending && change.cap !== change.was.cap) {
    const now = change.cap === null ? "back to the pace" : `up to ${change.cap} email${change.cap === 1 ? "" : "s"}`;
    lines.push(`${company} ${dayName(change.day)}: ${now} (was ${change.was.cap === null ? "the pace" : change.was.cap})`);
  }
  return lines;
}

/** The last day the Calendar shows, and so can change: the end of the month MONTHS_AHEAD after today's. */
export function lastCalendarDay(today: string): string {
  return addDays(`${addMonths(monthOf(today), MONTHS_AHEAD + 1)}-01`, -1);
}
