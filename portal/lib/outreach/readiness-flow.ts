// The guided Weekly Readiness flow: the admin walks the week's steps by hand. Every step runs only
// when clicked, shows its result, and the next step opens only after Confirm. One Confirm per step
// covers every client; a problem (red) on any client not held out blocks it; a watch (amber) or
// n/a doesn't. "Hold this client out of this week" takes a client out of every later step. Pure
// module: the step list, the gating, the week, the per-client rules of the new steps, the lead
// stages' progress and the summary email. Loading and running: readiness-server.ts.
// Step 17 pushes the week to Instantly (the only step that writes there); 18 checks it landed.

import { addDays, firstEmailDay } from "./live.ts";
import { federalHolidayOn } from "./holidays.ts";
import { currentWeekStart, dayLabel, monthDay, targetWeekStart, type StepResult, type WeekPlan } from "./readiness.ts";
import type { Cell, CellState } from "./war-room.ts";

// ---------------------------------------------------------------------------
// The steps

export const GUIDED_STEPS = [
  { n: 1, group: "A", title: "Week" },
  { n: 2, group: "A", title: "Clients in scope" },
  { n: 3, group: "A", title: "Sending days and pace" },
  { n: 4, group: "A", title: "Emails this week" },
  { n: 5, group: "B", title: "Already loaded" },
  { n: 6, group: "B", title: "Leads to add" },
  { n: 7, group: "B", title: "The lead list" },
  { n: 8, group: "C", title: "Email verification" },
  { n: 9, group: "C", title: "Hunter check" },
  { n: 10, group: "C", title: "Swaps" },
  { n: 11, group: "C", title: "Final list" },
  { n: 12, group: "D", title: "Inbox connection" },
  { n: 13, group: "D", title: "Inbox health" },
  { n: 14, group: "D", title: "Last week's bounce rate" },
  { n: 15, group: "D", title: "Campaign settings in Instantly" },
  { n: 16, group: "D", title: "Copy" },
  { n: 17, group: "E", title: "Push to Instantly" },
  { n: 18, group: "E", title: "Push landed" },
  { n: 19, group: "E", title: "Summary email" },
] as const;

export const GROUPS: Record<string, string> = { A: "Set up the week", B: "How many leads", C: "Verify", D: "Sending side", E: "Push and close" };

export type StepNo = (typeof GUIDED_STEPS)[number]["n"];

/**
 * Retired steps: the old Hunter check (9) and Swaps (10), merged into Email verification (8) on
 * 2026-12-06. Their internal ids stay so stored weeks keep their meaning; they are never shown,
 * never run and never required (confirming 8 confirms them).
 */
export const UNAVAILABLE_STEPS: readonly number[] = [9, 10];
/** The lead stages: they run in chunks until every lead in them is done. */
export const STAGE_STEPS = { 8: "web", 9: "hunter", 10: "swap" } as const;
export type Stage = (typeof STAGE_STEPS)[keyof typeof STAGE_STEPS];

export function isStepNo(value: unknown): value is StepNo {
  return GUIDED_STEPS.some((s) => s.n === value);
}

export const stepTitle = (n: number) => GUIDED_STEPS.find((s) => s.n === n)?.title ?? `Step ${n}`;
export const isAvailable = (n: number) => isStepNo(n) && !UNAVAILABLE_STEPS.includes(n);
/** The number the page shows: steps counted without the retired ones (1 to 17). Internal ids don't change. */
export const displayNo = (n: number) => {
  const i = GUIDED_STEPS.filter((s) => isAvailable(s.n)).findIndex((s) => s.n === n);
  return i >= 0 ? i + 1 : n;
};
export const stageOf = (n: number): Stage | null => (n in STAGE_STEPS ? STAGE_STEPS[n as keyof typeof STAGE_STEPS] : null);
/** Per-client results are stored under this key in weekly_readiness.steps. */
export const stepKey = (n: number) => `s${n}`;

// ---------------------------------------------------------------------------
// The flow state (one per week)

export type Mark = { at: string; by: string | null };
export type FlowState = {
  /** Step number → who confirmed it and when. */
  confirmed: Record<string, Mark>;
  /** Step number → who last ran it and when. */
  ran: Record<string, Mark>;
  /** Clients held out of this week. */
  held: string[];
};

export const emptyFlow = (): FlowState => ({ confirmed: {}, ran: {}, held: [] });

export function asFlow(value: { confirmed?: unknown; ran?: unknown; held?: unknown } | null | undefined): FlowState {
  const marks = (v: unknown) => {
    const out: Record<string, Mark> = {};
    if (v && typeof v === "object") {
      for (const [k, m] of Object.entries(v as Record<string, unknown>)) {
        if (m && typeof m === "object" && typeof (m as Mark).at === "string") out[k] = { at: (m as Mark).at, by: typeof (m as Mark).by === "string" ? (m as Mark).by : null };
      }
    }
    return out;
  };
  const confirmed = marks(value?.confirmed);
  // A week stored before Email verification (2026-12-06): old step 8 (Web check) confirmed alone
  // isn't the new step confirmed; it is only when 9 and 10 were too (or the admin confirms the new step).
  if (confirmed["8"] && !(confirmed["9"] && confirmed["10"])) {
    delete confirmed["8"];
    delete confirmed["9"];
    delete confirmed["10"];
  }
  return {
    confirmed,
    ran: marks(value?.ran),
    held: Array.isArray(value?.held) ? Array.from(new Set((value!.held as unknown[]).map(String))) : [],
  };
}

const available = GUIDED_STEPS.map((s) => s.n as number).filter(isAvailable);

/** The first available step not confirmed yet (19 once all are, it being the last). */
export function currentStep(flow: FlowState): number {
  return available.find((n) => !flow.confirmed[n]) ?? available[available.length - 1];
}

type Gate = { ok: true } | { ok: false; reason: string };

/** A step can run when it is available and every earlier available step is confirmed for this week. */
export function canRun(flow: FlowState, n: number): Gate {
  if (!isStepNo(n)) return { ok: false, reason: "Unknown step." };
  if (!isAvailable(n)) return { ok: false, reason: "Not available yet: the push to Instantly comes in a later release." };
  const open = available.filter((m) => m < n && !flow.confirmed[m]);
  if (open.length) return { ok: false, reason: `Confirm step ${displayNo(open[0])} (${stepTitle(open[0])}) first.` };
  return { ok: true };
}

/** Per step, each client's state (from its stored result). */
export type ClientStates = Record<string, CellState | undefined>;

/**
 * A step can be confirmed when it can run, has run, isn't confirmed already, is complete (a lead
 * stage with leads still waiting isn't), every active client (in scope, not held out) has a result
 * for it, and none of them has a problem. Watch and n/a don't block. `states` lists every client in
 * scope (undefined: no result); `names` names them for the message.
 */
export function canConfirm(flow: FlowState, n: number, input: { states: ClientStates; complete: boolean; names?: Record<string, string> }): Gate {
  const run = canRun(flow, n);
  if (!run.ok) return run;
  if (flow.confirmed[n]) return { ok: false, reason: "Already confirmed." };
  if (!flow.ran[n]) return { ok: false, reason: "Run this step first." };
  if (!input.complete) return { ok: false, reason: "This step hasn't finished yet." };
  const missing = Object.entries(input.states).filter(([id, state]) => !state && !flow.held.includes(id));
  if (missing.length) return { ok: false, reason: `Not run for ${missing.map(([id]) => input.names?.[id] ?? "a client").join(", ")}: re-do the step.` };
  const blocked = Object.entries(input.states).filter(([id, state]) => state === "problem" && !flow.held.includes(id));
  if (blocked.length) return { ok: false, reason: `${blocked.length === 1 ? "A client has" : `${blocked.length} clients have`} a problem: fix it and re-do the step, or hold the client out of this week.` };
  return { ok: true };
}

/** Run (or re-do) a step: recorded as run, and it and every later step are no longer confirmed or run. */
export function afterRun(flow: FlowState, n: number, mark: Mark): FlowState {
  const confirmed = Object.fromEntries(Object.entries(flow.confirmed).filter(([k]) => Number(k) < n));
  const ran = Object.fromEntries(Object.entries(flow.ran).filter(([k]) => Number(k) < n));
  return { ...flow, confirmed, ran: { ...ran, [n]: mark } };
}

export function afterConfirm(flow: FlowState, n: number, mark: Mark): FlowState {
  // Confirming Email verification confirms the retired Hunter check and Swaps with it.
  const retired = n === VERIFY_STEP ? Object.fromEntries(UNAVAILABLE_STEPS.map((r) => [r, mark])) : {};
  return { ...flow, confirmed: { ...flow.confirmed, ...retired, [n]: mark } };
}

/** Steps a re-do of `n` would un-confirm (for the warning). */
export function redoLoses(flow: FlowState, n: number): number[] {
  return Object.keys(flow.confirmed).map(Number).filter((k) => k >= n).sort((a, b) => a - b);
}

/**
 * Hold a client out of this week, or bring it back. Holding only removes it from later steps.
 * Bringing it back un-confirms (and un-runs) every step after Clients in scope, since none of them
 * covered it.
 */
export function setHold(flow: FlowState, clientId: string, hold: boolean): FlowState {
  if (hold) return { ...flow, held: Array.from(new Set([...flow.held, clientId])) };
  if (!flow.held.includes(clientId)) return flow;
  const keep = (rec: Record<string, Mark>) => Object.fromEntries(Object.entries(rec).filter(([k]) => Number(k) <= 2));
  return { held: flow.held.filter((id) => id !== clientId), confirmed: keep(flow.confirmed), ran: keep(flow.ran) };
}

export type StepStatus = "locked" | "unavailable" | "ready" | "running" | "needs_you" | "confirmed";

/**
 * A step's state in the list. running: a lead stage still working. needs_you: ran and waiting for
 * Confirm (or blocked by a problem). ready: can run now.
 */
export function stepStatus(flow: FlowState, n: number, input: { complete: boolean }): StepStatus {
  if (!isAvailable(n)) return "unavailable";
  if (flow.confirmed[n]) return "confirmed";
  if (!canRun(flow, n).ok) return "locked";
  if (!flow.ran[n]) return "ready";
  return input.complete ? "needs_you" : "running";
}

/** The worst state among the clients not held out (problem > watch > pending > ok/na). */
export function worstState(states: ClientStates, held: string[]): CellState {
  const rank: Record<CellState, number> = { problem: 4, watch: 3, pending: 2, ok: 1, na: 0 };
  let worst: CellState = "na";
  for (const [id, state] of Object.entries(states)) {
    if (!state || held.includes(id)) continue;
    if (rank[state] > rank[worst]) worst = state;
  }
  return worst;
}

// ---------------------------------------------------------------------------
// Step 1: the week

/**
 * The weeks the admin may pick. At the weekend only next week; on a weekday, this week or next
 * (default next).
 */
export function weekChoices(today: string) {
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay();
  const next = targetWeekStart(today);
  if (dow === 0 || dow === 6) return { default: next, choices: [{ weekStart: next, label: "Next week" }] };
  return { default: next, choices: [{ weekStart: currentWeekStart(today), label: "This week" }, { weekStart: next, label: "Next week" }] };
}

export type CalendarDay = { day: string; label: string; holiday: string | null };

/** The five day tiles: Monday to Friday, a federal holiday named. */
export function weekCalendar(weekStart: string): CalendarDay[] {
  return Array.from({ length: 5 }, (_, i) => {
    const day = addDays(weekStart, i);
    return { day, label: dayLabel(day), holiday: federalHolidayOn(day) };
  });
}

// ---------------------------------------------------------------------------
// Steps 3, 4, 6, 11, 13: per-client rules

const cell = (state: CellState, value: string, detail: string): Cell => ({ state, value, detail });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Step 3: each day's cap, or why it doesn't send. */
export function paceDays(plan: WeekPlan) {
  return plan.days.map((d) => ({ day: d.day, cap: d.sending ? d.cap : 0, off: d.sending ? null : d.holiday ? d.holiday : d.before ? "Not started" : "Off" }));
}

export function paceCell(plan: WeekPlan, paused: boolean): Cell {
  if (paused) return cell("problem", "Paused", "The campaign is paused: nothing goes out until it is resumed.");
  if (plan.sendingDays === 0) return cell("na", "No sending", "No sending day this week.");
  return cell("ok", plan.pace, `${plural(plan.sendingDays, "sending day")}, ${plan.pace}.`);
}

/** Step 4: the week's sends, follow-ups due, and the slots left for new leads (loaded or not). */
export function capacityOf(plan: WeekPlan) {
  const sending = plan.days.filter((d) => d.sending);
  const slots = sending.reduce((n, d) => n + d.loaded + d.needed, 0);
  const followups = sending.reduce((n, d) => n + d.followups, 0);
  return { totalSends: followups + slots, followups, slots };
}

export type Required = { slots: number; unsent: number; required: number; waiting: number; available: number; shortfall: number };

/**
 * Step 6: new slots minus the leads already in Instantly and not sent yet; against the approved
 * investors waiting, counting only those the queue can give the week (`available`).
 */
export function requiredOf(input: { slots: number; unsent: number; waiting: number; available: number }): Required {
  const required = Math.max(0, input.slots - input.unsent);
  return { ...input, required, shortfall: Math.max(0, required - input.available) };
}

/**
 * Step 6, "Leads to add": To add against Approved and waiting (only those the queue can give this
 * week) → Short by. Short by more than 0 is a problem.
 */
export function requiredCell(r: Required): Cell {
  const held = r.waiting - r.available;
  const line = `To add ${r.required}; approved and waiting ${r.available}${held > 0 ? ` (${r.waiting} approved, ${held} of them held by the second-contact delay or a repeated address)` : ""}.`;
  if (r.shortfall > 0) return cell("problem", `${r.shortfall} short`, `${line} Short by ${r.shortfall}: approve more investors, or hold the client out of this week.`);
  if (r.required === 0) return cell("ok", "0", `${line} The week is already full: nothing to add.`);
  return cell("ok", String(r.required), line);
}

/** Step 11: verified against required; short is a problem. */
export function finalCell(input: { required: number; verified: number }): Cell {
  if (input.required === 0) return cell("na", "None to add", "The week is already full: nothing to add.");
  if (input.verified < input.required) return cell("problem", `${input.verified} / ${input.required}`, `${input.verified} of the ${input.required} to add are verified: short by ${input.required - input.verified}. Re-do the checks, approve more investors, or hold the client out.`);
  return cell("ok", `${input.verified} / ${input.required}`, `All ${input.required} to add are verified.`);
}

/**
 * Step 13: Instantly's warm-up health score and how much warm-up email reached the inbox. Instantly
 * scores an inbox only while warm-up is on, so no score is n/a. Never a problem on its own: a low
 * score is a watch (under 70, or under 90% landing in the inbox).
 */
export function inboxHealthCell(input: { email: string | null; score: number | null; landed: number | null; error?: string | null }): Cell {
  if (!input.email) return cell("na", "No inbox", "No sending inbox is connected (see Inbox connection).");
  if (input.error && input.score == null) return cell("watch", "Unknown", `Instantly's health data couldn't be read: ${input.error}`);
  if (input.score == null) return cell("na", "n/a", `Instantly scores ${input.email} only while warm-up is on.`);
  const landed = input.landed == null ? "" : `, ${Math.round(input.landed * 100)}% of warm-up email reached the inbox`;
  if (input.score < 70 || (input.landed != null && input.landed < 0.9)) return cell("watch", String(Math.round(input.score)), `Health score ${Math.round(input.score)} of 100${landed}: worth a look before the week.`);
  return cell("ok", String(Math.round(input.score)), `Health score ${Math.round(input.score)} of 100${landed}.`);
}

// ---------------------------------------------------------------------------
// Steps 7 to 10: the leads and their stages

export type WebState = "pending" | "pass" | "hunter" | "swap" | "error" | "gone";
export type HunterState = "pending" | "pass" | "swap" | "error" | "gone";
export type SwapState = "pending" | "swapped" | "out" | "error" | "gone";

/** One lead of the week's list and where it is in the stages (readiness_leads). */
export type LeadRow = {
  clientId: string;
  messageId: string;
  position: number;
  person: string;
  fund: string;
  email: string;
  /** Verified before this week's checks (a pass, or a check under 180 days old): never re-checked. */
  verifiedBefore: boolean;
  /** When a verified lead's address was last shown to work (null when no date is on record). */
  verifiedAt?: string | null;
  webState: WebState | null;
  hunterState: HunterState | null;
  swapState: SwapState | null;
  reason: string | null;
  how: string | null;
  replacement: { person: string; email: string; pass: boolean; reason: string; how: string } | null;
  cost: { usd?: number; searches?: number; hunter?: number } | null;
  updatedAt: string | null;
};

const stateOf = (row: LeadRow, stage: Stage) => (stage === "web" ? row.webState : stage === "hunter" ? row.hunterState : row.swapState);

export type Progress = { total: number; done: number; pct: number };

const progress = (rows: LeadRow[], stage: Stage): Progress => {
  const inStage = rows.filter((r) => stateOf(r, stage) != null);
  const done = inStage.filter((r) => stateOf(r, stage) !== "pending").length;
  return { total: inStage.length, done, pct: inStage.length ? Math.round((done / inStage.length) * 100) : 100 };
};

/** Leads that count: not of a held client, and (when `scope` is given) of a client still in scope. */
const counted = (rows: LeadRow[], held: string[], scope?: string[]) => rows.filter((r) => !held.includes(r.clientId) && (!scope || scope.includes(r.clientId)));

/** A stage's progress per client and in total; held clients' and out-of-scope clients' leads don't count. */
export function stageProgress(rows: LeadRow[], stage: Stage, held: string[] = [], scope?: string[]) {
  const mine = counted(rows, held, scope);
  const byClient: Record<string, Progress> = {};
  for (const id of Array.from(new Set(mine.map((r) => r.clientId)))) byClient[id] = progress(mine.filter((r) => r.clientId === id), stage);
  return { byClient, total: progress(mine, stage) };
}

/**
 * A stage is complete when no lead of an active client is still waiting in it. A client no longer
 * in scope (`scope` given: the ids in scope now) counts like a held one, so it can't keep a stage
 * running for ever.
 */
export function stageComplete(rows: LeadRow[], stage: Stage, held: string[] = [], scope?: string[]) {
  return !counted(rows, held, scope).some((r) => stateOf(r, stage) === "pending");
}

/** The cost so far over the given leads. */
export function costOf(rows: LeadRow[]) {
  return rows.reduce((sum, r) => ({ usd: sum.usd + (r.cost?.usd ?? 0), searches: sum.searches + (r.cost?.searches ?? 0), hunter: sum.hunter + (r.cost?.hunter ?? 0) }), { usd: 0, searches: 0, hunter: 0 });
}

/** One client's cell for a lead stage, from its rows. */
export function stageCell(rows: LeadRow[], stage: Stage): Cell {
  const p = progress(rows, stage);
  const states = rows.map((r) => stateOf(r, stage)).filter((s) => s != null);
  const count = (s: string) => states.filter((x) => x === s).length;
  if (p.total === 0) return cell("na", "None", stage === "web" ? "No lead needs the web check: every lead was verified before." : stage === "hunter" ? "No lead needs Hunter." : "No lead needs a Swap.");
  if (p.done < p.total) return cell("pending", `${p.done} / ${p.total}`, `${p.done} of ${p.total} done.`);
  const errors = count("error");
  const errorText = errors ? ` ${plural(errors, "lead")} couldn't be checked: re-do the step to try again.` : "";
  if (stage === "web") return cell(errors ? "watch" : "ok", `${count("pass")} passed`, `${count("pass")} passed on the web, ${count("hunter")} go to Hunter, ${count("swap")} failed (to Swap).${errorText}`);
  if (stage === "hunter") return cell(errors ? "watch" : "ok", `${count("pass")} passed`, `${count("pass")} passed with Hunter, ${count("swap")} failed (to Swap).${errorText}`);
  const out = count("out");
  return cell(errors || out ? "watch" : "ok", `${count("swapped")} swapped`, `${count("swapped")} swapped, ${out} out with no one to Swap in.${errorText}`);
}

/** Leads still unresolved after a stage, so a re-do knows what to reset: never a lead that passed. */
export function redoStageRows(rows: LeadRow[], stage: Stage): LeadRow[] {
  return rows.map((r) => {
    if (r.swapState === "swapped" || r.swapState === "out") return r;
    if (stage === "web") {
      if (r.verifiedBefore || r.webState === "pass" || r.webState === "gone" || r.hunterState === "pass") return r;
      return { ...r, webState: "pending", hunterState: null, swapState: null };
    }
    if (stage === "hunter") {
      if (r.hunterState == null || r.hunterState === "pass" || r.hunterState === "gone") return r;
      return { ...r, hunterState: "pending", swapState: null };
    }
    return r.swapState === "error" ? { ...r, swapState: "pending" } : r;
  });
}

// ---------------------------------------------------------------------------
// Step 19: the summary email

export type SummaryClient = {
  company: string;
  held: boolean;
  sendingDays: string;
  required: number | null;
  verified: number | null;
  swapped: number | null;
  /** Steps confirmed with a watch on this client: "Copy: words differ in Market Fit". */
  watches: string[];
  /** Step 17: leads pushed for the week, and per planned day ("Mon 30, Tue 30"). Null: not pushed. */
  pushed?: number | null;
  pushedByDay?: string | null;
};

export function summaryEmail(input: { weekStart: string; clients: SummaryClient[]; portalUrl: string; pushAvailable: boolean; /** An earlier summary for this week was sent: this one replaces it. */ updated?: boolean }) {
  const active = input.clients.filter((c) => !c.held);
  const held = input.clients.filter((c) => c.held);
  const subject = `${input.updated ? "Updated: " : ""}Weekly Readiness · week of ${monthDay(input.weekStart)} · ${active.length} ${active.length === 1 ? "client" : "clients"} ready${held.length ? `, ${held.length} held out` : ""}`;
  const parts: string[] = [subject];
  if (input.updated) parts.push("This replaces the summary sent earlier for this week: a step was re-done since.");
  const num = (n: number | null) => (n == null ? "–" : String(n));
  for (const c of active) {
    const lines = [`${c.company}`, `- Sending days: ${c.sendingDays}`, `- To add ${num(c.required)} · verified ${num(c.verified)} · swapped ${num(c.swapped)}`];
    if (input.pushAvailable) lines.push(c.pushed == null ? "- Not pushed this week" : `- Pushed to Instantly: ${c.pushed}${c.pushedByDay ? ` (planned ${c.pushedByDay}; Instantly decides the real day)` : ""}`);
    for (const w of c.watches) lines.push(`- Watch: ${w}`);
    parts.push(lines.join("\n"));
  }
  if (held.length) parts.push(`Held out of this week: ${held.map((c) => c.company).join(", ")}.`);
  if (!input.pushAvailable) parts.push("The push to Instantly (steps 17 and 18) isn't available yet: this flow pushed nothing. The nightly push adds each day's leads as before.");
  parts.push(`Open: ${input.portalUrl}/admin/readiness?week=${input.weekStart}`);
  return { subject, text: parts.join("\n\n") };
}

/** A stored per-client result, read defensively. */
export function asStepResult(value: unknown): StepResult | null {
  if (!value || typeof value !== "object") return null;
  const v = value as StepResult;
  return typeof v.state === "string" && typeof v.detail === "string" ? v : null;
}

/**
 * Step 19 sends once per week: refused when confirmed or already sent. A re-do that un-confirms 19
 * clears the sent mark (readiness-server.ts), so a new send is allowed, marked "updated".
 */
export function summarySendGate(input: { confirmed: boolean; sentAt: string | null }): Gate {
  if (input.confirmed) return { ok: false, reason: "The summary is already confirmed and sent for this week." };
  if (input.sentAt) return { ok: false, reason: "The summary is being sent or was sent already." };
  return { ok: true };
}

// ---------------------------------------------------------------------------
// The nightly run's window

/** Lead-stage chunks don't start from 00:30 UTC (a chunk runs at most ~13 min, so it ends before the 01:00 UTC nightly check) until 01:30 UTC. */
export const NIGHTLY_BLOCK_FROM_MIN = 30;
export const NIGHTLY_BLOCK_TO_MIN = 90;
export const NIGHTLY_MESSAGE = "The nightly check is running. Try again after 8:30 pm ET.";

/**
 * Whether the lead steps (7 to 11) and their chunks must wait for the nightly Web & Hunter Check:
 * while a `presend` run is in progress, or between 00:30 and 01:30 UTC (8:30 pm ET in winter). The
 * answer says when to try again.
 */
export function nightlyBlock(input: { now: number; presendRunning: boolean }): { reason: string; retryAt: number } | null {
  const d = new Date(input.now);
  const min = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (min >= NIGHTLY_BLOCK_FROM_MIN && min < NIGHTLY_BLOCK_TO_MIN) {
    return { reason: NIGHTLY_MESSAGE, retryAt: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, NIGHTLY_BLOCK_TO_MIN) };
  }
  if (input.presendRunning) return { reason: NIGHTLY_MESSAGE, retryAt: input.now + 60_000 };
  return null;
}

/** The steps that read or change the lead list (or push it), and so wait for the nightly check. */
export const LEAD_STEPS: readonly number[] = [7, 8, 9, 10, 11, 17];

/**
 * Whether the page starts the next chunk of a running lead stage. Not while a chunk holds the
 * lock or the nightly check's window is on; not after a chunk (started since the stage's last run)
 * changed no lead: that is a stall, shown to the admin instead of retried for ever.
 */
export function chunkDecision(input: { running: boolean; locked: boolean; blockedUntil: number | null; now: number; ranAt: string | null; lastChunk: { at: string; changed: number } | null }): "continue" | "wait" | "stalled" | "idle" {
  if (!input.running) return "idle";
  if (input.lastChunk && input.ranAt && input.lastChunk.at >= input.ranAt && input.lastChunk.changed === 0) return "stalled";
  if (input.locked) return "wait";
  if (input.blockedUntil && input.now < input.blockedUntil) return "wait";
  return "continue";
}

/**
 * Step 11's count: the required leads covered. Leads from the step-7 list pushed since (by the
 * nightly push) count as verified; the rest come from the head of the queue now.
 */
export function finalVerified(input: { required: number; pushedSinceList: number; queue: { send_check: "pass" | "fail" | null }[] }) {
  const pushed = Math.min(input.required, input.pushedSinceList);
  const fromQueue = input.queue.slice(0, Math.max(0, input.required - pushed)).filter((m) => m.send_check === "pass").length;
  return pushed + fromQueue;
}

// ---------------------------------------------------------------------------
// Steps 17 and 18: the weekly push

/**
 * The planned first-email day for each new lead of the week, in order: every sending day's slots
 * for new leads (the plan's `needed`, which already leaves out what is loaded), day by day. The
 * i-th lead pushed gets the i-th day, so the plan's numbers and the stored planned days agree.
 */
export function plannedDays(plan: Pick<WeekPlan, "days">): string[] {
  return plan.days.filter((d) => d.sending).flatMap((d) => Array.from({ length: Math.max(0, d.needed) }, () => d.day));
}

/** "Mon 30, Tue 28": the planned days of a list, counted. */
export function byDayText(days: readonly string[]) {
  const counts = new Map<string, number>();
  for (const d of days) counts.set(d, (counts.get(d) ?? 0) + 1);
  return Array.from(counts.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([d, n]) => `${new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`))} ${n}`)
    .join(", ");
}

export type PushNumbers = {
  /** New-lead slots the week still has (the plan's slots left). */
  limit: number;
  /** Verified, unpushed leads of the week's list in line to go. */
  ready: number;
  /** Added to Instantly by this run. */
  pushed: number;
  /** Already in Instantly before this run (an earlier run of the step, or the nightly push). */
  already: number;
  /** Held back by the push (no copy group, or copy that differs from the group's). */
  held: string[];
  /** Not pushed: failed the re-check just before the push (bounced since, or removed), left for a Swap. */
  failedRecheck?: string[];
  error: string | null;
};

/** Step 17's cell for one client: a failure or a held-back lead is a problem; a short week a watch. */
export function pushCell(n: PushNumbers): Cell {
  const line = `${n.pushed} pushed now, ${n.already} already loaded, ${n.limit} new-lead slots left. Each lead has a planned day; Instantly decides the real day within its daily limit.`;
  if (n.error) return cell("problem", "Failed", `${n.error} ${line} Re-do pushes only what isn't in Instantly yet.`);
  if (n.held.length) return cell("problem", `${n.held.length} held`, `Held back: ${n.held.slice(0, 3).join("; ")}. ${line}`);
  if (n.failedRecheck?.length) return cell("problem", `${n.failedRecheck.length} failed`, `Not pushed, failed the re-check: ${n.failedRecheck.slice(0, 3).join("; ")}. Retry failed in Email verification to Swap them (or the nightly run will). ${line}`);
  if (n.limit === 0 && n.pushed === 0) return cell("na", "None", `No slots left for new leads this week. ${line}`);
  if (n.pushed < Math.min(n.limit, n.ready)) return cell("problem", `${n.pushed} / ${Math.min(n.limit, n.ready)}`, `Not every lead went. ${line}`);
  if (n.pushed < n.limit) return cell("watch", `${n.pushed} / ${n.limit}`, `Fewer verified leads than slots: the week is short by ${n.limit - n.pushed}. ${line}`);
  return cell("ok", String(n.pushed), line);
}

export type LandedCampaign = { label: string; expected: number; actual: number | null; error?: string | null; pushedByStep17: number };

/** Step 18: Instantly's lead count per campaign against what was there at step 5 plus what went since. */
export function landedCell(campaigns: LandedCampaign[]): Cell {
  if (campaigns.length === 0) return cell("na", "None", "No Instantly campaign to check.");
  const unread = campaigns.filter((c) => c.actual == null);
  const off = campaigns.filter((c) => c.actual != null && c.actual !== c.expected);
  if (off.length) return cell("problem", "Mismatch", off.map((c) => `${c.label}: ${c.actual} leads in Instantly, ${c.expected} expected (step 5's count plus ${c.pushedByStep17} from this push and anything pushed since)`).join(". ") + ".");
  if (unread.length) return cell("watch", "Unreadable", `Instantly's leads couldn't be read for ${unread.map((c) => c.label).join(", ")}${unread[0].error ? `: ${unread[0].error}` : "."}`);
  return cell("ok", "Landed", `Every campaign has the leads expected: ${campaigns.map((c) => `${c.label} ${c.actual}`).join(", ")}.`);
}


/**
 * Step 17's pick for one client, in the push's queue order: verified (a pass), not in Instantly,
 * and on the week's list or a step-10 Swap replacement for a listed lead (its replaces_message_id
 * points to one). Each goes through `recheck` first (the cheap held-pass re-check: bounced since,
 * or removed): one that now fails is not pushed, is reported with its reason, and doesn't take a
 * place. At most `limit` are pushed.
 */
export function selectWeekLeads<T extends { id: string; send_check: "pass" | "fail" | null; pushed_at?: string | null; replaces_message_id?: string | null }>(input: {
  queue: T[];
  listed: ReadonlySet<string>;
  limit: number;
  recheck: (m: T) => string | null;
}): { push: T[]; failed: { lead: T; reason: string }[] } {
  const push: T[] = [];
  const failed: { lead: T; reason: string }[] = [];
  for (const m of input.queue) {
    if (push.length >= input.limit) break;
    if (m.send_check !== "pass" || m.pushed_at) continue;
    if (!input.listed.has(m.id) && !(m.replaces_message_id && input.listed.has(m.replaces_message_id))) continue;
    const reason = input.recheck(m);
    if (reason) failed.push({ lead: m, reason });
    else push.push(m);
  }
  return { push, failed };
}

// ---------------------------------------------------------------------------
// The page: which steps compute on their own, and the weeks offered (CEO, 2026-12-05 evening)

/** Steps that spend money or write to Instantly: they start only on their own button. */
export const STARTED_STEPS: Record<number, string> = { 8: "Verify all", 17: "Push to Instantly" };
/** Every other available step only reads or computes: it runs by itself when it opens. */
export const isAutoStep = (n: number) => isAvailable(n) && !(n in STARTED_STEPS);

/**
 * Whether the page computes a step by itself now: an auto step, ready to run (every earlier step
 * confirmed, not run yet), not already tried since the page opened it (so an error doesn't loop:
 * it shows with a Retry), and nothing else running.
 */
export function shouldAutoCompute(input: { n: number; status: StepStatus; tried: boolean; busy: boolean; locked: boolean }) {
  return isAutoStep(input.n) && input.status === "ready" && !input.tried && !input.busy && !input.locked;
}

/**
 * The weeks the admin may work on: this week (on a weekday only; nothing earlier), next week and
 * the week after. The default stays next week.
 */
export function allowedWeeks(today: string) {
  const base = weekChoices(today);
  const next = targetWeekStart(today);
  const after = addDays(next, 7);
  return { default: base.default, choices: [...base.choices, { weekStart: after, label: "Week after" }] };
}

// ---------------------------------------------------------------------------
// Steps 2 and 3: the clients-by-days tables

/** Step 2: whether a client sends on each day of the week, before any choice: a holiday or a day before its start doesn't. */
export function scopeDays(weekStart: string, sendStartDay: string | null) {
  return weekCalendar(weekStart).map((d) => {
    if (sendStartDay && d.day < sendStartDay) return { day: d.day, sending: false, reason: `Before the campaign starts (${dayLabel(sendStartDay)})` };
    if (d.holiday) return { day: d.day, sending: false, reason: d.holiday };
    return { day: d.day, sending: true, reason: null as string | null };
  });
}

/**
 * Step 3: one client's day as the table shows it. `cap` is the pace that day would have if it sends.
 * `locked`: before the campaign's start (it can't send). `tooLate`: its leads are already loaded
 * (dayTooLate), so it can't be changed any more.
 */
export type PaceCell = {
  day: string;
  cap: number;
  /** At the starting pace (the client's first 10 sending days; not Instantly's warm-up). Kept under its old name for stored weeks. */
  warmup: boolean;
  /** "Starting pace · day 7 of 10". */
  paceHint?: string | null;
  defaultSending: boolean;
  offReason: string | null;
  locked: boolean;
  tooLate?: boolean;
};

/** The tooltip on a day that can no longer be changed. */
export const TOO_LATE = "Too late to change: this day's leads are already loaded (the evening push before a sending day loads it; from 5 pm the day before, and all weekend for Monday, the day is fixed).";

/**
 * Whether a day of step 3 is too late to change: on or before the day the next evening push loads
 * (live.ts firstEmailDay of now: today while the sending window is open, the next weekday after it
 * closes or at the weekend). Its leads are loaded, and the holiday guard may already have run.
 * Saturday afternoon: Monday is fixed (Friday evening's push loaded it), Tuesday on can change.
 */
export function dayTooLate(day: string, now: number, settings: { timezone: string; to: string }) {
  return day <= firstEmailDay(new Date(now).toISOString(), settings);
}

/** Choices: client id → day → sending. Only days the admin changed are stored. */
export type DayChoices = Record<string, Record<string, boolean>>;

/**
 * A cell is checked when the admin chose so, else by default. A day before the start can't send
 * (Instantly's start date); a day that is too late keeps what was in force (`inForce`: the stored
 * choice from an earlier confirmation, if any).
 */
export function isChecked(cell: PaceCell, choice: boolean | undefined, inForce?: boolean) {
  if (cell.locked) return false;
  if (cell.tooLate) return inForce ?? cell.defaultSending;
  return choice ?? cell.defaultSending;
}

/** Totals over checked cells: per client, per day, and the grand total. `confirmed`: step 3 is confirmed, so a too-late day's stored choice is the one in force. */
export function paceTotals(rows: { clientId: string; cells: PaceCell[] }[], choices: DayChoices, confirmed = false) {
  const perClient: Record<string, number> = {};
  const perDay: Record<string, number> = {};
  let total = 0;
  for (const row of rows) {
    let sum = 0;
    for (const c of row.cells) {
      const choice = choices[row.clientId]?.[c.day];
      if (!isChecked(c, choice, confirmed ? choice : undefined)) continue;
      sum += c.cap;
      perDay[c.day] = (perDay[c.day] ?? 0) + c.cap;
    }
    perClient[row.clientId] = sum;
    total += sum;
  }
  return { perClient, perDay, total };
}

/** What Confirm stores for the live jobs: only cells whose choice differs from the default (and can send). */
export function overridesFrom(rows: { clientId: string; cells: PaceCell[] }[], choices: DayChoices) {
  const out: { clientId: string; day: string; sending: boolean }[] = [];
  for (const row of rows) {
    for (const c of row.cells) {
      const choice = choices[row.clientId]?.[c.day];
      // A day too late to change never gets a new row: it keeps what was in force before.
      if (choice === undefined || c.locked || c.tooLate || choice === c.defaultSending) continue;
      out.push({ clientId: row.clientId, day: c.day, sending: choice });
    }
  }
  return out;
}

/** The plan's per-day choice for one client from its confirmed choices (weekPlan's `sendingOn`). */
export function sendingOnFrom(choices: Record<string, boolean> | undefined) {
  return choices && Object.keys(choices).length ? (day: string) => choices[day] : undefined;
}

// ---------------------------------------------------------------------------
// Step 5: what is already loaded in Instantly, and whether it matches Rupert's record

export type LeadItem = { email: string; status: number; emailed: boolean };

/**
 * Instantly's leads list page (POST /leads/list), lead by lead, read defensively. A lead counts as
 * emailed when Instantly shows any sign of a send: a last-contact time, a step executed (in
 * status_summary.lastStep or the flat last_step_timestamp_executed), or a status other than active
 * (completed, bounced, unsubscribed, skipped, paused). Null: not the shape expected.
 */
export function readLeadItems(raw: unknown): { items: LeadItem[]; next: string | null } | null {
  if (!raw || typeof raw !== "object" || !Array.isArray((raw as { items?: unknown }).items)) return null;
  const items: LeadItem[] = [];
  for (const item of (raw as { items: unknown[] }).items) {
    if (!item || typeof item !== "object") return null;
    const v = item as Record<string, unknown>;
    if (typeof v.status !== "number") return null;
    const last = v.status_summary && typeof v.status_summary === "object" ? (v.status_summary as Record<string, unknown>).lastStep : null;
    const stepped = Boolean(last && typeof last === "object" && (last as Record<string, unknown>).timestamp_executed) || Boolean(v.last_step_timestamp_executed);
    items.push({ email: typeof v.email === "string" ? v.email.trim().toLowerCase() : "", status: v.status, emailed: v.status !== 1 || Boolean(v.timestamp_last_contact) || stepped });
  }
  const nextRaw = (raw as { next_starting_after?: unknown }).next_starting_after;
  return { items, next: typeof nextRaw === "string" && nextRaw ? nextRaw : null };
}

/**
 * Rupert's record against Instantly's, by address, across all of a client's campaigns (retired ones
 * too: what went there stays there). Rupert never removes a lead from Instantly, so every address
 * Rupert pushed should be there: each pushed contact's current address, plus the old address a
 * bounce's correction left behind. Two contacts with one address are one lead.
 */
export function reconcileLeads(input: { instantly: string[]; rupert: string[]; cap?: number }) {
  const norm = (list: string[]) => new Set(list.map((e) => e.trim().toLowerCase()).filter(Boolean));
  const inst = norm(input.instantly);
  const rup = norm(input.rupert);
  const onlyInstantly = Array.from(inst).filter((e) => !rup.has(e)).sort();
  const onlyRupert = Array.from(rup).filter((e) => !inst.has(e)).sort();
  const cap = input.cap ?? 20;
  return {
    matches: onlyInstantly.length === 0 && onlyRupert.length === 0,
    instantlyCount: inst.size,
    rupertCount: rup.size,
    onlyInstantly: { count: onlyInstantly.length, sample: onlyInstantly.slice(0, cap) },
    onlyRupert: { count: onlyRupert.length, sample: onlyRupert.slice(0, cap) },
  };
}

/** Step 5's cell for one client: a mismatch is a watch (amber), never a problem. */
export function loadedCell(input: { loadedNotEmailed: number; inInstantly: number | null; reconcile: ReturnType<typeof reconcileLeads> | null; error?: string | null; testMode?: boolean }): Cell {
  const head = `${input.loadedNotEmailed} loaded and not yet emailed: they take next week's first slots.`;
  if (input.inInstantly == null || !input.reconcile) return cell("watch", String(input.loadedNotEmailed), `${head} Instantly's leads couldn't be read${input.error ? `: ${input.error}` : "."}`);
  if (input.testMode) return cell("ok", String(input.loadedNotEmailed), `${head} Test mode: addresses are test aliases, not compared.`);
  const r = input.reconcile;
  if (r.matches) return cell("ok", String(input.loadedNotEmailed), `${head} ${input.inInstantly} leads in Instantly, matching Rupert's record.`);
  return cell(
    "watch",
    String(input.loadedNotEmailed),
    `${head} Doesn't match Rupert's record: ${r.onlyInstantly.count} in Instantly but not in Rupert, ${r.onlyRupert.count} in Rupert but not in Instantly (see the detail).`,
  );
}

// ---------------------------------------------------------------------------
// Which stored day choices the live jobs honour

/**
 * The live jobs' read of step 3's day choices, made authoritative: a stored row counts only if its
 * week has step 3 confirmed now and its client isn't held out of that week. Anything else (a row a
 * failed clean-up left behind, a week un-confirmed since, a held client) is ignored. A week whose
 * state couldn't be read gives nothing (no choices: the jobs behave as before).
 */
export function honouredChoices(
  rows: { clientId: string; day: string; weekStart: string; sending: boolean }[],
  weeks: Map<string, { step3Confirmed: boolean; held: string[] }>,
): Map<string, Map<string, boolean>> {
  const out = new Map<string, Map<string, boolean>>();
  for (const r of rows) {
    const week = weeks.get(r.weekStart);
    if (!week || !week.step3Confirmed || week.held.includes(r.clientId)) continue;
    if (!out.has(r.clientId)) out.set(r.clientId, new Map());
    out.get(r.clientId)!.set(r.day, r.sending);
  }
  return out;
}


/**
 * Whether re-opening the week's days (un-confirming step 3: re-doing steps 1 to 3, Start over,
 * bringing a held client back) or holding a client would flip a day whose push decision is already
 * made: a confirmed, honoured choice on a day on or before the next evening push's day for that
 * client (dayTooLate). Keyed on the stored choice, not the date alone, so the week can still be
 * re-opened at the weekend when nothing is switched. Null: allowed. Otherwise the plain-words reason.
 */
export function fixedDayBlock(input: {
  step3Confirmed: boolean;
  rows: { clientId: string; company: string; day: string; sending: boolean }[];
  now: number;
  settingsFor: (clientId: string) => { timezone: string; to: string };
}): string | null {
  if (!input.step3Confirmed) return null;
  // A day that has passed can no longer flip, so it stops blocking (held until noon UTC the next day, to be safe).
  const notPassed = new Date(input.now - 12 * 3_600_000).toISOString().slice(0, 10);
  const fixed = input.rows.filter((r) => r.day >= notPassed && dayTooLate(r.day, input.now, input.settingsFor(r.clientId))).sort((a, b) => a.day.localeCompare(b.day));
  if (!fixed.length) return null;
  const r = fixed[0];
  const weekday = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "UTC" }).format(new Date(`${r.day}T12:00:00Z`));
  return `${r.company} has ${weekday} switched ${r.sending ? "on" : "off"} and that day is already set. Days can't be re-opened until it has passed.`;
}

/** At Confirm, choices on days already too late are dropped (they keep their default): which ones, in words. */
export function tooLateChoices(cells: PaceCell[], choices: Record<string, boolean> | undefined) {
  return cells.filter((c) => c.tooLate && !c.locked && choices?.[c.day] !== undefined && choices[c.day] !== c.defaultSending).map((c) => ({ day: c.day, stays: c.defaultSending }));
}

/** Step 7's Verified column: "No", or "Yes" with how long ago (checks are good for 180 days). */
export function verifiedLabel(lead: { verifiedBefore: boolean; verifiedAt?: string | null }, now: number): string {
  if (!lead.verifiedBefore) return "No";
  const t = lead.verifiedAt ? Date.parse(lead.verifiedAt) : NaN;
  if (!Number.isFinite(t)) return "Yes";
  const days = Math.max(0, Math.floor((now - t) / 86_400_000));
  return days === 0 ? "Yes · today" : `Yes · ${days} ${days === 1 ? "day" : "days"}`;
}

// ---------------------------------------------------------------------------
// Email verification (step 8, CEO 2026-12-06): the web, Hunter and Swap stages run on the lead
// table, name by name, client by client. The checks themselves are unchanged (runCheckStage).

/** The internal id of Email verification (it was the Web check). */
export const VERIFY_STEP = 8;
/** Leads checked together: small enough to read as name by name. */
export const VERIFY_BATCH = 4;

const pendingIn = (r: LeadRow) => r.webState === "pending" || r.hunterState === "pending" || r.swapState === "pending";

/** Email verification is complete when no active lead waits in any stage. */
export function verifyComplete(rows: LeadRow[], held: string[] = [], scope?: string[]) {
  return stageComplete(rows, "web", held, scope) && stageComplete(rows, "hunter", held, scope) && stageComplete(rows, "swap", held, scope);
}

/**
 * The next piece of work: the first active client (in the given order) with a lead still waiting;
 * within it, the leads waiting on Hunter first, then those waiting on a Swap (both come from the
 * batch already web-checked), and only then the next VERIFY_BATCH names for the web check, by
 * position. So each batch goes through every stage it needs before the next names start. Null:
 * nothing left.
 */
export function nextVerifyWork(rows: LeadRow[], clientOrder: string[], held: string[] = [], batch = VERIFY_BATCH): { clientId: string; stage: Stage; ids: string[] } | null {
  for (const clientId of clientOrder) {
    if (held.includes(clientId)) continue;
    const mine = rows.filter((r) => r.clientId === clientId).sort((a, b) => a.position - b.position);
    for (const stage of ["hunter", "swap", "web"] as const) {
      const ids = mine.filter((r) => stateOf(r, stage) === "pending").slice(0, batch).map((r) => r.messageId);
      if (ids.length) return { clientId, stage, ids };
    }
  }
  return null;
}

export type LeadProgress = { label: string; tone: "ok" | "running" | "waiting" | "out" | "error" | "muted"; detail: string | null };

/**
 * One lead's status in the table's Verified column. `active`: the leads being checked right now
 * and in which stage (nextVerifyWork while the run is on), so they show "Web…" / "Hunter…" /
 * "Swapping…". `verifiedBefore`: the "Yes · N days" label for a lead verified in the last 180 days.
 */
export function leadProgress(row: LeadRow, active: { ids: string[]; stage: Stage } | null, verifiedBefore: string): LeadProgress {
  const now = (stage: Stage) => Boolean(active && active.stage === stage && active.ids.includes(row.messageId));
  if (row.swapState === "swapped") return { label: "Swapped out", tone: "out", detail: row.reason };
  if (row.swapState === "out") return { label: "No replacement", tone: "error", detail: row.reason };
  if (row.swapState === "pending") return now("swap") ? { label: "Swapping…", tone: "running", detail: row.reason } : { label: "To Swap", tone: "waiting", detail: row.reason };
  if (row.swapState === "error" || row.hunterState === "error" || row.webState === "error") return { label: "Error: retry", tone: "error", detail: row.reason };
  if (row.swapState === "gone" || row.hunterState === "gone" || row.webState === "gone") return { label: "Not in line", tone: "muted", detail: row.reason };
  if (row.hunterState === "pass") return { label: "Verified · Hunter", tone: "ok", detail: row.reason };
  if (row.hunterState === "pending") return now("hunter") ? { label: "Hunter…", tone: "running", detail: null } : { label: "Hunter next", tone: "waiting", detail: null };
  if (row.webState === "pass") return row.verifiedBefore || row.how === "verified" || row.how === "reused" ? { label: verifiedBefore, tone: "ok", detail: row.reason } : { label: "Verified · web", tone: "ok", detail: row.reason };
  if (row.webState === "pending") {
    if (row.verifiedBefore) return { label: verifiedBefore, tone: "ok", detail: null };
    return now("web") ? { label: "Web…", tone: "running", detail: null } : { label: "Waiting", tone: "waiting", detail: null };
  }
  return { label: row.verifiedBefore ? verifiedBefore : "No", tone: row.verifiedBefore ? "ok" : "muted", detail: null };
}

/** A lead that ended verified: passed (web, Hunter or already), or Swapped for a replacement that passed. */
const endedVerified = (r: LeadRow) => r.webState === "pass" || r.hunterState === "pass" || (r.swapState === "swapped" && r.replacement?.pass !== false);

/** One client's panel once its leads are done: verified (Swaps included), swapped, not verified; short when under To add. */
export function verifySummary(rows: LeadRow[], toAdd: number) {
  const done = rows.length > 0 && !rows.some(pendingIn);
  const verified = rows.filter(endedVerified).length;
  const swapped = rows.filter((r) => r.swapState === "swapped").length;
  const notVerified = rows.filter((r) => !pendingIn(r) && !endedVerified(r) && r.webState !== "gone" && r.hunterState !== "gone" && r.swapState !== "gone").length;
  return { done, total: rows.length, verified, swapped, notVerified, short: done && verified < toAdd };
}

/** Step 8's cell for one client: still going; short of To add (a problem, as at step 11); errors to retry (a watch); or verified. */
export function verifyCell(rows: LeadRow[], toAdd: number): Cell {
  const sum = verifySummary(rows, toAdd);
  const errors = rows.filter((r) => r.webState === "error" || r.hunterState === "error" || r.swapState === "error").length;
  const line = `${sum.verified} verified${sum.swapped ? `, ${sum.swapped} swapped` : ""}${sum.notVerified ? `, ${sum.notVerified} not verified` : ""} (to add ${toAdd}).`;
  if (rows.length === 0) return cell("na", "None", "No lead to verify: nothing to add this week.");
  if (!sum.done) return cell("pending", `${rows.filter((r) => !pendingIn(r)).length} / ${rows.length}`, `Verifying: ${line}`);
  // A watch, not a block: a lead the nightly run pushed or passed meanwhile isn't counted here, and the
  // Final list step counts those and decides whether the week is short.
  if (sum.short) return cell("watch", `${sum.verified} / ${toAdd}`, `${line} ${toAdd - sum.verified} under To add here. Leads the nightly run already sent or passed aren't counted in this step: the Final list step has the full count and decides.`);
  if (errors) return cell("watch", `${sum.verified} verified`, `${line} ${errors} couldn't be checked: Retry failed.`);
  return cell("ok", `${sum.verified} verified`, line);
}

/** Re-do of Email verification: only leads that errored go back to waiting; a lead with a pass (or Swapped) is never touched. */
export function redoVerifyRows(rows: LeadRow[]): LeadRow[] {
  return rows.map((r) => {
    if (r.swapState === "error") return { ...r, swapState: "pending" };
    // The address changed since the web check (a Hunter error with the web waiting again): the web goes first.
    if (r.hunterState === "error" && r.webState === "pending") return { ...r, hunterState: null };
    if (r.hunterState === "error") return { ...r, hunterState: "pending" };
    if (r.webState === "error") return { ...r, webState: "pending", hunterState: null, swapState: null };
    return r;
  });
}
