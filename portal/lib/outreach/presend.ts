// Pre-send email check: the rules, kept pure so they can be tested.
//
// Every evening before a Business Day, the contacts the next morning's batch
// will add are checked. Only a contact that passes is added to Instantly.
// Layers, cheapest first; each runs only when the ones before didn't settle it:
//   1. Proof from our own sends: replied, or delivered in the last 180 days.
//      A bounce is a fail.
//   2. Rupert's own decision for this client (keep / remove).
//   3. A check in the last 180 days (shared by every client).
//   4. Web search: the person's name with the exact address (a page showing
//      it passes), still at the fund (left or a non-investing role fails),
//      and the firm's address format.
//   5. Hunter's mailbox check, only when the search found no page with the
//      exact address. Valid passes when the address follows the firm's format
//      (or the format isn't known); valid with a different format gets Hunter's
//      lookup for the address in the firm's format (a valid one is used, else
//      the contact is replaced); invalid fails; a server that accepts every
//      address passes only when the firm's format matches.
// Steps 4 and 5 together are the Web & Hunter Check.

import { emailConfirmed, VERIFY_FRESH_DAYS, type CheckSteps } from "../match/verify.ts";
import { validButFormatDiffers } from "./bounce.ts";
import { federalHolidayOn } from "./holidays.ts";
import {
  addDays,
  paceCap,
  paceStartFromDay,
  dayStatus,
  dripQueue,
  followupDaysFor,
  localDate,
  newInvestorRoom,
  nextWeekday,
  heldByBreak,
  sentSincePush,
  type LiveSettings,
  type PacedContact,
  type QueueMessage,
  type SendDayHolds,
} from "./live.ts";

const DAY_MS = 86_400_000;
export const FRESH_MS = VERIFY_FRESH_DAYS * DAY_MS;
/** Sent and no bounce for this long: delivered. */
export const DELIVERED_AFTER_MS = 72 * 60 * 60 * 1000;
/**
 * The evening push (vercel.json, /api/cron/presend, right after the check) runs at this UTC hour:
 * 5pm Pacific in winter (PST), 6pm in summer. Its contacts first go out the next Business Day.
 */
export const PUSH_HOUR_UTC = 1;
/** A check started this long after the push hour is still for that push (the cron runs both in one call). */
const PUSH_GRACE_MS = 2 * 60 * 60 * 1000;

export type DeliveryProof = {
  last_sent_at: string | null;
  delivered_at: string | null;
  replied_at: string | null;
  bounced_at: string | null;
};

export type StoredCheck = {
  status: string | null;
  steps: CheckSteps;
  checked_at: string | null;
  had_error: boolean;
};

export type Verdict =
  | { kind: "pass"; reason: string; source: "delivered" | "replied" | "kept" | "check" }
  | { kind: "fail"; reason: string }
  /** Run the web search (and Hunter if it doesn't settle it). `mailbox`: a fresh Hunter result to reuse. */
  | { kind: "check"; reuseMailbox: boolean }
  /** Hunter rated it valid but the firm's format differs: Hunter's lookup for the address in the firm's format. */
  | { kind: "lookup" };

/** The stepsVerdict reason for a valid mailbox whose address doesn't follow the firm's format. */
export const FORMAT_DIFFERS_REASON = "Hunter: the mailbox accepts mail, but the firm's other addresses use a different format.";

const ms = (at: string | null | undefined) => (at ? Date.parse(at) : NaN);
const within = (at: string | null | undefined, now: number, span: number) => {
  const t = ms(at);
  return Number.isFinite(t) && now - t <= span;
};

/** What the steps of a finished check say. Null: they don't settle it. */
export function stepsVerdict(steps: CheckSteps): { pass: boolean; reason: string } | null {
  const role = steps.role?.result;
  if (role === "left_firm") {
    const now = steps.role?.newFirm ? ` (now at ${steps.role.newFirm})` : "";
    return { pass: false, reason: `Left the fund${now}.` };
  }
  if (role === "role_changed") {
    return { pass: false, reason: steps.role?.currentTitle ? `Now ${steps.role.currentTitle}, not an investing role.` : "Not in an investing role." };
  }
  if (steps.public?.result === "found") return { pass: true, reason: "A page shows this exact address for this person." };
  const mailbox = steps.mailbox?.result;
  if (mailbox === "invalid") return { pass: false, reason: "Hunter: the mailbox does not exist." };
  if (validButFormatDiffers(steps)) return { pass: false, reason: FORMAT_DIFFERS_REASON };
  if (mailbox === "disposable") return { pass: false, reason: "Hunter: a disposable address." };
  if (mailbox === "valid") return { pass: true, reason: "Hunter: the mailbox accepts mail." };
  if (emailConfirmed(steps)) {
    return { pass: true, reason: `The server accepts every address; the firm's published addresses use the same format (${steps.pattern?.pattern || "same format"}).` };
  }
  if (mailbox === "accept_all") {
    return {
      pass: false,
      reason:
        steps.pattern?.result === "differs"
          ? "The server accepts every address and the firm's published addresses use a different format."
          : "The server accepts every address, and nothing shows this one is right.",
    };
  }
  if (mailbox === "webmail") return { pass: false, reason: "A personal webmail address that can't be tied to the fund." };
  if (mailbox === "unknown") return { pass: false, reason: "Neither the web search nor Hunter could confirm the address." };
  return null;
}

/**
 * The verdict before any new search. `decision` is Rupert's for this client.
 * A check counts while it is under 180 days old and had no failed step.
 */
export function presendVerdict(input: {
  delivery: DeliveryProof | null;
  check: StoredCheck | null;
  decision: "keep" | "remove" | null;
  now: number;
}): Verdict {
  const { delivery, check, decision, now } = input;
  if (decision === "remove") return { kind: "fail", reason: "Removed by Rupert." };
  if (delivery) {
    const bounced = ms(delivery.bounced_at);
    const proven = Math.max(ms(delivery.delivered_at) || 0, ms(delivery.replied_at) || 0);
    if (Number.isFinite(bounced) && bounced >= proven) return { kind: "fail", reason: "An earlier email to this address bounced." };
    if (within(delivery.replied_at, now, FRESH_MS)) return { kind: "pass", reason: "Replied to an earlier email.", source: "replied" };
    if (within(delivery.delivered_at, now, FRESH_MS)) return { kind: "pass", reason: "An earlier email was delivered.", source: "delivered" };
  }
  if (decision === "keep") return { kind: "pass", reason: "Kept by Rupert.", source: "kept" };
  if (check && check.checked_at && !check.had_error && within(check.checked_at, now, FRESH_MS)) {
    const steps = check.steps ?? {};
    const settled = stepsVerdict(steps);
    if (settled?.pass) return { kind: "pass", reason: settled.reason, source: "check" };
    const hard =
      steps.role?.result === "left_firm" ||
      steps.role?.result === "role_changed" ||
      steps.mailbox?.result === "invalid" ||
      steps.mailbox?.result === "disposable";
    if (settled && hard) return { kind: "fail", reason: settled.reason };
    if (validButFormatDiffers(steps)) return { kind: "lookup" };
    // A fresh check that never searched for the exact address (Verify Emails) gets that search, reusing its Hunter result.
    if (!steps.public) return { kind: "check", reuseMailbox: Boolean(steps.mailbox && steps.mailbox.result !== "error") };
    return { kind: "fail", reason: settled?.reason ?? "Not confirmed by the last check." };
  }
  return { kind: "check", reuseMailbox: false };
}

/** Business Day: Monday to Friday, not a US federal holiday. */
export function isBusinessDay(day: string) {
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
  return weekday !== 0 && weekday !== 6 && !federalHolidayOn(day);
}

export function nextBusinessDay(day: string) {
  let next = day;
  do next = addDays(next, 1);
  while (!isBusinessDay(next));
  return next;
}

/**
 * The send day this check is for, in the campaign's timezone: the next evening push at
 * PUSH_HOUR_UTC (or the one that started under two hours ago), whose contacts first go out the
 * next Business Day after that evening.
 */
export function targetSendDay(now: number, timeZone: string) {
  const d = new Date(now);
  const pushToday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), PUSH_HOUR_UTC);
  const push = now < pushToday + PUSH_GRACE_MS ? pushToday : pushToday + DAY_MS;
  return nextBusinessDay(localDate(push, timeZone));
}

/** The push instant on a day, for the queue's "now". */
export function pushInstant(day: string) {
  return Date.parse(`${day}T${String(PUSH_HOUR_UTC).padStart(2, "0")}:00:00Z`);
}

/** Spare contacts checked beyond the day's room, so a failure doesn't leave the day short. */
export function spareFor(room: number) {
  return room <= 0 ? 0 : Math.max(3, Math.ceil(room * 0.3));
}

/**
 * Add Leads opens when the next batch is complete: full (every place taken by a contact that passed
 * the check), or as full as the list allows (some passed and nothing is left to check for that day).
 */
export function batchComplete(batch: { room: number; ready: number; unchecked: number }) {
  return batch.room > 0 && (batch.ready >= batch.room || (batch.ready > 0 && batch.unchecked === 0));
}

/** HH:MM on the clock of `timeZone`. */
function localClock(now: number, timeZone: string) {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(now));
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
    return `${get("hour")}:${get("minute")}`;
  } catch {
    return new Date(now).toISOString().slice(11, 16);
  }
}

/**
 * When the first emails go out if the campaign is activated at `now`. Activate never sends at once:
 * before the sending window opens on a Business Day, from its opening that day; once it has opened
 * (or after it closed, or on a day off), from its opening on the next Business Day. Activate sets
 * the campaigns' start date in Instantly to `day`. Times are on the campaign's clock (`timeZone`).
 */
export function firstSendWindow(now: number, settings: { timezone: string; from: string; to: string }) {
  const today = localDate(now, settings.timezone);
  const clock = localClock(now, settings.timezone);
  if (isBusinessDay(today) && clock < settings.from) {
    return { day: today, today: true, startsNow: false, from: settings.from, to: settings.to };
  }
  return { day: nextBusinessDay(today), today: false, startsNow: false, from: settings.from, to: settings.to };
}

const clockText = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return `${((h + 11) % 12) + 1}${m ? `:${String(m).padStart(2, "0")}` : ""}${h < 12 ? "am" : "pm"}`;
};
const zoneText = (tz: string) => (tz === "America/Detroit" || tz === "America/New_York" ? "Eastern" : tz);

/** firstSendWindow in words: "today, from 9am Eastern" or "Monday, Nov 30, from 9am Eastern". */
export function firstSendText(settings: { timezone: string; from: string; to: string }, now: number = Date.now()) {
  const w = firstSendWindow(now, settings);
  const zone = zoneText(settings.timezone);
  if (w.today) return `today, from ${clockText(w.from)} ${zone}`;
  const day = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${w.day}T12:00:00Z`));
  return `${day}, from ${clockText(w.from)} ${zone}`;
}

/**
 * Where the client stands on their three Go Live steps, for Rupert's emails:
 * what is done, what is left, and whose move it is once all three are in.
 */
export function launchProgressText(steps: { inbox: string | null; invoicePaid: boolean; approved: boolean }) {
  const done = [
    steps.inbox ? `inbox connected (${steps.inbox})` : null,
    steps.invoicePaid ? "first monthly invoice paid" : null,
    steps.approved ? "launch approved" : null,
  ].filter(Boolean);
  const left = [
    steps.inbox ? null : "connect the inbox",
    steps.invoicePaid ? null : "pay the first monthly invoice",
    steps.approved ? null : "approve the launch",
  ].filter(Boolean);
  const lines = [`Go Live steps done: ${done.length} of 3${done.length ? `: ${done.join(", ")}` : ""}.`];
  lines.push(
    left.length
      ? `Still with the client: ${left.join(", ")}.`
      : "All three are in. Activation is manual: Add leads (paused), check them in Instantly, then Activate. Nothing is sent until you activate.",
  );
  return lines.join("\n");
}

export type UpcomingDay = {
  day: string;
  /** New investors whose first email goes out that day. */
  firsts: number;
  /** Follow-ups due that day. */
  followups: number;
  /** A few of the funds getting a first email that day, in order. */
  funds: string[];
  /** How many funds that day in all (funds can repeat across contacts). */
  fundCount: number;
};

/**
 * The next `count` Business Days from `today` (today included while it is one), as they will run:
 * the contacts already in Instantly, then each day's new investors taken from the queue in order,
 * as the daily push does (the room the day's cap leaves after follow-ups), with their follow-ups
 * counted on later days. An estimate: replies stop follow-ups, and the pre-send check can swap a
 * contact for another at the same fund.
 */
export function upcomingDays<T extends QueueMessage & PacedContact>(
  messages: T[],
  options: {
    settings: Pick<LiveSettings, "followup_days" | "timezone" | "ramp" | "daily_limit" | "full_pace_from" | "wave2_delay_days">;
    today: string;
    liveDay: string;
    wave2Released: boolean;
    followupsPerContact: number;
    count?: number;
    /** The client's confirmed Weekly Readiness choice for a day (holidays.ts offDayFor). Absent: Business Days as before. */
    sendingOn?: (day: string) => boolean | undefined;
    /** The client's first sending day (live.ts paceStartOf), for the pace. Absent: worked out from liveDay. */
    paceStart?: string | null;
    /** The client's Send Day holds (live.ts): the Soft Launch counts Send Days. Absent: the calendar rule. */
    holds?: SendDayHolds | null;
  },
): UpcomingDay[] {
  const { settings } = options;
  const sim: T[] = messages.map((m) => ({ ...m }));
  const days: UpcomingDay[] = [];
  const sendingOn = options.sendingOn;
  // A break (paused, with a known return day) holds every day before that day: the days shown start when sending does.
  const onBreak = options.holds?.pausedUntil ? options.holds : null;
  // The one calendar rule (live.ts dayStatus): the day choice when one is given, else Business Days; then the break.
  const meant = (d: string) => dayStatus(d, null, { choice: sendingOn?.(d) }).planned;
  const sends = onBreak ? (d: string) => meant(d) && !heldByBreak(d, onBreak) : meant;
  const after = (d: string) => {
    let next = d;
    do next = addDays(next, 1);
    while (!sends(next));
    return next;
  };
  let day = sends(options.today) ? options.today : after(options.today);
  // Leads loaded for an earlier day that was turned off take places from the first day shown (live.ts RoomCarry).
  const carry = sendingOn ? { sends, from: day } : null;
  // What a pause kept waiting in Instantly (the holds know when it began): it goes first once the
  // campaign sends again, within each day's cap, before any new investor gets a place.
  // - A lead loaded but never emailed gets its first email on the first day shown.
  // - A follow-up that came due during the pause goes on the first days shown; the contact's next
  //   follow-up is counted from the day that one goes, as Instantly does.
  const paused = options.holds?.pausedFrom ? options.holds : null;
  const stopped = (c: T) => Boolean(c.replied_at || c.bounced_at || c.unsubscribed_at || c.sequence_stopped_at || c.fund_stopped_at);
  /** Contacts with a follow-up held by the pause: their follow-ups are counted here, not from their first email's day. */
  const held = new Set<T>();
  /** Held follow-ups waiting to go, oldest first: each is the follow-up's number (0 the first, 1 the second). */
  const queue: number[] = [];
  /** Follow-ups after a held one, by the day they come due. */
  const dueLater = new Map<string, number[]>();
  if (paused) {
    const from = paused.pausedFrom as string;
    for (const c of sim) {
      if (c.slot !== "active" || !c.pushed_at || stopped(c)) continue;
      const sent = sentSincePush(c);
      if (!sent) {
        const added = localDate(c.pushed_at, settings.timezone);
        const first = c.planned_send_day && c.planned_send_day > added ? c.planned_send_day : added;
        if (first < day) c.planned_send_day = day;
        continue;
      }
      const dues = followupDaysFor(localDate(sent, settings.timezone), settings.followup_days, options.followupsPerContact);
      const waiting = dues.findIndex((d) => d >= from && d < day && !paused.sent?.has(d));
      if (waiting < 0) continue;
      held.add(c);
      queue.push(waiting);
    }
  }
  const perContact = Math.max(0, Math.min(2, options.followupsPerContact));
  for (let i = 0; i < (options.count ?? 5); i += 1) {
    const cap = paceCap(settings, options.paceStart ?? paceStartFromDay(options.liveDay), day, options.holds);
    for (const [due, numbers] of Array.from(dueLater)) {
      if (due > day) continue;
      queue.push(...numbers);
      dueLater.delete(due);
    }
    // The room without the held contacts' follow-ups (counted from the queue instead).
    const roomList = held.size > 0 ? sim.map((c) => (held.has(c) ? { ...c, sequence_stopped_at: day } : c)) : sim;
    const free = newInvestorRoom(roomList, day, settings, cap, options.followupsPerContact, undefined, false, carry);
    const going = queue.splice(0, Math.min(queue.length, free));
    for (const number of going) {
      if (number + 1 >= perContact) continue;
      const next = nextWeekday(addDays(day, settings.followup_days[number + 1]));
      dueLater.set(next, [...(dueLater.get(next) ?? []), number + 1]);
    }
    const lateToday = going.length;
    const room = free - lateToday;
    // Only days after today get new investors here: today's were added by this morning's push.
    // A full day takes no one: dripQueue reads a limit of 0 as "no limit", which put the whole line on that day.
    const taken = day === options.today || room <= 0 ? [] : dripQueue(sim, { delayDays: settings.wave2_delay_days, releasedEarly: options.wave2Released, limit: room, now: pushInstant(day) });
    const stamp = `${day}T17:00:00.000Z`;
    for (const m of taken) m.pushed_at = stamp;
    let firsts = 0;
    let followups = lateToday;
    const fundsToday: string[] = [];
    for (const c of sim) {
      if (c.slot !== "active" || !c.pushed_at) continue;
      // The day it was added, as before, or the weekly push's planned day when that is later (as live.ts firstDayOf).
      const added = localDate(c.pushed_at, settings.timezone);
      const sent = sentSincePush(c);
      const first = sent ? localDate(sent, settings.timezone) : c.planned_send_day && c.planned_send_day > added ? c.planned_send_day : added;
      if (first === day) {
        firsts += 1;
        fundsToday.push(c.fund_name);
      } else if (!held.has(c) && !c.replied_at && !c.bounced_at && !c.unsubscribed_at && !c.sequence_stopped_at && !c.fund_stopped_at && followupDaysFor(first, settings.followup_days, options.followupsPerContact).includes(day)) {
        followups += 1;
      }
    }
    const unique = Array.from(new Set(fundsToday.filter(Boolean)));
    days.push({ day, firsts, followups, funds: unique.slice(0, 4), fundCount: unique.length });
    day = after(day);
  }
  return days;
}

/**
 * The nightly check's walk over the queue, in order: contacts that passed or are unchecked count
 * toward what the day needs plus spares (`want`); failed ones and ones skipped this run don't.
 * Returns that window; its unchecked contacts get the Web & Hunter Check, its passed ones only the
 * cheap re-check (heldPassFailure).
 */
export function walkQueue<T extends { id: string; send_check?: "pass" | "fail" | null }>(queue: T[], want: number, skipped: Set<string>) {
  const window: T[] = [];
  for (const m of queue) {
    if (window.length >= want) break;
    if (skipped.has(m.id)) continue;
    if (m.send_check === "pass" || !m.send_check) window.push(m);
  }
  return { window, toCheck: window.filter((m) => m.send_check !== "pass"), passed: window.filter((m) => m.send_check === "pass") };
}

/**
 * A contact that already passed and isn't pushed yet (a pass can wait days, e.g. from the Saturday
 * Weekly Readiness run): only presendVerdict's cheap fail cases, no new search. The address has
 * bounced since (shared proof, any client) or Rupert removed it for this client: the reason, and
 * it fails and is Swapped like a fresh fail. Null: the pass stands.
 */
export function heldPassFailure(input: { delivery: DeliveryProof | null; decision: "keep" | "remove" | null; now: number }): string | null {
  const verdict = presendVerdict({ delivery: input.delivery, check: null, decision: input.decision, now: input.now });
  return verdict.kind === "fail" ? verdict.reason : null;
}

// ---------------------------------------------------------------------------
// The Web & Hunter Check in three stages (Weekly Readiness steps 8, 9, 10). The nightly run keeps
// its single chain (presend-server.ts settle); these say, for the guided flow, what each stage
// decides for one contact, with the same verdicts settle reaches. A contact's pass is saved when it
// is final; a fail is only held (readiness_leads) until the Swap stage saves it and Swaps.

export type WebStageDecision =
  | { kind: "pass"; reason: string; how: "verified" | "reused" }
  /** Final fail without a search: held for the Swap stage. */
  | { kind: "swap"; reason: string }
  /** Hunter rated it valid but the firm's format differs: Hunter's lookup, in the Hunter stage. */
  | { kind: "lookup" }
  /** Run the web search; `reuseMailbox`: a fresh Hunter result the Hunter stage may reuse. */
  | { kind: "search"; reuseMailbox: boolean };

/**
 * The web stage's first look at a contact, before any search: one that already passed keeps its
 * pass unless the cheap re-check fails it (heldPassFailure); a blocked domain fails; otherwise
 * presendVerdict decides, as it does at the top of settle.
 */
export function webStageDecision(input: { sendCheck: "pass" | "fail" | null; heldFail: string | null; blocked: string | null; verdict: Verdict }): WebStageDecision {
  if (input.sendCheck === "pass") return input.heldFail ? { kind: "swap", reason: input.heldFail } : { kind: "pass", reason: "Already verified.", how: "verified" };
  if (input.blocked) return { kind: "swap", reason: input.blocked };
  const v = input.verdict;
  if (v.kind === "pass") return { kind: "pass", reason: v.reason, how: "reused" };
  if (v.kind === "fail") return { kind: "swap", reason: v.reason };
  if (v.kind === "lookup") return { kind: "lookup" };
  return { kind: "search", reuseMailbox: v.reuseMailbox };
}

export type AfterWeb = { kind: "pass"; reason: string } | { kind: "swap"; reason: string } | { kind: "hunter" };

/** After the web search: settled by it (a page shows the address, or the person left), or on to Hunter. */
export function afterWebSearch(steps: CheckSteps): AfterWeb {
  const settled = stepsVerdict(steps);
  if (!settled) return { kind: "hunter" };
  // validButFormatDiffers needs a mailbox result, which the web search never has.
  return settled.pass ? { kind: "pass", reason: settled.reason } : { kind: "swap", reason: settled.reason };
}

export type AfterHunter = { kind: "pass"; reason: string } | { kind: "swap"; reason: string } | { kind: "lookup" };

/**
 * After Hunter's mailbox check (web steps plus the mailbox): the same outcome as the end of settle.
 * Not settled is a fail ("Not confirmed"), which the nightly run Swaps too; valid with a different
 * format gets Hunter's lookup.
 */
export function afterHunter(steps: CheckSteps, error?: string | null): AfterHunter {
  const settled = stepsVerdict(steps);
  if (!settled) return { kind: "swap", reason: error ? `Not confirmed: ${error}` : "Not confirmed." };
  if (settled.pass) return { kind: "pass", reason: settled.reason };
  if (validButFormatDiffers(steps)) return { kind: "lookup" };
  return { kind: "swap", reason: settled.reason };
}

export type SwapStageDecision = { kind: "swap" } | { kind: "gone"; reason: string };

/**
 * The Swap stage's look at a contact's CURRENT row, just before it would save a fail and Swap:
 * a later run may have sent, passed or Swapped it since the lead was held. Only a contact still
 * active, unpushed and not passed (or whose pass the cheap re-check fails) is Swapped. A fail is
 * never written on a pushed contact.
 */
export function swapStageDecision(current: { exists: boolean; pushed: boolean; slot: string | null; sendCheck: "pass" | "fail" | null; heldFail: string | null }): SwapStageDecision {
  if (!current.exists) return { kind: "gone", reason: "No longer in the campaign." };
  if (current.pushed) return { kind: "gone", reason: "Already sent." };
  if (current.slot !== "active") return { kind: "gone", reason: "Already Swapped." };
  if (current.sendCheck === "pass" && !current.heldFail) return { kind: "gone", reason: "Passed in another run." };
  if (current.sendCheck === "fail") return { kind: "gone", reason: "Already failed and Swapped in another run." };
  return { kind: "swap" };
}

export type HunterStageGate = { kind: "pass"; reason: string } | { kind: "readdress"; reason: string } | { kind: "check" };

/**
 * The Hunter stage's look at a contact before Hunter: passed in another run since, or its address
 * changed since the web check (a correction or a bounce lookup), in which case the old web result
 * mustn't be combined with the new address: it goes back to the web check.
 */
export function hunterStageGate(input: { checkedEmail: string; currentEmail: string; sendCheck: "pass" | "fail" | null }): HunterStageGate {
  if (input.sendCheck === "pass") return { kind: "pass", reason: "Passed in another run." };
  const a = input.checkedEmail.trim().toLowerCase();
  const b = input.currentEmail.trim().toLowerCase();
  if (a && b && a !== b) return { kind: "readdress", reason: `The address changed since the web check (now ${input.currentEmail.trim()}): re-do step 8 to check it.` };
  return { kind: "check" };
}
