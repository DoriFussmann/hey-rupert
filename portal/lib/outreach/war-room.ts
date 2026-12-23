// The War Room: every live campaign on one page. Each client gets one row of
// checks (today, and the next 7 days); each check is one of five states. Green
// says nothing; anything else says what to look at. Pure module: the rules
// only, no loading. Data comes from war-room-server.ts.

import { WAITING_WITHIN_DAYS, addDays, dayStatus, firstDayOf, followupDaysFor, localDate, nextWeekday, paceCap, paceStartFromDay, sentSincePush, type DayReason, type LiveSettings, type PacedContact, type SendDayHolds } from "./live.ts";

export type CellState = "ok" | "watch" | "problem" | "pending" | "na";

/** One check for one client: its state, a short value (shown when it isn't green) and one plain sentence. */
export type Cell = { state: CellState; value: string; detail: string };

export const TODAY_CHECKS = [
  { id: "running", label: "Running" },
  { id: "inbox", label: "Inbox" },
  { id: "sending", label: "Sending" },
  { id: "delivery", label: "Delivered" },
  { id: "bounce", label: "Bounce" },
  { id: "replies", label: "Replies" },
] as const;

export const WEEK_CHECKS = [
  { id: "nextBatch", label: "Next Batch" },
  { id: "leads", label: "Leads" },
  { id: "schedule", label: "Schedule" },
  { id: "copy", label: "Copy" },
] as const;

export type CheckId = (typeof TODAY_CHECKS)[number]["id"] | (typeof WEEK_CHECKS)[number]["id"];
export type Cells = Record<CheckId, Cell>;

// ---------------------------------------------------------------------------
// The lines (CEO, 2026-12-03): bounce 3% is a watch, 5% a problem, counted
// only once 30 emails went out.

export const BOUNCE_WATCH = 0.03;
export const BOUNCE_PROBLEM = 0.05;
export const MIN_SENDS_FOR_RATES = 30;
/** The bounce check looks at this many days back, today included. */
export const BOUNCE_WINDOW_DAYS = 7;
/** Fewer sending days of leads left than this is a watch. */
export const RUNWAY_WATCH_DAYS = 5;
/** A stored inbox status older than this is no longer trusted. */
export const INBOX_STALE_MS = 26 * 60 * 60 * 1000;
/** A reply waiting on Rupert longer than this is a problem. */
export const REPLY_PROBLEM_MS = 24 * 60 * 60 * 1000;
/** Nothing sent this long into the sending window is a problem. */
export const SENDING_GRACE_MIN = 120;
/** A job run with no result after this long didn't finish. */
export const JOB_UNFINISHED_MS = 15 * 60 * 1000;
/** A nightly job that hasn't run for this long is a problem. */
export const JOB_STALE_MS = 26 * 60 * 60 * 1000;

const cell = (state: CellState, value: string, detail: string): Cell => ({ state, value, detail });
const pct = (n: number) => `${(Math.round(n * 1000) / 10).toFixed(1)}%`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------------------
// Today

/**
 * Instantly's campaign statuses: 0 draft, 1 active, 2 paused, 3 completed, 4 running subsequences,
 * -99 account suspended, -1 accounts unhealthy, -2 bounce protect. A completed campaign has sent
 * everything it holds and picks up again when the evening push adds contacts: not a fault.
 */
export function campaignStatusText(status: number) {
  switch (status) {
    case 0:
      return "Draft";
    case 1:
      return "Active";
    case 2:
      return "Paused";
    case 3:
      return "Completed";
    case 4:
      return "Running subsequences";
    case -99:
      return "Account suspended";
    case -1:
      return "Accounts unhealthy";
    case -2:
      return "Bounce protect";
    default:
      return `Status ${status}`;
  }
}

export function runningCell(input: {
  pausedAt: string | null;
  holidayPausedAt: string | null;
  stopReason: string | null;
  /** Each of the client's running Instantly campaigns, as Instantly reports it now. Null: Instantly couldn't be asked. */
  statuses: number[] | null;
  instantlyError?: string | null;
}): Cell {
  if (input.holidayPausedAt) return cell("pending", "Holiday", "Paused for a US federal holiday; it resumes on its own the next Business Day.");
  if (input.pausedAt) return cell("problem", "Paused", `The campaign is paused${input.stopReason ? ` (${input.stopReason})` : ""}. Nothing goes out until it is resumed.`);
  // Not knowing is not "fine": the row must not read as all good while Instantly can't confirm it.
  if (!input.statuses) return cell("watch", "Unknown", `Couldn't confirm with Instantly that the campaign is running${input.instantlyError ? `: ${input.instantlyError}` : "."}`);
  if (input.statuses.length === 0) return cell("problem", "None", "No Instantly campaign is linked to this client.");
  const stopped = input.statuses.filter((s) => s < 0);
  if (stopped.length) return cell("problem", campaignStatusText(stopped[0]), `Instantly stopped a campaign: ${campaignStatusText(stopped[0])}.`);
  if (input.statuses.includes(2)) return cell("problem", "Paused", "A campaign is paused in Instantly, though the portal has it running.");
  if (input.statuses.includes(0)) return cell("problem", "Draft", "A campaign is still a draft in Instantly: it was never activated.");
  return cell("ok", "Running", `Running in Instantly (${plural(input.statuses.length, "campaign")}).`);
}

export function inboxCell(input: {
  email: string | null;
  /** Instantly's account status: 1 active, 2 paused, negative an error. */
  status: number | null;
  /** When that status was read. */
  checkedAt: string | null;
  now: number;
}): Cell {
  if (!input.email) return cell("problem", "None", "No sending inbox is connected.");
  if (typeof input.status === "number" && input.status < 0) return cell("problem", "Disconnected", `${input.email} is disconnected in Instantly (error ${input.status}). Nothing can be sent until the client reconnects it.`);
  if (input.status === 2) return cell("problem", "Paused", `${input.email} is paused in Instantly.`);
  const age = input.checkedAt ? input.now - Date.parse(input.checkedAt) : Number.POSITIVE_INFINITY;
  if (input.status !== 1) return cell("watch", "Not checked", `${input.email}: Instantly's status for it isn't known${input.status == null ? "" : ` (status ${input.status})`}.`);
  if (age > INBOX_STALE_MS) return cell("watch", "Stale", `${input.email} was connected at the last check, but that was over a day ago.`);
  return cell("ok", "Connected", `${input.email} is connected.`);
}

const minutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

export function sendingCell(input: {
  /** Monday to Friday. */
  weekday: boolean;
  /** The federal holiday today, if any. */
  holiday: string | null;
  paused: boolean;
  /** Emails the day was set to send: first emails loaded for it plus follow-ups due. */
  planned: number;
  sent: number;
  bounced: number;
  /** Today's bounces with no Swap or new address yet. */
  unhandledBounces: number;
  /** The clock now and the sending window, as HH:MM in the campaign's timezone. */
  clock: string;
  from: string;
  to: string;
  /** Approved investors not started yet. */
  remaining: number;
  /** The campaign's first sending day, when it is still ahead ("Fri, Dec 4"). */
  startsOn?: string | null;
  /** Today is off for this client (This Week or Weekly Readiness), or held for the day by the Send Day Guard. */
  off?: boolean;
}): Cell {
  if (!input.weekday) return cell("na", "Weekend", "No sending at the weekend.");
  if (input.startsOn) return cell("na", "Not started", `The first emails go out ${input.startsOn}.`);
  if (input.holiday) return cell("na", "Holiday", `No sending today: ${input.holiday}.`);
  if (input.off) return cell("na", "Off", "No sending today: the day is off for this client (This Week), and the Send Day Guard holds it.");
  if (input.paused) return cell("na", "Paused", "Paused: nothing is set to go out.");
  const delivered = Math.max(0, input.sent - input.bounced);
  const progress = `${delivered} of ${input.planned}`;
  if (input.planned === 0) {
    if (input.remaining > 0) return cell("problem", "0 loaded", "Nothing is loaded for today, though investors are still waiting to start.");
    return cell("ok", "0", "Nothing is due today: every investor has had every email.");
  }
  if (input.unhandledBounces > 0) return cell("watch", progress, `${plural(input.unhandledBounces, "bounce")} today not handled yet; the nightly check retries.`);
  const now = minutes(input.clock);
  if (now < minutes(input.from)) return cell("ok", progress, `${plural(input.planned, "email")} loaded; the window opens at ${input.from} Eastern.`);
  if (now >= minutes(input.to)) {
    if (delivered < input.planned) return cell("watch", progress, `The day closed short: ${progress} delivered.`);
    return cell("ok", progress, `Day done: ${progress} delivered.`);
  }
  if (input.sent === 0 && now - minutes(input.from) >= SENDING_GRACE_MIN) return cell("problem", progress, `Nothing has gone out yet, ${Math.floor((now - minutes(input.from)) / 60)} hours into the window.`);
  return cell("ok", progress, `${progress} delivered so far today.`);
}

/** Delivered % since launch, against the bounce lines turned round (97% and 95%). */
export function deliveryCell(input: { sent: number; bounced: number }): Cell {
  const delivered = Math.max(0, input.sent - input.bounced);
  if (input.sent === 0) return cell("na", "No sends", "Nothing sent yet.");
  const rate = delivered / input.sent;
  const count = `${delivered} of ${input.sent} delivered since launch`;
  if (input.sent < MIN_SENDS_FOR_RATES) return cell("na", pct(rate), `Too early to judge: ${count} (the line applies from ${MIN_SENDS_FOR_RATES} sent).`);
  if (rate < 1 - BOUNCE_PROBLEM) return cell("problem", pct(rate), `${pct(rate)} delivered, under ${pct(1 - BOUNCE_PROBLEM)}: ${count}.`);
  if (rate < 1 - BOUNCE_WATCH) return cell("watch", pct(rate), `${pct(rate)} delivered, under ${pct(1 - BOUNCE_WATCH)}: ${count}.`);
  return cell("ok", pct(rate), `${pct(rate)} delivered: ${count}.`);
}

/**
 * Bounce rate over the last BOUNCE_WINDOW_DAYS days: whether it is happening now. `window`: the
 * period the counts cover, in words ("since the first sending day" for the Soft Launch gate); the
 * lines are the same.
 */
export function bounceCell(input: { sent: number; bounced: number; window?: string }): Cell {
  const window = input.window ?? `in the last ${BOUNCE_WINDOW_DAYS} days`;
  if (input.sent === 0) return cell("na", "No sends", `Nothing sent ${window}.`);
  const rate = input.bounced / input.sent;
  const count = `${input.bounced} of ${input.sent} ${window}`;
  if (input.sent < MIN_SENDS_FOR_RATES) return cell("na", pct(rate), `Too early to judge: ${count} bounced (the line applies from ${MIN_SENDS_FOR_RATES} sent).`);
  if (rate >= BOUNCE_PROBLEM) return cell("problem", pct(rate), `Bounce rate ${pct(rate)}, over the ${pct(BOUNCE_PROBLEM)} line: ${count}.`);
  if (rate >= BOUNCE_WATCH) return cell("watch", pct(rate), `Bounce rate ${pct(rate)}, over the ${pct(BOUNCE_WATCH)} line: ${count}.`);
  return cell("ok", pct(rate), `Bounce rate ${pct(rate)}: ${count}.`);
}

/** Green means no reply is waiting on Rupert, not that replies exist. */
export function repliesCell(input: { pending: number; oldestPendingAt: string | null; total: number; now: number }): Cell {
  if (input.pending === 0) return cell("ok", String(input.total), input.total ? `${plural(input.total, "reply", "replies")} so far, none waiting for you.` : "No replies yet.");
  const old = input.oldestPendingAt ? input.now - Date.parse(input.oldestPendingAt) > REPLY_PROBLEM_MS : false;
  return cell(old ? "problem" : "watch", `${input.pending} waiting`, `${plural(input.pending, "reply", "replies")} to review${old ? ", the oldest for over a day" : ""}.`);
}

// ---------------------------------------------------------------------------
// The next 7 days

export function nextBatchCell(input: {
  /** "Fri, Dec 4". */
  dayLabel: string;
  paused: boolean;
  /** Places still free for new investors that day, after its follow-ups and the first emails already loaded. */
  room: number;
  /** First emails already loaded for that day. */
  loaded: number;
  followups: number;
  /** Contacts in line that passed the Web & Hunter Check, up to the room. */
  ready: number;
  /** Approved investors in line for that day, checked or not. */
  queued: number;
  /** Another evening check and push still runs before that day. */
  pushAhead: boolean;
}): Cell {
  const have = `${input.loaded} new and ${plural(input.followups, "follow-up")}`;
  if (input.paused) return cell("na", "Paused", "Paused: no batch is being prepared.");
  if (input.room <= 0) return cell("ok", "Full", `${input.dayLabel} is full: ${have} loaded.`);
  if (input.queued === 0) return cell(input.loaded + input.followups > 0 ? "ok" : "na", "No one left", `${input.dayLabel}: ${have}. No more investors are waiting to start.`);
  if (input.ready >= Math.min(input.room, input.queued)) return cell("ok", "Verified", `${input.dayLabel}: ${plural(input.ready, "contact")} verified for the ${input.room} free ${input.room === 1 ? "place" : "places"}.`);
  if (input.pushAhead) return cell("pending", "Tonight", `${input.dayLabel}: ${input.ready} of ${input.room} verified so far; the check and push run at 8pm Eastern.`);
  return cell(input.loaded + input.followups === 0 ? "problem" : "watch", `${input.room} short`, `${input.dayLabel} is short: ${have} loaded, ${plural(input.room, "place")} free and no push left before it.`);
}

export function leadsCell(input: { remaining: number; dailyCap: number; started: number; total: number }): Cell {
  if (input.total === 0) return cell("problem", "0", "The campaign has no approved investors.");
  if (input.remaining === 0) return cell("na", "All started", `Every investor has started (${input.started} of ${input.total}); only follow-ups remain.`);
  const days = Math.floor(input.remaining / Math.max(1, input.dailyCap));
  const text = `${plural(input.remaining, "investor")} approved and waiting, about ${days >= 20 ? "20+" : days} sending ${days === 1 ? "day" : "days"} at ${input.dailyCap} a day`;
  if (days < RUNWAY_WATCH_DAYS) return cell("watch", `${days} ${days === 1 ? "day" : "days"}`, `${text}. The list runs out soon.`);
  return cell("ok", String(input.remaining), `${text}.`);
}

/** One calendar day of a client's week ahead. */
export type WeekDay = {
  day: string;
  /** A day the client is set to send (live.ts dayStatus, the one calendar rule). */
  sending: boolean;
  holiday: string | null;
  /** Why it doesn't send (live.ts DayReason); null or absent on a sending day. */
  reason?: DayReason | null;
  /** The day a break ends, when `reason` is `break`. */
  backDay?: string | null;
  /** Before the campaign's first sending day: nothing goes out yet. */
  before?: boolean;
  cap: number;
  /** New investors that day: those already loaded in Instantly plus, after today, the ones the evening pushes will add. */
  firsts: number;
  /** Of `firsts`, the ones already loaded in Instantly. */
  loaded: number;
  followups: number;
};

/**
 * Seven calendar days from `today` as they will run. First emails count on the day they go out
 * (a contact added by the evening push goes out the next sending day; never before the campaign's
 * start day); follow-ups on the days Instantly sends them, unless the contact replied, bounced,
 * unsubscribed or was stopped. After today, each sending day's free places are filled from the
 * investors still waiting, as the evening push does. An estimate: replies stop follow-ups.
 *
 * Which days send is live.ts dayStatus, the one calendar rule (CEO, 2026-12-22): the client's day
 * choices, a break with a return day and a pause today all count, as everywhere else. With the
 * client's holds, an email whose day doesn't send is not lost: it waits in Instantly and goes on
 * the first days that do send, follow-ups first, in the room each day's cap leaves after the
 * emails due that very day (those are shown as due, as always, even past the cap), and the
 * contact's later follow-ups are counted from the day it really goes (forecastDays). Without holds: the calendar
 * alone, exactly as before.
 */
export function weekAhead(input: ForecastInput): WeekDay[] {
  return forecastDays({ ...input, count: 7 });
}

export type ForecastInput = {
  today: string;
  launchDay: string;
  sendStartDay: string | null;
  settings: Pick<LiveSettings, "ramp" | "daily_limit" | "full_pace_from" | "followup_days" | "timezone" | "to">;
  /** Follow-ups per contact: 2 for copy by fund type, 1 for copy by source. */
  followups: number;
  contacts: PacedContact[];
  /** Approved investors not in Instantly yet. */
  queued: number;
  /** The send day the next evening push fills (presend.ts targetSendDay): days before it get no more new investors. */
  nextPushDay: string;
  /** The client's first sending day (live.ts paceStartOf). Absent: worked out from launchDay. */
  paceStart?: string | null;
  /** A day choice to use instead of the holds' (true: sends, even on a holiday; false: off). Null or undefined: the holds' choice, else weekdays that aren't holidays. */
  sendingOn?: (day: string) => boolean | null | undefined;
  /** The client's Send Day holds (live.ts): its day choices, a break, a pause, the days it sent. Absent: the calendar rule. */
  holds?: SendDayHolds | null;
};

/** An email still to go: a first email (`step` 0) or a follow-up (`step` 1 the first, 2 the second) of contact `c`. */
type Pending = { c: number; step: number; day: string; late: boolean; /** No record of the contact's last email: its follow-ups are taken to go on their day (as live.ts newInvestorRoom counts them). */ assumed?: boolean };

/**
 * `count` calendar days from `today` as they will run (weekAhead is the first seven; the War Room's
 * calendar asks for a month). `followNew`: also count the follow-ups of the new investors the
 * forecast itself adds on later days (a month needs them; the week strip never did and keeps its
 * numbers).
 */
export function forecastDays(input: ForecastInput & { count: number; followNew?: boolean }): WeekDay[] {
  const { settings, holds } = input;
  const perContact = Math.max(0, Math.min(2, input.followups));
  const status = (day: string) => dayStatus(day, holds, { startDay: input.sendStartDay, choice: input.sendingOn?.(day) });
  const stoppedOf = (c: PacedContact) => Boolean(c.replied_at || c.bounced_at || c.unsubscribed_at || c.sequence_stopped_at || c.fund_stopped_at);

  // By the calendar alone: every email on the day its contact's first day gives it. All there is
  // without holds; with holds, the days already past.
  const loaded = new Map<string, number>();
  const due = new Map<string, number>();
  for (const c of input.contacts) {
    if (c.slot !== "active" || !c.pushed_at) continue;
    const added = firstDayOf(c, settings)!;
    const first = input.sendStartDay && input.sendStartDay > added ? input.sendStartDay : added;
    loaded.set(first, (loaded.get(first) ?? 0) + 1);
    if (stoppedOf(c)) continue;
    for (const d of followupDaysFor(first, settings.followup_days, input.followups)) due.set(d, (due.get(d) ?? 0) + 1);
  }

  // With holds: what is still to go, per contact, from the day the campaign's clock is at.
  const from = holds ? holds.today : null;
  const pending: Pending[] = [];
  /** Emails that went today already (a late follow-up, a first email): they keep today's place. */
  let wentFirsts = 0;
  let wentFollowups = 0;
  if (holds && from) {
    // What waits is believed back to this day (live.ts WAITING_WITHIN_DAYS), counted from the first day that sends.
    let firstOpen = from;
    for (let i = 0; i < 60 && !status(firstOpen).planned; i += 1) firstOpen = addDays(firstOpen, 1);
    const oldest = addDays(firstOpen, -WAITING_WITHIN_DAYS);
    input.contacts.forEach((c, index) => {
      if (c.slot !== "active" || !c.pushed_at) return;
      const stopped = stoppedOf(c);
      const sent = sentSincePush(c);
      if (!sent) {
        const added = firstDayOf(c, settings)!;
        const first = input.sendStartDay && input.sendStartDay > added ? input.sendStartDay : added;
        if (first >= from) pending.push({ c: index, step: 0, day: first, late: false });
        // Loaded for an earlier day and never emailed: it waits in Instantly (not when stopped, not a stale record).
        else if (!stopped && first >= oldest) pending.push({ c: index, step: 0, day: from, late: true });
        return;
      }
      const firstDay = localDate(sent, settings.timezone);
      if (firstDay === from) wentFirsts += 1;
      // The last email that really went, when the record has it; else the calendar from the first email.
      const known = c.sent_at && Date.parse(c.sent_at) >= Date.parse(sent);
      if (!known) {
        if (stopped) return;
        const days = followupDaysFor(firstDay, settings.followup_days, perContact);
        const next = days.findIndex((d) => d >= from);
        if (next >= 0) pending.push({ c: index, step: next + 1, day: days[next], late: false, assumed: true });
        return;
      }
      const step = Math.max(1, Number(c.last_step) || 1);
      const lastDay = localDate(c.sent_at as string, settings.timezone);
      if (step >= 2 && lastDay === from) wentFollowups += 1;
      if (stopped || step - 1 >= perContact) return;
      const next = nextWeekday(addDays(lastDay, settings.followup_days[step - 1]));
      if (next >= from) pending.push({ c: index, step, day: next, late: false });
      // Overdue from a day nothing was sent (a break, a pause, an off day): it waits. From a day that did send: a missed record, not a queue.
      // (Or from a day with its own cap: the day sent, but not past its cap.)
      else if (next >= oldest && (!holds.sent?.has(next) || holds.caps?.has(next))) pending.push({ c: index, step, day: from, late: true });
    });
  }

  /** The email after `p`, counted from the day `p` goes, as Instantly does. Null: none. */
  const after = (p: Pending, day: string): Pending | null => {
    if (p.step >= perContact) return null;
    if (p.c >= 0 && stoppedOf(input.contacts[p.c])) return null;
    return { c: p.c, step: p.step + 1, day: nextWeekday(addDays(day, settings.followup_days[p.step])), late: false, ...(p.assumed ? { assumed: true } : {}) };
  };

  let left = Math.max(0, input.queued);
  const end = addDays(input.today, input.count - 1);
  const out: WeekDay[] = [];
  let queue = pending;
  for (let day = from && from < input.today ? from : input.today; day <= end; day = addDays(day, 1)) {
    const shown = day >= input.today;
    const i = shown ? out.length : -1;
    const st = status(day);
    const off = (): WeekDay =>
      st.reason === "before-start"
        ? { day, sending: false, holiday: null, before: true, reason: st.reason, cap: 0, firsts: 0, loaded: 0, followups: 0 }
        : { day, sending: false, holiday: st.holiday, reason: st.reason, ...(st.backDay ? { backDay: st.backDay } : {}), cap: 0, firsts: 0, loaded: 0, followups: 0 };
    if (!from || day < from) {
      // No holds, or a day already past: the calendar's numbers.
      if (!st.planned) {
        if (shown) out.push(off());
        continue;
      }
      // A past day the client was set to send and nothing went (a pause, a failure): its emails
      // were not sent then. They are counted where they wait, from today on, not here as well.
      if (from && !st.sends) {
        if (shown) out.push({ day, sending: false, holiday: st.holiday, reason: st.reason, cap: 0, firsts: 0, loaded: 0, followups: 0 });
        continue;
      }
      const cap = paceCap(settings, input.paceStart ?? paceStartFromDay(input.launchDay), day, holds);
      const followups = due.get(day) ?? 0;
      const here = loaded.get(day) ?? 0;
      // A day whose evening push already ran keeps what it has; later days are filled from the line.
      const extra = !shown || i === 0 || day < input.nextPushDay || (from !== null && day < from) ? 0 : Math.min(Math.max(0, cap - followups - here), left);
      left -= extra;
      if (shown) out.push({ day, sending: true, holiday: st.holiday, cap, firsts: here + extra, loaded: here, followups });
      continue;
    }
    if (!st.planned) {
      // Nothing goes: what was due waits for the next day that sends.
      if (shown) out.push(off());
      continue;
    }
    // The pace: the Soft Launch for the client's first 10 sending days (holidays don't count), then full pace once Go Live is approved.
    const cap = paceCap(settings, input.paceStart ?? paceStartFromDay(input.launchDay), day, holds);
    let followups = day === from ? wentFollowups : 0;
    let here = day === from ? wentFirsts : 0;
    const going: Pending[] = [];
    const waiting: Pending[] = [];
    const later: Pending[] = [];
    // Today once the window has closed: what was to go and didn't is not going today. It waits.
    const closed = day === from && Boolean(holds?.windowClosed);
    for (const p of queue) {
      if (p.day > day) later.push(p);
      else if (closed && !(p.assumed && p.day === day && !p.late)) later.push({ ...p, late: true });
      else if (p.day === day && !p.late) going.push(p);
      else waiting.push(p);
    }
    // A day with its own cap (the Calendar): Instantly sends no more than that, so what is due today
    // beyond it waits too, with the rest (follow-ups first).
    if (holds?.caps?.has(day) && going.length > Math.max(0, cap - followups - here)) {
      going.sort((a, b) => (a.step === 0 ? 1 : 0) - (b.step === 0 ? 1 : 0));
      waiting.unshift(...going.splice(Math.max(0, cap - followups - here)));
    }
    // Due today: it goes. What waited goes in the room the cap leaves, follow-ups first, the rest tomorrow.
    for (const p of going) {
      if (p.step === 0) here += 1;
      else followups += 1;
    }
    let room = Math.max(0, cap - followups - here);
    waiting.sort((a, b) => (a.step === 0 ? 1 : 0) - (b.step === 0 ? 1 : 0));
    for (const p of waiting) {
      if (room <= 0) {
        later.push({ ...p, late: true });
        continue;
      }
      room -= 1;
      going.push(p);
      if (p.step === 0) here += 1;
      else followups += 1;
    }
    for (const p of going) {
      const next = after(p, day);
      if (next) later.push(next);
    }
    // A day whose evening push already ran keeps what it has; later days are filled from the line.
    const extra = !shown || i === 0 || day < input.nextPushDay ? 0 : Math.min(Math.max(0, cap - followups - here), left);
    left -= extra;
    if (input.followNew && extra > 0 && perContact > 0) {
      const next = nextWeekday(addDays(day, settings.followup_days[0]));
      for (let n = 0; n < extra; n += 1) later.push({ c: -1, step: 1, day: next, late: false });
    }
    queue = later;
    if (shown) out.push({ day, sending: true, holiday: st.holiday, cap, firsts: here + extra, loaded: here, followups });
  }
  return out;
}

export function scheduleCell(input: { week: WeekDay[]; paused: boolean; remaining: number }): Cell {
  if (input.paused) return cell("problem", "Paused", "Paused: nothing is scheduled for the next 7 days.");
  const sending = input.week.filter((d) => d.sending);
  const total = sending.reduce((n, d) => n + d.firsts + d.followups, 0);
  const firsts = sending.reduce((n, d) => n + d.firsts, 0);
  const empty = sending.filter((d) => d.firsts + d.followups === 0);
  const summary = `${plural(total, "email")} over ${plural(sending.length, "sending day")}: ${plural(firsts, "new investor")}, ${plural(total - firsts, "follow-up")}`;
  if (total === 0 && input.remaining === 0) return cell("na", "Done", "Nothing left to send in the next 7 days.");
  if (empty.length && input.remaining > 0) return cell("watch", `${empty.length} empty`, `${plural(empty.length, "sending day")} with nothing scheduled, though investors are waiting. ${summary}.`);
  return cell("ok", String(total), `${summary}.`);
}

/** The last stored comparison of the portal's copy with Instantly's (copy_sync_log): a check or a push. */
export type CopySyncNote = { identical: boolean | null; differing: number; at: string; /** It compared the copy version the client portal shows now. */ current: boolean };

export function copyCell(input: { status: string | null; version: number | null; unwritten: number; sync?: CopySyncNote | null }): Cell {
  const v = input.version ? `v${input.version}` : "No copy";
  if (!input.status) return cell("na", v, "No email copy step is on record for this client.");
  if (input.status !== "confirmed") return cell("watch", "Open", `The email copy isn't confirmed (${input.status ? input.status.replace(/_/g, " ") : "not started"}).`);
  if (input.unwritten > 0) return cell("watch", `${input.unwritten} unwritten`, `${plural(input.unwritten, "fund")} in the campaign ${input.unwritten === 1 ? "has" : "have"} no copy and won't be sent.`);
  // Instantly must hold exactly the portal's emails, formatting included (CEO, 2026-12-22).
  // A comparison of an earlier version says nothing about this one.
  const sync = input.sync?.current ? input.sync : null;
  if (sync && sync.identical === false) {
    const what = sync.differing > 0 ? `${plural(sync.differing, "email")} in Instantly ${sync.differing === 1 ? "differs" : "differ"} from the portal's` : "Instantly's emails couldn't all be read";
    return cell("watch", "Instantly differs", `Copy ${v}, confirmed by the client, but ${what} (checked ${sync.at.slice(0, 10)}). Open Email Copy: Check Against Instantly, then Push to Instantly.`);
  }
  return cell("ok", v, `Copy ${v}, confirmed by the client.${sync?.identical ? " Instantly's emails are identical." : ""}`);
}

// ---------------------------------------------------------------------------
// The row, and what needs attention

const RANK: Record<CellState, number> = { problem: 3, watch: 2, ok: 0, pending: 0, na: 0 };

/** The row's state is its worst check; "not due yet" and "too early" never count against it. */
export function overall(cells: Cells): { state: "ok" | "watch" | "problem"; note: string } {
  const order = [...TODAY_CHECKS, ...WEEK_CHECKS].map((c) => c.id);
  const bad = order.map((id) => cells[id]).filter((c) => RANK[c.state] > 0).sort((a, b) => RANK[b.state] - RANK[a.state]);
  if (bad.length === 0) return { state: "ok", note: "All good." };
  return { state: bad[0].state === "problem" ? "problem" : "watch", note: bad.slice(0, 2).map((c) => c.detail).join(" ") };
}

/** Rows sorted worst first, then by name. */
export function bySeverity<T extends { state: "ok" | "watch" | "problem"; company: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => RANK[b.state] - RANK[a.state] || a.company.localeCompare(b.company));
}

/**
 * One line of "Needs attention". `key` names the condition (which check, in which state), so a line
 * Rupert cleared stays cleared while that condition lasts and returns when it gets worse or comes
 * back. `group` is what the headline counts: a client, a job, or a load error.
 */
export type AttentionItem = { key: string; group: string; level: "now" | "watch" | "soon"; who: string; what: string; href?: string };

const dayLabel = (day: string) => new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

/** What is coming in a client's next 7 days that Rupert would want to know before it happens. */
export function comingUp(input: { id?: string; company: string; week: WeekDay[]; remaining: number; href?: string }): AttentionItem[] {
  const items: AttentionItem[] = [];
  const group = input.id ?? input.company;
  const sending = input.week.filter((d) => d.sending);
  for (const d of input.week) if (d.holiday) items.push({ key: `${group}:holiday:${d.day}`, group, level: "soon", who: input.company, what: `${dayLabel(d.day)}: no sending, ${d.holiday}.`, href: input.href });
  // The first day the cap changes: full pace after the Soft Launch, once Go Live is approved.
  for (let i = 1; i < sending.length; i += 1) {
    if (sending[i].cap !== sending[i - 1].cap) {
      items.push({ key: `${group}:pace:${sending[i].day}`, group, level: "soon", who: input.company, what: `${dayLabel(sending[i].day)}: steps ${sending[i].cap > sending[i - 1].cap ? "up" : "down"} from ${sending[i - 1].cap} to ${sending[i].cap} emails a day.`, href: input.href });
      break;
    }
  }
  // Days after today where follow-ups leave almost no room for new investors.
  if (input.remaining > 0) {
    const crowded = sending.slice(1).filter((d) => d.cap > 0 && d.followups >= d.cap * 0.8);
    if (crowded.length) {
      items.push({
        key: `${group}:crowded:${crowded.map((d) => d.day).join(",")}`,
        group,
        level: "soon",
        who: input.company,
        what: `Follow-ups take most of ${crowded.map((d) => dayLabel(d.day)).join(", ")}: ${crowded.map((d) => `${d.followups} of ${d.cap}`).join(", ")}, leaving little room for new investors.`,
        href: input.href,
      });
    }
  }
  return items;
}

/** Every check that isn't green, as a line for the "Needs attention" list: problems first. */
export function attentionFor(input: { id?: string; company: string; cells: Cells; href?: string }): AttentionItem[] {
  const order = [...TODAY_CHECKS, ...WEEK_CHECKS].map((c) => c.id);
  const group = input.id ?? input.company;
  return order
    .map((id) => ({ id, c: input.cells[id] }))
    .filter(({ c }) => c.state === "problem" || c.state === "watch")
    .map(({ id, c }) => ({ key: `${group}:${id}:${c.state}`, group, level: c.state === "problem" ? ("now" as const) : ("watch" as const), who: input.company, what: c.detail, href: input.href }));
}

// ---------------------------------------------------------------------------
// Clearing: Rupert has seen a line and doesn't need it on the list. The grid
// above still shows the check's real state.

/** The list in two parts: what still asks for Rupert, and what he cleared. */
export function splitAttention(items: AttentionItem[], cleared: ReadonlySet<string>): { open: AttentionItem[]; cleared: AttentionItem[] } {
  return { open: items.filter((i) => !cleared.has(i.key)), cleared: items.filter((i) => cleared.has(i.key)) };
}

/**
 * Stored cleared keys whose condition is over (the check went green, or changed state): they are
 * forgotten, so the same trouble shows again the next time it happens.
 */
export function staleClearedKeys(stored: string[], items: AttentionItem[]): string[] {
  const current = new Set(items.map((i) => i.key));
  return stored.filter((key) => !current.has(key));
}

/** The page's headline: what still asks for Rupert, counted by client (or job), cleared lines left out. */
export function attentionVerdict(input: { open: AttentionItem[]; cleared: AttentionItem[]; live: number }): string {
  const groups = (items: AttentionItem[], level: AttentionItem["level"]) => new Set(items.filter((i) => i.level === level).map((i) => i.group));
  const now = groups(input.open, "now");
  const watch = Array.from(groups(input.open, "watch")).filter((g) => !now.has(g)).length;
  const problems = now.size;
  const clearedLoud = input.cleared.filter((i) => i.level !== "soon").length;
  if (problems > 0) return `${problems} ${problems === 1 ? "problem needs" : "problems need"} you now.`;
  if (clearedLoud > 0) return watch > 0 ? `Nothing new needs you. ${watch} to watch.` : "Nothing new needs you.";
  if (watch > 0) return `Nothing is broken. ${watch} to watch.`;
  if (input.live === 0) return "No campaign is live.";
  return input.live === 1 ? "The 1 live campaign is running. Nothing to look at." : `All ${input.live} campaigns are running. Nothing to look at.`;
}

// ---------------------------------------------------------------------------
// The machinery: the scheduled jobs every campaign depends on

export type JobRun = { job: string; label: string; startedAt: string | null; ok: boolean | null; /** How long without a run is too long; a weekday-only job gets the weekend. */ staleMs?: number };

export function jobCell(run: JobRun, now: number): Cell {
  if (!run.startedAt) return cell("watch", "Never ran", `${run.label} has no recorded run.`);
  const age = now - Date.parse(run.startedAt);
  if (run.ok === false) return cell("problem", "Failed", `${run.label} failed on its last run.`);
  if (run.ok == null && age > JOB_UNFINISHED_MS) return cell("problem", "Unfinished", `${run.label} started and never finished.`);
  if (age > (run.staleMs ?? JOB_STALE_MS)) return cell("problem", "Not running", `${run.label} hasn't run for over a day.`);
  return cell("ok", "OK", `${run.label} ran.`);
}
