import { federalHolidayOn } from "./holidays.ts";
import { addDays, dayReasonText, dayStatus, isWeekendDay, type SendDayHolds } from "./live.ts";

// The Send Day Guard (was "the holiday guard", CEO 2026-12-11): every day at 10:00 UTC (5 am ET in
// winter, 2 am PT) it pauses a client's campaigns on a day the client doesn't send (a federal holiday,
// or a day turned off) and starts them again on the next day it sends. A day is turned off (or a
// holiday turned on) in two places:
//   - Weekly Readiness step 3 (readiness_day_overrides): honoured only while that week's step 3 is
//     confirmed and the client isn't held out; fixed once the day is too late or the week is pushed.
//   - War Room → This Week (send_day_choices): honoured as soon as it is saved, whatever the week's
//     Weekly Readiness state; changeable until 09:55 UTC that day (five minutes before the guard runs), even after the
//     day's leads were loaded. A This Week choice wins over step 3's for the same day.
// Pure rules here (tested in send-day-guard.test.ts); the reads and writes are in send-day-guard-server.ts.

/** The hour (UTC) the Send Day Guard runs every day (portal/vercel.json: /api/cron/holidays, "0 10 * * *"). */
export const GUARD_HOUR_UTC = 10;

/** When the guard acts on `day` (YYYY-MM-DD): 10:00 UTC that day, which is the same calendar day in every US time zone. */
export function guardRunsAt(day: string) {
  return Date.parse(`${day}T${String(GUARD_HOUR_UTC).padStart(2, "0")}:00:00Z`);
}

/** Minutes before the guard's run that This Week stops taking changes for the day (a margin for a Submit in flight). */
export const EDIT_MARGIN_MIN = 5;

/** When This Week stops taking changes for `day`: 09:55 UTC that day. */
export function editClosesAt(day: string) {
  return guardRunsAt(day) - EDIT_MARGIN_MIN * 60_000;
}

/** Whether This Week may still change `day`: until 09:55 UTC that day, five minutes before the guard runs on it. */
export function dayOpen(day: string, now: number) {
  return now < editClosesAt(day);
}

/** client id → day → sending. */
export type ChoiceMap = Map<string, Map<string, boolean>>;

/**
 * The choices every live job honours: Weekly Readiness step 3's honoured choices with This Week's on
 * top (This Week wins for the same client and day). Neither input is changed.
 */
export function mergeDayChoices(stepThree: ChoiceMap, thisWeek: ChoiceMap): ChoiceMap {
  const out: ChoiceMap = new Map();
  stepThree.forEach((days, client) => out.set(client, new Map(days)));
  thisWeek.forEach((days, client) => {
    const mine = out.get(client) ?? new Map<string, boolean>();
    days.forEach((sending, day) => mine.set(day, sending));
    out.set(client, mine);
  });
  return out;
}

/** The same merge for one client's choices as plain records (the Weekly Readiness plan's `sendingOn`). */
export function mergeClientChoices(stepThree: Record<string, boolean> | undefined, thisWeek: Record<string, boolean> | undefined): Record<string, boolean> | undefined {
  if (!thisWeek || Object.keys(thisWeek).length === 0) return stepThree;
  return { ...(stepThree ?? {}), ...thisWeek };
}

/** Where a day's state comes from. */
export type ChoiceSource = "this-week" | "readiness" | "default";

/**
 * Whether a client sends on `day` given its choice: a weekday, on or after its start, not off. The
 * one calendar rule (live.ts dayStatus) asked about the choice alone, with no holds: what the
 * checkbox shows. A break or a pause on top is `heldOn`.
 */
export function sendsOn(day: string, choice: boolean | undefined, startDay: string | null) {
  return dayStatus(day, null, { startDay, choice }).planned;
}

/**
 * A day the choice would send but the campaign won't: inside a break (paused, with a return day
 * ahead), or today while paused. The words for the cell ("On a break until Mon, Jan 4"); null: not held.
 */
export function heldOn(day: string, choice: boolean | undefined, startDay: string | null, holds: SendDayHolds | null | undefined): string | null {
  if (!holds || day < holds.today) return null;
  const status = dayStatus(day, holds, { startDay, choice });
  return status.reason === "break" || status.reason === "paused" ? dayReasonText(status) : null;
}

/** One cell's rule: can it be changed now, and if not, why (plain words for the tooltip). */
/**
 * `offToday`: today is an off day for the client as saved. Then the guard paused its campaigns this
 * morning, or kept them paused from an off day before (it pauses on the first off day and leaves
 * `holiday_paused_at` as it was on the next), so today can't be turned back on.
 */
export function cellLock(input: { day: string; now: number; startDay: string | null; today: string; offToday: boolean }): string | null {
  const { day } = input;
  if (input.startDay && day < input.startDay) return "Before the campaign starts: Instantly won't send, so it can't be turned on.";
  if (dayOpen(day, input.now)) return null;
  if (day < input.today) return "This day has passed.";
  if (day > input.today) return "Changes for this day closed at 09:55 UTC.";
  if (input.offToday) return "Today is off: the Send Day Guard keeps the campaign paused today (it acts once a day, at 10:00 UTC), so today can't be turned back on. Tomorrow is still open.";
  return "Changes for today closed at 09:55 UTC, before the Send Day Guard's 10:00 UTC run: today is set. To stop sending now, use Stop Campaign on the client's page.";
}

const weekday = (day: string) => new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
/** "Thu Dec 17". */
export const dayName = (day: string) => `${weekday(day)} ${new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`))}`;

/**
 * The client's next sending day after `day` (`sends`: whether it sends on a day, with the edits on
 * the page), looking up to three weeks ahead. Null: none found.
 */
export function nextSendingDay(day: string, sends: (d: string) => boolean): string | null {
  for (let i = 1; i <= 21; i += 1) {
    const d = addDays(day, i);
    if (sends(d)) return d;
  }
  return null;
}

/**
 * What pausing a day does to what is already planned for it, in plain words. Pausing doesn't move or
 * delete anything in Instantly: the campaign is paused for the day and Instantly sends the waiting
 * leads and follow-ups on the following days, within each day's limit. Null: nothing is planned.
 */
export function knockOn(input: { day: string; loaded: number; followups: number; next: string | null; weekStart: string }): string | null {
  if (input.loaded <= 0 && input.followups <= 0) return null;
  const where = !input.next ? "the next sending day and after" : input.next > addDays(input.weekStart, 4) ? `${dayName(input.next)} and after` : `${weekday(input.next)} and after`;
  const parts: string[] = [];
  if (input.loaded > 0) parts.push(`${input.loaded} loaded`);
  if (input.followups > 0) parts.push(`${input.followups} follow-up${input.followups === 1 ? "" : "s"}`);
  return `${parts.join(" and ")} for ${weekday(input.day)} move to ${where}, within each day's limit.`;
}

/**
 * Turning a day back on after its evening push ran while it was off: that push added no new leads
 * for it, so it sends only what is already waiting in Instantly. Null: nothing to say.
 */
export function turnOnNote(input: { day: string; wasSending: boolean; pushRan: boolean }): string | null {
  if (input.wasSending || !input.pushRan) return null;
  return `${weekday(input.day)}'s evening push has run while it was off, so no new leads were added for it: it sends follow-ups and any leads already waiting in Instantly.`;
}

/** The reason a day is off (or a holiday sends), for the cell. Null: an ordinary sending day. */
export function dayReason(input: { day: string; sending: boolean; source: ChoiceSource; startDay: string | null }): string | null {
  const holiday = federalHolidayOn(input.day);
  if (input.startDay && input.day < input.startDay) return "Before the start";
  if (!input.sending) {
    if (input.source === "this-week") return "Off (This Week)";
    if (input.source === "readiness") return "Off (Weekly Readiness)";
    return holiday ?? "Off";
  }
  if (holiday) return `${holiday}: sending anyway`;
  return null;
}

export type SendDayEdit = { clientId: string; day: string; sending: boolean };

/**
 * Checks a Submit against the rules (day in range, open, after the start, and a real change). Gives
 * the changes to save and the refused ones with their reason.
 */
export function checkEdits(input: {
  edits: SendDayEdit[];
  now: number;
  today: (clientId: string) => string;
  clients: Map<string, { startDay: string | null; current: (day: string) => boolean }>;
  days: string[];
}): { save: (SendDayEdit & { was: boolean })[]; refused: (SendDayEdit & { reason: string })[] } {
  const save: (SendDayEdit & { was: boolean })[] = [];
  const refused: (SendDayEdit & { reason: string })[] = [];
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
    if (!input.days.includes(e.day) || isWeekendDay(e.day)) {
      refused.push({ ...e, reason: "Not a weekday of this week or next." });
      continue;
    }
    const today = input.today(e.clientId);
    const lock = cellLock({ day: e.day, now: input.now, startDay: client.startDay, today, offToday: !client.current(today) });
    if (lock) {
      refused.push({ ...e, reason: lock });
      continue;
    }
    const was = client.current(e.day);
    if (was === e.sending) continue;
    save.push({ ...e, was });
  }
  return { save, refused };
}

/** "Acme off Thu Dec 17", "Acme on Fri Dec 25". */
export function changeLine(company: string, change: { day: string; sending: boolean }) {
  return `${company} ${change.sending ? "on" : "off"} ${dayName(change.day)}`;
}

/** The admin email for a Submit: a subject with the first changes and a short list. */
export function changeEmail(lines: string[], extra: string[] = []): { subject: string; text: string } {
  const head = lines.slice(0, 2).join(", ");
  const subject = `Send days changed: ${head}${lines.length > 2 ? ` and ${lines.length - 2} more` : ""}`;
  const text = [
    "Send days changed on the War Room's This Week tab:",
    "",
    ...lines.map((l) => `- ${l}`),
    "",
    "The Send Day Guard pauses each client's campaigns on its off days at 10:00 UTC and starts them again the next sending day. Leads already loaded for an off day go out on the following days within each day's limit.",
    ...(extra.length ? ["", ...extra] : []),
  ].join("\n");
  return { subject, text };
}

/** Monday to Friday from `weekStart`. */
export const weekdaysOf = (weekStart: string) => Array.from({ length: 5 }, (_, i) => addDays(weekStart, i));

/** The week This Week opens on: the current Monday-to-Friday week, or the coming one at the weekend. */
export function baseWeekStart(today: string) {
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay();
  if (dow === 6) return addDays(today, 2);
  if (dow === 0) return addDays(today, 1);
  return addDays(today, 1 - dow);
}
