// Going live: the Instantly campaign, the leads, the gates before Go Live,
// delivery events and reply triage. Pure module, safe on the server and in
// the browser. See claude/rupert-outreach-spec.md in the project.

import type { CopyEmail } from "../setup.ts";
import { optOutFor } from "./copy.ts";
import { isApproved, type CoreMessage } from "./core.ts";
import { waveOf } from "./campaign.ts";
import { interleaveByTier } from "./mix.ts";
import { federalHolidayOn, offDayFor } from "./holidays.ts";

// ---------------------------------------------------------------------------
// Sending settings

/** The daily limit of emails sent from one inbox, follow-ups included. A bounce counts as sent; a same-day Swap may go over it (SAME_DAY_SWAP_OVER_CAP), as the Service Order 4.2 allows. */
export const MAX_DAILY_EMAILS = 30;

/**
 * Same-day Swap over the day's cap (on, CEO decision 2026-12-02: reach the declared number of
 * delivered emails every day when we can): a first email that bounces leaves
 * its place free, so the Swapped-in contact can go out the same afternoon and the day still reaches
 * its full number of delivered emails; Instantly's limit goes up by one per bounce for that day
 * (reset by the evening push). A Swap checked too late in the day goes first in the next morning's
 * batch. Off: a Swap goes out the same day only when the day has a free place.
 */
export const SAME_DAY_SWAP_OVER_CAP = true;

/** A Swap is sent the same day only when checked at least this long before the sending window closes. */
export const SAME_DAY_SWAP_CUTOFF_MIN = 60;

export type LiveSettings = {
  /** Emails a day from the client's inbox at full pace, follow-ups included. At most MAX_DAILY_EMAILS. */
  daily_limit: number;
  /** An Instantly timezone name. */
  timezone: string;
  from: string;
  to: string;
  /** Days before follow-up 1 and before follow-up 2. */
  followup_days: [number, number];
  /** Days after a fund's first contact is sent before its other contacts start. */
  wave2_delay_days: number;
  track_opens: boolean;
  /** The Soft Launch's email caps, in blocks of 5 sending days: [15, 15] = 15 emails a day for the first 10 sending days. */
  ramp: number[];
  /**
   * The Soft Launch gate (CEO, 2026-12-10): the first day at full pace (YYYY-MM-DD), set when Rupert
   * approves Go Live (soft-launch-server.ts) and cleared by its undo. Null: not approved, so after the
   * Soft Launch's days the cap stays at the Soft Launch pace. Kept in `settings` because every pace
   * caller already reads them (the nightly check's pinned select included), and settings can't be
   * saved once live (launch.ts settingsBlocker), so nothing else writes them.
   */
  full_pace_from: string | null;
  /** Test mode (Test Pilot clients, or any client with redirect_to_test_inbox): every email goes to a + address of this inbox. */
  test_recipient: string;
  /**
   * A test run for a real (non Test Pilot) client: every email goes to a +
   * address of test_recipient instead of the investor, at the real pace
   * (weekdays, days between emails), after the client's own approval.
   */
  redirect_to_test_inbox: boolean;
  /** At most this many contacts ever go to Instantly. 0: no limit. */
  contact_limit: number;
};

/**
 * Eastern time. Instantly's timezone list doesn't take America/New_York;
 * America/Detroit is the same clock (EST/EDT).
 */
export const EASTERN = "America/Detroit";

export const DEFAULT_LIVE_SETTINGS: LiveSettings = {
  // Every email counts: first emails and follow-ups. New investors fill
  // whatever room the day's follow-ups leave.
  daily_limit: MAX_DAILY_EMAILS,
  timezone: EASTERN,
  from: "09:00",
  to: "17:00",
  // Calendar days: 7 = 5 business days, the follow-up timing in the Service
  // Order and the campaign Plan (lib/match/plan/core.ts).
  followup_days: [7, 7],
  wave2_delay_days: 3,
  track_opens: true,
  // The Soft Launch (Service Order 4.2's warm-up): up to 15 a day for the first 10 sending days, in blocks of 5 sending days, then
  // 15 until Rupert approves Go Live. Not Instantly's warm-up.
  ramp: [15, 15],
  full_pace_from: null,
  test_recipient: "",
  redirect_to_test_inbox: false,
  contact_limit: 0,
};

const int = (value: unknown, min: number, max: number, fallback: number) => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const hhmm = (value: unknown, fallback: string) => (typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : fallback);

export function asLiveSettings(value: unknown): LiveSettings {
  const raw = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const d = DEFAULT_LIVE_SETTINGS;
  const followups = Array.isArray(raw.followup_days) ? raw.followup_days : [];
  const tzRaw = typeof raw.timezone === "string" && /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/.test(raw.timezone) ? raw.timezone : d.timezone;
  // Instantly rejects America/New_York: same clock, accepted name.
  const tz = tzRaw === "America/New_York" ? EASTERN : tzRaw;
  const ramp = Array.isArray(raw.ramp)
    ? raw.ramp.slice(0, 8).map((n) => int(n, 1, MAX_DAILY_EMAILS, -1)).filter((n) => n >= 1)
    : d.ramp;
  const from = hhmm(raw.from, d.from);
  const to = hhmm(raw.to, d.to);
  return {
    daily_limit: int(raw.daily_limit, 1, MAX_DAILY_EMAILS, d.daily_limit),
    timezone: tz,
    from: from < to ? from : d.from,
    to: from < to ? to : d.to,
    followup_days: [int(followups[0], 1, 30, d.followup_days[0]), int(followups[1], 1, 30, d.followup_days[1])],
    wave2_delay_days: int(raw.wave2_delay_days, 0, 14, d.wave2_delay_days),
    track_opens: typeof raw.track_opens === "boolean" ? raw.track_opens : d.track_opens,
    ramp,
    full_pace_from: typeof raw.full_pace_from === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.full_pace_from) ? raw.full_pace_from : null,
    test_recipient: typeof raw.test_recipient === "string" && EMAIL.test(raw.test_recipient.trim()) ? raw.test_recipient.trim().toLowerCase() : "",
    redirect_to_test_inbox: raw.redirect_to_test_inbox === true,
    contact_limit: int(raw.contact_limit, 0, 100000, 0),
  };
}

const EMAIL = /^[^\s@+]+@[^\s@]+\.[^\s@]+$/;

// ---------------------------------------------------------------------------
// Test mode: a Test Pilot client's campaign only ever emails Rupert's own inbox

const slug = (value: string) =>
  value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 20);

/**
 * The address a contact gets in test mode: a + alias of the test inbox that
 * names the fund and person and ends with the contact's id, so replies map
 * back. Google Workspace delivers every + alias to the inbox itself.
 */
export function testAddress(recipient: string, message: { id: string; fund_name: string; person: { first_name: string } }) {
  const [local, domain] = recipient.split("@");
  const tag = [slug(message.fund_name), slug(message.person.first_name), message.id.replace(/-/g, "").slice(0, 8)].filter(Boolean).join("-");
  return `${local}+${tag}@${domain}`;
}

/** The contact id prefix in a test address, or null when it isn't one. */
export function testAddressId(email: string) {
  const match = /\+[a-z0-9-]*?([0-9a-f]{8})@/i.exec(email.trim());
  return match ? match[1].toLowerCase() : null;
}

// ---------------------------------------------------------------------------
// Sending order: a proportional mix of tiers, every batch

export { interleaveByTier };

export type QueueMessage = LeadMessage & {
  tier: number;
  firm_id: string;
  pushed_at?: string | null;
  bounce?: { action: string } | null;
  /** Swapped in for another contact: goes first. */
  replaces_message_id?: string | null;
  /** Their fund has replied: none of its other contacts is added (fund-stop-server.ts). */
  fund_stopped_at?: string | null;
};

/**
 * The next contacts to add to the live campaign: approved, active, not yet
 * added, one per address. A fund's first contact is always eligible; its
 * other contacts once the first was added at least `delayDays` ago (or when
 * Rupert released them early). Due second contacts go first, then first
 * contacts, each group in a proportional mix of tiers. `limit` 0 = no limit.
 * A fund that has replied is done: none of its other contacts is added.
 */
export function dripQueue<T extends QueueMessage>(
  messages: T[],
  options: { delayDays: number; releasedEarly: boolean; limit: number; now?: number },
): T[] {
  const now = options.now ?? Date.now();
  const firstPushed = new Map<string, number>();
  for (const m of messages) {
    if (m.slot === "active" && m.pushed_at && waveOf(m) === 1) firstPushed.set(m.firm_id, Date.parse(m.pushed_at));
  }
  const firmHasFirst = new Set(messages.filter((m) => m.slot === "active" && waveOf(m) === 1).map((m) => m.firm_id));
  const seen = new Set(messages.filter((m) => m.pushed_at).map((m) => m.person.email.trim().toLowerCase()));
  const firsts: T[] = [];
  const seconds: T[] = [];
  for (const m of messages) {
    const email = m.person.email.trim().toLowerCase();
    if (m.slot !== "active" || !email || seen.has(email) || m.pushed_at || !isApproved(m) || m.fund_stopped_at) continue;
    if (waveOf(m) === 1) {
      firsts.push(m);
    } else {
      const at = firstPushed.get(m.firm_id);
      // A fund whose first contact was moved out: its next contact counts as a first one.
      if (!firmHasFirst.has(m.firm_id)) firsts.push(m);
      else if (options.releasedEarly ? at !== undefined : at !== undefined && now >= at + options.delayDays * 86_400_000) seconds.push(m);
      else continue;
    }
    seen.add(email);
  }
  // Back in line with a new address after a bounce, or Swapped in for another contact: first.
  const back = (m: T) => m.bounce?.action === "new_address" || Boolean(m.replaces_message_id);
  const queue = [...firsts.filter(back), ...interleaveByTier(seconds), ...interleaveByTier(firsts.filter((m) => !back(m)))];
  return options.limit > 0 ? queue.slice(0, options.limit) : queue;
}

// ---------------------------------------------------------------------------
// The Instantly campaign: three steps whose subject and body are per-lead variables

/**
 * One step per email each contact gets (`steps`: 3 for copy by fund type, 2
 * for copy by source). Follow-ups are always sent as replies in the same
 * thread (blank subject), so a follow-up subject written in the copy is not
 * used. A step's delay is the wait before the next one.
 */
export function campaignBody(
  name: string,
  inbox: string,
  settings: LiveSettings,
  options: {
    test?: boolean;
    testMode?: boolean;
    redirected?: boolean;
    steps?: number;
    /** A group campaign: its real sequence (group-campaign.ts), given the delays and their unit. */
    sequence?: (delays: number[], delayUnit: "days" | "minutes") => unknown[];
  } = {},
) {
  // A test send, or a Test Pilot campaign in test mode: every day, minutes instead of days.
  const fast = Boolean(options.test || options.testMode);
  const days = Object.fromEntries(["0", "1", "2", "3", "4", "5", "6"].map((key) => [key, fast ? true : key >= "1" && key <= "5"]));
  const delayUnit: "days" | "minutes" = fast ? "minutes" : "days";
  // Test send: 2 minutes apart. Test mode: the settings' days, read as minutes.
  const delays = options.test ? [2, 2] : settings.followup_days;
  const count = Math.max(1, Math.min(3, Math.round(options.steps ?? 3)));
  const steps = options.sequence ? options.sequence(delays, delayUnit) : Array.from({ length: count }, (_, i) => ({
    type: "email",
    delay: i < count - 1 ? delays[i] : 0,
    delay_unit: delayUnit,
    variants: [{ subject: i === 0 ? "{{subject_1}}" : "", body: `{{body_${i + 1}}}` }],
  }));
  return {
    name: name.slice(0, 200),
    campaign_schedule: {
      schedules: [
        {
          name: fast ? "Test" : "Weekdays",
          timing: fast ? { from: "00:00", to: "23:59" } : { from: settings.from, to: settings.to },
          days,
          timezone: settings.timezone,
        },
      ],
    },
    sequences: [{ steps }],
    email_list: [inbox],
    daily_limit: Math.min(MAX_DAILY_EMAILS, settings.daily_limit),
    stop_on_reply: true,
    // Test addresses all share one domain: stopping "for the company" would stop them all.
    stop_for_company: !fast && !options.redirected,
    stop_on_auto_reply: false,
    open_tracking: settings.track_opens,
    link_tracking: false,
    text_only: false,
  };
}

function escapeHtml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * Plain text as the HTML of an Instantly sequence step: one <div> per line, an empty line as
 * <div><br /></div>, as Instantly's own editor writes it. Instantly keeps only what is inside an
 * element in a sequence body: bare text between <br/> tags is dropped, leaving an empty email.
 */
export function toInstantlySequenceHtml(value: string) {
  return value
    .trim()
    .split(/\r?\n/)
    .map((line) => (line.trim() ? `<div>${escapeHtml(line)}</div>` : "<div><br /></div>"))
    .join("");
}

/** Plain text as Instantly HTML for a lead variable: line breaks become <br/>. */
export function toInstantlyHtml(value: string) {
  return escapeHtml(value.trim()).replace(/\r?\n/g, "<br/>");
}

export type LeadMessage = Pick<CoreMessage, "id" | "person" | "fund_name" | "emails" | "slot" | "status" | "approved_hash" | "position">;

/**
 * One contact as an Instantly lead: their own emails as variables. Every
 * email ends with the opt-out line and the client's postal address.
 */
export function leadFor(message: LeadMessage, optOutLine: string, overrideEmail?: string, postalAddress = "") {
  const vars: Record<string, string> = {};
  message.emails.filter((email: CopyEmail) => email.body.trim()).forEach((email: CopyEmail, index) => {
    const optOut = optOutFor(index, optOutLine).trim();
    const footer = [optOut, postalAddress.trim()].filter(Boolean).join("\n");
    const body = footer ? `${email.body.trimEnd()}\n\n${footer}` : email.body;
    vars[`subject_${index + 1}`] = email.subject.trim();
    vars[`body_${index + 1}`] = toInstantlyHtml(body);
  });
  return {
    email: overrideEmail ?? message.person.email.trim(),
    first_name: message.person.first_name || null,
    last_name: message.person.name.replace(message.person.first_name, "").trim() || null,
    company_name: message.fund_name,
    job_title: message.person.title || null,
    custom_variables: vars,
  };
}

/** The leads to push for a wave: active, approved, not pushed yet, one per address. */
export function leadsForWave<T extends LeadMessage & { pushed_at?: string | null }>(messages: T[], wave: 1 | 2) {
  const seen = new Set<string>();
  return messages.filter((m) => {
    const email = m.person.email.trim().toLowerCase();
    if (m.slot !== "active" || !email || seen.has(email) || m.pushed_at || waveOf(m) !== wave || !isApproved(m)) return false;
    seen.add(email);
    return true;
  });
}

export function isWave2Due(liveAt: string | null, delayDays: number, now = Date.now()) {
  if (!liveAt) return false;
  const at = Date.parse(liveAt);
  return Number.isFinite(at) && now >= at + delayDays * 86_400_000;
}

// ---------------------------------------------------------------------------
// Campaign weeks and the sending plan. A campaign week is 5 weekdays counted
// from the launch day (Week 1 = launch day and the next 4 weekdays). Dates
// are local calendar days ("YYYY-MM-DD") in the campaign's timezone.

// One formatter per time zone, kept: building an Intl.DateTimeFormat costs far more than using it, and
// these two are called once per contact per day on every page that plans or counts sends (a few
// thousand contacts made it most of a second per page).
const dayFormats = new Map<string, Intl.DateTimeFormat>();
const clockFormats = new Map<string, Intl.DateTimeFormat>();
function kept(cache: Map<string, Intl.DateTimeFormat>, timeZone: string, make: () => Intl.DateTimeFormat) {
  let format = cache.get(timeZone);
  if (!format) {
    // Throws on an unknown time zone, as building it in place did: nothing is kept for it.
    format = make();
    cache.set(timeZone, format);
  }
  return format;
}

/** The calendar day of an instant in a timezone, as YYYY-MM-DD. */
export function localDate(at: string | number | Date, timeZone: string) {
  const date = at instanceof Date ? at : new Date(at);
  try {
    return kept(dayFormats, timeZone, () => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

const dayMs = 86_400_000;
const toUtc = (day: string) => Date.parse(`${day}T12:00:00Z`);
const fromUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const isWeekendDay = (day: string) => {
  const dow = new Date(toUtc(day)).getUTCDay();
  return dow === 0 || dow === 6;
};
export const addDays = (day: string, n: number) => fromUtc(toUtc(day) + n * dayMs);

/** The weekday on or after `day`. */
export function nextWeekday(day: string) {
  let d = day;
  while (isWeekendDay(d)) d = addDays(d, 1);
  return d;
}

/** `n` weekdays after `day` (n = 0: `day` itself, moved to a weekday). */
export function addWeekdays(day: string, n: number) {
  let d = nextWeekday(day);
  for (let i = 0; i < n; i += 1) d = nextWeekday(addDays(d, 1));
  return d;
}

/** Weekdays after `start`, up to and including `day`. */
export function weekdaysBetween(start: string, day: string) {
  if (day <= start) return 0;
  let n = 0;
  for (let d = addDays(start, 1); d <= day; d = addDays(d, 1)) if (!isWeekendDay(d)) n += 1;
  return n;
}

/** The campaign week (1-based) a day falls in, counted from the launch day. */
export function campaignWeek(launchDay: string, day: string) {
  return Math.floor(weekdaysBetween(nextWeekday(launchDay), day) / 5) + 1;
}

/** The first and last weekday of campaign week `week`. */
export function weekRange(launchDay: string, week: number) {
  const start = addWeekdays(launchDay, (week - 1) * 5);
  return { start, end: addWeekdays(start, 4) };
}

// ---------------------------------------------------------------------------
// The pace (CEO, 2026-12-06; the gate 2026-12-10; Send Days 2026-12-10): the first 10 SEND DAYS of
// every client are the Soft Launch (15 a day). A Send Day is a day the client's campaign actually
// sends: a weekday that isn't a federal holiday (or a holiday Weekly Readiness turned on for the
// client), not a day the client asked not to send (Weekly Readiness turned it off), and not a day
// the campaign was paused or stopped. Counted from the client's first sending day; the launch day
// counts only if emails went out that day. `ramp` keeps its meaning in blocks of 5 Send Days
// ([15, 15] = 10 days at 15). After the Soft Launch the cap stays at its last block's pace until
// Rupert approves Go Live (settings.full_pace_from); from that day on, full pace (30), and never
// before Send Day 11. No approval, no full pace: there is no deadline and nothing automatic. This
// has nothing to do with Instantly's warm-up (the inbox feature).
//
// Which days are Send Days needs the client's holds (SendDayHolds, loaded once per client per
// request by sending-days-server.ts and passed in). Without holds every function below is exactly
// the calendar rule it always was (a weekday that isn't a federal holiday): pre-launch plans, the
// Launch Confirmation and the tests that pin it.

/** Days per ramp block: each `ramp` entry covers this many Send Days. */
export const PACE_BLOCK_DAYS = 5;

/** A day that sends by the calendar: a weekday that isn't a federal holiday. */
export const isPaceDay = (day: string) => !isWeekendDay(day) && !federalHolidayOn(day);

/**
 * What decides a client's Send Days besides the calendar (CEO, 2026-12-10). Built by sendDayHolds.
 *
 * - Past days (and today once the sending window has closed): a Send Day if the client meant to send
 *   that day (a weekday, not turned off by Weekly Readiness, not a holiday unless turned on) AND the
 *   campaign sent at least one email that day (an `email_sent` event, in the campaign's time zone).
 *   The sends are the only record of a past pause (paused_at holds only the current one), and a day
 *   with nothing sent (a pause, a stop, a technical failure) adds a day at 15 rather than ending the
 *   Soft Launch early.
 * - Today before the window closes, and future days: a day the client means to send, and today not
 *   held by a pause or stop now (or a holiday pause made for today). A pause with no return date
 *   can't be known for days after today: they are forecast as Send Days, and each is held as it
 *   arrives while the pause lasts. A pause WITH a return date (a break: "Back Jan 4" in the stop or
 *   plan note, CEO 2026-12-22) holds every day before that date (`pausedUntil`), so no forecast
 *   shows sending during the break.
 */
export type SendDayHolds = {
  /** Today in the campaign's time zone. */
  today: string;
  /** Today's sending window has closed: today is judged by its sends, like a past day. */
  windowClosed: boolean;
  /** Why today sends nothing (the campaign is paused or stopped, or holiday-paused for today), or null. */
  heldToday: string | null;
  /** Paused now with a known return day: no day before it is a Send Day. Null or absent: not paused, or no date known. */
  pausedUntil?: string | null;
  /** The return day read from the notes while paused, reached or not (pausedUntil is set only while it is still ahead). */
  pausedBack?: string | null;
  /** The day the current pause began (campaign time zone), when paused. For follow-ups the pause has kept waiting. */
  pausedFrom?: string | null;
  /** The client's honoured Weekly Readiness day choices (true sends, a holiday too; false is off). */
  choices: ReadonlyMap<string, boolean>;
  /** Days with their own email cap, set in the War Room's Calendar: the day's cap is the lower of this and the pace (dayCap). Absent: none. */
  caps?: ReadonlyMap<string, number>;
  /** The caps couldn't be read: a job that would set Instantly's limit says so instead of taking "no cap" for an answer. */
  capsUnread?: true;
  /** Days (campaign time zone) with at least one email sent. Null: unreadable, so no past day counts (never shorter at 15). */
  sent: ReadonlySet<string> | null;
  /** The sends are complete through this day; a past day after it (only past a long history) is judged as a future one. */
  sentThrough: string | null;
};

/**
 * A client's holds from what was read: `sentAt` the times of its `email_sent` events since its first
 * sending day (null: the read failed), `complete` false when only the first page came back (then the
 * sends are trusted up to the day before the last one read). One date formatter (localDate's, kept).
 */
export function sendDayHolds(input: {
  now: number;
  settings: Pick<LiveSettings, "timezone" | "to">;
  pausedAt?: string | null;
  /** The day a paused campaign is due back (evening-email.ts returnDate, exact days only). Ignored when not paused or already reached. */
  backDay?: string | null;
  holidayPausedAt?: string | null;
  choices?: ReadonlyMap<string, boolean> | null;
  /** Days with their own email cap (the War Room's Calendar). */
  caps?: ReadonlyMap<string, number> | null;
  /** The caps couldn't be read. */
  capsUnread?: boolean;
  sentAt: readonly string[] | null;
  complete?: boolean;
}): SendDayHolds {
  const tz = input.settings.timezone;
  const today = localDate(input.now, tz);
  let sent: Set<string> | null = null;
  let sentThrough: string | null = null;
  if (input.sentAt) {
    sent = new Set<string>();
    let last = "";
    for (const at of input.sentAt) {
      const day = localDate(at, tz);
      sent.add(day);
      if (day > last) last = day;
    }
    sentThrough = input.complete === false && last ? addDays(last, -1) : today;
  }
  const heldToday = input.pausedAt ? "The campaign is paused." : input.holidayPausedAt && localDate(input.holidayPausedAt, tz) === today ? "Paused for the day." : null;
  return {
    today,
    windowClosed: clockIn(input.now, tz) >= input.settings.to,
    heldToday,
    pausedUntil: input.pausedAt && input.backDay && input.backDay > today ? input.backDay : null,
    pausedBack: input.pausedAt && input.backDay ? input.backDay : null,
    pausedFrom: input.pausedAt ? localDate(input.pausedAt, tz) : null,
    choices: input.choices ?? new Map(),
    ...(input.caps?.size ? { caps: input.caps } : {}),
    ...(input.capsUnread ? { capsUnread: true as const } : {}),
    sent,
    sentThrough,
  };
}

/** The same holds with the given day choices on top (Weekly Readiness: the week being prepared). */
export function withChoices(holds: SendDayHolds, choices: Record<string, boolean> | undefined): SendDayHolds {
  if (!choices || Object.keys(choices).length === 0) return holds;
  const merged = new Map(holds.choices);
  for (const [day, sending] of Object.entries(choices)) merged.set(day, sending);
  return { ...holds, choices: merged };
}

/**
 * Why a day is not a sending day. The one list every view shows (War Room week strip and calendar,
 * This Week, Weekly Readiness, the Daily Check, the client's plan):
 * - `weekend`
 * - `holiday`: a federal holiday the client has not turned on
 * - `off`: the client's day choice (Weekly Readiness step 3, or This Week, which wins)
 * - `before-start`: before the campaign's first sending day
 * - `break`: paused now, with a return day still ahead (the day is inside the break)
 * - `paused`: today, held by a pause, a stop or the Send Day Guard
 * - `no-sends`: a past day the client meant to send and nothing went out (a pause, a stop, a failure)
 */
export type DayReason = "weekend" | "holiday" | "off" | "before-start" | "break" | "paused" | "no-sends";

export type DayOptions = {
  /** The campaign's first sending day: nothing goes out before it. Absent: not asked (as isSendDay). */
  startDay?: string | null;
  /** A day choice to use instead of the holds' (a page's unsaved edit, a plan's "what if this day sends"). Null or absent: the holds'. */
  choice?: boolean | null;
};

/**
 * THE calendar rule (CEO, 2026-12-22: one function every sending view reads). Null: the day sends.
 * `counted` true asks whether it is a Send Day as the pace counts it: a past day (and today once
 * the window has closed) is judged by its sends. `counted` false asks what the client is SET to do
 * that day, whatever was sent (the plan a day is measured against): a past day the client meant to
 * send is planned even when nothing went out.
 * No holds: the calendar alone (weekend, holiday, the given choice, the start day).
 */
function whyNot(day: string, holds: SendDayHolds | null | undefined, options: DayOptions | undefined, counted: boolean): DayReason | null {
  if (isWeekendDay(day)) return "weekend";
  const choice = options?.choice ?? holds?.choices.get(day);
  if (choice === false) return "off";
  if (choice !== true && federalHolidayOn(day)) return "holiday";
  if (options?.startDay && day < options.startDay) return "before-start";
  if (!holds) return null;
  const past = day < holds.today || (day === holds.today && holds.windowClosed);
  if (past && counted) {
    if (!holds.sent) return "no-sends";
    if (holds.sentThrough && day <= holds.sentThrough) return holds.sent.has(day) ? null : "no-sends";
    return null;
  }
  if (day < holds.today) return null;
  if (heldByBreak(day, holds)) return "break";
  return day === holds.today && holds.heldToday ? "paused" : null;
}

/** Whether `day` is a Send Day. No holds: the calendar rule (isPaceDay). */
export function isSendDay(day: string, holds?: SendDayHolds | null): boolean {
  return whyNot(day, holds, undefined, true) === null;
}

export type DayStatus = {
  day: string;
  /** A Send Day as the pace counts it: exactly isSendDay (a past day is judged by its sends). */
  sends: boolean;
  /** The client is set to send that day, whatever was sent: what a plan or a week strip shows. */
  planned: boolean;
  /** Why it is not planned; for a planned past day that sent nothing, `no-sends`. Null: it sends. */
  reason: DayReason | null;
  /** The federal holiday that day, if any (also when the client sends on it). */
  holiday: string | null;
  /** The day the break ends, when `reason` is `break`. */
  backDay: string | null;
};

/** One day for one client: does it send, and if not, why. Every sending view reads this (or isSendDay, the same rule). */
export function dayStatus(day: string, holds?: SendDayHolds | null, options?: DayOptions): DayStatus {
  const plan = whyNot(day, holds, options, false);
  const count = whyNot(day, holds, options, true);
  const reason = plan ?? count;
  return { day, sends: count === null, planned: plan === null, reason, holiday: federalHolidayOn(day), backDay: reason === "break" ? holds?.pausedUntil ?? null : null };
}

/** The reason in a few plain words, for a cell or a tooltip ("Christmas Day", "On a break until Mon, Jan 4"). Null: it sends. */
export function dayReasonText(status: DayStatus): string | null {
  switch (status.reason) {
    case null:
      return null;
    case "weekend":
      return "Weekend";
    case "holiday":
      return status.holiday ?? "Holiday";
    case "off":
      return "Off";
    case "before-start":
      return "Before the start";
    case "break":
      return status.backDay ? `On a break until ${breakDayText(status.backDay)}` : "On a break";
    case "paused":
      return "Paused";
    case "no-sends":
      return "Nothing was sent";
  }
}

/** "Mon, Jan 4": a day as the break notes say it. */
export const breakDayText = (day: string) =>
  new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

/**
 * The line over a sending plan while the campaign is paused. A break with a return day: the plan's
 * days start again from it. A pause with no day known: the plan can only assume the next weekday.
 * Null: not paused.
 */
export function planPauseNote(holds?: SendDayHolds | null): string | null {
  if (!holds?.pausedFrom) return null;
  if (holds.pausedUntil) return `On a break: no emails go out until ${breakDayText(holds.pausedUntil)}. The plan picks up from that day, follow-ups first.`;
  if (holds.pausedBack) return `Paused: sending was due to start again ${breakDayText(holds.pausedBack)} and picks up once the campaign is resumed. The weeks below assume the next weekday.`;
  return "Paused, with no return day set: the weeks below assume sending starts again on the next weekday.";
}

/** Whether `day` (today or later) falls inside the current pause's known break: paused now, due back on a later day. */
export function heldByBreak(day: string, holds?: SendDayHolds | null): boolean {
  return Boolean(holds?.pausedUntil && day >= holds.today && day < holds.pausedUntil);
}

/**
 * A client's Send Days from `start`, found once and kept (per holds object and start): number, nth
 * and the next Send Day are a lookup after the first walk, so a plan or a week ahead never walks the
 * calendar again per day.
 */
type SendCalendar = { start: string; days: string[]; scanned: string };
const calendars = new WeakMap<SendDayHolds, Map<string, SendCalendar>>();
// Far enough for any plan (52 weeks of 5 Send Days) and any number of held days; a guard, not a rule.
const CALENDAR_LIMIT_DAYS = 3660;

function calendarFor(start: string, holds: SendDayHolds): SendCalendar {
  let byStart = calendars.get(holds);
  if (!byStart) calendars.set(holds, (byStart = new Map()));
  let cal = byStart.get(start);
  if (!cal) byStart.set(start, (cal = { start, days: [], scanned: addDays(start, -1) }));
  return cal;
}

function scanTo(cal: SendCalendar, day: string, holds: SendDayHolds) {
  if (day <= cal.scanned) return;
  for (let d = addDays(cal.scanned, 1); d <= day; d = addDays(d, 1)) if (isSendDay(d, holds)) cal.days.push(d);
  cal.scanned = day;
}

/** Index of the first kept Send Day after `day` (binary search). */
function countThrough(days: string[], day: string) {
  let lo = 0;
  let hi = days.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (days[mid] <= day) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function nthOf(cal: SendCalendar, n: number, holds: SendDayHolds) {
  const want = Math.max(1, n);
  const limit = addDays(cal.start, CALENDAR_LIMIT_DAYS);
  while (cal.days.length < want && cal.scanned < limit) scanTo(cal, addDays(cal.scanned, 31), holds);
  return cal.days[Math.min(want, cal.days.length) - 1] ?? cal.start;
}

/** The Send Day on or after `day`. */
export function sendingDayFrom(day: string, holds?: SendDayHolds | null) {
  let d = day;
  if (!holds) {
    while (!isPaceDay(d)) d = addDays(d, 1);
    return d;
  }
  const limit = addDays(day, CALENDAR_LIMIT_DAYS);
  while (!isSendDay(d, holds) && d < limit) d = addDays(d, 1);
  return d;
}

/**
 * The client's first sending day: the campaign's start day in Instantly (send_start_day, set by
 * Activate) when there is one; otherwise Activate's own rule applied to when it went live: that day
 * if it went live on a sending day before the sending window opened, else the next sending day.
 */
export function paceStartOf(input: { liveAt: string | null; sendStartDay?: string | null; settings: { timezone: string; from: string } }): string | null {
  if (input.sendStartDay) return input.sendStartDay;
  if (!input.liveAt) return null;
  const day = localDate(input.liveAt, input.settings.timezone);
  if (isPaceDay(day) && clockIn(input.liveAt, input.settings.timezone) < input.settings.from) return day;
  return sendingDayFrom(addDays(day, 1));
}

/** The Send Day number of `day` for a client whose first sending day is `start`: 1 on the first, counting only Send Days. 0 before it. */
export function sendingDayNumber(start: string, day: string, holds?: SendDayHolds | null) {
  if (day < start) return 0;
  if (holds) {
    const cal = calendarFor(start, holds);
    scanTo(cal, day, holds);
    return countThrough(cal.days, day);
  }
  let n = 0;
  for (let d = start; d <= day; d = addDays(d, 1)) if (isPaceDay(d)) n += 1;
  return n;
}

/** The date of Send Day `n` (1-based) from `start`. */
export function nthSendingDay(start: string, n: number, holds?: SendDayHolds | null) {
  if (holds) return nthOf(calendarFor(start, holds), n, holds);
  let d = start;
  let count = 0;
  for (;;) {
    if (isPaceDay(d)) count += 1;
    if (count >= Math.max(1, n)) return d;
    d = addDays(d, 1);
  }
}

/** What the pace rule reads from the settings: the Soft Launch's blocks and the Go Live approval. */
export type PaceGate = Pick<LiveSettings, "ramp" | "full_pace_from">;

/** How many Send Days the Soft Launch has: 10 with the default ramp. 0: no Soft Launch (full pace from the start). */
export const softLaunchDays = (settings: Pick<LiveSettings, "ramp">) => settings.ramp.length * PACE_BLOCK_DAYS;

/** Whether `day` is at full pace by the Go Live approval: approved, and its first full-pace day reached. */
export const goLiveReached = (settings: PaceGate, day: string) => Boolean(settings.full_pace_from) && day >= String(settings.full_pace_from);

/**
 * The pace block (1-based) a day falls in: the first 5 Send Days are block 1, the next 5 block 2…
 * Before the start: block 1. After the Soft Launch's blocks: the last Soft Launch block (its pace)
 * until Go Live is approved and its day reached (`settings.full_pace_from`), then the block itself.
 * The count decides first, so full pace never comes before Send Day 11 whatever day was stored.
 * The one pace rule: every cap is capForWeek(settings, paceWeek(...)).
 */
export function paceWeek(start: string, day: string, settings: PaceGate, holds?: SendDayHolds | null) {
  // An approved client whose sends couldn't be read counts by the calendar: approval already
  // checked Send Day 11, so a read error must never take an approved client back to 15.
  const readable = holds && !holds.sent && goLiveReached(settings, day) ? null : holds;
  const block = Math.max(1, Math.ceil(sendingDayNumber(start, day, readable) / PACE_BLOCK_DAYS));
  const blocks = settings.ramp.length;
  if (blocks === 0 || block <= blocks) return block;
  return goLiveReached(settings, day) ? block : blocks;
}

/** The pace block for a campaign row (live_at, send_start_day) and its settings (the gate): what every cap is read from. */
export function paceWeekOf(row: { live_at?: unknown; send_start_day?: unknown }, settings: { timezone: string; from: string } & PaceGate, day: string, holds?: SendDayHolds | null) {
  const start = paceStartOf({ liveAt: row.live_at ? String(row.live_at) : null, sendStartDay: row.send_start_day ? String(row.send_start_day) : null, settings });
  return start ? paceWeek(start, day, settings, holds) : 1;
}

/** The first sending day from a launch day alone (no time of day known): that day if it sends, else the next sending day. */
export const paceStartFromDay = (launchDay: string) => sendingDayFrom(launchDay);

/**
 * The first day at full pace when Go Live is approved on `approvedOn` (Eastern day): the later of the
 * first day after the Soft Launch (sending day 11) and the next sending day after the approval.
 */
export function fullPaceStart(start: string, settings: Pick<LiveSettings, "ramp">, approvedOn: string, holds?: SendDayHolds | null) {
  const afterSoftLaunch = nthSendingDay(start, softLaunchDays(settings) + 1, holds);
  const next = sendingDayFrom(addDays(approvedOn, 1), holds);
  return afterSoftLaunch > next ? afterSoftLaunch : next;
}

const MONTH_DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const monthDayText = (day: string) => MONTH_DAY.format(new Date(`${day}T12:00:00Z`));

/** "Soft Launch · day 7 of 10" for a day at the Soft Launch pace (after day 10: waiting for Go Live, or its day); null at full pace. */
export function softLaunchHint(settings: Pick<LiveSettings, "ramp" | "daily_limit"> & PaceGate, start: string, day: string, holds?: SendDayHolds | null) {
  const n = sendingDayNumber(start, day, holds);
  const days = softLaunchDays(settings);
  if (n < 1 || days === 0 || capForWeek(settings, paceWeek(start, day, settings, holds)) >= Math.min(MAX_DAILY_EMAILS, settings.daily_limit)) return null;
  if (n <= days) return `Soft Launch · day ${n} of ${days}`;
  return settings.full_pace_from ? `Soft Launch · full pace from ${monthDayText(settings.full_pace_from)}` : "Soft Launch · until Go Live is approved";
}

/** The email cap (first emails and follow-ups) in a pace block (or campaign week): the ramp, then full pace, never above 30. */
export function capForWeek(settings: Pick<LiveSettings, "ramp" | "daily_limit">, week: number) {
  const cap = week >= 1 && week <= settings.ramp.length ? settings.ramp[week - 1] : settings.daily_limit;
  return Math.max(0, Math.min(MAX_DAILY_EMAILS, cap));
}

/**
 * A day's cap once the Calendar's own number for that day is counted (CEO, 2026-12-23): the lower of
 * the pace's cap and the day's. It only ever lowers: the Soft Launch and the 30-a-day ceiling stand.
 * Every cap that reaches a view, the evening push or Instantly's daily limit goes through here.
 */
export function dayCap(paceCapOfDay: number, day: string, holds?: SendDayHolds | null) {
  const own = holds?.caps?.get(day);
  return own === undefined ? paceCapOfDay : Math.max(0, Math.min(paceCapOfDay, Math.floor(own)));
}

/** The lowest and highest number the Calendar takes for a day (above the pace it changes nothing). */
export const DAY_CAP_MIN = 1;
export const DAY_CAP_MAX = MAX_DAILY_EMAILS;

/** The day's cap by the one pace rule, for a client whose first sending day is `start`: the pace, or the day's own lower cap. */
export function paceCap(settings: Pick<LiveSettings, "ramp" | "daily_limit"> & PaceGate, start: string, day: string, holds?: SendDayHolds | null) {
  return dayCap(capForWeek(settings, paceWeek(start, day, settings, holds)), day, holds);
}

/**
 * The days an investor's follow-ups go out (`followups` of them: 2 for copy
 * by fund type, 1 for copy by source), when their first email went out on
 * `firstDay`: Instantly counts the delays in calendar days and sends on the
 * next weekday.
 */
export function followupDaysFor(firstDay: string, followupDays: [number, number], followups = 2): string[] {
  const days: string[] = [];
  let day = firstDay;
  for (let i = 0; i < Math.max(0, Math.min(2, followups)); i += 1) {
    day = nextWeekday(addDays(day, followupDays[i]));
    days.push(day);
  }
  return days;
}

export type PacedContact = {
  slot: string;
  pushed_at?: string | null;
  replied_at?: string | null;
  bounced_at?: string | null;
  unsubscribed_at?: string | null;
  /** Their campaign was stopped for good: no follow-ups are coming, so none takes a day's room. */
  sequence_stopped_at?: string | null;
  /** Their fund has replied: Instantly stops the fund's other contacts (stop_for_company). */
  fund_stopped_at?: string | null;
  /** After a bounce: a new address goes back in line (pushed_at cleared), but the email that bounced still used its day's place. */
  bounce?: { action: string; at: string } | null;
  /** The weekly push's planned first-email day (Weekly Readiness step 17). Null: worked out from pushed_at. */
  planned_send_day?: string | null;
  /** When Instantly actually sent the first email (webhook, step 1): beats the planned day once known. */
  first_sent_at?: string | null;
  /** The last step Instantly sent (1 the first email, 2 the first follow-up, …) and when: what is still waiting is read from these. */
  last_step?: number | null;
  sent_at?: string | null;
};

/** HH:MM on the clock of `timeZone`. */
export function clockIn(at: string | number, timeZone: string) {
  try {
    const parts = kept(clockFormats, timeZone, () => new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })).formatToParts(new Date(at));
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
    return `${get("hour")}:${get("minute")}`;
  } catch {
    return new Date(at).toISOString().slice(11, 16);
  }
}

/**
 * The day a contact's first email goes out: the day they were added, or, when they were added after
 * the sending window closed (the evening push) or on a weekend, the next weekday.
 */
export function firstEmailDay(pushedAt: string, settings: { timezone: string; to?: string }) {
  const day = localDate(pushedAt, settings.timezone);
  if (isWeekendDay(day)) return nextWeekday(day);
  if (settings.to && clockIn(pushedAt, settings.timezone) >= settings.to) return nextWeekday(addDays(day, 1));
  return day;
}

/**
 * The day a pushed contact's first email is planned for. Not pushed: null, whatever its planned
 * day (a bounce's corrected address clears pushed_at but not planned_send_day: it isn't loaded).
 * Pushed with a planned day: the later of the planned day and firstEmailDay(pushed_at), so a
 * Saturday push planned for Thursday reads Thursday, and a re-push after a bounce reads its new day,
 * not the stale plan. Pushed without one (every nightly push and Swap): exactly firstEmailDay.
 * Every pacing rule reads a contact's first day through this.
 */
export function firstDayOf(
  c: { pushed_at?: string | null; planned_send_day?: string | null; first_sent_at?: string | null },
  settings: { timezone: string; to?: string },
): string | null {
  if (!c.pushed_at) return null;
  // Once the first email has gone, its real day wins: Instantly picks which loaded lead goes when,
  // so a weekly push's planned day is only an estimate. A send from before the latest push (an
  // address re-pushed after a bounce) is the old sequence's, not this one's.
  const sent = sentSincePush(c);
  if (sent) return localDate(sent, settings.timezone);
  const added = firstEmailDay(c.pushed_at, settings);
  return c.planned_send_day && c.planned_send_day > added ? c.planned_send_day : added;
}

/** The first email's real send time for the contact's current push (first_sent_at), else null. */
export function sentSincePush(c: { pushed_at?: string | null; first_sent_at?: string | null }): string | null {
  if (!c.first_sent_at || !c.pushed_at) return null;
  return Date.parse(c.first_sent_at) >= Date.parse(c.pushed_at) ? c.first_sent_at : null;
}

/**
 * How a push sends its leads to Instantly. Today's pushes (no `weekly`): 1,000 a request and the
 * caller's skip flag, exactly as before. The weekly push (Weekly Readiness step 17): 50 a request,
 * each chunk recorded as soon as Instantly accepts it, and always skip-if-in-campaign, so a retry
 * after a timeout (Instantly took the leads, the record didn't follow) adds no one twice.
 */
export function pushChunking(input: { weekly: boolean; skipIfInCampaign?: boolean }) {
  // Never Instantly's skip flag for the weekly push: `skip_if_in_campaign` skips an address that is in
  // ANY campaign of the workspace, so an investor already in another client's campaign was silently
  // left out (2026-12-06: 19 of 54 leads). The weekly push reads the campaign's own leads instead.
  // The same holds for the same-day Swap push, which asked for the flag until 2026-12-06: no caller
  // gets it any more. `skipIfInCampaign` on the push now means "read this campaign's leads first".
  return { size: input.weekly ? 50 : 1000, skipIfInCampaign: false };
}

/**
 * Leads loaded for a day that then didn't send (turned off after the load: This Week, CEO
 * 2026-12-11) stay in Instantly and go out on the client's next Send Days. `sends`: whether the
 * client sends on a day (its merged day choices); `from`: the first day still open to send (the day
 * the push fills, or the first day a forecast covers). Absent: no carry, exactly as before.
 */
export type RoomCarry = {
  sends: (day: string) => boolean;
  from: string;
  /**
   * Also count what is still waiting in Instantly from earlier days (CEO, 2026-12-22): a lead loaded
   * and never emailed, and a follow-up that came due on a day nothing was sent (a break, a pause).
   * `sentDays`: the days the campaign sent (the holds'); null when unreadable (then every overdue
   * follow-up counts: less room, never more). Absent: not counted, as before.
   */
  waiting?: {
    sentDays: ReadonlySet<string> | null;
    /** Days with their own cap (the Calendar): a follow-up due on one may not have gone though the day sent, so it waits too. */
    cappedDays?: ReadonlyMap<string, number>;
    /** Only what was due before this day waits (a forecast for tomorrow made while today is still sending: today's own emails are going out, not waiting). Absent: everything before the day asked about. */
    before?: string;
  };
};

/** How far back a waiting email is still believed (a lead or follow-up older than this is a stale record, not a queue). */
export const WAITING_WITHIN_DAYS = 45;

/** The carry from the client's holds (its merged day choices, and what waits in Instantly). No holds: no carry (as before). */
export function roomCarry(holds: SendDayHolds | null | undefined, from: string): RoomCarry | null {
  if (!holds) return null;
  // Asked about a later day while today's window is open: today's loaded leads and due follow-ups are still going out.
  // (Only when today sends: on a day held by a break or a pause nothing is going out, so today's own emails wait too.)
  const before = from > holds.today && !holds.windowClosed && isSendDay(holds.today, holds) ? holds.today : undefined;
  return { sends: (d) => !isWeekendDay(d) && !offDayFor(d, holds.choices.get(d)), from, waiting: { sentDays: holds.sent, ...(holds.caps ? { cappedDays: holds.caps } : {}), ...(before ? { before } : {}) } };
}

/** The day a carried lead takes a place on: the first Send Day on or after `from` (null: none within 60 days). */
function carryTarget(carry: RoomCarry) {
  let d = carry.from;
  for (let i = 0; i < 60; i += 1, d = addDays(d, 1)) if (carry.sends(d)) return d;
  return null;
}

/**
 * How many new investors fit on `day`: the cap, minus the follow-ups due that
 * day, minus first emails already added that day. Contacts who replied,
 * bounced or unsubscribed get no more follow-ups. With `carry`: a lead loaded
 * for an earlier day that didn't send (an off day) and whose first email
 * hasn't gone yet takes a place on the first Send Day still open instead, so
 * the next push doesn't load a full day on top of it.
 */
export function newInvestorRoom(
  contacts: PacedContact[],
  day: string,
  settings: Pick<LiveSettings, "followup_days" | "timezone"> & { to?: string },
  cap: number,
  followups = 2,
  /** The campaign's start date in Instantly (Activate): nothing goes out before it. */
  startDay?: string | null,
  /** A first email that bounced the same day leaves its place free (same-day Swap over the cap; see SAME_DAY_SWAP_OVER_CAP). */
  freeBouncedFirsts = false,
  /** Leads loaded for an off day, still waiting: they count on the first Send Day still open (RoomCarry). Absent: as before. */
  carry?: RoomCarry | null,
) {
  let used = 0;
  const target = carry ? carryTarget(carry) : null;
  for (const c of contacts) {
    // A bounced email whose contact went back in line with a new address: it still went out that day.
    if (!freeBouncedFirsts && !c.pushed_at && c.bounce?.action === "new_address" && c.bounce.at && localDate(c.bounce.at, settings.timezone) === day) {
      used += 1;
      continue;
    }
    if (c.slot !== "active" || !c.pushed_at) continue;
    const added = firstDayOf(c, settings)!;
    const first = startDay && startDay > added ? startDay : added;
    if (carry?.waiting && first < day) {
      const stopped = Boolean(c.replied_at || c.bounced_at || c.unsubscribed_at || c.sequence_stopped_at || c.fund_stopped_at);
      const sent = sentSincePush(c);
      const oldest = addDays(day, -WAITING_WITHIN_DAYS);
      const until = carry.waiting.before ?? day;
      if (!sent) {
        // Loaded for an earlier day and still not emailed: it goes before anyone added now.
        if (!stopped && first >= oldest && first < until) used += 1;
        continue;
      }
      // Its next follow-up, counted from the last email that really went (a late one moves the rest).
      const step = Number(c.last_step) || 1;
      if (c.sent_at && Date.parse(c.sent_at) >= Date.parse(sent)) {
        // A follow-up that already went today used one of today's places.
        if (step >= 2 && localDate(c.sent_at, settings.timezone) === day) {
          // One that bounced today leaves its place free for the same-day Swap, as a bounced first email does.
          if (!(freeBouncedFirsts && c.bounced_at && localDate(c.bounced_at, settings.timezone) === day)) used += 1;
          continue;
        }
        if (stopped || step - 1 >= Math.min(2, followups)) continue;
        const due = nextWeekday(addDays(localDate(c.sent_at, settings.timezone), settings.followup_days[step - 1]));
        if (due === day || (due < until && due >= oldest && (!carry.waiting.sentDays?.has(due) || carry.waiting.cappedDays?.has(due)))) used += 1;
        continue;
      }
    }
    if (carry && first < carry.from && !carry.sends(first) && !sentSincePush(c) && !c.bounced_at) {
      // Loaded for an off day and not gone yet: it waits in Instantly and goes on the first Send Day still open.
      if (target === day) used += 1;
      else if (target && !(c.replied_at || c.unsubscribed_at || c.sequence_stopped_at || c.fund_stopped_at) && followupDaysFor(target, settings.followup_days, followups).includes(day)) used += 1;
      continue;
    }
    if (first === day) {
      if (freeBouncedFirsts && c.bounced_at && localDate(c.bounced_at, settings.timezone) === day) continue;
      used += 1;
      continue;
    }
    if (c.replied_at || c.bounced_at || c.unsubscribed_at || c.sequence_stopped_at || c.fund_stopped_at) continue;
    if (followupDaysFor(first, settings.followup_days, followups).includes(day)) used += 1;
  }
  return Math.max(0, cap - used);
}

/**
 * Whether a Swap checked at `now` can still go out today: a weekday, inside the sending window,
 * at least SAME_DAY_SWAP_CUTOFF_MIN minutes before it closes. Federal holidays are paused anyway.
 */
export function sameDaySwapOpen(now: number, settings: { timezone: string; from: string; to: string }) {
  const day = localDate(now, settings.timezone);
  if (isWeekendDay(day)) return false;
  const clock = clockIn(now, settings.timezone);
  const [h, m] = settings.to.split(":").map(Number);
  const cutoff = (h || 0) * 60 + (m || 0) - SAME_DAY_SWAP_CUTOFF_MIN;
  if (cutoff <= 0) return false;
  const cutoffText = `${String(Math.floor(cutoff / 60)).padStart(2, "0")}:${String(cutoff % 60).padStart(2, "0")}`;
  return clock >= settings.from && clock < cutoffText;
}

export type PlanPhase = "Soft Launch" | "Ramp-up" | "Full pace" | "Follow-ups only";

export type PlanWeek = {
  week: number;
  start: string;
  end: string;
  phase: PlanPhase;
  /** Most emails a day this week (first emails and follow-ups). */
  cap: number;
  newInvestors: number;
  /** Approximate: first emails plus follow-ups, never above the cap. */
  emails: number;
  /** The week's new investors by tier: every batch mixes the tiers in proportion. */
  byTier: { label: string; count: number }[];
  status: "done" | "current" | "next" | "planned";
  /** Full pace this week only if Rupert approves Go Live after the Soft Launch (not approved yet). */
  assumed?: boolean;
};

/** `total` split by `counts` in proportion, in whole numbers that add up (largest remainders). */
export function proportional(total: number, counts: number[]) {
  const sum = counts.reduce((a, b) => a + b, 0);
  if (sum <= 0) return counts.map(() => 0);
  const raw = counts.map((c) => (total * c) / sum);
  const out = raw.map(Math.floor);
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) {
    if (left <= 0) break;
    out[i] += 1;
    left -= 1;
  }
  return out;
}

/**
 * The week-by-week sending plan for `total` contacts from the first sending day (`launchDay`: the
 * client's first sending day, or the launch day, moved to the next sending day). A plan week is 5
 * Send Days (a federal holiday isn't one, nor, with the client's holds, a held day), so week 1 and 2
 * are the Soft Launch's 10 days. Each Send Day sends at most its cap by the one pace rule (paceWeek);
 * follow-ups due go first (one due on a day that doesn't send goes the next Send Day) and new
 * investors fill the rest. Each investor is assumed to
 * get every follow-up (`followups`), so the plan is the slower case. `today` marks the current week
 * (or, before launch, the first week as next). The gate as planGate reads it: approved, its day; not
 * approved and the Soft Launch still running (or not started), full pace assumed from day 11 (each
 * such week is marked `assumed`); not approved after day 10, held at the Soft Launch pace, as sent.
 * One running sending-day count, the gate applied inline (paceWeek per day was quadratic).
 */
export function sendingPlan(input: {
  total: number;
  settings: Pick<LiveSettings, "ramp" | "followup_days" | "daily_limit"> & { full_pace_from?: string | null };
  launchDay: string;
  today: string | null;
  /** Investors per tier (Core, Sphere, …), to show which tiers each week reaches. */
  tiers?: { label: string; count: number }[];
  /** Follow-ups per investor: 2 for copy by fund type, 1 for copy by source. */
  followups?: number;
  /** The client's holds (sendDayHolds): plan days are its Send Days. Absent: the calendar rule, as before launch. */
  holds?: SendDayHolds | null;
}): PlanWeek[] {
  const { settings } = input;
  const holds = input.holds ?? null;
  const tiers = (input.tiers ?? []).filter((t) => t.count > 0);
  let cumulative = 0;
  let cumulativeByTier = tiers.map(() => 0);
  // The count starts at the first sending day (launchDay); the plan's first day is the first Send Day from it.
  const start = paceStartFromDay(input.launchDay);
  const gate = planGate(start, settings, input.today, holds);
  const blocks = settings.ramp.length;
  let n = 0;
  const due = new Map<string, number>();
  let remaining = Math.max(0, Math.floor(input.total));
  let backlog = 0;
  const weeks: PlanWeek[] = [];
  let day = holds ? sendingDayFrom(start, holds) : start;
  // Follow-ups due on days that don't send (a weekend, a holiday, a held day) join the next Send Day.
  let counted = addDays(day, -1);
  for (let w = 1; w <= 52; w += 1) {
    // The week's highest cap, and whether its last day is still at the Soft Launch pace (or held at it).
    let cap = 0;
    let soft = true;
    let assumed = false;
    let newInvestors = 0;
    let emails = 0;
    const weekStart = day;
    let weekEnd = day;
    for (let i = 0; i < PACE_BLOCK_DAYS; i += 1, day = sendingDayFrom(addDays(day, 1), holds)) {
      // Every plan day is a Send Day: the count goes up by one (paceWeek, inline).
      n += 1;
      let block = Math.max(1, Math.ceil(n / PACE_BLOCK_DAYS));
      if (blocks > 0 && block > blocks) {
        if (gate.full_pace_from && day >= gate.full_pace_from) assumed = assumed || gate.assumed;
        else block = blocks;
      }
      const dayCap = capForWeek(settings, block);
      cap = Math.max(cap, dayCap);
      soft = block <= blocks;
      for (let d = addDays(counted, 1); d <= day; d = addDays(d, 1)) {
        backlog += due.get(d) ?? 0;
        due.delete(d);
      }
      counted = day;
      weekEnd = day;
      const fresh = Math.min(remaining, Math.max(0, dayCap - backlog));
      remaining -= fresh;
      newInvestors += fresh;
      if (fresh > 0) {
        for (const d of followupDaysFor(day, settings.followup_days, input.followups ?? 2)) due.set(d, (due.get(d) ?? 0) + fresh);
      }
      const sent = Math.min(dayCap, backlog + fresh);
      backlog = backlog + fresh - sent;
      emails += sent;
    }
    if (newInvestors === 0 && emails === 0) break;
    const range = { start: weekStart, end: weekEnd };
    const phase: PlanPhase = newInvestors === 0 ? "Follow-ups only" : soft && settings.ramp.length > 0 ? (cap === capForWeek(settings, 1) ? "Soft Launch" : "Ramp-up") : "Full pace";
    const status: PlanWeek["status"] = !input.today ? (w === 1 ? "next" : "planned") : "planned";
    cumulative += newInvestors;
    const nextByTier = proportional(cumulative, tiers.map((t) => t.count));
    const byTier = tiers.map((t, i) => ({ label: t.label, count: nextByTier[i] - cumulativeByTier[i] })).filter((t) => t.count > 0);
    cumulativeByTier = nextByTier;
    weeks.push({ week: w, ...range, phase, cap, newInvestors, emails, byTier, status, assumed });
    if (remaining === 0 && due.size === 0 && backlog === 0) break;
  }
  // The current week: the last one that has started by today (week 1 before the first sending day).
  if (input.today) {
    const today = input.today;
    const current = Math.max(1, weeks.filter((x) => x.start <= today).length);
    for (const x of weeks) x.status = x.week < current ? "done" : x.week === current ? "current" : "planned";
  }
  return weeks;
}

/**
 * The gate a plan forecasts with. Approved: its day. No Soft Launch: none. Not approved and the
 * Soft Launch not over (today on or before day 10, or before launch): full pace assumed from day 11
 * (`assumed`), so pre-launch plans and the Launch Confirmation are as before. Not approved after day
 * 10: held at the Soft Launch pace, as the caps really are.
 */
export function planGate(
  start: string,
  settings: Pick<LiveSettings, "ramp"> & { full_pace_from?: string | null },
  today: string | null,
  holds?: SendDayHolds | null,
): { full_pace_from: string | null; assumed: boolean } {
  if (settings.full_pace_from) return { full_pace_from: settings.full_pace_from, assumed: false };
  const days = softLaunchDays(settings);
  if (days === 0) return { full_pace_from: null, assumed: false };
  if (today && today > nthSendingDay(start, days, holds)) return { full_pace_from: null, assumed: false };
  return { full_pace_from: nthSendingDay(start, days + 1, holds), assumed: true };
}

/** "Nov 2 – 6" or "Nov 30 – Dec 4"; one day reads "Jan 14". */
export function weekLabel(start: string, end: string) {
  const fmt = (day: string, withMonth: boolean) =>
    new Intl.DateTimeFormat("en-US", withMonth ? { month: "short", day: "numeric", timeZone: "UTC" } : { day: "numeric", timeZone: "UTC" }).format(new Date(toUtc(day)));
  if (start === end) return fmt(start, true);
  return `${fmt(start, true)} – ${fmt(end, start.slice(0, 7) !== end.slice(0, 7))}`;
}

// ---------------------------------------------------------------------------
// Gates before Go Live

export type GoLiveInput = {
  campaignReady: boolean;
  inboxConnected: boolean;
  inboxHealthy: boolean;
  invoicePaid: boolean;
  alreadyLive: boolean;
};

/** The opt-out line when the copy sets none: every campaign email has one. */
export const FALLBACK_OPT_OUT_LINE = "If this isn't relevant, tell me and I won't follow up.";

/** What still stands between the client and Go Live, in the client's words. */
export function goLiveGaps(input: GoLiveInput): string[] {
  if (input.alreadyLive) return ["Your campaign is already live."];
  const gaps: string[] = [];
  if (!input.campaignReady) gaps.push("Rupert is finishing your campaign.");
  if (!input.inboxConnected) gaps.push("Connect your inbox.");
  else if (!input.inboxHealthy) gaps.push("Your inbox needs attention: Rupert will check it with you.");
  if (!input.invoicePaid) gaps.push("Pay the first monthly invoice.");
  return gaps;
}

/** Instantly account status: 1 is active. Anything else is not treated as healthy. */
export function inboxHealthy(status: number | null | undefined) {
  return status === 1;
}

export function inboxStatusText(status: number | null | undefined) {
  if (status === 1) return "Active";
  if (status === 2) return "Paused";
  if (status == null) return "Not checked";
  return status < 0 ? `Error (${status}): reconnect the inbox` : `Status ${status}`;
}

// ---------------------------------------------------------------------------
// Delivery events (Instantly webhook)

export type DeliveryPatch = Partial<{
  sent_at: string;
  first_sent_at: string;
  last_step: number;
  opened_at: string;
  replied_at: string;
  bounced_at: string;
  unsubscribed_at: string;
  meeting_at: string;
}>;

/** How one webhook event changes a contact's row. Null: no change. */
export function deliveryPatch(eventType: string, at: string, step: number | null): DeliveryPatch | null {
  switch (eventType) {
    case "email_sent":
      return step === 1 ? { sent_at: at, last_step: step, first_sent_at: at } : step ? { sent_at: at, last_step: step } : { sent_at: at };
    case "email_opened":
      return { opened_at: at };
    case "reply_received":
      return { replied_at: at };
    case "email_bounced":
      return { bounced_at: at };
    case "lead_unsubscribed":
      return { unsubscribed_at: at };
    case "lead_meeting_booked":
      return { meeting_at: at };
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Reply triage: everything reaches Rupert first; he releases what the client should see

export const REPLY_LABELS = [
  { value: "interested", label: "Interested", release: true },
  { value: "question", label: "Question", release: true },
  { value: "not_now", label: "Not Now", release: true },
  { value: "pass", label: "Pass", release: true },
  { value: "out_of_office", label: "Out of Office", release: false },
  { value: "wrong_person", label: "Wrong Person / Left", release: false },
  { value: "bounce", label: "Bounce", release: false },
  { value: "opt_out", label: "Opt-Out", release: false },
  { value: "other", label: "Other", release: false },
] as const;

export type ReplyLabel = (typeof REPLY_LABELS)[number]["value"];
/**
 * pending: waits for Rupert. released: the client's Investor Inbox. other: the client's Other Replies
 * (auto-replies, opt-outs, "left the fund"). withheld: never shown (not an investor's mail).
 */
export type ReplyVisibility = "pending" | "released" | "other" | "withheld";
export const REPLY_VISIBILITIES: ReplyVisibility[] = ["pending", "released", "other", "withheld"];

/**
 * Dismissed by Rupert in one click: mail in an investor's thread that is not a reply to act on (the
 * fund added the sender to its newsletter, say). Stored as withheld and not an investor's: the client
 * never sees it, it isn't counted as a reply and it doesn't stop the fund's other contacts.
 */
export const DISMISSED_REASON = "Dismissed: not a reply.";

export function asReplyVisibility(value: unknown): ReplyVisibility {
  return REPLY_VISIBILITIES.includes(value as ReplyVisibility) ? (value as ReplyVisibility) : "pending";
}

/**
 * Where a fund stands, set by the client on a reply (Investor Inbox and Campaign Summary, one value):
 * the Campaign Summary's stages since 2026-12-21. "closed" reads Passed.
 */
export const CLIENT_REPLY_STATUSES = [
  { value: "new", label: "To Reply" },
  { value: "replied", label: "Emailed Back" },
  { value: "in_discussions", label: "In Discussions" },
  { value: "meeting", label: "Meeting" },
  { value: "due_diligence", label: "Due Diligence" },
  { value: "term_sheet", label: "Term Sheet" },
  { value: "closed", label: "Passed" },
] as const;
export type ClientReplyStatus = (typeof CLIENT_REPLY_STATUSES)[number]["value"];

export function asClientReplyStatus(value: unknown): ClientReplyStatus {
  return CLIENT_REPLY_STATUSES.find((item) => item.value === value)?.value ?? "new";
}

export function clientReplyStatusText(value: unknown) {
  return CLIENT_REPLY_STATUSES.find((item) => item.value === asClientReplyStatus(value))!.label;
}

/**
 * Who wrote an email, from Instantly's record of it (GET /emails/{id}). Field names from the public
 * v2 docs, read defensively: the address from `from_address_email`, the name from the first entry of
 * `from_address_json` when it has one. Unknown shapes give empty strings.
 */
export function emailSender(record: unknown): { email: string; name: string } {
  const r = record && typeof record === "object" ? (record as Record<string, unknown>) : {};
  const list = Array.isArray(r.from_address_json) ? r.from_address_json : [];
  const first = list[0] && typeof list[0] === "object" ? (list[0] as Record<string, unknown>) : {};
  const email = String(r.from_address_email ?? first.address ?? "").trim().toLowerCase().slice(0, 320);
  const name = String(first.name ?? "").trim().slice(0, 200);
  // Some mail clients put the address in the name.
  return { email: /^[^\s@]+@[^\s@]+$/.test(email) ? email : "", name: name.includes("@") ? "" : name };
}

/**
 * The emails a contact has received so far: the first `lastStep` of their sequence that have a body
 * (at least the first, since they replied to something).
 */
export function emailsSentSoFar<E extends { subject: string; body: string }>(emails: E[], lastStep: number | null | undefined): E[] {
  const withBody = emails.filter((email) => email.body.trim());
  return withBody.slice(0, Math.max(1, Math.min(withBody.length, Number(lastStep) || 1)));
}

export function asReplyLabel(value: unknown): ReplyLabel | null {
  return REPLY_LABELS.some((item) => item.value === value) ? (value as ReplyLabel) : null;
}

export function replyLabelText(value: string | null | undefined) {
  return REPLY_LABELS.find((item) => item.value === value)?.label ?? "Not labelled";
}

/**
 * Whether a reply with this label ends the outreach to its fund: every real answer does, and so does
 * a reply not labelled yet. "Wrong person / left", an out-of-office and a bounce say nothing about
 * the fund, so its other contacts still go out.
 */
export function stopsFund(label: string | null | undefined) {
  return !["wrong_person", "out_of_office", "bounce"].includes(String(label ?? ""));
}

/** Whether the label suggests releasing the reply to the client. Rupert decides. */
export function suggestsRelease(label: string | null | undefined) {
  return REPLY_LABELS.find((item) => item.value === label)?.release ?? false;
}

/**
 * One of Rupert's own admin emails (they all link into /admin), filed by Instantly in an investor's
 * thread because it names the investor. Never a reply: saving it as one would alert again (the Dec 5 loop).
 */
export function isRupertAdminEmail(text: string | null | undefined) {
  return /(heyrupert\.com|hey-rupert[a-z0-9-]*\.vercel\.app)\/admin\//i.test(String(text ?? ""));
}

/** An emoji reaction email (Gmail sends each reaction as an email on the thread): not a reply. */
export function isReactionEmail(text: string | null | undefined) {
  return /\breacted via Gmail\b/i.test(String(text ?? "").slice(0, 600));
}

const domainOfAddress = (email: string) => email.trim().toLowerCase().split("@")[1] ?? "";

/**
 * The email in the investor's thread came from somewhere else: its sender is known and is at a
 * different domain from the investor's (the founder forwarded the thread and a colleague answered).
 * A colleague at the investor's own fund still counts as the fund replying. Unknown sender: false.
 */
export function replyFromElsewhere(leadEmail: string, from: string | null | undefined) {
  const sender = domainOfAddress(String(from ?? ""));
  const lead = domainOfAddress(leadEmail);
  return Boolean(sender && lead && sender !== lead);
}

/**
 * The reply arrived in an inbox that isn't the client's sending inbox (Instantly watches every inbox
 * in the workspace and files mail by the addresses it finds): not a reply to this campaign.
 * Either address unknown: false.
 */
export function replyInAnotherInbox(clientInbox: string | null | undefined, eventInbox: string | null | undefined) {
  const own = String(clientInbox ?? "").trim().toLowerCase();
  const got = String(eventInbox ?? "").trim().toLowerCase();
  return Boolean(own && got && own !== got);
}

/** Plain text of an email reply: HTML stripped, quoted history dropped. */
export function replyText(text: string | null | undefined, html: string | null | undefined) {
  const source =
    text && text.trim()
      ? text
      : String(html ?? "")
          .replace(/<br\s*\/?>/gi, "\n")
          .replace(/<\/p>/gi, "\n\n")
          .replace(/<[^>]+>/g, "")
          .replace(/&nbsp;/g, " ")
          .replace(/&amp;/g, "&")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">");
  const lines = source.replace(/\r/g, "").split("\n");
  const cut = lines.findIndex((line) => /^On .+ wrote:\s*$/.test(line.trim()) || /^-{2,}\s*(Original|Forwarded) Message/i.test(line.trim()) || /^From: /.test(line.trim()));
  // Cut only when something was written above the quoted part.
  const above = cut > 0 ? lines.slice(0, cut) : lines;
  return (above.some((line) => line.trim()) ? above : lines).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

// ---------------------------------------------------------------------------
// What the client sees: funds by stage, and totals

export type PipelineStage = "queued" | "contacted" | "replied" | "meeting" | "passed";

export type DeliveryRow = {
  firm_id: string;
  fund_name: string;
  pushed_at: string | null;
  sent_at: string | null;
  opened_at: string | null;
  meeting_at: string | null;
  bounced_at: string | null;
};

export type ReleasedReply = { firm_id: string; label: string | null };

/** One stage per fund: the furthest any of its contacts reached. Only released replies count. */
export function fundStage(rows: DeliveryRow[], replies: ReleasedReply[]): PipelineStage | null {
  if (rows.some((row) => row.meeting_at)) return "meeting";
  if (replies.length > 0) {
    return replies.every((reply) => reply.label === "pass") ? "passed" : "replied";
  }
  if (rows.some((row) => row.sent_at)) return "contacted";
  if (rows.some((row) => row.pushed_at)) return "queued";
  return null;
}

export function clientTotals(rows: DeliveryRow[], replies: ReleasedReply[]) {
  return {
    funds: new Set(rows.filter((row) => row.pushed_at).map((row) => row.firm_id)).size,
    contacted: rows.filter((row) => row.sent_at).length,
    opened: rows.filter((row) => row.opened_at).length,
    replied: new Set(replies.map((reply) => reply.firm_id)).size,
    meetings: new Set(rows.filter((row) => row.meeting_at).map((row) => row.firm_id)).size,
  };
}
