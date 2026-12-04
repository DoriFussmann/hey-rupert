// Weekly Readiness: whether each live client's next Monday-to-Friday is ready to send. Pure module:
// the rules only (the week plan, which steps a run executes, the cells, the copy comparison, the
// emails). Loading and running the steps is in readiness-server.ts. Stage 1 checks only: nothing
// here changes what or when leads are pushed.

import { addDays, type LiveSettings, type PacedContact } from "./live.ts";
import { federalHolidayOn } from "./holidays.ts";
import { weekAhead, type Cell, type CellState } from "./war-room.ts";

// ---------------------------------------------------------------------------
// The steps

export const READINESS_STEPS = [
  { id: "plan", label: "Plan" },
  { id: "verify", label: "Verify" },
  { id: "instantly", label: "In Instantly" },
  { id: "inbox", label: "Inbox" },
  { id: "campaign", label: "Campaign" },
  { id: "copy", label: "Copy" },
  { id: "bounce", label: "Bounce" },
] as const;

export type StepId = (typeof READINESS_STEPS)[number]["id"];
export const STEP_IDS: StepId[] = READINESS_STEPS.map((s) => s.id);

export function isStepId(value: unknown): value is StepId {
  return typeof value === "string" && (STEP_IDS as string[]).includes(value);
}

/** One step's result for one client: a War Room cell, when it ran, and the step's numbers. */
export type StepResult = Cell & { ranAt: string; data?: unknown };
export type Steps = Partial<Record<StepId, StepResult>>;

export type RunMode = "recheck" | "all" | "step" | "preflight";

export function isRunMode(value: unknown): value is RunMode {
  return value === "recheck" || value === "all" || value === "step" || value === "preflight";
}

/** The cheap, read-only steps: run again on every "Run check". */
const CHEAP: StepId[] = ["plan", "instantly", "inbox", "campaign", "copy", "bounce"];

/**
 * The steps a run executes, in order. recheck: the cheap read-only steps, then verify (which only
 * checks contacts not verified yet). all: every step. step: the one named step. preflight (Monday
 * morning): inbox and campaign only. Plan always runs before verify, which needs the week's numbers.
 */
export function stepsForMode(mode: RunMode, step?: StepId | null): StepId[] {
  if (mode === "preflight") return ["inbox", "campaign"];
  if (mode === "step") return step && isStepId(step) ? [step] : [];
  if (mode === "all") return [...STEP_IDS];
  return [...CHEAP, "verify"];
}

export type Overall = "Ready" | "Needs you" | "Blocked" | "Not checked";

/**
 * The client's overall state. Blocked: any problem. Needs you: any watch. Ready: every step ran
 * and is ok or n/a. Not checked: no watch or problem, but a step hasn't run this week (or is pending).
 */
export function overallOf(steps: Steps): Overall {
  const results = STEP_IDS.map((id) => steps[id]);
  if (results.some((r) => r?.state === "problem")) return "Blocked";
  if (results.some((r) => r?.state === "watch")) return "Needs you";
  if (results.every((r) => r && (r.state === "ok" || r.state === "na"))) return "Ready";
  return "Not checked";
}

const OVERALL_RANK: Record<Overall, number> = { Blocked: 3, "Needs you": 2, "Not checked": 1, Ready: 0 };

/** Rows worst first, then by name. */
export function byOverall<T extends { overall: Overall; company: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => OVERALL_RANK[b.overall] - OVERALL_RANK[a.overall] || a.company.localeCompare(b.company));
}

/** The steps that aren't ok or n/a, in step order. */
export function failingSteps(steps: Steps): { id: StepId; label: string; result: StepResult }[] {
  return READINESS_STEPS.filter((s) => steps[s.id] && (steps[s.id]!.state === "watch" || steps[s.id]!.state === "problem")).map((s) => ({
    id: s.id,
    label: s.label,
    result: steps[s.id]!,
  }));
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
  settings: Pick<LiveSettings, "ramp" | "daily_limit" | "followup_days" | "timezone" | "to">;
  followups: number;
  contacts: PacedContact[];
  /** Approved investors not in Instantly yet. */
  waiting: number;
  /** The send day the next evening push fills (presend.ts targetSendDay). */
  nextPushDay: string;
  /** Paused: no new investors are planned. */
  paused?: boolean;
}): WeekPlan {
  const base = {
    today: addDays(input.weekStart, -1),
    launchDay: input.launchDay,
    sendStartDay: input.sendStartDay,
    settings: input.settings,
    followups: input.followups,
    contacts: input.contacts,
    nextPushDay: input.nextPushDay,
  };
  const waiting = Math.max(0, input.waiting);
  const real = weekAhead({ ...base, queued: input.paused ? 0 : waiting }).slice(1, 6);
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
    shortfall: Math.max(0, required - waiting),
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

export function planCell(plan: WeekPlan, paused: boolean): Cell {
  const summary = `${plural(plan.totalSends, "email")} over ${plural(plan.sendingDays, "sending day")} (${plan.pace}): ${plural(plan.followups, "follow-up")}, ${plural(plan.newInvestors, "new investor")}.`;
  if (paused) return cell("problem", "Paused", `The campaign is paused: no new investors are planned. ${summary}`);
  if (plan.sendingDays === 0) return cell("na", "No sending", "No sending day in the week.");
  if (plan.shortfall > 0) {
    return cell("watch", `${plan.shortfall} short`, `The week needs ${plural(plan.required, "new investor")} not yet in Instantly and ${plan.waiting} ${plan.waiting === 1 ? "is" : "are"} approved and waiting: ${plan.shortfall} short. ${summary}`);
  }
  return cell("ok", String(plan.totalSends), `${summary} Needs ${plan.required} new, ${plan.waiting} waiting.`);
}

export type VerifyNumbers = {
  /** New investors the week needs that are not yet in Instantly. */
  required: number;
  /** Contacts in line (approved, not failed) that could fill them. */
  available: number;
  /** Of the first Required in line, the ones that passed the Web & Hunter Check. */
  verified: number;
  swapped: number;
  failed: number;
  /** Contacts the week needs that weren't checked (out of time, or the check couldn't run). */
  unchecked: number;
  outOfTime: boolean;
  errors: string[];
};

export function verifyCell(n: VerifyNumbers): Cell {
  const target = Math.min(n.required, n.available);
  const line = `${n.verified} of ${n.required} verified, ${n.swapped} swapped, ${n.failed} failed, ${n.unchecked} unchecked.`;
  if (n.required === 0) return cell("na", "None needed", "The week needs no new investors beyond those already in Instantly.");
  if (target === 0) return cell("watch", "None waiting", `The week needs ${plural(n.required, "new investor")} and none is approved and waiting.`);
  if (n.verified >= target) return cell("ok", `${n.verified} / ${n.required}`, `${line}${target < n.required ? " Every investor waiting is verified; the plan shows the shortfall." : ""}`);
  const why = n.outOfTime ? " The check ran out of time: Run check continues it." : n.errors.length ? ` ${n.errors[0]}` : "";
  return cell("watch", `${n.verified} / ${target}`, `${line}${why}`);
}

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
  campaigns: { label: string; words: { state: "match" | "differ" | "na" | "unread"; differ?: number[]; note?: string } }[];
}): Cell {
  if (input.confirmed.state === "problem") return input.confirmed;
  const differ = input.campaigns.filter((c) => c.words.state === "differ");
  const unread = input.campaigns.filter((c) => c.words.state === "unread");
  const na = input.campaigns.filter((c) => c.words.state === "na");
  if (differ.length) {
    return cell("watch", "Words differ", `Instantly's text differs from Rupert's in ${differ.map((c) => `${c.label} (email ${c.words.differ?.join(", ") ?? "?"})`).join(", ")}. Formatting is ignored; the words don't match.`);
  }
  if (unread.length) return cell("watch", "Unreadable", `Instantly's text couldn't be read for ${unread.map((c) => c.label).join(", ")}${unread[0].words.note ? `: ${unread[0].words.note}` : "."}`);
  if (input.confirmed.state !== "ok" && input.confirmed.state !== "na") return input.confirmed;
  const matched = input.campaigns.filter((c) => c.words.state === "match");
  const naNote = na.length ? ` Words not compared for ${na.map((c) => `${c.label}${c.words.note ? ` (${c.words.note})` : ""}`).join(", ")}.` : "";
  if (matched.length === 0 && na.length) return cell(input.confirmed.state === "ok" ? "ok" : "na", input.confirmed.value, `${input.confirmed.detail}${naNote}`);
  return cell("ok", input.confirmed.value, `${input.confirmed.detail} Instantly's words match Rupert's in ${plural(matched.length, "campaign")}.${naNote}`);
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
  const decoded = text
    .replace(BLOCK, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&([a-z]+);/gi, (match, name: string) => ENTITIES[name.toLowerCase()] ?? match);
  return decoded
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*[-*]\s+/, ""))
    .join("\n")
    .replace(BULLETS, "")
    .replace(/[\s​‌‍﻿]+/g, "");
}

export type CopyStep = { subject: string; body: string };

/**
 * Which emails (1-based) differ in words between Rupert's sequence and Instantly's. A step missing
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
    const same = theirs.variants.every((v) => copyWords(v.subject) === copyWords(mine.subject) && copyWords(v.body) === copyWords(mine.body));
    if (!same) differ.push(i + 1);
  }
  return differ;
}

// ---------------------------------------------------------------------------
// The emails (plain text, like the Day done email)

/** One line on what to do, per step. */
export const WHAT_TO_DO: Record<StepId, string> = {
  plan: "Approve more investors for the client, or accept a short week.",
  verify: "Click Run check on Weekly Readiness (or Check Next Batch in the client's Go Live panel) to verify the rest.",
  instantly: "Compare the campaign's leads in Instantly with the client's record in Rupert before Monday.",
  inbox: "Ask the client to reconnect their inbox; nothing goes out until it is connected.",
  campaign: "Open the campaign in Instantly and fix its status, schedule or daily limit.",
  copy: "Check the copy is confirmed and make Instantly's text match Rupert's.",
  bounce: "Look at the recent bounces in the client's analytics before more go out.",
};

export type ReadinessRow = { clientId: string; company: string; overall: Overall; steps: Steps };

const plainDay = (day: string) => new Intl.DateTimeFormat("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

function clientBlock(row: ReadinessRow) {
  const lines = [`${row.company}: ${row.overall}`];
  const failing = failingSteps(row.steps);
  for (const f of failing) lines.push(`- ${f.label} (${f.result.value}): ${f.result.detail}`, `  To do: ${WHAT_TO_DO[f.id]}`);
  const missing = READINESS_STEPS.filter((s) => !row.steps[s.id] || row.steps[s.id]!.state === "pending").map((s) => s.label);
  if (missing.length) lines.push(`- Not checked yet: ${missing.join(", ")}.`);
  return lines.join("\n");
}

/** The Saturday summary: the count, then only clients that are not Ready, the week's holidays, the link. */
export function weeklyEmail(input: { weekStart: string; rows: ReadinessRow[]; portalUrl: string }) {
  const ready = input.rows.filter((r) => r.overall === "Ready").length;
  const subject = `Weekly Readiness · week of ${monthDay(input.weekStart)} · ${ready} of ${input.rows.length} ready`;
  const parts = [subject];
  const notReady = byOverall(input.rows.filter((r) => r.overall !== "Ready"));
  if (input.rows.length === 0) parts.push("No client is live for this week.");
  else if (notReady.length === 0) parts.push("Every client is ready for the week.");
  else parts.push(...notReady.map(clientBlock));
  const holidays = weekHolidays(input.weekStart);
  if (holidays.length) parts.push(`Holidays this week (no sending): ${holidays.map((h) => `${plainDay(h.day)}, ${h.name}`).join("; ")}.`);
  parts.push(`Open: ${input.portalUrl}/admin/readiness`);
  return { subject, text: parts.join("\n\n") };
}

const RANK: Record<CellState, number> = { problem: 2, watch: 1, ok: 0, na: 0, pending: 0 };

/** Steps that got worse (to watch or problem) since the stored state, per client. */
export function preflightChanges(input: { before: ReadinessRow[]; after: ReadinessRow[]; steps: StepId[] }) {
  const out: { clientId: string; company: string; changes: { id: StepId; label: string; was: CellState | null; result: StepResult }[] }[] = [];
  for (const row of input.after) {
    const prev = input.before.find((b) => b.clientId === row.clientId);
    const changes = [];
    for (const id of input.steps) {
      const now = row.steps[id];
      if (!now || RANK[now.state] === 0) continue;
      const was = prev?.steps[id]?.state ?? null;
      if (RANK[now.state] > (was ? RANK[was] : 0)) changes.push({ id, label: READINESS_STEPS.find((s) => s.id === id)!.label, was, result: now });
    }
    if (changes.length) out.push({ clientId: row.clientId, company: row.company, changes });
  }
  return out;
}

/** The Monday pre-flight email: only what turned not-ok since Saturday. Null: nothing changed, no email. */
export function preflightEmail(input: { weekStart: string; changes: ReturnType<typeof preflightChanges>; portalUrl: string }) {
  if (input.changes.length === 0) return null;
  const subject = `Weekly Readiness pre-flight · week of ${monthDay(input.weekStart)} · ${plural(input.changes.length, "client")} changed`;
  const parts = [subject, "Since the Saturday check:"];
  for (const c of input.changes) {
    parts.push(
      [`${c.company}`, ...c.changes.flatMap((ch) => [`- ${ch.label} (${ch.was ?? "not checked"} → ${ch.result.state}, ${ch.result.value}): ${ch.result.detail}`, `  To do: ${WHAT_TO_DO[ch.id]}`])].join("\n"),
    );
  }
  parts.push(`Open: ${input.portalUrl}/admin/readiness`);
  return { subject, text: parts.join("\n\n") };
}
