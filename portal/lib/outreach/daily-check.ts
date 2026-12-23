// The Daily Check (CEO, 2026-12-08): "If the weekly is good and ran on the weekend prior, the daily
// becomes a quick check that tells you we are all good, and if we are not, there is a fix, but also
// something to learn for the next weekly." One row per live client for today: what the weekly push
// planned, what is loaded in Instantly, what went, bounces and their Swaps, the inbox and the
// campaign, and a verdict. Anything not "All good" says what to do now and what to change in the next
// Weekly Readiness. Pure module; loading in daily-check-server.ts. Read-only.

import { CLAIM_NOTE, domainOf } from "./bounce.ts";
import { federalHolidayOn } from "./holidays.ts";
import { addDays, firstDayOf, followupDaysFor, isSendDay, localDate, paceCap, type LiveSettings, type SendDayHolds } from "./live.ts";
import { displayNo, stepTitle } from "./readiness-flow.ts";
import type { Cell, CellState } from "./war-room.ts";

export type Verdict = "ok" | "watch" | "problem";
export const VERDICT_TEXT: Record<Verdict, string> = { ok: "All good", watch: "Watch", problem: "Problem" };
const RANK: Record<Verdict, number> = { ok: 0, watch: 1, problem: 2 };
export const worse = (a: Verdict, b: Verdict): Verdict => (RANK[b] > RANK[a] ? b : a);

/** The calendar alone (no client): live.ts isSendDay, the one rule. */
const isSendingDay = (day: string) => isSendDay(day);
const weekdayName = (day: string) => new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
const shortDay = (day: string) => new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
/** "step 14 (Campaign settings in Instantly)": a Weekly Readiness step as the page numbers it. */
const step = (n: number) => `step ${displayNo(n)} (${stepTitle(n)})`;

// ---------------------------------------------------------------------------
// Which day

/**
 * The day the check is about: today when it is a sending day (a weekday that isn't a federal
 * holiday); otherwise the next sending day, and a note that says so.
 */
export function checkDay(today: string): { day: string; isToday: boolean; note: string | null } {
  if (isSendingDay(today)) return { day: today, isToday: true, note: null };
  let day = addDays(today, 1);
  while (!isSendingDay(day)) day = addDays(day, 1);
  const holiday = federalHolidayOn(today);
  const why = holiday ? `${holiday}: no sending today` : "No sending at the weekend";
  return { day, isToday: false, note: `${why}. Showing ${shortDay(day)}, the next sending day: what is planned and loaded for it.` };
}

/** The last `n` sending days up to `day` (included), oldest first. */
export function lastSendingDays(day: string, n = 5): string[] {
  const out: string[] = [];
  let d = day;
  while (out.length < n) {
    if (isSendingDay(d)) out.unshift(d);
    d = addDays(d, -1);
  }
  return out;
}

// ---------------------------------------------------------------------------
// One day's numbers

export type DailyContact = {
  id: string;
  slot: string;
  pushed_at?: string | null;
  planned_send_day?: string | null;
  first_sent_at?: string | null;
  sent_at?: string | null;
  replied_at?: string | null;
  bounced_at?: string | null;
  unsubscribed_at?: string | null;
  sequence_stopped_at?: string | null;
  fund_stopped_at?: string | null;
  replaces_message_id?: string | null;
  send_check?: "pass" | "fail" | null;
  fund_name?: string;
  person_name?: string;
  /** The contact's address: a bounce at a domain that refuses our senders closes the fund. */
  email?: string;
  send_check_note?: string | null;
  bounce?: { action?: string; note?: string; replaced_by?: string; blocked?: boolean } | null;
};

export type DayPlan = {
  day: string;
  /**
   * New leads planned for the day: the week's plan as Weekly Readiness's push stored it (step 17,
   * plannedByDay); with no stored plan for the week, what was loaded ("loaded": no shortfall can be told).
   */
  plannedNew: number;
  plannedBy: "weekly" | "loaded";
  /** Follow-ups due that day (the forecast the week's plan uses: followupDaysFor from each first email). */
  followupsDue: number;
  total: number;
  /** The day's cap (the pace rule: 15 for the Soft Launch's 10 sending days and until Go Live is approved, then 30). */
  cap: number;
  /** First emails actually loaded in Instantly for the day (pushed, first day = the day). */
  loaded: number;
};

type PlanSettings = Pick<LiveSettings, "ramp" | "daily_limit" | "full_pace_from" | "followup_days" | "timezone" | "to">;

/**
 * Whether a pushed contact holds a first-email place on its day: still in the campaign, or it went
 * (sent or bounced). A contact Swapped out before it went doesn't: its Swap holds the place.
 */
const holdsPlace = (c: DailyContact) => c.slot === "active" || Boolean(c.sent_at) || Boolean(c.bounced_at);

/**
 * One day's plan for one client. New leads: the week's stored plan for the day (`weeklyPlan`: step
 * 17's plannedByDay), else what was loaded. Loaded: pushed contacts whose first day is the day and
 * that hold a place (holdsPlace). Follow-ups: from each first email (followupDaysFor, the plan's
 * forecast); a contact that replied, bounced, unsubscribed or was stopped before the day has none.
 */
export function dayPlan(input: {
  contacts: DailyContact[];
  day: string;
  settings: PlanSettings;
  followups: number;
  sendStartDay: string | null;
  paceStart: string;
  weeklyPlan?: number | null;
  /** The client's Send Day holds (live.ts): the Soft Launch counts Send Days. Absent: the calendar rule. */
  holds?: SendDayHolds | null;
}): DayPlan {
  const { day, settings } = input;
  let loaded = 0;
  let followupsDue = 0;
  const before = (at: string | null | undefined) => Boolean(at) && localDate(at as string, settings.timezone) < day;
  for (const c of input.contacts) {
    if (!c.pushed_at) continue;
    const added = firstDayOf(c, settings);
    if (!added) continue;
    const first = input.sendStartDay && input.sendStartDay > added ? input.sendStartDay : added;
    if (first === day && holdsPlace(c)) loaded += 1;
    if (!holdsPlace(c)) continue;
    if ([c.replied_at, c.bounced_at, c.unsubscribed_at, c.sequence_stopped_at, c.fund_stopped_at].some(before)) continue;
    if (followupDaysFor(first, settings.followup_days, input.followups).includes(day)) followupsDue += 1;
  }
  const weekly = typeof input.weeklyPlan === "number" && Number.isFinite(input.weeklyPlan);
  const plannedNew = weekly ? (input.weeklyPlan as number) : loaded;
  const cap = paceCap(settings, input.paceStart, day, input.holds);
  return { day, plannedNew, plannedBy: weekly ? "weekly" : "loaded", followupsDue, total: plannedNew + followupsDue, cap, loaded };
}

/** Sends on a day from Rupert's records (Instantly's webhook events), with the time of the last. */
export function sentOn(events: { event_type: string; at: string }[], day: string, timeZone: string): { sent: number; last: string | null } {
  let sent = 0;
  let last: string | null = null;
  for (const e of events) {
    if (e.event_type !== "email_sent" || localDate(e.at, timeZone) !== day) continue;
    sent += 1;
    if (!last || e.at > last) last = e.at;
  }
  return { sent, last };
}

/** One day's sends split into first emails and follow-ups, with the opens and bounces logged that day. */
export function daySplit(events: { event_type: string; step: number | null; at: string }[], day: string, timeZone: string) {
  const out = { firsts: 0, followups: 0, opened: 0, bounced: 0 };
  for (const e of events) {
    if (localDate(e.at, timeZone) !== day) continue;
    if (e.event_type === "email_sent") {
      if (e.step != null && e.step > 1) out.followups += 1;
      else out.firsts += 1;
    } else if (e.event_type === "email_opened") out.opened += 1;
    else if (e.event_type === "email_bounced") out.bounced += 1;
  }
  return out;
}

export type BounceSwap = {
  id: string;
  fund: string;
  person: string;
  /** blocked: the fund's domain refuses mail from our senders, so the fund is closed (no Swap can go). pushed: the Swap went today. waiting: a Swap passed but wasn't pushed today (the day was full, or after the window). corrected: back in line with a new address. none: no one left at the fund. handling: the nightly run hasn't handled it yet. */
  swap: "blocked" | "pushed" | "waiting" | "corrected" | "none" | "handling";
  replacement: string | null;
  /** The bounced address's domain ("crv.com"), when known. */
  domain?: string | null;
};

/** "Blocked: crv.com refuses mail…" (firm-block.ts) or a bounce note saying the domain rejects our inbox. */
const BLOCK_NOTE = /^Blocked:|rejects mail from this inbox|refuses mail from our senders/;

/** Each bounce on the day, and what happened to its place. */
export function bounceSwaps(
  contacts: DailyContact[],
  day: string,
  settings: { timezone: string; to?: string },
  /** Domains that refuse mail from our senders (firm-block-server.ts loadBlockedDomains). */
  blocked: ReadonlySet<string> = new Set(),
): BounceSwap[] {
  const bounced = contacts.filter((c) => c.bounced_at && localDate(c.bounced_at, settings.timezone) === day);
  return bounced.map((b) => {
    const swap = contacts.find((c) => c.replaces_message_id === b.id);
    const domain = b.email ? domainOf(b.email) || null : null;
    const base = { id: b.id, fund: b.fund_name ?? "", person: b.person_name ?? "", replacement: swap?.person_name ?? b.bounce?.replaced_by ?? null, domain };
    // The domain refuses us: no Swap there can arrive, whatever the queue says (a Swap still "waiting" would be blocked by the push).
    const isBlocked =
      b.bounce?.blocked === true ||
      BLOCK_NOTE.test(b.bounce?.note ?? "") ||
      Boolean(domain && blocked.has(domain)) ||
      swap?.bounce?.blocked === true ||
      BLOCK_NOTE.test(swap?.bounce?.note ?? "") ||
      BLOCK_NOTE.test(swap?.send_check_note ?? "") ||
      Boolean(swap?.email && blocked.has(domainOf(swap.email)));
    if (isBlocked) return { ...base, swap: "blocked" as const };
    if (swap?.pushed_at && firstDayOf(swap, settings) === day) return { ...base, swap: "pushed" as const };
    if (swap && swap.send_check !== "fail") return { ...base, swap: "waiting" as const };
    if (b.bounce?.action === "new_address") return { ...base, swap: "corrected" as const };
    if (!b.bounce || b.bounce.note === CLAIM_NOTE) return { ...base, swap: "handling" as const };
    return { ...base, swap: "none" as const };
  });
}

// ---------------------------------------------------------------------------
// The verdict, what to do now, and what to learn

export type DailyInput = {
  /** Off by Weekly Readiness's day choice, or before the campaign's start: the reason; else null. */
  off: string | null;
  isToday: boolean;
  plan: DayPlan;
  /** Instantly's daily limit (the lowest across the client's campaigns); null: unreadable. */
  limit: number | null;
  sent: { sent: number; last: string | null };
  bounces: BounceSwap[];
  /** The War Room's cells. `sending` only counts when the day is today. */
  cells: { running: Cell; inbox: Cell; sending?: Cell };
  /** For a shortfall's cause: approved investors passed and not pushed; and second contacts held by the delay. */
  ready: number;
  heldSeconds: number;
};

export type Finding = { level: Verdict; what: string; fix: string; lesson: string | null };

export type DailyResult = {
  verdict: Verdict;
  /** Instantly couldn't be read for part of the check: the day's row isn't saved (no false history or lesson). */
  unreadable: boolean;
  /** "Off today" or "All good" / "Watch" / "Problem". */
  label: string;
  findings: Finding[];
  /** The one action for now: the worst finding's. */
  fixNow: string | null;
  /** What to change in the next Weekly Readiness (deduplicated). */
  lessons: string[];
};

/** The War Room cells' values for "Instantly couldn't be asked" (war-room.ts runningCell, inboxCell). */
export const RUNNING_UNKNOWN = "Unknown";
export const INBOX_UNKNOWN = "Not checked";

const level = (state: CellState): Verdict => (state === "problem" ? "problem" : state === "watch" ? "watch" : "ok");

/** One rule per cause; each finding says what is wrong, the fix now, and the lesson for the next weekly. */
export function dailyFindings(i: DailyInput): Finding[] {
  const out: Finding[] = [];
  const { plan } = i;

  // Instantly couldn't be asked (a timeout, a 429, not configured): a watch saying so, no lesson
  // (it says nothing about the week's preparation), and the day isn't saved (DailyResult.unreadable).
  const unknown = [
    i.cells.running.value === RUNNING_UNKNOWN ? "the campaign's status" : null,
    i.cells.inbox.value === INBOX_UNKNOWN ? "the inbox's status" : null,
    i.limit == null ? "the daily limit" : null,
  ].filter((x): x is string => Boolean(x));
  if (unknown.length) out.push({ level: "watch", what: `Couldn't read Instantly: ${unknown.join(", ")}.`, fix: "Refresh in a few minutes; if it stays unread, look at the campaign in Instantly.", lesson: null });

  // The campaign isn't running (paused, stopped).
  if (level(i.cells.running.state) !== "ok" && i.cells.running.value !== RUNNING_UNKNOWN) {
    out.push({ level: level(i.cells.running.state), what: i.cells.running.detail, fix: i.cells.running.detail, lesson: `the campaign wasn't running: check ${step(15)} before the week` });
  }
  // The inbox isn't connected or healthy.
  if (level(i.cells.inbox.state) !== "ok" && i.cells.inbox.value !== INBOX_UNKNOWN) {
    out.push({ level: level(i.cells.inbox.state), what: i.cells.inbox.detail, fix: i.cells.inbox.detail, lesson: `the inbox needed attention: check ${step(12)} before the week` });
  }

  // Fewer first emails loaded than the week's plan wanted (only with a stored plan: "loaded" can't fall short of itself).
  const short = plan.plannedBy === "weekly" ? plan.plannedNew - plan.loaded : 0;
  if (short > 0) {
    const lesson =
      i.heldSeconds > 0 && i.ready < short
        ? `second contacts were still pending (${i.heldSeconds} held by the delay): don't count them as available when listing`
        : i.ready < short
          ? `leads were missing for ${weekdayName(plan.day)}: list more spares (and approve more investors) in ${step(7)}`
          : `cause not known: ${short} planned but not loaded although ${i.ready} passed leads wait; look at ${step(17)}'s result`;
    const fix = i.isToday
      ? i.ready > 0
        ? `Push the missing ${Math.min(short, i.ready)} now from the client's Live Campaign page.`
        : "Approve more investors: nothing more can go today."
      : i.ready >= short
        ? "Nothing to do now: the evening push fills the day."
        : "Approve more investors before the evening push.";
    out.push({ level: plan.loaded === 0 && i.isToday ? "problem" : "watch", what: `${short} of ${plan.plannedNew} planned first emails not loaded.`, fix, lesson });
  }

  // More due than the day's cap: follow-ups larger than the plan left room for.
  if (plan.total > plan.cap && plan.cap > 0) {
    out.push({
      level: "watch",
      what: `${plan.total} due (${plan.plannedNew} new + ${plan.followupsDue} follow-ups) over the cap of ${plan.cap}.`,
      fix: "Nothing to do today: Instantly sends up to the cap and the rest go the next day.",
      lesson: `follow-ups larger than forecast on ${weekdayName(plan.day)}: plan fewer new leads for days with many follow-ups`,
    });
  }

  // Instantly's daily limit below the day's cap (unreadable: above).
  if (i.limit != null && plan.cap > 0 && i.limit < plan.cap) {
    out.push({
      level: "watch",
      what: `Instantly's daily limit is ${i.limit}, under the day's cap of ${plan.cap}.`,
      fix: `Raise the daily limit in Instantly to ${plan.cap}: the evening push sets it, so check that it ran.`,
      lesson: `Instantly's limit was below the cap: check ${step(15)}`,
    });
  }

  // A bounce whose Swap didn't go today.
  const lost = i.bounces.filter((b) => b.swap === "waiting");
  if (lost.length) {
    out.push({
      level: "watch",
      what: `${lost.length} Swap${lost.length === 1 ? "" : "s"} not pushed today: ${lost.map((b) => `${b.fund} (${b.replacement ?? "replacement"})`).join(", ")}; the day was full or the window had closed.`,
      fix: "Nothing to do today: the Swap goes first in the next morning's batch.",
      lesson: `a Swap was lost to a full day (${lost.length}): keep a spare place on each day`,
    });
  }

  // Sending today (the War Room's check): behind, nothing going, or bounces piling up.
  if (i.isToday && i.cells.sending && level(i.cells.sending.state) !== "ok") {
    out.push({ level: level(i.cells.sending.state), what: i.cells.sending.detail, fix: i.cells.sending.detail, lesson: "cause not known: look at Instantly's log for the day and the War Room's Sending check" });
  }
  return out;
}

/** The verdict for one client and day, worst first. An off day is all good. */
export function dailyVerdict(i: DailyInput): DailyResult {
  if (i.off) return { verdict: "ok", unreadable: false, label: "Off today", findings: [], fixNow: null, lessons: [] };
  const findings = dailyFindings(i).sort((a, b) => RANK[b.level] - RANK[a.level]);
  const verdict = findings.reduce<Verdict>((v, f) => worse(v, f.level), "ok");
  return {
    verdict,
    unreadable: findings.some((f) => f.what.startsWith("Couldn't read Instantly")),
    label: VERDICT_TEXT[verdict],
    findings,
    fixNow: findings[0]?.fix ?? null,
    lessons: dedupeLessons(findings.map((f) => f.lesson).filter((l): l is string => Boolean(l))),
  };
}

/** Lessons once each (case and spacing ignored), in their first order. */
export function dedupeLessons(lessons: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const l of lessons) {
    const key = l.trim().toLowerCase().replace(/\s+/g, " ");
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(l.trim());
  }
  return out;
}

/** The past week's lessons per client, newest day first, each once. */
export function lessonsByClient(rows: { clientId: string; day: string; lessons: unknown }[]): Map<string, string[]> {
  const byClient = new Map<string, string[]>();
  for (const r of [...rows].sort((a, b) => b.day.localeCompare(a.day))) {
    const list = Array.isArray(r.lessons) ? r.lessons.filter((x): x is string => typeof x === "string") : [];
    if (!list.length) continue;
    byClient.set(r.clientId, dedupeLessons([...(byClient.get(r.clientId) ?? []), ...list]));
  }
  return byClient;
}

// ---------------------------------------------------------------------------
// The last 5 sending days

export type StripDay = { day: string; planned: number; sent: number; verdict: Verdict | "none"; /** When the day's row was saved (the page opened that day), if it was. */ checkedAt?: string | null };

/** A day's dot from the numbers: nothing planned is none; at the plan all good; at least 80% a watch; less a problem (a day still under way: a watch). */
function numbersVerdict(input: { planned: number; sent: number; inProgress?: boolean }): Verdict | "none" {
  if (input.planned <= 0) return "none";
  if (input.sent >= input.planned) return "ok";
  if (input.inProgress) return "watch";
  return input.sent >= input.planned * 0.8 ? "watch" : "problem";
}

/** A day's dot: the worse of the verdict saved that day and the numbers' (either alone when the other is missing). */
export function stripVerdict(input: { planned: number; sent: number; saved?: Verdict | null; inProgress?: boolean }): Verdict | "none" {
  const n = numbersVerdict(input);
  if (!input.saved) return n;
  return n === "none" ? input.saved : worse(input.saved, n);
}
