// The Soft Launch (CEO, 2026-12-10; one gate since 2026-12-11): each client's first 10 sending days
// at 15 a day, ending in a gate. Rupert gets the gate's email once Send Day 10's sending window has
// closed; he then takes one action, "Release summary + Go Live": Go Live at 30 a day and the client's
// summary email (Live variant). Until Go Live is approved the campaign stays at 15 (the pace rule in
// live.ts reads settings.full_pace_from); not approving is the "hold at 15" outcome, and then the
// client gets no email. Pure module: where a client stands, the gate's checks and recommendation, the
// results, when each email is due, what the action does, and the emails' wording. Loading, approvals
// and sending: soft-launch-server.ts.

import { stripVerdict } from "./daily-check.ts";
import { daySummary, type SummaryMessage } from "./day-summary.ts";
import { computeAnalytics, messageResolver, percent, type AnalyticsEvent, type AnalyticsMessage, type AnalyticsReply } from "./analytics.ts";
import {
  addDays,
  clockIn,
  sendingDayFrom,
  goLiveReached,
  isSendDay,
  localDate,
  MAX_DAILY_EMAILS,
  nthSendingDay,
  paceCap,
  sendingDayNumber,
  softLaunchDays,
  type LiveSettings,
  type SendDayHolds,
} from "./live.ts";
import { bounceCell, type Cell, type CellState } from "./war-room.ts";


const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const DAY_TEXT = new Intl.DateTimeFormat("en-US", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
export const dayText = (day: string) => DAY_TEXT.format(new Date(`${day}T12:00:00Z`));

// ---------------------------------------------------------------------------
// Where a client stands

export type SoftLaunchProgress = {
  /** Sending days in the Soft Launch (10 by default). 0: the client has none. */
  days: number;
  /** Today's sending day number (0 before the first; a weekend or holiday keeps the last one). */
  today: number;
  /** Sending days whose sending is done: the days before today, and today once its sending window has closed. */
  completed: number;
  /** The last Soft Launch day's date (day 10). */
  lastDay: string | null;
  /** The last day the client's summary still goes by itself (CLIENT_EMAIL_GRACE sending days after day 10). */
  clientEmailUntil: string | null;
  /** Still inside the Soft Launch's days. */
  inSoftLaunch: boolean;
};

/** Sending days after day 10 during which an approved, unsent client summary still goes by itself (the Soft Launch run, 22:15 UTC). */
export const CLIENT_EMAIL_GRACE = 5;

/**
 * Whether today's sending is over: the client's sending window has closed. (Whether today was a Send
 * Day at all, a day that sent, is the holds' business: softLaunchProgress asks isSendDay.)
 */
export function todayDone(input: { now: number; settings: Pick<LiveSettings, "timezone" | "to"> }) {
  return clockIn(input.now, input.settings.timezone) >= input.settings.to;
}

/**
 * Where a client stands, in Send Days (live.ts SendDayHolds: a day the client held, or a day the
 * campaign was paused, isn't one). `todayDone`: today's sending is over (todayDone, or the Day done path).
 */
export function softLaunchProgress(input: { start: string | null; today: string; todayDone: boolean; settings: Pick<LiveSettings, "ramp">; holds?: SendDayHolds | null }): SoftLaunchProgress {
  const days = softLaunchDays(input.settings);
  const holds = input.holds ?? null;
  if (!input.start) return { days, today: 0, completed: 0, lastDay: null, clientEmailUntil: null, inSoftLaunch: days > 0 };
  const today = sendingDayNumber(input.start, input.today, holds);
  const before = sendingDayNumber(input.start, addDays(input.today, -1), holds);
  const doneToday = isSendDay(input.today, holds) && today > before && input.todayDone;
  const completed = before + (doneToday ? 1 : 0);
  return {
    days,
    today,
    completed,
    lastDay: days > 0 ? nthSendingDay(input.start, days, holds) : null,
    clientEmailUntil: days > 0 ? nthSendingDay(input.start, days + CLIENT_EMAIL_GRACE, holds) : null,
    inSoftLaunch: days > 0 && completed < days,
  };
}

/** What the Soft Launch promised so far: each completed Send Day's cap (15), added up. */
export function commitment(settings: Pick<LiveSettings, "ramp" | "daily_limit" | "full_pace_from">, start: string, completed: number, holds?: SendDayHolds | null) {
  let total = 0;
  for (let n = 1; n <= completed; n += 1) total += paceCap(settings, start, nthSendingDay(start, n, holds), holds);
  return total;
}

// ---------------------------------------------------------------------------
// The gate: checks, results, recommendation

/** Sends against the commitment: the Daily Check's rule for a day's dot (at the plan, at 80%, below). */
export function sendsCell(input: { sent: number; committed: number; completed: number }): Cell {
  const text = `${input.sent} sent of the ${input.committed} committed over ${plural(input.completed, "Send Day")}`;
  if (input.committed <= 0) return { state: "na", value: "Not started", detail: "No Send Day is done yet." };
  const verdict = stripVerdict({ planned: input.committed, sent: input.sent });
  const state: CellState = verdict === "none" ? "na" : verdict;
  return { state, value: `${input.sent} / ${input.committed}`, detail: state === "ok" ? `${text}.` : `Behind: ${text}.` };
}

/** The bounce check over the Soft Launch so far, with the War Room's lines (3% watch, 5% problem, from 30 sent). */
export const softLaunchBounceCell = (input: { sent: number; bounced: number }) => bounceCell({ ...input, window: "since the first sending day" });

export type GateCheck = { id: "sends" | "bounce" | "inbox" | "running" | "copy" | "replies"; label: string; cell: Cell };

export const GATE_LABELS: Record<GateCheck["id"], string> = {
  sends: "Sends",
  bounce: "Bounce rate",
  inbox: "Inbox",
  running: "Campaign running",
  copy: "Copy as approved",
  replies: "Replies to review",
};

export function gateChecks(cells: Record<GateCheck["id"], Cell>): GateCheck[] {
  return (Object.keys(GATE_LABELS) as GateCheck["id"][]).map((id) => ({ id, label: GATE_LABELS[id], cell: cells[id] }));
}

/** A check's weight: a problem holds, a watch is a note, the rest (ok, not due, holiday pause) passes. */
const weight = (state: CellState) => (state === "problem" ? 2 : state === "watch" ? 1 : 0);

export type Recommendation = {
  kind: "go_live" | "go_live_with_note" | "hold";
  /** "Go Live", "Go Live, with a note", "Hold at 15". */
  label: string;
  /** One sentence, naming the checks behind it. */
  text: string;
};

/** All ok: Go Live. Any problem: hold at 15, naming it. Only watches: Go Live with the note. */
export function recommend(checks: GateCheck[], softPace = 15): Recommendation {
  const problems = checks.filter((c) => weight(c.cell.state) === 2);
  const watches = checks.filter((c) => weight(c.cell.state) === 1);
  const names = (list: GateCheck[]) => list.map((c) => `${c.label} (${c.cell.value})`).join(", ");
  if (problems.length) return { kind: "hold", label: `Hold at ${softPace}`, text: `Hold at ${softPace} a day: ${names(problems)}.` };
  if (watches.length) return { kind: "go_live_with_note", label: "Go Live, with a note", text: `Go Live, with a note: ${names(watches)}.` };
  return { kind: "go_live", label: "Go Live", text: "Go Live: every check is fine." };
}

export type ReplyForResults = AnalyticsReply & { label: string | null; visibility?: string };

export type SoftLaunchResults = {
  sent: number;
  delivered: number;
  bounced: number;
  firsts: number;
  followups: number;
  /** Real replies: never automatic ones (and `not_investor` mail is never loaded as a reply). */
  replies: number;
  interested: number;
  questions: number;
  notNow: number;
  passes: number;
  meetings: number;
  /** Bounces handled: Swapped, or sent again to a corrected address. */
  swapped: number;
  corrected: number;
  /** Addresses the Web & Hunter Check caught before sending (each Swapped). */
  caught: number;
  /** Emails sent on each of `days` (the Soft Launch's sending days so far). */
  daily: { day: string; sent: number }[];
  /** Emails opened (each contact's email once, as Campaign Analytics counts them). */
  opened: number;
  /** Investors who opened again at least an hour after their first open: a real reader, not an automatic open. */
  openedAgain: number;
};

/** An hour between opens: automatic opens (privacy proxies, link scanners) come together at delivery. */
const REOPEN_GAP_MS = 60 * 60 * 1000;

/** Investors (by contact) who opened the same email again at least an hour after its first open, in the period. */
export function repeatOpeners(input: { messages: { id: string; email: string; old_emails?: string[] }[]; events: AnalyticsEvent[]; timeZone: string; from: string; to: string }) {
  const resolve = messageResolver(input.messages);
  const span = new Map<string, { first: number; last: number }>();
  for (const e of input.events) {
    if (e.event_type !== "email_opened") continue;
    const day = localDate(e.at, input.timeZone);
    if (day < input.from || day > input.to) continue;
    const who = resolve(e.lead_email)?.id ?? String(e.lead_email ?? "").trim().toLowerCase();
    if (!who) continue;
    // The same email opened again (a follow-up's first open is not a second look).
    const key = `${who}#${e.step ?? 0}`;
    const t = Date.parse(e.at);
    const s = span.get(key);
    if (!s) span.set(key, { first: t, last: t });
    else span.set(key, { first: Math.min(s.first, t), last: Math.max(s.last, t) });
  }
  const again = new Set<string>();
  span.forEach((s, key) => {
    if (s.last - s.first >= REOPEN_GAP_MS) again.add(key.slice(0, key.lastIndexOf("#")));
  });
  return again.size;
}

/** Share of delivered emails, as every other Soft Launch rate is given. */
export const ofDelivered = (n: number, r: { delivered: number }) => percent(r.delivered ? n / r.delivered : null);

/**
 * Landing in the inbox: one real reply is proof that an email reached a place the investor reads
 * (their main inbox, not spam or a tab they skip). Null while there is no reply yet.
 */
export const inboxProof = (r: { replies: number }) =>
  r.replies > 0 ? `confirmed: ${r.replies === 1 ? "an investor replied" : `${r.replies} investors replied`}, so the emails are reaching the inbox they read, not spam` : null;

/**
 * The Soft Launch's numbers from its first sending day to `to`, counted as Campaign Analytics counts
 * them (computeAnalytics, daySummary). `replies`: the ones the reader may count: all of them for
 * Rupert, the released ones for the client.
 */
export function softLaunchResults(input: {
  messages: (AnalyticsMessage & SummaryMessage)[];
  events: AnalyticsEvent[];
  replies: ReplyForResults[];
  timeZone: string;
  windowTo?: string;
  from: string;
  to: string;
  /** The sending days to count one by one (for "reached 15"). */
  days?: string[];
}): SoftLaunchResults {
  const period = { from: input.from, to: input.to };
  const analytics = computeAnalytics({ messages: input.messages, events: input.events, replies: input.replies, timeZone: input.timeZone, period, days: input.days ?? [] });
  const totals = analytics.totals;
  const summary = daySummary({ messages: input.messages, events: input.events, replies: input.replies, timeZone: input.timeZone, windowTo: input.windowTo, period });
  const inPeriod = (at: string) => {
    const day = localDate(at, input.timeZone);
    return day >= input.from && day <= input.to;
  };
  const real = input.replies.filter((r) => !r.auto && inPeriod(r.at));
  const labelled = (label: string) => real.filter((r) => r.label === label).length;
  return {
    sent: totals.sent,
    delivered: totals.delivered,
    bounced: totals.bounced,
    firsts: summary.firsts,
    followups: summary.followups,
    replies: totals.replies,
    interested: labelled("interested"),
    questions: labelled("question"),
    notNow: labelled("not_now"),
    passes: labelled("pass"),
    meetings: totals.meetings,
    swapped: summary.bounces.swapped,
    corrected: summary.bounces.corrected,
    caught: summary.checks.caught,
    daily: analytics.daily,
    opened: totals.opened,
    openedAgain: repeatOpeners({ messages: input.messages, events: input.events, timeZone: input.timeZone, from: input.from, to: input.to }),
  };
}

/** Sending days that reached their cap (15): from the results' daily counts and the pace rule. */
export function daysAtPace(daily: { day: string; sent: number }[], capOn: (day: string) => number) {
  return daily.filter((d) => d.sent >= capOn(d.day)).length;
}

// ---------------------------------------------------------------------------
// Approvals

export type SoftLaunchReview = {
  goLiveApprovedAt: string | null;
  goLiveApprovedBy: string | null;
  summaryApprovedAt: string | null;
  summaryApprovedBy: string | null;
  note: string;
  gateSentAt: string | null;
  clientEmailSentAt: string | null;
  clientEmailVariant: "live" | "continuing" | null;
  /** Rupert's own wording of the client's email, saved with the release (null: the generated email goes). */
  emailSubject?: string | null;
  emailBody?: string | null;
};

export const EMPTY_REVIEW: SoftLaunchReview = {
  goLiveApprovedAt: null,
  goLiveApprovedBy: null,
  summaryApprovedAt: null,
  summaryApprovedBy: null,
  note: "",
  gateSentAt: null,
  clientEmailSentAt: null,
  clientEmailVariant: null,
};

export const NOTE_MAX = 1000;
export const EMAIL_SUBJECT_MAX = 200;
export const EMAIL_BODY_MAX = 10000;

/**
 * Rupert's edit of the client's email in the release's preview (CEO, 2026-12-16): the subject and the
 * body as he left them, sent word for word in place of the generated email. Null: nothing usable was
 * typed (not text, or an empty subject or body), so the generated email goes. The subject is one line.
 */
export function cleanEmailEdit(edit: unknown): { subject: string; body: string } | null {
  if (!edit || typeof edit !== "object") return null;
  const e = edit as { subject?: unknown; body?: unknown };
  if (typeof e.subject !== "string" || typeof e.body !== "string") return null;
  const subject = e.subject.replace(/\s+/g, " ").trim().slice(0, EMAIL_SUBJECT_MAX);
  const body = e.body.replace(/\r\n/g, "\n").trim().slice(0, EMAIL_BODY_MAX);
  return subject && body ? { subject, body } : null;
}

/**
 * Whether the evening push for `day` has (or may have) run: the presend cron at 01:00 UTC on `day`
 * (8 pm ET the evening before, 9 pm in summer) loads it and sets Instantly's limit for it. From 00:30
 * UTC on, it counts as run: in doubt, the later day.
 */
export const pushRanFor = (day: string, now: number) => now >= Date.parse(`${day}T00:30:00Z`);

/**
 * The first full-pace day if Go Live is approved at `now` (CEO rule): the later of sending day 11 and
 * the next sending day after the approval (its Eastern day), or the one after that if its evening push
 * has already run. Friday 6 pm or the weekend before Sunday's push: Monday; Sunday after it: Tuesday.
 */
export function goLiveFrom(start: string, settings: Pick<LiveSettings, "ramp" | "timezone">, now: number, holds?: SendDayHolds | null) {
  let next = sendingDayFrom(addDays(localDate(now, settings.timezone), 1), holds);
  if (pushRanFor(next, now)) next = sendingDayFrom(addDays(next, 1), holds);
  const afterSoftLaunch = nthSendingDay(start, softLaunchDays(settings) + 1, holds);
  return afterSoftLaunch > next ? afterSoftLaunch : next;
}

/**
 * Whether Go Live can still be undone: not once the client was told it is Live; not once the evening
 * push for its first full-pace day has run (that day is loaded at 30); not once leads were loaded at
 * full pace since the approval (`loadedSinceApproval`: pushed after it, first email on or after its
 * day; the caller counts them, an unreadable count refuses).
 */
export function goLiveUndo(input: { fullPaceFrom: string | null; now: number; loadedSinceApproval: number; liveEmailSent: boolean }): { ok: true } | { ok: false; why: string } {
  if (!input.fullPaceFrom) return { ok: false, why: "Go Live isn't approved." };
  if (input.liveEmailSent) return { ok: false, why: "Can't undo: the client was already emailed the Soft Launch summary (they are Live at full pace)." };
  if (pushRanFor(input.fullPaceFrom, input.now)) return { ok: false, why: `Too late to undo: ${dayText(input.fullPaceFrom)} is already loaded at full pace.` };
  if (input.loadedSinceApproval > 0) return { ok: false, why: `Too late to undo: ${plural(input.loadedSinceApproval, "lead")} ${input.loadedSinceApproval === 1 ? "was" : "were"} loaded since the approval for days at full pace (from ${dayText(input.fullPaceFrom)}).` };
  return { ok: true };
}

/** The client summary can be undone until its email has gone. */
export const summaryUndoable = (review: SoftLaunchReview) => Boolean(review.summaryApprovedAt) && !review.clientEmailSentAt;

// ---------------------------------------------------------------------------
// When each email is due

export type EmailsDue = { gate: boolean; client: boolean };

/**
 * Which emails are due at the Soft Launch run (22:15 UTC, after the day's sending window). Rupert's
 * gate email once Send Day 10's sending is done (once; catching up a missed run while Go Live isn't
 * approved); the client's summary once day 10's sending is over and Rupert released it, at each run
 * up to CLIENT_EMAIL_GRACE sending days after day 10 (so one held by paused emails or the switch goes
 * once they allow it); after that only a new release sends it.
 */
export function emailsDue(input: { progress: SoftLaunchProgress; review: SoftLaunchReview; goLiveApproved: boolean }): EmailsDue {
  const { progress: p, review: r } = input;
  if (p.days <= 0) return { gate: false, client: false };
  return {
    gate: p.completed >= p.days && !r.gateSentAt && (!input.goLiveApproved || p.completed <= p.days),
    client: p.completed >= p.days && p.today <= p.days + CLIENT_EMAIL_GRACE && Boolean(r.summaryApprovedAt) && !r.clientEmailSentAt,
  };
}

/**
 * The one action, "Release summary + Go Live" (CEO, 2026-12-11): what it still has to do. Go Live
 * unless already approved; the client summary unless already released or sent, and never for a Test
 * Pilot client (Go Live only). Nothing left: an error to show.
 */
export function releasePlan(input: { fullPaceFrom: string | null; review: SoftLaunchReview; testPilot: boolean; progress?: SoftLaunchProgress }): { ok: true; goLive: boolean; summary: boolean } | { ok: false; error: string } {
  // Not before the Soft Launch's last day is done (CEO, 2026-12-15); a Test Pilot client may go early.
  const wait = input.progress && !input.testPilot ? releaseWait(input.progress) : null;
  if (wait) return { ok: false, error: wait };
  const goLive = !input.fullPaceFrom;
  const summary = !input.testPilot && !input.review.summaryApprovedAt && !input.review.clientEmailSentAt;
  if (!goLive && !summary) return { ok: false, error: input.testPilot ? "Go Live is already approved." : "Already released: Go Live is approved and the client summary is released." };
  return { ok: true, goLive, summary };
}

/**
 * Why "Release summary + Go Live" can't be used yet: the Soft Launch's last day isn't done
 * (sending over). Null: it can.
 */
export function releaseWait(progress: SoftLaunchProgress): string | null {
  if (progress.days <= 0 || progress.completed >= progress.days) return null;
  return `Opens once day ${progress.days} is done (${progress.completed} of ${progress.days} so far).`;
}

/** At approval: the client's email goes now if day 10's sending is done. */
export const clientEmailDueAtApproval = (progress: SoftLaunchProgress, review: SoftLaunchReview) =>
  progress.days > 0 && progress.completed >= progress.days && !review.clientEmailSentAt;

// ---------------------------------------------------------------------------
// What each approval does, in words

export function goLiveEffect(input: { approvedFrom: string | null; wouldStart: string | null; settings: Pick<LiveSettings, "daily_limit" | "ramp" | "full_pace_from">; today: string }) {
  const full = Math.min(MAX_DAILY_EMAILS, input.settings.daily_limit);
  if (input.approvedFrom) {
    return goLiveReached({ ramp: input.settings.ramp, full_pace_from: input.approvedFrom }, input.today)
      ? `Live: ${full} a day since ${dayText(input.approvedFrom)}.`
      : `${full} a day from ${dayText(input.approvedFrom)}.`;
  }
  return input.wouldStart ? `Approving now: ${full} a day from ${dayText(input.wouldStart)}. Until then, and without it, ${input.settings.ramp[input.settings.ramp.length - 1] ?? full} a day.` : "";
}

export function summaryEffect(input: { review: SoftLaunchReview; progress: SoftLaunchProgress; enabled: boolean; paused: boolean; testPilot?: boolean }) {
  const { review: r, progress: p } = input;
  if (input.testPilot) return "Test Pilot client: no client email is ever sent.";
  if (r.clientEmailSentAt) return `Sent ${r.clientEmailVariant === "live" ? "(Live at full pace)" : "(continuing at 15 a day)"}.`;
  const blockers = [!input.enabled ? "the email is off (Forms → Emails, Soft Launch Summary)" : "", input.paused ? "the client's automatic emails are paused" : ""].filter(Boolean);
  const blocked = blockers.length ? blockers.join(" and ") : "";
  const until = p.clientEmailUntil ? dayText(p.clientEmailUntil) : "";
  const over = p.completed >= p.days;
  if (!r.summaryApprovedAt) {
    if (!over) return `Releasing emails the client after the sending of ${p.lastDay ? `${dayText(p.lastDay)} (day ${p.days})` : `day ${p.days}`} is done.${blocked ? ` Not while ${blocked}.` : ""}`;
    return blocked ? `Releasing sends nothing now: ${blocked}.` : "Releasing emails the client now.";
  }
  if (!over) return `Released: the client is emailed after the sending of ${p.lastDay ? `${dayText(p.lastDay)} (day ${p.days})` : `day ${p.days}`} is done.${blocked ? ` Not while ${blocked}.` : ""}`;
  if (p.today > p.days + CLIENT_EMAIL_GRACE) return "Released, not sent. Too late to send automatically. Undo the summary and Release again to send it now.";
  if (blocked) return `Released, not sent: ${blocked}. It goes at the next 5 pm run once that changes, until ${until}; after that, Undo the summary and Release again to send it.`;
  return `Released, not sent yet: it goes at the next 5 pm run (until ${until}).`;
}

// ---------------------------------------------------------------------------
// Rupert's gate email (day 10)

const checkLine = (c: GateCheck) => `- ${c.label}: ${c.cell.state === "ok" ? "ok" : c.cell.state === "na" ? "n/a" : c.cell.state === "pending" ? "waiting" : c.cell.state}. ${c.cell.detail}`;

export function resultsLines(r: SoftLaunchResults) {
  return [
    `- Delivered: ${r.delivered} of ${r.sent} sent (${percent(r.sent ? r.delivered / r.sent : null)}); ${plural(r.bounced, "bounce")}, ${r.swapped} Swapped, ${r.corrected} sent again to a corrected address; ${r.caught} caught before sending.`,
    `- Landing in the inbox: ${inboxProof(r) ?? "not confirmed yet (no reply so far)"}.`,
    `- Opened: ${r.opened} (${ofDelivered(r.opened, r)} of delivered); ${plural(r.openedAgain, "investor")} opened again later.`,
    `- Replies: ${r.replies} (${ofDelivered(r.replies, r)} of delivered): ${r.interested} interested (${ofDelivered(r.interested, r)}), ${plural(r.questions, "question")}, ${r.notNow} not now, ${plural(r.passes, "pass", "passes")}.`,
    `- Meetings booked: ${r.meetings}.`,
  ];
}

export function adminEmail(input: {
  company: string;
  day: number;
  days: number;
  checks: GateCheck[];
  results: SoftLaunchResults;
  link: string;
  softPace: number;
  goLive: string;
}) {
  const rec = recommend(input.checks, input.softPace);
  const subject = `Soft Launch gate · ${input.company} · Day ${input.day} of ${input.days} · ${rec.label}`;
  const lines = [
    `Recommendation: ${rec.text}`,
    `Checks:\n${input.checks.map(checkLine).join("\n")}`,
    `Results so far:\n${resultsLines(input.results).join("\n")}`,
    `One decision: Release summary + Go Live (Go Live: ${input.goLive}; the client's summary email, Live variant, after day ${input.days}'s sending). Without it the campaign stays at ${input.softPace} a day and the client gets no email.`,
    `Soft Launch: ${input.link}`,
  ];
  return { subject, body: lines.join("\n\n") };
}

// ---------------------------------------------------------------------------
// The client's email (client:soft_launch_summary)

export type ClientEmailInput = {
  variant: "live" | "continuing";
  days: number;
  softPace: number;
  fullPace: number;
  results: SoftLaunchResults;
  committed: number;
  /** The gate's checks, for "what we tested" (only what holds is said). */
  inboxOk: boolean;
  copyOk: boolean;
  /** Sending days that reached their 15. */
  fullDays: number;
  /** Live: the first day at full pace. */
  liveFrom: string | null;
  note: string;
};

/** The fill-ins of the client's email: the five sections, in plain words, no names. */
export function clientEmailValues(i: ClientEmailInput) {
  const r = i.results;
  const intro = `Your Soft Launch is complete. For the first ${i.days} sending days we sent from your inbox at up to ${i.softPace} emails a day, to check that everything works before sending more.`;
  const sent = [
    `- ${r.sent} emails sent of the ${i.committed} planned`,
    `- ${plural(r.firsts, "investor")} received a first email`,
    `- ${plural(r.followups, "follow-up")}`,
  ].join("\n");
  const handled = [r.swapped ? `${r.swapped} Swapped with another partner at the same fund` : "", r.corrected ? `${r.corrected} sent again to a corrected address` : ""].filter(Boolean).join(", ");
  const tested = [
    i.inboxOk ? "- Your inbox and domain: connected and sending normally." : "- Your inbox and domain: connected; we are keeping an eye on its health.",
    `- Delivery: ${r.delivered} of ${r.sent} delivered (${percent(r.sent ? r.delivered / r.sent : null)}). ${r.bounced === 0 ? "No bounces." : `${plural(r.bounced, "bounce")}${handled ? `: ${handled}` : ", each handled"}.`}${r.caught ? ` Our check caught ${plural(r.caught, "address", "addresses")} before sending and Swapped ${r.caught === 1 ? "it" : "them"}.` : ""}`,
    ...(inboxProof(r) ? [`- Landing in the inbox: ${inboxProof(r)}.`] : []),
    `- Sending at ${i.softPace} a day: ${i.fullDays} of ${i.days} sending days reached ${i.softPace}.`,
    ...(i.copyOk ? ["- Your emails: sent as you approved them."] : []),
  ].join("\n");
  const answers = [r.interested ? `${r.interested} interested (${ofDelivered(r.interested, r)} of delivered)` : "", r.questions ? `${plural(r.questions, "question")}` : "", r.meetings ? `${plural(r.meetings, "meeting")} booked` : ""].filter(Boolean);
  const passed = r.passes + r.notNow;
  const response = [
    ...(r.opened ? [`- ${r.opened} emails opened (${ofDelivered(r.opened, r)} of delivered)${r.openedAgain ? `; ${r.openedAgain} ${r.openedAgain === 1 ? "investor came back and opened again later, a good sign of real interest" : "investors came back and opened again later, a good sign of real interest"}` : ""}.`] : []),
    `- ${plural(r.replies, "reply", "replies")} (${ofDelivered(r.replies, r)} of delivered)${answers.length ? `: ${answers.join(", ")}` : ""}.`,
    ...(passed ? [`- ${passed} ${passed === 1 ? "investor" : "investors"} passed or said not now. That is a normal part of outreach, and each one closes the loop with that fund.`] : []),
    `- ${r.sent} emails are too few to judge the copy. The picture becomes clearer over the coming weeks.`,
  ].join("\n");
  // Rupert's note (when he wrote one) goes with either variant: the release shows it in the preview.
  const note = i.note.trim() ? `A note from Rupert:\n${i.note.trim()}` : "";
  const next =
    i.variant === "live"
      ? [`From ${dayText(i.liveFrom ?? "")} we send at the full pace of up to ${i.fullPace} emails a day, follow-ups included. Replies keep reaching your Investor Inbox after Rupert has reviewed them.`, note].filter(Boolean).join("\n\n")
      : [`We are continuing at ${i.softPace} emails a day for now, and will tell you before we move to the full pace.`, note].filter(Boolean).join("\n\n");
  return { soft_launch_intro: intro, soft_launch_sent: sent, soft_launch_tested: tested, soft_launch_response: response, soft_launch_next: next };
}
