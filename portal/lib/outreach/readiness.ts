// Weekly Readiness: the building blocks of the guided weekly flow (readiness-flow.ts): the target
// week, the week plan, the run lock, the cells for Instantly, the campaign and the copy, and the
// words-and-links copy comparison. Pure module. Loading and running is in readiness-server.ts.
// Nothing here changes what or when leads are pushed.

import { addDays, type LiveSettings, type PacedContact, type SendDayHolds } from "./live.ts";
import { federalHolidayOn } from "./holidays.ts";
import { weekAhead, type Cell, type CellState } from "./war-room.ts";

/** One step's result for one client: a War Room cell, when it ran, and the step's numbers. */
export type StepResult = Cell & { ranAt: string; data?: unknown };

// ---------------------------------------------------------------------------
// The run lock

/** A run (Saturday's or a button's) that started this recently and hasn't finished holds the lock. A killed run frees it after this. */
export const RUN_LOCK_MS = 15 * 60 * 1000;

export type RunRecord = { job: string; started_at: string | null; finished_at: string | null };

/** The run holding the lock now, if any: a `readiness` or `readiness-run` row under 15 minutes old, unfinished. */
export function runInProgress(runs: RunRecord[], now: number): RunRecord | null {
  return (
    runs
      .filter((r) => (r.job === "readiness" || r.job === "readiness-run") && r.started_at && !r.finished_at && now - Date.parse(r.started_at) < RUN_LOCK_MS)
      .sort((a, b) => Date.parse(b.started_at!) - Date.parse(a.started_at!))[0] ?? null
  );
}

/** "A run is already in progress, started 3:05 PM ET." */
export function lockMessage(run: RunRecord) {
  const at = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }).format(new Date(run.started_at!));
  return `A run is already in progress, started ${at} ET. Wait for it to finish (at most 15 minutes) and try again.`;
}

/** The nightly check's budget for starting new checks: a readiness verify never gets more. */
export const VERIFY_BUDGET_MS = 230_000;
/**
 * Kept free after a verify's budget ends: checks already started run on (a web search waits up to
 * 120 s, a Swap's reserves after it), and the run's email and cron_runs finish must still happen.
 */
export const VERIFY_TAIL_MS = 200_000;

/** How long one client's verify may start checks: min(230 s, deadline − now − 200 s). ≤ 0: skip it (out of time). No deadline: 230 s. */
export function verifyBudget(deadline: number | undefined, now: number) {
  return deadline ? Math.min(VERIFY_BUDGET_MS, deadline - now - VERIFY_TAIL_MS) : VERIFY_BUDGET_MS;
}

// ---------------------------------------------------------------------------
// The target week

const dow = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();

/** The Monday after `day` (never `day` itself): the week a Saturday run, or any run, is for. */
export function targetWeekStart(day: string) {
  const d = dow(day);
  return addDays(day, d === 0 ? 1 : 8 - d);
}

/** The Monday on or before `day`: the week a Monday pre-flight checks. */
export function currentWeekStart(day: string) {
  const d = dow(day);
  return addDays(day, d === 0 ? -6 : 1 - d);
}

/** Whether `day` is a Monday (a valid week start). */
export function isMonday(day: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && dow(day) === 1;
}

export type PlanDay = {
  day: string;
  /** A day emails go out: a weekday, not a federal holiday, on or after the campaign's start day. */
  sending: boolean;
  holiday: string | null;
  /** Before the campaign's first sending day. */
  before: boolean;
  /** The day's email cap (15 or 30 by campaign week; it can change mid-week). */
  cap: number;
  followups: number;
  /** First emails already loaded in Instantly for that day (the nightly push). */
  loaded: number;
  /** New investors that day still to be pushed, if the line were long enough. */
  needed: number;
  /** Of those, the ones the investors waiting can fill. */
  fits: number;
};

export type WeekPlan = {
  weekStart: string;
  weekEnd: string;
  days: PlanDay[];
  sendingDays: number;
  /** Every email the week is set to send: follow-ups, first emails loaded, new ones that fit. */
  totalSends: number;
  followups: number;
  /** New investors over the week: loaded plus the ones that fit. */
  newInvestors: number;
  loaded: number;
  /** "15 / day", "30 / day", "15 then 30". */
  pace: string;
  /** New investors the week needs that are not yet in Instantly. */
  required: number;
  /** Approved contacts not yet pushed. */
  waiting: number;
  /** Of them, the ones the queue can give this week (not held by the second-contact delay, no repeated address). */
  available: number;
  /** max(0, required − available). */
  shortfall: number;
  holidays: { day: string; name: string }[];
  /** The campaign's first sending day when it falls inside the week. */
  startsOn: string | null;
};

/**
 * The target week (Monday to Friday from `weekStart`), built on the War Room's weekAhead: started
 * the Sunday before, so Monday counts like any other day, and read twice, once with the real line
 * (what fits) and once with an endless one (what the week needs). Days before `nextPushDay` (their
 * evening push has run) keep what they have. An estimate, like weekAhead: replies stop follow-ups,
 * and a new investor added this week gets no follow-up inside the same week (true while the first
 * follow-up waits five days or more, the default seven).
 */
export function weekPlan(input: {
  weekStart: string;
  launchDay: string;
  sendStartDay: string | null;
  settings: Pick<LiveSettings, "ramp" | "daily_limit" | "full_pace_from" | "followup_days" | "timezone" | "to">;
  followups: number;
  contacts: PacedContact[];
  /** Approved investors not in Instantly yet. */
  waiting: number;
  /**
   * Of them, the ones the queue can actually give the week (dripQueue as of its last push): a second
   * contact still held by the delay, or an address already used, is not available. Default: waiting.
   */
  available?: number;
  /** The send day the next evening push fills (presend.ts targetSendDay). */
  nextPushDay: string;
  /** Paused: no new investors are planned. */
  paused?: boolean;
  /** The client's first sending day (live.ts paceStartOf), for the pace. Absent: worked out from launchDay. */
  paceStart?: string | null;
  /** The client's confirmed day choices (step 3): true sends (a holiday too), false is off. Absent: as before. */
  sendingOn?: (day: string) => boolean | null | undefined;
  /** The client's Send Day holds (live.ts): the Soft Launch counts Send Days. Absent: the calendar rule. */
  holds?: SendDayHolds | null;
}): WeekPlan {
  const base = {
    today: addDays(input.weekStart, -1),
    launchDay: input.launchDay,
    sendStartDay: input.sendStartDay,
    settings: input.settings,
    followups: input.followups,
    contacts: input.contacts,
    nextPushDay: input.nextPushDay,
    ...(input.sendingOn ? { sendingOn: input.sendingOn } : {}),
    ...(input.paceStart ? { paceStart: input.paceStart } : {}),
    ...(input.holds ? { holds: input.holds } : {}),
  };
  const waiting = Math.max(0, input.waiting);
  const available = Math.max(0, Math.min(waiting, input.available ?? waiting));
  const real = weekAhead({ ...base, queued: input.paused ? 0 : available }).slice(1, 6);
  const endless = weekAhead({ ...base, queued: input.paused ? 0 : Number.MAX_SAFE_INTEGER }).slice(1, 6);
  const days: PlanDay[] = real.map((d, i) => ({
    day: d.day,
    sending: d.sending,
    holiday: d.holiday,
    before: Boolean(d.before),
    cap: d.cap,
    followups: d.followups,
    loaded: d.loaded,
    needed: endless[i].firsts - endless[i].loaded,
    fits: d.firsts - d.loaded,
  }));
  const sending = days.filter((d) => d.sending);
  const sum = (f: (d: PlanDay) => number) => sending.reduce((n, d) => n + f(d), 0);
  const caps = sending.map((d) => d.cap);
  const pace = caps.length === 0 ? "No sending" : caps.every((c) => c === caps[0]) ? `${caps[0]} / day` : `${caps[0]} then ${caps[caps.length - 1]}`;
  const required = sum((d) => d.needed);
  const holidays = days.filter((d) => d.holiday).map((d) => ({ day: d.day, name: d.holiday! }));
  const startsOn = input.sendStartDay && input.sendStartDay > input.weekStart && input.sendStartDay <= addDays(input.weekStart, 4) ? input.sendStartDay : null;
  return {
    weekStart: input.weekStart,
    weekEnd: addDays(input.weekStart, 4),
    days,
    sendingDays: sending.length,
    totalSends: sum((d) => d.followups + d.loaded + d.fits),
    followups: sum((d) => d.followups),
    newInvestors: sum((d) => d.loaded + d.fits),
    loaded: sum((d) => d.loaded),
    pace,
    required,
    waiting,
    available,
    shortfall: Math.max(0, required - available),
    holidays,
    startsOn,
  };
}

/** The federal holidays on the target week's weekdays, for the email (the same for every client). */
export function weekHolidays(weekStart: string) {
  return Array.from({ length: 5 }, (_, i) => addDays(weekStart, i))
    .map((day) => ({ day, name: federalHolidayOn(day) }))
    .filter((h): h is { day: string; name: string } => Boolean(h.name));
}

// ---------------------------------------------------------------------------
// Labels

export const dayShort = (day: string) => new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
/** "Wed 9 Dec". */
export const dayLabel = (day: string) => {
  const d = new Date(`${day}T12:00:00Z`);
  const month = new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" }).format(d);
  return `${dayShort(day)} ${d.getUTCDate()} ${month}`;
};
/** "Dec 7". */
export const monthDay = (day: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

/** "4 · Thu holiday", "5", "3 · starts Wed". */
export function sendingDaysLabel(plan: Pick<WeekPlan, "sendingDays" | "days" | "startsOn">) {
  const notes = [
    ...plan.days.filter((d) => d.holiday).map((d) => `${dayShort(d.day)} holiday`),
    ...(plan.startsOn ? [`starts ${dayShort(plan.startsOn)}`] : []),
  ];
  return [String(plan.sendingDays), ...notes].join(" · ");
}

// ---------------------------------------------------------------------------
// Cells

const cell = (state: CellState, value: string, detail: string): Cell => ({ state, value, detail });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export type LeadCounts = {
  /** Every lead in the campaign. */
  total: number;
  /** Active leads Instantly hasn't emailed yet. */
  notContacted: number;
};

export type InstantlyCampaignCheck = {
  id: string;
  label: string;
  /** Instantly's counts; null: its answer couldn't be read. */
  leads: LeadCounts | null;
  error?: string | null;
  /** Rupert's record: contacts pushed to this campaign (including one left behind by each corrected address). */
  pushed: number;
  /** Rupert's record: contacts pushed whose first email hasn't gone out yet. */
  waitingToSend: number;
};

export function instantlyCell(campaigns: InstantlyCampaignCheck[]): Cell {
  if (campaigns.length === 0) return cell("problem", "None", "No Instantly campaign is linked to this client.");
  const unread = campaigns.filter((c) => !c.leads);
  if (unread.length) return cell("watch", "Unreadable", `Instantly's answer couldn't be read for ${unread.map((c) => c.label).join(", ")}${unread[0].error ? `: ${unread[0].error}` : "."}`);
  const issues: string[] = [];
  for (const c of campaigns) {
    if (c.leads!.total !== c.pushed) issues.push(`${c.label}: ${c.leads!.total} leads in Instantly, ${c.pushed} pushed by Rupert`);
    if (c.leads!.notContacted !== c.waitingToSend) issues.push(`${c.label}: ${c.leads!.notContacted} not yet contacted in Instantly, ${c.waitingToSend} loaded and waiting by Rupert's record`);
  }
  const total = campaigns.reduce((n, c) => n + c.leads!.total, 0);
  const waiting = campaigns.reduce((n, c) => n + c.leads!.notContacted, 0);
  if (issues.length) return cell("watch", "Mismatch", `${issues.join(". ")}.`);
  return cell("ok", String(total), `${plural(total, "lead")} in Instantly across ${plural(campaigns.length, "campaign")}, ${waiting} not yet contacted: matches Rupert's record.`);
}

/** A campaign as Instantly returns it (GET /campaigns/{id}), the parts the checks read. */
export type CampaignRead = {
  status: number | null;
  dailyLimit: number | null;
  schedules: { days: Record<string, boolean>; from: string; to: string; timezone: string }[];
  /** Sequence steps: each active variant's subject and body (HTML). */
  steps: { variants: { subject: string; body: string }[] }[];
};

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** Instantly's campaign, read defensively. Null: not the shape expected. */
export function readCampaign(raw: unknown): CampaignRead | null {
  if (!isObj(raw)) return null;
  const schedule = raw.campaign_schedule;
  if (!isObj(schedule) || !Array.isArray(schedule.schedules)) return null;
  const schedules: CampaignRead["schedules"] = [];
  for (const s of schedule.schedules) {
    if (!isObj(s) || !isObj(s.timing) || !isObj(s.days) || typeof s.timezone !== "string") return null;
    const days: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(s.days)) days[k] = v === true;
    schedules.push({ days, from: String(s.timing.from ?? ""), to: String(s.timing.to ?? ""), timezone: s.timezone });
  }
  if (!Array.isArray(raw.sequences)) return null;
  const first = raw.sequences[0];
  const steps: CampaignRead["steps"] = [];
  if (first !== undefined) {
    if (!isObj(first) || !Array.isArray(first.steps)) return null;
    for (const step of first.steps) {
      if (!isObj(step) || !Array.isArray(step.variants)) return null;
      const variants = step.variants
        .filter((v): v is Record<string, unknown> => isObj(v) && v.v_disabled !== true)
        .map((v) => ({ subject: typeof v.subject === "string" ? v.subject : "", body: typeof v.body === "string" ? v.body : "" }));
      steps.push({ variants });
    }
  }
  return {
    status: typeof raw.status === "number" && Number.isFinite(raw.status) ? raw.status : null,
    dailyLimit: typeof raw.daily_limit === "number" && Number.isFinite(raw.daily_limit) ? raw.daily_limit : null,
    schedules,
    steps,
  };
}

/** Instantly's leads list page (POST /leads/list), read defensively. Null: not the shape expected. */
export function readLeadsPage(raw: unknown): { counts: LeadCounts; next: string | null } | null {
  if (!isObj(raw) || !Array.isArray(raw.items)) return null;
  let notContacted = 0;
  for (const item of raw.items) {
    if (!isObj(item) || typeof item.status !== "number") return null;
    // 1 active; never emailed: no last contact time and no step executed.
    const lastStep = isObj(item.status_summary) && isObj(item.status_summary.lastStep) ? item.status_summary.lastStep : null;
    if (item.status === 1 && !item.timestamp_last_contact && !(lastStep && lastStep.timestamp_executed)) notContacted += 1;
  }
  const next = typeof raw.next_starting_after === "string" && raw.next_starting_after ? raw.next_starting_after : null;
  return { counts: { total: raw.items.length, notContacted }, next };
}

export function campaignCell(input: {
  /** The War Room's running check. */
  running: Cell;
  campaigns: { id: string; label: string; read: CampaignRead | null; error?: string | null }[];
  settings: Pick<LiveSettings, "timezone" | "from" | "to">;
  /** The cap of the week's first sending day (set by the evening push before it) and the highest cap. */
  firstCap: number;
  maxCap: number;
  /** The first sending day the cap reaches maxCap, when it rises mid-week. */
  maxCapDay?: string | null;
}): Cell {
  if (input.running.state === "problem") return input.running;
  const issues: string[] = [];
  const unread = input.campaigns.filter((c) => !c.read);
  if (unread.length) return cell("watch", "Unreadable", `Instantly's campaign settings couldn't be read for ${unread.map((c) => c.label).join(", ")}${unread[0].error ? `: ${unread[0].error}` : "."}`);
  const notes: string[] = [];
  for (const c of input.campaigns) {
    const read = c.read!;
    if (read.schedules.length === 0) {
      issues.push(`${c.label}: no sending schedule`);
      continue;
    }
    for (const s of read.schedules) {
      const weekdays = ["1", "2", "3", "4", "5"].every((k) => s.days[k]) && !s.days["0"] && !s.days["6"];
      if (!weekdays) issues.push(`${c.label}: schedule days aren't Monday to Friday`);
      if (s.timezone !== input.settings.timezone) issues.push(`${c.label}: timezone ${s.timezone}, the client's is ${input.settings.timezone}`);
      if (s.from !== input.settings.from || s.to !== input.settings.to) issues.push(`${c.label}: window ${s.from}–${s.to}, the client's is ${input.settings.from}–${input.settings.to}`);
    }
    if (read.dailyLimit == null) issues.push(`${c.label}: no daily limit`);
    else if (read.dailyLimit < input.firstCap) issues.push(`${c.label}: daily limit ${read.dailyLimit}, under the week's first cap of ${input.firstCap}`);
    else if (read.dailyLimit < input.maxCap) notes.push(`${c.label} is at ${read.dailyLimit} a day; the evening push raises it to ${input.maxCap}${input.maxCapDay ? ` for ${dayShort(input.maxCapDay)}` : ""}`);
  }
  if (issues.length) return cell("watch", plural(issues.length, "issue"), `${issues.join(". ")}.`);
  if (input.running.state === "watch") return input.running;
  return cell("ok", "Ready", `${input.running.detail} Schedule Monday to Friday, ${input.settings.from}–${input.settings.to} ${input.settings.timezone}, daily limit fits the week.${notes.length ? ` ${notes.join(". ")}.` : ""}`);
}

/** The copy check: the War Room's (confirmed by the client) and, per campaign, whether Instantly's words match Rupert's. */
export function copyStepCell(input: {
  confirmed: Cell;
  campaigns: { label: string; words: { state: "match" | "differ" | "na" | "unread"; differ?: number[]; note?: string; /** "email 1: Missing address" (copy-diff.ts). */ issues?: string; /** Emails that differ only in formatting (information). */ formatting?: number } }[];
}): Cell {
  if (input.confirmed.state === "problem") return input.confirmed;
  const differ = input.campaigns.filter((c) => c.words.state === "differ");
  const unread = input.campaigns.filter((c) => c.words.state === "unread");
  const na = input.campaigns.filter((c) => c.words.state === "na");
  if (differ.length) {
    return cell("watch", "Words differ", `Instantly's text differs from Rupert's in ${differ.map((c) => `${c.label} (${c.words.issues ?? `email ${c.words.differ?.join(", ") ?? "?"}`})`).join(", ")}.`);
  }
  if (unread.length) return cell("watch", "Unreadable", `Instantly's text couldn't be read for ${unread.map((c) => c.label).join(", ")}${unread[0].words.note ? `: ${unread[0].words.note}` : "."}`);
  if (input.confirmed.state !== "ok" && input.confirmed.state !== "na") return input.confirmed;
  const matched = input.campaigns.filter((c) => c.words.state === "match");
  const naNote = na.length ? ` Words not compared for ${na.map((c) => `${c.label}${c.words.note ? ` (${c.words.note})` : ""}`).join(", ")}.` : "";
  // Nothing was compared: not "all good", only nothing to judge.
  if (matched.length === 0) return cell("na", input.confirmed.value, `${input.confirmed.detail}${naNote || " No Instantly campaign to compare the words with."}`);
  const formatting = matched.reduce((n, c) => n + (c.words.formatting ?? 0), 0);
  const formatNote = formatting ? ` ${plural(formatting, "email")} differ${formatting === 1 ? "s" : ""} only in formatting.` : "";
  return cell("ok", input.confirmed.value, `${input.confirmed.detail} Instantly's words match Rupert's in ${plural(matched.length, "campaign")}.${formatNote}${naNote}`);
}

// ---------------------------------------------------------------------------
// Copy: words only

const ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…", mdash: "—", ndash: "–", bull: "•", middot: "·" };
const BLOCK = /<\/?(?:div|p|br|li|ul|ol|h[1-6]|tr|td|th|table|tbody|thead|blockquote|section|article|pre|hr)\b[^>]*>/gi;
const BULLETS = /[•◦▪▫‣⁃●○■□·]/g;

/**
 * A copy text reduced to its words: HTML tags and entities out, bullet characters (and a "-" or
 * "*" bullet at the start of a line) out, every whitespace difference out. Case is kept.
 */
export function copyWords(text: string) {
  const decoded = decodeEntities(text.replace(BLOCK, "\n").replace(/<[^>]*>/g, ""));
  return decoded
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*[-*]\s+/, ""))
    .join("\n")
    .replace(BULLETS, "")
    .replace(/[\s​‌‍﻿]+/g, "");
}

const decodeEntities = (text: string) =>
  text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&([a-z]+);/gi, (match, name: string) => ENTITIES[name.toLowerCase()] ?? match);

const normLink = (url: string) => url.trim().replace(/[.,;:!?)\]]+$/, "").replace(/\/+$/, "");

/**
 * The web links in a copy text, sorted and unique: every http(s) link target (an <a href>) and every
 * address written out in the text. A link whose text stayed the same but whose target changed differs.
 */
export function copyLinks(text: string) {
  const hrefs = Array.from(text.matchAll(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)).map((m) => decodeEntities(m[1] ?? m[2] ?? ""));
  const visible = decodeEntities(text.replace(BLOCK, "\n").replace(/<[^>]*>/g, " "));
  const written = visible.match(/https?:\/\/[^\s<>"']+/gi) ?? [];
  return Array.from(new Set([...hrefs, ...written].filter((u) => /^https?:\/\//i.test(u.trim())).map(normLink))).sort();
}

const sameLinks = (a: string, b: string) => copyLinks(a).join("\n") === copyLinks(b).join("\n");

export type CopyStep = { subject: string; body: string };

/**
 * Which emails (1-based) differ in words, or in link targets, between Rupert's sequence and Instantly's. A step missing
 * on either side differs. Every active variant of an Instantly step is compared.
 */
export function compareCopy(rupert: CopyStep[], instantly: { variants: CopyStep[] }[]): number[] {
  const differ: number[] = [];
  for (let i = 0; i < Math.max(rupert.length, instantly.length); i += 1) {
    const mine = rupert[i];
    const theirs = instantly[i];
    if (!mine || !theirs || theirs.variants.length === 0) {
      differ.push(i + 1);
      continue;
    }
    const same = theirs.variants.every(
      (v) => copyWords(v.subject) === copyWords(mine.subject) && copyWords(v.body) === copyWords(mine.body) && sameLinks(v.body, mine.body),
    );
    if (!same) differ.push(i + 1);
  }
  return differ;
}
