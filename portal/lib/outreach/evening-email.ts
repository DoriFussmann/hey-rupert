// Rupert's evening email, "Day done" (CEO, 2026-12-11; layout of 2026-12-21): one email per weekday to
// the admin, covering every live client. First what needs him: Decide (a judgement call), Fix
// (something broke), Chase (a reply the client hasn't opened). Then the day, the replies since the
// last email, the totals per investor, and who is paused. Empty sections are left out.
//
// Rates are per investor (first emails), never per email: follow-ups would water them down. A planned
// pause is not a problem. With every client paused the email stays quiet (quietReason) unless
// something happened. Test Pilot clients come last, marked, and never count in the numbers, the
// subject or the quiet rule. Pure module: the server (daily-summary-server.ts) loads and sends;
// sendAdminEmail masks every address.

import type { Finding, Verdict } from "./daily-check.ts";
import type { BounceKind } from "./firm-block.ts";
import { localDate, addDays } from "./live.ts";
import { jobProblems, type JobStatus } from "./scheduled-jobs.ts";
import { stopReasonLabel } from "./stop.ts";

type CellLike = { state: string; value: string; detail: string };

/** When a paused campaign is due back: a day, or only a month ("month": its first day). */
export type ReturnDate = { day: string; exact: boolean };

export type EveningPause = {
  /** Who stopped it ("admin", "client"); null when not recorded. */
  by: string | null;
  reason: string | null;
  note: string | null;
  back: ReturnDate | null;
  /** Paused since the last evening email: he hasn't been told yet. */
  isNew: boolean;
};

export type Share = { firsts: number; bounced: number };
/** First emails and how many bounced: over the last sending days, and before them. */
export type BounceTrend = { days: number; recent: Share; before: Share };

export type EveningClient = {
  id: string;
  company: string;
  testPilot: boolean;
  pause: EveningPause | null;
  /** "Off today (Weekly Readiness)", "Starts …": nothing was meant to go. */
  off: string | null;
  firsts: number;
  followups: number;
  planned: number;
  /** Same-day Swaps that went today: they fill a bounce's place, so they don't count toward `planned`. */
  swapsSent: number;
  bounced: number;
  /** Today's bounces by cause. */
  bounceKinds: Record<BounceKind, number>;
  trend: BounceTrend | null;
  /** Follow-ups due today that Instantly stopped on a reply Rupert didn't count. */
  stopped: { person: string; fund: string }[];
  pendingReplies: number;
  /** Investor replies since the last evening email (auto-replies left out), and those from another address accepted since. */
  replies: { fund: string; label: string | null }[];
  /** Replies passed to the client over a day ago that need an answer and that they haven't opened. */
  chase: { fund: string; label: string | null; day: string; summary: string }[];
  /** Since launch. reached: investors whose first email arrived; repliedBy: investors who replied. */
  toDate: { reached: number; repliedBy: number; interested: number };
  inbox: CellLike;
  running: CellLike;
  /** The Daily Check's result; null when it couldn't be worked out. */
  check: { verdict: Verdict; label: string; findings: Pick<Finding, "level" | "what" | "fix">[] } | null;
  /** "Soft Launch day 4 of 10", "Soft Launch over · 15 a day until Go Live", or null. */
  softLaunch: string | null;
  link: string;
};

export type EveningInput = {
  /** The Eastern day, YYYY-MM-DD. */
  day: string;
  clients: EveningClient[];
  /** What couldn't be loaded ("Acme: …"). */
  errors: string[];
  jobs: JobStatus[];
  warRoomLink: string;
  /** Prospects' welcome emails with no sign of life (lib/pipeline/welcome-unseen.ts). */
  unseen?: { text: string; isNew: boolean }[];
  /** Where to act on them. */
  prospectsLink?: string;
};

const num = (n: number) => n.toLocaleString("en-US");
const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
/** #,##0.0% */
export const pctText = (part: number, whole: number) =>
  whole > 0 ? `${((part / whole) * 100).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%` : "–";
const DATE = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
export const eveningDate = (day: string) => DATE.format(new Date(`${day}T12:00:00Z`));
const SHORT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const MONTH = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

// ---------------------------------------------------------------------------
// Bounces

/** Bounced first emails at or above this share (with at least BOUNCE_MIN of them) are a decision. */
export const BOUNCE_CHECK = 0.1;
export const BOUNCE_MIN = 3;
/** The trend compares the last TREND_DAYS sending days with everything before. */
export const TREND_DAYS = 3;
/** A day counts as one of them from this many first emails: a day with a Swap or two says nothing. */
export const TREND_DAY_MIN = 10;

type EventLike = { event_type: string; lead_email: string | null; step: number | null; at: string };
const key = (email: string | null) => String(email ?? "").trim().toLowerCase();

/** Each address's first email (its day) and whether it bounced since. */
function firstEmails(events: EventLike[], timeZone: string) {
  const day = new Map<string, string>();
  const bounced = new Set<string>();
  for (const e of events) {
    const k = key(e.lead_email);
    if (!k) continue;
    if (e.event_type === "email_bounced") bounced.add(k);
    else if (e.event_type === "email_sent" && (e.step ?? 1) <= 1) {
      const d = localDate(e.at, timeZone);
      const had = day.get(k);
      if (!had || d < had) day.set(k, d);
    }
  }
  return Array.from(day, ([k, d]) => ({ day: d, bounced: bounced.has(k) }));
}

const share = (list: { bounced: boolean }[]): Share => ({ firsts: list.length, bounced: list.filter((x) => x.bounced).length });

/** Investors whose first email arrived. */
export function investorsReached(events: EventLike[], timeZone: string): number {
  const s = share(firstEmails(events, timeZone));
  return s.firsts - s.bounced;
}

/** The bounce rate of the last sending days against before; null with too few sending days. */
export function bounceTrend(events: EventLike[], timeZone: string): BounceTrend | null {
  const all = firstEmails(events, timeZone);
  const perDay = new Map<string, number>();
  for (const f of all) perDay.set(f.day, (perDay.get(f.day) ?? 0) + 1);
  const days = Array.from(perDay).filter(([, n]) => n >= TREND_DAY_MIN).map(([d]) => d).sort().slice(-TREND_DAYS);
  if (days.length < TREND_DAYS) return null;
  return { days: days.length, recent: share(all.filter((f) => f.day >= days[0])), before: share(all.filter((f) => f.day < days[0])) };
}

const high = (bounced: number, of: number) => bounced >= BOUNCE_MIN && of > 0 && bounced / of >= BOUNCE_CHECK;

/** "13.5% of first emails bounced in the last 3 sending days (12 of 89), 8.0% before"; null under the line. */
function trendText(t: BounceTrend | null): string | null {
  if (!t || !high(t.recent.bounced, t.recent.firsts)) return null;
  const before = t.before.firsts ? `, ${pctText(t.before.bounced, t.before.firsts)} before` : "";
  return `${pctText(t.recent.bounced, t.recent.firsts)} of first emails bounced in the last ${t.days} sending days (${num(t.recent.bounced)} of ${num(t.recent.firsts)})${before}`;
}

function bounceText(c: EveningClient): string {
  const k = c.bounceKinds;
  const why = [
    k.address ? plural(k.address, "bad address", "bad addresses") : "",
    k.firm ? `${num(k.firm)} blocked by the fund's mail policy` : "",
    k.unknown ? `${num(k.unknown)} with no reason given` : "",
  ].filter(Boolean);
  return `${plural(c.bounced, "bounce")}${why.length ? ` (${why.join(", ")})` : ""}`;
}

// ---------------------------------------------------------------------------
// Pauses

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const BACK = new RegExp(
  `\\b(?:[Bb]ack|[Rr]esum(?:e|es|ing)|[Rr]estart(?:s|ing)?|[Rr]eturn(?:s|ing)?)\\b[^.;\\n]{0,30}?\\b(${MONTHS.map((m) => (m.length > 3 ? `${m.slice(0, 3)}(?:${m.slice(3)})?` : m)).join("|")}|Sept)\\b\\.?(?:\\s+(\\d{1,2})(?:st|nd|rd|th)?(?!\\d))?(?:,?\\s+(\\d{4}))?`,
  "g",
);

/** A date read with no year is only believed this close: further off, it was a date already past (a stale note). */
const BACK_WITHIN_DAYS = 183;

/**
 * When a paused campaign is due back, from the first mention that makes sense: "back Jan 15", "Resume
 * on January 5, 2027", "back in January 2027" (only the month). With no year: the first such date from
 * the day it was paused, if within BACK_WITHIN_DAYS. A date before the pause is a stale note: skipped,
 * so the pause counts as having no date (raised on Mondays) rather than staying quiet.
 */
export function returnDate(notes: (string | null | undefined)[], pausedDay: string): ReturnDate | null {
  const pausedYear = Number(pausedDay.slice(0, 4));
  for (const m of notes.flatMap((note) => Array.from((note ?? "").matchAll(BACK)))) {
    const month = MONTHS.findIndex((name) => name.startsWith(m[1].slice(0, 3))) + 1;
    const exact = Boolean(m[2]);
    const at = (year: number) => `${year}-${String(month).padStart(2, "0")}-${String(exact ? Number(m[2]) : 1).padStart(2, "0")}`;
    // A month on its own is still ahead while it lasts.
    const passed = (day: string) => (exact ? day < pausedDay : day.slice(0, 7) < pausedDay.slice(0, 7));
    const day = at(m[3] ? Number(m[3]) : passed(at(pausedYear)) ? pausedYear + 1 : pausedYear);
    const real = new Date(`${day}T12:00:00Z`);
    if (Number.isNaN(real.getTime()) || real.toISOString().slice(0, 10) !== day) continue;
    if (passed(day) || (!m[3] && day > addDays(pausedDay, BACK_WITHIN_DAYS))) continue;
    return { day, exact };
  }
  return null;
}

/** An exact return date is raised from this many days before (over a long weekend). */
export const RESTART_AHEAD_DAYS = 4;

const NOTE_HINT = `Write the day in its War Room plan note ("back Jan 15"), or resume it.`;

/** The paused client's line under Decide, when there is something to decide today. */
function pauseDecision(c: EveningClient, day: string): string | null {
  const p = c.pause;
  if (!p) return null;
  const bounces = trendText(c.trend);
  const pace = bounces ? ` ${bounces}: restart slower?` : "";
  if (p.isNew && p.by !== "admin") {
    const who = p.by === "client" ? "stopped by the client" : "stopped, not recorded by whom";
    return `${who}. ${stopReasonLabel(p.reason)}${p.note?.trim() ? `: ${p.note.trim()}` : "."}`;
  }
  if (p.back?.exact && day >= addDays(p.back.day, -RESTART_AHEAD_DAYS)) {
    return `${day > p.back.day ? "was due back" : "due back"} ${eveningDate(p.back.day)}. It stays paused until you resume it.${pace}`;
  }
  if (p.back && !p.back.exact && day >= p.back.day) return `due back in ${MONTH.format(new Date(`${p.back.day}T12:00:00Z`))}, no day set. ${NOTE_HINT}${pace}`;
  // No date anywhere: a nudge on Mondays, so a pause is never forgotten.
  if (!p.back && !p.isNew && new Date(`${day}T12:00:00Z`).getUTCDay() === 1) return `paused with no return date. ${NOTE_HINT}`;
  return null;
}

function pausedText(p: EveningPause): string {
  if (!p.back) return "no return date set";
  return p.back.exact ? `back ${eveningDate(p.back.day)}` : `back in ${MONTH.format(new Date(`${p.back.day}T12:00:00Z`))}, no day set`;
}

// ---------------------------------------------------------------------------
// What needs Rupert

const replyLabel = (label: string | null) => (label ? label.replace(/_/g, " ") : "not labelled yet");

/** A Daily Check finding worth Rupert's time: a problem, or a watch with something to do now. The day's sending is judged here, not by the War Room's cell. */
const actionable = (f: Pick<Finding, "level" | "what" | "fix">) =>
  f.what !== f.fix && (f.level === "problem" || (f.level === "watch" && !/^Nothing to do/.test(f.fix)));

/** One client's judgement calls, each as one sentence. */
export function clientDecisions(c: EveningClient, day: string): string[] {
  const out: string[] = [];
  const pause = pauseDecision(c, day);
  if (pause) out.push(pause);
  // Bounces: raised only on a day that sent first emails, so it isn't repeated while nothing changes.
  if (c.firsts > 0) {
    const trend = trendText(c.trend);
    const what = trend ?? (high(c.bounced, c.firsts + c.followups) ? `${pctText(c.bounced, c.firsts + c.followups)} of today's emails bounced (${num(c.bounced)} of ${num(c.firsts + c.followups)})` : null);
    if (what) out.push(`${what}. ${c.pause ? "Which pace does it restart at?" : "Slow down or keep the pace?"}`);
  }
  if (c.pendingReplies) out.push(`${plural(c.pendingReplies, "reply", "replies")} waiting for your review.`);
  return out;
}

/** What broke for one client. Nothing for a paused one: it isn't meant to send. */
export function clientFixes(c: EveningClient): string[] {
  if (c.pause) return [];
  const out: string[] = [];
  const sent = c.firsts + c.followups - c.swapsSent;
  // "pending": held for the day on purpose (a holiday, a day turned off).
  if (!["ok", "na", "pending"].includes(c.running.state)) out.push(`Campaign: ${c.running.detail}`);
  if (c.inbox.state !== "ok" && c.inbox.state !== "na") out.push(`Inbox: ${c.inbox.detail}`);
  if (c.off) return out;
  if (c.planned > 0 && sent < c.planned) out.push(`${num(sent)} of ${num(c.planned)} planned emails went out.`);
  if (c.stopped.length) {
    out.push(`${plural(c.stopped.length, "follow-up")} not sent: Instantly stopped on a reply Rupert has no record of (${c.stopped.map((s) => `${s.person}, ${s.fund}`).join("; ")}). Check the lead in Instantly.`);
  }
  if (!c.check) out.push("Daily Check couldn't run.");
  else for (const f of c.check.findings.filter(actionable)) out.push(`${f.what} Fix: ${f.fix}`);
  return out;
}

const chaseText = (r: EveningClient["chase"][number]) => {
  const summary = r.summary.replace(/\s+/g, " ").trim();
  const short = summary.length > 160 ? `${summary.slice(0, 157).trimEnd()}…` : summary;
  return `${r.fund} (${replyLabel(r.label)}, ${SHORT.format(new Date(`${r.day}T12:00:00Z`))}): not opened by the client.${short ? ` ${short}` : ""}`;
};

const byCompany = (a: EveningClient, b: EveningClient) => a.company.localeCompare(b.company);
const realClients = (input: EveningInput) => input.clients.filter((c) => !c.testPilot).sort(byCompany);

/**
 * Why no email goes today: every live client is paused and nothing happened (no send, no reply since
 * the last email, nothing to decide, no failed job, nothing unreadable). Null: send it. A reply to
 * chase doesn't break the quiet on its own: it would every day.
 */
export function quietReason(input: EveningInput): string | null {
  const real = realClients(input);
  if (!real.length || input.errors.length || jobProblems(input.jobs).length || input.unseen?.some((u) => u.isNew)) return null;
  const quiet = real.every((c) => c.pause && !c.pause.isNew && c.firsts + c.followups === 0 && c.bounced === 0 && !c.replies.length && !clientDecisions(c, input.day).length);
  return quiet ? "quiet: every client is paused and nothing happened" : null;
}

// ---------------------------------------------------------------------------
// The email

/** "30 new · 4 bounces (1 bad address, 3 with no reason given) · Soft Launch day 4 of 10" */
function dayText(c: EveningClient): string {
  const sent = [c.firsts ? `${num(c.firsts)} new` : "", c.followups ? plural(c.followups, "follow-up") : ""].filter(Boolean).join(" · ") || (c.off && !c.pause ? c.off : "nothing sent");
  return [sent, c.bounced ? bounceText(c) : "", c.softLaunch].filter(Boolean).join(" · ");
}

/** The evening email: subject and plain-text body. */
export function eveningEmail(input: EveningInput): { subject: string; body: string } {
  const real = realClients(input);
  const pilots = input.clients.filter((c) => c.testPilot).sort(byCompany);
  const badJobs = jobProblems(input.jobs);

  const decide = real.flatMap((c) => clientDecisions(c, input.day).map((t) => `- ${c.company}: ${t}`));
  const fix = [
    ...input.errors.map((e) => `- Couldn't load ${e}`),
    ...real.flatMap((c) => clientFixes(c).map((t) => `- ${c.company}: ${t}`)),
    ...badJobs.map((j) => `- Job ${j.label} (${j.when}): ${j.text}`),
  ];
  const chase = real.flatMap((c) => c.chase.map((r) => `- ${c.company} · ${chaseText(r)}`));

  const unseen = (input.unseen ?? []).map((u) => `- ${u.text}`);

  const counts = [decide.length ? plural(decide.length, "decision") : "", fix.length ? `${num(fix.length)} to fix` : "", chase.length ? `${num(chase.length)} to chase` : "", unseen.length ? `${num(unseen.length)} welcome not seen` : ""].filter(Boolean);
  const subject = `Day done · ${eveningDate(input.day)} · ${counts.join(", ") || "All well"}`;

  const sections: string[] = [];
  const section = (title: string, lines: string[]) => {
    if (lines.length) sections.push([title, ...lines].join("\n"));
  };
  section("DECIDE", decide);
  section("FIX", fix);
  section("CHASE", chase);
  section("WELCOME NOT SEEN", unseen);
  if (!counts.length) sections.push("Nothing needs you.");

  if (!real.length) sections.push("No live client.");
  else {
    const sum = (of: (c: EveningClient) => number) => real.reduce((t, c) => t + of(c), 0);
    // A paused client that sent nothing today is only under Paused.
    const active = real.filter((c) => !c.pause || c.firsts + c.followups > 0 || c.bounced > 0);
    if (active.length) {
      section("TODAY", [
        `${plural(sum((c) => c.firsts), "new investor")} · ${plural(sum((c) => c.followups), "follow-up")} · ${plural(sum((c) => c.bounced), "bounce")}`,
        ...active.map((c) => `- ${c.company}: ${dayText(c)}`),
      ]);
    }
    section("REPLIES SINCE THE LAST EMAIL", real.flatMap((c) => c.replies.map((r) => `- ${c.company} · ${r.fund}: ${replyLabel(r.label)}`)));
    const reached = sum((c) => c.toDate.reached);
    const repliedBy = sum((c) => c.toDate.repliedBy);
    section("TO DATE", [
      `${plural(reached, "investor")} reached · ${num(repliedBy)} replied (${pctText(repliedBy, reached)}) · ${num(sum((c) => c.toDate.interested))} interested`,
    ]);
    section("PAUSED", real.filter((c) => c.pause).map((c) => `- ${c.company}: ${pausedText(c.pause!)}`));
  }
  section("TEST PILOTS (not counted above)", pilots.map((c) => {
    const issues = [...clientDecisions(c, input.day), ...clientFixes(c)];
    return `- ${c.company}: ${c.pause ? `paused, ${pausedText(c.pause)}` : dayText(c)}${issues.length ? ` · ${issues.join(" ")}` : ""}`;
  }));

  // Links only for the clients with something to open.
  const linked = real.filter((c) => clientDecisions(c, input.day).length || clientFixes(c).length || c.chase.length || c.bounced);
  sections.push([...linked.map((c) => `${c.company}: ${c.link}`), ...(unseen.length && input.prospectsLink ? [`Prospects: ${input.prospectsLink}`] : []), `War Room: ${input.warRoomLink}`].join("\n"));
  return { subject, body: sections.join("\n\n") };
}
