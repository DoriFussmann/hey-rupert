// The guided Weekly Readiness flow: the admin walks the week's steps by hand. Every step runs only
// when clicked, shows its result, and the next step opens only after Confirm. One Confirm per step
// covers every client; a problem (red) on any client in the week blocks it; a watch (amber) or
// n/a doesn't. A client is in the week when it sends at least one day of it (weekScope; Hold out
// was removed on 2026-12-11, a stored hold still counts as out). Pure
// module: the step list, the gating, the week, the per-client rules of the new steps, the lead
// stages' progress and the summary email. Loading and running: readiness-server.ts.
// Step 17 pushes the week to Instantly (the only step that writes there); 18 checks it landed.

import { addDays, firstEmailDay, nthSendingDay, softLaunchDays, type LiveSettings, type PaceGate, type SendDayHolds } from "./live.ts";
import { federalHolidayOn } from "./holidays.ts";
import { currentWeekStart, dayLabel, dayShort, monthDay, targetWeekStart, type StepResult, type WeekPlan } from "./readiness.ts";
import type { Cell, CellState } from "./war-room.ts";

// ---------------------------------------------------------------------------
// The steps

export const GUIDED_STEPS = [
  { n: 1, group: "A", title: "Week" },
  { n: 2, group: "A", title: "Clients in Scope" },
  { n: 3, group: "A", title: "Sending Days and Pace" },
  { n: 4, group: "A", title: "Emails This Week" },
  { n: 5, group: "B", title: "Already Loaded" },
  { n: 6, group: "B", title: "Leads to Add" },
  { n: 7, group: "B", title: "The Lead List" },
  { n: 8, group: "C", title: "Email Verification" },
  { n: 9, group: "C", title: "Hunter Check" },
  { n: 10, group: "C", title: "Swaps" },
  // Added 2026-12-06 (CEO): after Email verification. A new internal id, placed here by the list's order.
  { n: 20, group: "C", title: "Replacements" },
  { n: 11, group: "C", title: "Final List" },
  { n: 12, group: "D", title: "Inbox Connection" },
  { n: 13, group: "D", title: "Inbox Health" },
  { n: 14, group: "D", title: "Bounce Rate Summary" },
  { n: 15, group: "D", title: "Campaign Settings in Instantly" },
  { n: 16, group: "D", title: "Copy" },
  { n: 17, group: "E", title: "Push to Instantly" },
  { n: 18, group: "E", title: "Push Landed" },
  { n: 19, group: "E", title: "Summary Email" },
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

/**
 * A step's place in the flow: its index in GUIDED_STEPS. Internal ids are not in flow order any more
 * (Replacements, id 20, comes after Email verification, id 8), so every "before" / "after" compares
 * this, never the ids.
 */
export const stepOrder = (n: number) => {
  const i = GUIDED_STEPS.findIndex((s) => s.n === n);
  return i >= 0 ? i : 1000 + n;
};
/** Step ids sorted in flow order. */
export const inFlowOrder = (ns: number[]) => [...ns].sort((a, b) => stepOrder(a) - stepOrder(b));

export const stepTitle = (n: number) => GUIDED_STEPS.find((s) => s.n === n)?.title ?? `Step ${n}`;
export const isAvailable = (n: number) => isStepNo(n) && !UNAVAILABLE_STEPS.includes(n);
/** The number the page shows: steps counted without the retired ones, in flow order (1 to 18). Internal ids don't change. */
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
  /** Set by asFlow when it took back confirmations a stored week had (said once on the page). Never stored. */
  notice?: string;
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
  const ran = marks(value?.ran);
  // A week stored before Replacements (2026-12-06): Email verification confirmed and Replacements never
  // run. Replacements is the current step, and every later step needs it: what was run or confirmed
  // after it is taken back (it was worked out without the replacements).
  let notice: string | undefined;
  if (confirmed[String(VERIFY_STEP)] && !confirmed[String(REPLACE_STEP)] && !ran[String(REPLACE_STEP)]) {
    const later = (k: string) => stepOrder(Number(k)) > stepOrder(REPLACE_STEP);
    const taken = inFlowOrder(Array.from(new Set([...Object.keys(confirmed), ...Object.keys(ran)].filter(later).map(Number))).filter(isAvailable));
    for (const k of Object.keys(confirmed)) if (later(k)) delete confirmed[k];
    for (const k of Object.keys(ran)) if (later(k)) delete ran[k];
    if (taken.length) notice = `Replacements is a new step after Email Verification: step${taken.length === 1 ? "" : "s"} ${taken.map(displayNo).join(", ")} ${taken.length === 1 ? "was" : "were"} taken back and need${taken.length === 1 ? "s" : ""} doing again after it.`;
  }
  return {
    confirmed,
    ran,
    held: Array.isArray(value?.held) ? Array.from(new Set((value!.held as unknown[]).map(String))) : [],
    ...(notice ? { notice } : {}),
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
  const open = available.filter((m) => stepOrder(m) < stepOrder(n) && !flow.confirmed[m]);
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
/**
 * Steps whose red is an alert, not a block (CEO, 2026-12-06): a past bounce rate can't be fixed by
 * re-doing the step, so it is shown, carried into the summary email, and Confirm stays open.
 */
export const ALERT_ONLY_STEPS: ReadonlySet<number> = new Set([14]);

export function canConfirm(flow: FlowState, n: number, input: { states: ClientStates; complete: boolean; names?: Record<string, string> }): Gate {
  const run = canRun(flow, n);
  if (!run.ok) return run;
  if (flow.confirmed[n]) return { ok: false, reason: "Already confirmed." };
  if (!flow.ran[n]) return { ok: false, reason: "Run this step first." };
  if (!input.complete) return { ok: false, reason: "This step hasn't finished yet." };
  const missing = Object.entries(input.states).filter(([id, state]) => !state && !flow.held.includes(id));
  if (missing.length) return { ok: false, reason: `Not run for ${missing.map(([id]) => input.names?.[id] ?? "a client").join(", ")}: re-do the step.` };
  const blocked = ALERT_ONLY_STEPS.has(n) ? [] : Object.entries(input.states).filter(([id, state]) => state === "problem" && !flow.held.includes(id));
  if (blocked.length) return { ok: false, reason: `${blocked.length === 1 ? "A client has" : `${blocked.length} clients have`} a problem: fix it and re-do the step, or turn its days off in step 3 to take it out of this week.` };
  return { ok: true };
}

/** Run (or re-do) a step: recorded as run, and it and every later step are no longer confirmed or run. */
export function afterRun(flow: FlowState, n: number, mark: Mark): FlowState {
  const before = ([k]: [string, Mark]) => stepOrder(Number(k)) < stepOrder(n);
  const confirmed = Object.fromEntries(Object.entries(flow.confirmed).filter(before));
  const ran = Object.fromEntries(Object.entries(flow.ran).filter(before));
  return { ...flow, confirmed, ran: { ...ran, [n]: mark } };
}

export function afterConfirm(flow: FlowState, n: number, mark: Mark): FlowState {
  // Confirming Email verification confirms the retired Hunter check and Swaps with it.
  const retired = n === VERIFY_STEP ? Object.fromEntries(UNAVAILABLE_STEPS.map((r) => [r, mark])) : {};
  return { ...flow, confirmed: { ...flow.confirmed, ...retired, [n]: mark } };
}

/** Steps a re-do of `n` would un-confirm (for the warning). */
export function redoLoses(flow: FlowState, n: number): number[] {
  return inFlowOrder(Object.keys(flow.confirmed).map(Number).filter((k) => stepOrder(k) >= stepOrder(n)));
}

/**
 * Hold a client out of this week, or bring it back. Holding only removes it from later steps.
 * Bringing it back un-confirms (and un-runs) every step after Clients in scope, since none of them
 * covered it.
 */
export function setHold(flow: FlowState, clientId: string, hold: boolean): FlowState {
  if (hold) return { ...flow, held: Array.from(new Set([...flow.held, clientId])) };
  if (!flow.held.includes(clientId)) return flow;
  const keep = (rec: Record<string, Mark>) => Object.fromEntries(Object.entries(rec).filter(([k]) => stepOrder(Number(k)) <= stepOrder(2)));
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

// ---------------------------------------------------------------------------
// Accepted shortfalls (CEO, 2026-12-11)

/**
 * A client's lead shortfall the admin accepted for the week (a limited list agreed with the client):
 * stored on the week as results["6"].accepted[clientId]. While accepted, every red that comes only
 * from ready < To add (Leads to add, Replacements, Final list) is a watch carrying the reason, so it
 * doesn't block Confirm; the push simply has fewer leads. Kept across a re-do of step 6.
 */
export type Acceptance = { reason: string; by: string | null; at: string };
export const DEFAULT_ACCEPT_REASON = "Limited list agreed with client";
export const ACCEPTED_MARK = " · accepted: ";

export function acceptedOf(results: Record<string, unknown> | null | undefined): Record<string, Acceptance> {
  const raw = (results?.["6"] as { accepted?: unknown } | undefined)?.accepted;
  const out: Record<string, Acceptance> = {};
  if (raw && typeof raw === "object") {
    for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
      const a = v as Partial<Acceptance> | null;
      if (a && typeof a.reason === "string" && typeof a.at === "string") out[id] = { reason: a.reason, at: a.at, by: typeof a.by === "string" ? a.by : null };
    }
  }
  return out;
}

/** The week's results with one client's acceptance set (or removed with null); the rest of results["6"] kept. */
export function withAcceptance(results: Record<string, unknown>, clientId: string, acceptance: Acceptance | null): Record<string, unknown> {
  const six = (results["6"] && typeof results["6"] === "object" ? results["6"] : {}) as Record<string, unknown>;
  const accepted = { ...acceptedOf(results) };
  if (acceptance) accepted[clientId] = acceptance;
  else delete accepted[clientId];
  return { ...results, "6": { ...six, accepted } };
}

/** The reason as stored: trimmed, at most 200 characters, the default when empty. */
export const acceptReason = (reason: unknown) => String(reason ?? "").trim().slice(0, 200) || DEFAULT_ACCEPT_REASON;

/** A shortfall's cell: a problem, or a watch naming the reason once accepted. */
function shortCell(short: number, detail: string, fix: string, accepted?: Acceptance | null): Cell {
  if (accepted) return cell("watch", `${short} short${ACCEPTED_MARK}${accepted.reason}`, `${detail} Shortfall accepted: ${accepted.reason}.`);
  return cell("problem", `${short} short`, `${detail} ${fix}`);
}

/** Whether a stored cell is amber only because of an accepted shortfall (the summary names those apart). */
export const isAcceptedCell = (c: Pick<Cell, "state" | "value"> | null | undefined) => Boolean(c && c.state === "watch" && c.value.includes(ACCEPTED_MARK));

/**
 * Step 6, "Leads to add": To add against Approved and waiting (only those the queue can give this
 * week) → Short by. Short by more than 0 is a problem, unless the shortfall is accepted (a watch).
 */
export function requiredCell(r: Required, accepted?: Acceptance | null): Cell {
  const held = r.waiting - r.available;
  const line = `To add ${r.required}; approved and waiting ${r.available}${held > 0 ? ` (${r.waiting} approved, ${held} of them held by the second-contact delay or a repeated address)` : ""}.`;
  if (r.shortfall > 0) return shortCell(r.shortfall, `${line} Short by ${r.shortfall}.`, "Approve more investors, accept the shortfall, or turn its days off in step 3.", accepted);
  if (r.required === 0) return cell("ok", "0", `${line} The week is already full: nothing to add.`);
  return cell("ok", String(r.required), line);
}

/** Step 11: verified against required; short is a problem. */
export function finalCell(input: { required: number; verified: number }): Cell {
  if (input.required === 0) return cell("na", "None to add", "The week is already full: nothing to add.");
  if (input.verified < input.required) return cell("problem", `${input.verified} / ${input.required}`, `${input.verified} of the ${input.required} to add are verified: short by ${input.required - input.verified}. Re-do the checks, approve more investors, or turn its days off in step 3.`);
  return cell("ok", `${input.verified} / ${input.required}`, `All ${input.required} to add are verified.`);
}

/**
 * Step 13: Instantly's warm-up health score and how much warm-up email reached the inbox. Instantly
 * scores an inbox only while warm-up is on, so no score is n/a. Never a problem on its own: a low
 * score is a watch (under 70, or under 90% landing in the inbox).
 */
export function inboxHealthCell(input: { email: string | null; score: number | null; landed: number | null; error?: string | null; warmupOn?: boolean | null; warmupSent?: number | null }): Cell {
  if (!input.email) return cell("na", "No inbox", "No sending inbox is connected (see Inbox connection).");
  if (input.error && input.score == null) return cell("watch", "Unknown", `Instantly's health data couldn't be read: ${input.error}`);
  // Instantly's health score is the share of WARM-UP emails that reached the inbox in the last 7 days.
  // With warm-up off, or no warm-up email sent in that time, Instantly shows 0: there is nothing to score.
  const noWarmupMail = input.warmupOn === false || (input.score === 0 && !input.warmupSent && input.landed == null);
  if (input.score == null || noWarmupMail)
    return cell("na", "n/a", `No health score: Instantly scores ${input.email} from warm-up emails only, and none went out in the last 7 days (warm-up is off, or only just switched on). Instantly shows this as 0%. It says nothing about the campaign's emails.`);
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
  /** "listed": on step 7's list. "replacement": added by Replacements for a lead that ended not verified. Absent (before readiness_leadprep.sql): listed. */
  kind?: "listed" | "replacement" | null;
  /** A replacement's failed lead (its message id). */
  replacesMessageId?: string | null;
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
  /** Not in this week (not sending any day of it, or held out in a week stored before). */
  held: boolean;
  /** Why it isn't in this week (weekScope's reason). */
  outReason?: string | null;
  sendingDays: string;
  /** The Final list's lead prep (null: not computed). */
  prep: FinalRow | null;
  /** Funds this week won't reach (Replacements / Final list). */
  notReached?: FundNotReached[];
  /** Steps confirmed with a watch on this client: "Copy: words differ in Market Fit". */
  watches: string[];
  /** An accepted shortfall (step 6): how many short then, and why. */
  accepted?: { short: number; reason: string } | null;
  /** Step 17: leads pushed for the week, and per planned day ("Mon 30, Tue 30"). Null: not pushed. */
  pushed?: number | null;
  pushedByDay?: string | null;
  /** Step 17: verified leads not pushed because their day's full pace waits for Go Live, and their planned days. */
  waitGoLive?: number | null;
  waitGoLiveByDay?: string | null;
};

export function summaryEmail(input: { weekStart: string; clients: SummaryClient[]; portalUrl: string; pushAvailable: boolean; /** An earlier summary for this week was sent: this one replaces it. */ updated?: boolean }) {
  const active = input.clients.filter((c) => !c.held);
  const held = input.clients.filter((c) => c.held);
  const subject = `${input.updated ? "Updated: " : ""}Weekly Readiness · week of ${monthDay(input.weekStart)} · ${active.length} ${active.length === 1 ? "client" : "clients"} ready${held.length ? `, ${held.length} not sending` : ""}`;
  const parts: string[] = [subject];
  if (input.updated) parts.push("This replaces the summary sent earlier for this week: a step was re-done since.");
  const num = (n: number | null) => (n == null ? "–" : String(n));
  for (const c of active) {
    const p = c.prep;
    const lines = [
      `${c.company}`,
      `- Sending days: ${c.sendingDays}`,
    ];
    // The week first: what is in Instantly for it. Then the last lead-prep run, labelled as such (after a
    // top-up it covers only the leads added in that run, not the whole week).
    if (input.pushAvailable) lines.push(c.pushed == null ? "- Not pushed this week" : `- In Instantly for the week: ${c.pushed} new ${c.pushed === 1 ? "lead" : "leads"}${c.pushedByDay ? ` (planned ${c.pushedByDay}; Instantly decides the real day)` : ""}`);
    if (input.pushAvailable && c.waitGoLive) lines.push(`- Waiting for Go Live: ${c.waitGoLive} verified ${c.waitGoLive === 1 ? "lead" : "leads"} not pushed${c.waitGoLiveByDay ? ` (planned ${c.waitGoLiveByDay})` : ""}; the evening push adds them once Go Live is approved on the day-10 email`);
    lines.push(
      !p
        ? `- Lead prep: ${num(null)}`
        : p.target === 0
          ? "- Last lead-prep run: nothing to add, the week was already full"
          : `- Last lead-prep run: ready ${p.ready} of ${p.target} (to add ${p.toAdd} + ${p.spares} spares): verified as listed ${p.asListed} · swapped ${p.swapped} · replaced ${p.replaced}${p.shortBy ? ` · short by ${p.shortBy}` : ""}`,
    );
    if (c.accepted) lines.push(`- Accepted shortfall: ${c.accepted.short} short (${c.accepted.reason})`);
    if (c.notReached?.length) lines.push("- Funds not reached this week:", ...c.notReached.map((f) => `  · ${f.fund} (${f.person}): ${f.reason}`));
    for (const w of c.watches) lines.push(`- Watch: ${w}`);
    parts.push(lines.join("\n"));
  }
  if (held.length) parts.push(`Not sending this week: ${held.map((c) => (c.outReason ? `${c.company} (${c.outReason})` : c.company)).join(", ")}.`);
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
export const LEAD_STEPS: readonly number[] = [7, 8, 9, 10, 20, 11, 17];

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

/**
 * The week's plan for new leads per sending day, stored with step 17 for the Daily Check: what each
 * day already had loaded plus the slots this push fills (`days`: plannedDays up to To add).
 */
export function plannedByDayOf(plan: Pick<WeekPlan, "days">, days: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of plan.days.filter((x) => x.sending)) out[d.day] = d.loaded;
  for (const d of days) out[d] = (out[d] ?? 0) + 1;
  return out;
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
  /** Verified leads planned for days whose full pace waits for Go Live: not pushed now (goLivePushSplit). */
  waitGoLive?: number;
  error: string | null;
};

/** Step 17's cell for one client: a failure or a held-back lead is a problem; a short week a watch. */
export function pushCell(n: PushNumbers, accepted?: Acceptance | null): Cell {
  const waits = n.waitGoLive ? ` ${n.waitGoLive} more wait for Go Live: the evening push adds them once it is approved.` : "";
  const line = `${n.pushed} pushed now, ${n.already} already loaded, ${n.limit} new-lead slots left at today's caps.${waits} Each lead has a planned day; Instantly decides the real day within its daily limit.`;
  if (n.error) return cell("problem", "Failed", `${n.error} ${line} Re-do pushes only what isn't in Instantly yet.`);
  if (n.held.length) return cell("problem", `${n.held.length} held`, `Held back: ${n.held.slice(0, 3).join("; ")}. ${line}`);
  if (n.failedRecheck?.length) return cell("problem", `${n.failedRecheck.length} failed`, `Not pushed, failed the re-check: ${n.failedRecheck.slice(0, 3).join("; ")}. Retry failed in Email verification to Swap them (or the nightly run will). ${line}`);
  if (n.limit === 0 && n.pushed === 0) return cell("na", "None", `No slots left for new leads this week. ${line}`);
  if (n.pushed < Math.min(n.limit, n.ready)) return cell("problem", `${n.pushed} / ${Math.min(n.limit, n.ready)}`, `Not every lead went. ${line}`);
  if (n.pushed < n.limit) return cell("watch", `${n.pushed} / ${n.limit}`, `Fewer verified leads than slots: the week is short by ${n.limit - n.pushed}.${accepted ? ` Shortfall accepted: ${accepted.reason}.` : ""} ${line}`);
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
export const STARTED_STEPS: Record<number, string> = { 8: "Verify all", 20: "Replace all", 17: "Push to Instantly" };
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

/** A client's place in the week (step 2): sending at least one day, or not and why. */
export type ScopeStatus = { sending: boolean; days: number; reason: string };

/**
 * Step 2, "Clients in scope" (CEO, 2026-12-11; replaces Hold out): a client is in the week when it
 * sends at least one day of it, by its live state and its merged day choices (This Week, and step 3's
 * once confirmed). Not sending, with the first reason that applies: not live yet, a Test Pilot (not
 * prepared here), stopped or paused, held out (a week stored before Hold out was removed), starting
 * after the week, or every day off (before the start, a holiday, turned off).
 */
export function weekScope(input: {
  weekStart: string;
  live: boolean;
  testPilot?: boolean;
  sendStartDay: string | null;
  paused?: boolean;
  stoppedBy?: string | null;
  held?: boolean;
  choices?: Record<string, boolean>;
}): ScopeStatus {
  const out = (reason: string): ScopeStatus => ({ sending: false, days: 0, reason });
  if (!input.live) return out("Not live yet");
  if (input.testPilot) return out("Test Pilot: Weekly Readiness doesn't prepare Test Pilots");
  if (input.stoppedBy) return out(`Stopped by ${input.stoppedBy === "client" ? "the client" : "Rupert"}`);
  if (input.paused) return out("Paused");
  if (input.held) return out("Held out (set on this week before Hold out was removed)");
  const weekEnd = addDays(input.weekStart, 4);
  if (input.sendStartDay && input.sendStartDay > weekEnd) return out(`Starts ${dayLabel(input.sendStartDay)}, after this week`);
  const days = scopeDays(input.weekStart, input.sendStartDay).map((d) => {
    const before = Boolean(input.sendStartDay && d.day < input.sendStartDay);
    const choice = before ? undefined : input.choices?.[d.day];
    const sending = before ? false : choice ?? d.sending;
    const why = sending ? null : before ? "before the start" : choice === false ? "turned off" : (d.reason ?? "off");
    return { day: d.day, sending, why };
  });
  const sending = days.filter((d) => d.sending).length;
  const offText = days
    .filter((d) => !d.sending)
    .map((d) => `${dayShort(d.day)} ${d.why}`)
    .join(", ");
  if (sending === 0) return out(`Every day off: ${offText}`);
  return { sending: true, days: sending, reason: `${sending} ${sending === 1 ? "day" : "days"}${offText ? ` (off: ${offText})` : ""}` };
}

/**
 * Step 3's Soft Launch forecast (CEO, 2026-12-11): a client whose Send Day 11 falls in the week and
 * whose Go Live isn't approved yet is planned at full pace from day 11 (the CEO approves Go Live on
 * the day-10 email). Returns that day, or null (approved already, no Soft Launch, or day 11 not in
 * the week, or day 10 already over without approval: planGate's rule). The real caps stay at the Soft Launch pace until approval: step 17 loads only those.
 */
export function goLiveForecastFrom(input: {
  start: string | null;
  settings: Pick<LiveSettings, "ramp"> & { full_pace_from?: string | null };
  weekStart: string;
  holds?: SendDayHolds | null;
  /** Today (the client's time zone). Past its Send Day 10 without approval: held at 15, no forecast (live.ts planGate's rule). */
  today?: string | null;
}): string | null {
  if (!input.start || input.settings.full_pace_from) return null;
  const days = softLaunchDays(input.settings);
  if (days === 0) return null;
  if (input.today && input.today > nthSendingDay(input.start, days, input.holds)) return null;
  const first = nthSendingDay(input.start, days + 1, input.holds);
  return first >= input.weekStart && first <= addDays(input.weekStart, 4) ? first : null;
}

/** The settings the week is planned with: Go Live assumed from `from` (goLiveForecastFrom), else as they are. */
export function forecastSettings<T extends PaceGate>(settings: T, from: string | null): T {
  return from ? { ...settings, full_pace_from: from } : settings;
}

/** Step 3's hover on a day planned at full pace before Go Live is approved. */
export const goLiveForecastHint = (cap: number) => `${cap} from day 11 once Go Live is approved on the day-10 email`;

/**
 * Step 17's per-day push cap (CEO, 2026-12-11): the week is planned at step 3's numbers, but a day
 * whose full pace waits for Go Live (on or after `forecastFrom`) is loaded only up to its real room
 * (`realRoom`: the plan's new-lead slots at the real cap, 15). `days`: the planned day of each lead
 * to push, in order (plannedDays up to To add). `push`: the days that go now, in order; `wait`: the
 * slots left for the evening push once Go Live is approved (it fills each day up to 30 then).
 */
export function goLivePushSplit(input: { days: readonly string[]; realRoom: Record<string, number>; forecastFrom: string | null }): { push: string[]; wait: string[] } {
  if (!input.forecastFrom) return { push: [...input.days], wait: [] };
  const push: string[] = [];
  const wait: string[] = [];
  const taken = new Map<string, number>();
  for (const d of input.days) {
    if (d < input.forecastFrom) {
      push.push(d);
      continue;
    }
    const n = taken.get(d) ?? 0;
    if (n < Math.max(0, input.realRoom[d] ?? 0)) {
      push.push(d);
      taken.set(d, n + 1);
    } else wait.push(d);
  }
  return { push, wait };
}

/**
 * Step 3: one client's day as the table shows it. `cap` is the pace that day would have if it sends.
 * `locked`: before the campaign's start (it can't send). `tooLate`: its leads are already loaded
 * (dayTooLate), so it can't be changed any more.
 */
export type PaceCell = {
  day: string;
  cap: number;
  /** At the Soft Launch pace (the client's first 10 sending days; not Instantly's warm-up). Kept under its old name for stored weeks. */
  warmup: boolean;
  /** "Soft Launch · day 7 of 10". */
  paceHint?: string | null;
  /** Planned at full pace from day 11 before Go Live is approved (goLiveForecastFrom); `paceHint` says so. */
  forecast?: boolean;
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
 * closes or at the weekend). Its leads are loaded, and the Send Day Guard may already have run.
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

/**
 * Totals over checked cells: per client, per day, and the grand total. `confirmed`: step 3 is
 * confirmed, so a too-late day's stored choice is the one in force. `thisWeek`: War Room → This
 * Week's choices, which win over step 3's (a day before the start still can't send).
 */
export function paceTotals(rows: { clientId: string; cells: PaceCell[] }[], choices: DayChoices, confirmed = false, thisWeek: DayChoices = {}) {
  const perClient: Record<string, number> = {};
  const perDay: Record<string, number> = {};
  let total = 0;
  for (const row of rows) {
    let sum = 0;
    for (const c of row.cells) {
      const choice = choices[row.clientId]?.[c.day];
      const set = thisWeek[row.clientId]?.[c.day];
      if (!(set !== undefined && !c.locked ? set : isChecked(c, choice, confirmed ? choice : undefined))) continue;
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
export function reconcileLeads(input: { instantly: string[]; rupert: string[]; oldAddresses?: Record<string, string>; cap?: number }) {
  const norm = (list: string[]) => new Set(list.map((e) => e.trim().toLowerCase()).filter(Boolean));
  const inst = norm(input.instantly);
  const rup = norm(input.rupert);
  const old = new Map(Object.entries(input.oldAddresses ?? {}).map(([e, p]) => [e.trim().toLowerCase(), p]));
  const extra = Array.from(inst).filter((e) => !rup.has(e)).sort();
  // An earlier address of a contact whose address changed after a bounce: bookkeeping, nothing to do.
  const oldAddress = extra.filter((e) => old.has(e)).map((email) => ({ email, person: old.get(email) ?? "" }));
  const onlyInstantly = extra.filter((e) => !old.has(e));
  const onlyRupert = Array.from(rup).filter((e) => !inst.has(e)).sort();
  const cap = input.cap ?? 20;
  return {
    matches: onlyInstantly.length === 0 && onlyRupert.length === 0,
    instantlyCount: inst.size,
    rupertCount: rup.size,
    onlyInstantly: { count: onlyInstantly.length, sample: onlyInstantly.slice(0, cap) },
    onlyRupert: { count: onlyRupert.length, sample: onlyRupert.slice(0, cap) },
    oldAddresses: { count: oldAddress.length, sample: oldAddress.slice(0, cap) },
  };
}

/** What a contact needs, for whether it still sends (Already loaded) and whether Sync may reset it. */
export type LoadedContact = {
  id: string;
  person: { name: string; email: string };
  pushed_at: string | null;
  sent_at: string | null;
  bounced_at: string | null;
  replied_at: string | null;
  sequence_stopped_at: string | null;
  fund_stopped_at: string | null;
  unsubscribed_at: string | null;
};

/** Pushed, first email not gone, and nothing has stopped it (a reply, its fund's reply, a bounce, an unsubscribe, a stop). */
export const pushedUnstopped = (m: LoadedContact) =>
  Boolean(m.pushed_at) && !m.sent_at && !m.bounced_at && !m.replied_at && !m.sequence_stopped_at && !m.fund_stopped_at && !m.unsubscribed_at;

/**
 * Step 5's "Already loaded": the contacts that will really still send. Pushed, unsent, not stopped,
 * and (when Instantly's leads were read: `inInstantly`, lower-cased) present in Instantly. Null: not
 * read, so Rupert's record alone (minus the stopped ones).
 */
export function stillLoaded<T extends LoadedContact>(messages: T[], inInstantly: Set<string> | null): T[] {
  return messages.filter((m) => pushedUnstopped(m) && (!inInstantly || inInstantly.has(m.person.email.trim().toLowerCase())));
}

/**
 * The contacts Sync may put back in the queue: pushed, unsent, not stopped, absent from Instantly
 * (read just now), and with no email_sent event logged for their address (`sentEmails`, lower-cased).
 */
export function syncCandidates<T extends LoadedContact>(messages: T[], inInstantly: Set<string>, sentEmails: Set<string>): T[] {
  return messages.filter((m) => {
    const email = m.person.email.trim().toLowerCase();
    return pushedUnstopped(m) && Boolean(email) && !inInstantly.has(email) && !sentEmails.has(email);
  });
}

/** Step 5's cell for one client: a mismatch is a watch (amber), never a problem. */
export function loadedCell(input: { loadedNotEmailed: number; inInstantly: number | null; reconcile: ReturnType<typeof reconcileLeads> | null; error?: string | null; testMode?: boolean }): Cell {
  const head = `${input.loadedNotEmailed} loaded and not yet emailed: they take the week's first slots.`;
  if (input.inInstantly == null || !input.reconcile) return cell("watch", String(input.loadedNotEmailed), `${head} Instantly's leads couldn't be read${input.error ? `: ${input.error}` : "."}`);
  if (input.testMode) return cell("ok", String(input.loadedNotEmailed), `${head} Test mode: addresses are test aliases, not compared.`);
  const r = input.reconcile;
  const old = r.oldAddresses?.count ? ` ${r.oldAddresses.count} old address${r.oldAddresses.count === 1 ? "" : "es"} of bounced contacts: nothing to do.` : "";
  if (r.matches) return cell("ok", String(input.loadedNotEmailed), `${head} ${input.inInstantly} leads in Instantly, matching Rupert's record.${old}`);
  return cell(
    "watch",
    String(input.loadedNotEmailed),
    `${head} Doesn't match Rupert's record: ${r.onlyInstantly.count} in Instantly but not in Rupert, ${r.onlyRupert.count} in Rupert but not in Instantly (see the detail).${old}`,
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
  if (row.swapState === "out") return { label: "Not verified", tone: "error", detail: row.reason };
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

/**
 * One client's Email verification panel (CEO, 2026-12-06: "swapped" is not inside "verified" any
 * more). Ready = verified as listed + swapped + replaced, against the target (To add + spares).
 */
export function verifySummary(rows: LeadRow[], target: number) {
  const done = rows.length > 0 && !rows.some(pendingIn);
  const p = leadPrep(rows, { target });
  return { done, total: p.listed, target, ready: p.ready, asListed: p.asListed, swapped: p.swapped, replaced: p.replaced, toReplace: p.toReplace, errors: p.errors };
}

/** "Ready 33 of 38 · verified as listed 29 · swapped 4 · to replace 5" (the collapsed panel and the cell). */
export function verifyLine(sum: { ready: number; target: number; asListed: number; swapped: number; replaced: number; toReplace: number }) {
  return `Ready ${sum.ready} of ${sum.target} · verified as listed ${sum.asListed} · swapped ${sum.swapped}${sum.replaced ? ` · replaced ${sum.replaced}` : ""} · to replace ${sum.toReplace}`;
}

/**
 * Step 8's cell for one client: still going; errors to retry (a watch); or done. A lead to replace is
 * not red here: it is the next step's work (Replacements). `target`: To add + spares.
 */
export function verifyCell(rows: LeadRow[], target: number): Cell {
  if (rows.length === 0) return cell("na", "None", "No lead to verify: nothing to add this week.");
  const sum = verifySummary(rows, target);
  const line = `${verifyLine(sum)}.`;
  if (!sum.done) return cell("pending", `${rows.filter((r) => r.verifiedBefore || !pendingIn(r)).length} / ${rows.length}`, `Verifying: ${line}`);
  if (sum.errors) return cell("watch", `Ready ${sum.ready} / ${target}`, `${line} ${sum.errors} couldn't be checked: Retry failed.`);
  return cell("ok", `Ready ${sum.ready} / ${target}`, sum.toReplace ? `${line} Next: Replacements.` : line);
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

// ---------------------------------------------------------------------------
// Replacements (CEO, 2026-12-06): "Spares are on top of the required and verified." The week's target
// is To add + spares, all verified. A lead that ends not verified (no one else at its fund to Swap in)
// is replaced by the next investor in the pipeline, checked the same way, until the target is ready
// or the pipeline runs out.

/** The internal id of Replacements: new (9 and 10 are retired ids and never reused). Shown after Email verification. */
export const REPLACE_STEP = 20;

type RowEnd = "pending" | "ready" | "failed" | "error" | "gone" | "unchecked";

/** A lead that ended failed: no one at its fund could be Swapped in (or the one Swapped in failed). */
const endedFailed = (r: LeadRow) => r.swapState === "out" || (r.swapState === "swapped" && r.replacement?.pass === false);

function rowEnd(r: LeadRow, pushed?: ReadonlySet<string>): RowEnd {
  if (pendingIn(r)) return "pending";
  if (endedVerified(r)) return "ready";
  if (endedFailed(r)) return "failed";
  const gone = r.webState === "gone" || r.hunterState === "gone" || r.swapState === "gone";
  // A lead the nightly push sent meanwhile ("Already in Instantly"): it is in this week, so it counts as ready.
  if (gone && pushed?.has(r.messageId)) return "ready";
  if (gone) return "gone";
  if (r.webState === "error" || r.hunterState === "error" || r.swapState === "error") return "error";
  return "unchecked";
}

export const isReplacementRow = (r: Pick<LeadRow, "kind" | "replacesMessageId">) => r.kind === "replacement" || Boolean(r.replacesMessageId);

/** What one listed place ended as, following its replacements. */
export type SlotEnd = "asListed" | "swapped" | "replaced" | "toReplace" | "notReplaced" | "checking" | "error" | "gone";

export type LeadPrep = {
  /** Places on step 7's list. */
  listed: number;
  target: number;
  asListed: number;
  swapped: number;
  replaced: number;
  /** Ready = verified as listed + swapped + replaced. */
  ready: number;
  /** Ended not verified and still needed: Replacements' work. */
  toReplace: number;
  /** Ended not verified, and the pipeline had no one left. */
  notReplaced: number;
  /** Still being checked (the listed lead or its replacement). */
  checking: number;
  errors: number;
  gone: number;
  /** Target − Ready, never below 0. */
  shortBy: number;
  /** The failed lead at the end of each place to replace (its message id), in list order: what the next replacement replaces. */
  need: string[];
  /** Each listed lead's place: how it ended. */
  slots: Record<string, SlotEnd>;
};

/**
 * The lead-prep count for one client: each place on step 7's list, followed through its replacements
 * (a replacement that fails is replaced in turn). `pushed`: message ids already in Instantly (a lead
 * the nightly push took meanwhile counts as ready). `exhausted`: the pipeline had no one left, so a
 * place still failed is "not replaced" instead of "to replace".
 */
export function leadPrep(rows: LeadRow[], opts: { target: number; exhausted?: boolean; pushed?: ReadonlySet<string> }): LeadPrep {
  const listed = rows.filter((r) => !isReplacementRow(r)).sort((a, b) => a.position - b.position);
  const replacementOf = new Map<string, LeadRow>();
  for (const r of rows) if (isReplacementRow(r) && r.replacesMessageId) replacementOf.set(r.replacesMessageId, r);
  const counts = { asListed: 0, swapped: 0, replaced: 0, checking: 0, errors: 0, gone: 0 };
  const tails: string[] = [];
  const slots: Record<string, SlotEnd> = {};
  for (const first of listed) {
    let cur = first;
    let end: SlotEnd = "gone";
    const seen = new Set<string>();
    for (;;) {
      seen.add(cur.messageId);
      const e = rowEnd(cur, opts.pushed);
      const isFirst = cur === first;
      if (e === "ready") end = isFirst ? (cur.swapState === "swapped" ? "swapped" : "asListed") : "replaced";
      else if (e === "pending") end = "checking";
      else if (e === "error") end = "error";
      else if (e === "gone" || e === "unchecked") end = e === "gone" ? "gone" : "checking";
      else {
        const next = replacementOf.get(cur.messageId);
        if (next && !seen.has(next.messageId)) {
          cur = next;
          continue;
        }
        end = "toReplace";
        tails.push(cur.messageId);
      }
      break;
    }
    slots[first.messageId] = end;
    if (end === "asListed") counts.asListed += 1;
    else if (end === "swapped") counts.swapped += 1;
    else if (end === "replaced") counts.replaced += 1;
    else if (end === "checking") counts.checking += 1;
    else if (end === "error") counts.errors += 1;
    else if (end === "gone") counts.gone += 1;
  }
  const ready = counts.asListed + counts.swapped + counts.replaced;
  // Only as many as the target still needs (a place still being checked may yet pass).
  const room = Math.max(0, opts.target - ready - counts.checking);
  const need = tails.slice(0, room);
  for (const id of Object.keys(slots)) if (slots[id] === "toReplace" && opts.exhausted) slots[id] = "notReplaced";
  return {
    listed: listed.length,
    target: opts.target,
    ...counts,
    ready,
    toReplace: opts.exhausted ? 0 : need.length,
    notReplaced: opts.exhausted ? need.length : 0,
    shortBy: Math.max(0, opts.target - ready),
    need: opts.exhausted ? [] : need,
    slots,
  };
}

/**
 * The next investors in the pipeline for the leads to replace, in the queue's order (dripQueue, the
 * order the list came from): never one already on the week's list (or a replacement), one already in
 * Instantly, a Swap's replacement for a listed lead, or an address already on the list. `exhausted`:
 * fewer were left than needed.
 */
export function pickReplacements<T extends { id: string; pushed_at?: string | null; replaces_message_id?: string | null; person?: { email: string } }>(input: {
  queue: T[];
  /** Every message id on the week's list (listed and replacements). */
  taken: ReadonlySet<string>;
  /** Addresses on the week's list, lower case. */
  takenEmails?: ReadonlySet<string>;
  /** The failed leads to replace, in order (LeadPrep.need). */
  need: string[];
  /** Fund domains that refuse our senders (firm-block.ts): never taken. */
  blockedDomains?: ReadonlySet<string>;
}): { pairs: { replaces: string; lead: T }[]; exhausted: boolean } {
  const pairs: { replaces: string; lead: T }[] = [];
  const used = new Set<string>();
  for (const m of input.queue) {
    if (pairs.length >= input.need.length) break;
    if (input.taken.has(m.id) || used.has(m.id) || m.pushed_at) continue;
    if (m.replaces_message_id && input.taken.has(m.replaces_message_id)) continue;
    const email = m.person?.email.trim().toLowerCase() ?? "";
    if (email && input.takenEmails?.has(email)) continue;
    if (email && input.blockedDomains?.has(email.split("@")[1] ?? "")) continue;
    used.add(m.id);
    pairs.push({ replaces: input.need[pairs.length], lead: m });
  }
  return { pairs, exhausted: pairs.length < input.need.length };
}

export type FundNotReached = { fund: string; person: string; reason: string };

/**
 * Funds this week won't reach: a lead (listed or a replacement) ended not verified with no one else at
 * its fund to Swap in, and no one at that fund is ready this week. A fund reached through a Swap is
 * not listed. One line per fund.
 */
export function fundsNotReached(rows: LeadRow[]): FundNotReached[] {
  const key = (f: string) => f.trim().toLowerCase();
  const reached = new Set(rows.filter(endedVerified).map((r) => key(r.fund)));
  const out = new Map<string, FundNotReached>();
  for (const r of [...rows].sort((a, b) => a.position - b.position)) {
    if (!endedFailed(r) || reached.has(key(r.fund)) || out.has(key(r.fund))) continue;
    out.set(key(r.fund), { fund: r.fund, person: r.person, reason: r.reason ?? "Not verified." });
  }
  return Array.from(out.values());
}

export type PrepClient = { id: string; target: number; exhausted: boolean };

/** Replacements is complete when no active lead waits in a check and no active client still needs one the pipeline could give. */
export function replaceComplete(rows: LeadRow[], clients: PrepClient[], held: string[] = [], scope?: string[]) {
  if (!verifyComplete(rows, held, scope)) return false;
  return clients
    .filter((c) => !held.includes(c.id) && (!scope || scope.includes(c.id)))
    .every((c) => c.exhausted || leadPrep(rows.filter((r) => r.clientId === c.id), { target: c.target }).need.length === 0);
}

/**
 * The lead-prep cell (Replacements and Final list): short of To add is a problem; under the target
 * (spares short) a watch. `toAdd` 0: nothing to add.
 */
export function prepCell(p: LeadPrep, toAdd: number, opts: { replacing?: boolean; accepted?: Acceptance | null } = {}): Cell {
  const spares = Math.max(0, p.target - toAdd);
  const line = `Ready ${p.ready} of ${p.target} (To add ${toAdd} + ${spares} spares): verified as listed ${p.asListed}, swapped ${p.swapped}, replaced ${p.replaced}.`;
  if (opts.replacing && (p.checking || p.toReplace)) return cell("pending", `${p.ready} / ${p.target}`, `Replacing: ${line}`);
  if (toAdd === 0) return cell("na", "None to add", "The week is already full: nothing to add.");
  const left = p.notReplaced ? ` ${p.notReplaced} not replaced: the pipeline has no one left.` : p.toReplace ? ` ${p.toReplace} still to replace.` : "";
  const errors = p.errors ? ` ${p.errors} couldn't be checked: Retry failed.` : "";
  if (p.ready < toAdd) return shortCell(toAdd - p.ready, `${line} Short of To add by ${toAdd - p.ready}.${left}${errors}`, "Approve more investors, or turn its days off in step 3.", opts.accepted);
  if (p.ready < p.target) return cell("watch", `${p.ready} / ${p.target}`, `${line} ${p.target - p.ready} spare${p.target - p.ready === 1 ? "" : "s"} short.${left}${errors}`);
  if (p.errors) return cell("watch", `${p.ready} / ${p.target}`, `${line}${errors}`);
  return cell("ok", `${p.ready} / ${p.target}`, line);
}

/** Replacements' cell: "Nothing to replace" when no lead needed one; else the lead-prep cell. */
export function replaceCell(rows: LeadRow[], input: { toAdd: number; target: number; exhausted: boolean; accepted?: Acceptance | null }): Cell {
  const p = leadPrep(rows, { target: input.target, exhausted: input.exhausted });
  const replacing = !input.exhausted && (rows.some((r) => isReplacementRow(r) && pendingIn(r)) || p.toReplace > 0);
  if (!rows.some(isReplacementRow) && p.toReplace === 0 && p.notReplaced === 0 && !replacing) {
    const base = prepCell(p, input.toAdd, { accepted: input.accepted });
    return base.state === "ok" || base.state === "na" ? cell(base.state, "Nothing to replace", `Nothing to replace. ${base.detail}`) : base;
  }
  return prepCell(p, input.toAdd, { replacing, accepted: input.accepted });
}

/** The Final list table's row for one client (one row per client, plus a totals row). */
export type FinalRow = {
  toAdd: number; spares: number; target: number; asListed: number; swapped: number; replaced: number; ready: number; shortBy: number;
  /** Earlier steps' numbers (steps 4, 5, 7), absent when that step's stored data lacks them. */
  emails?: number; followups?: number; slots?: number; alreadyLoaded?: number; verifiedBefore?: number; checked?: number; notReplaced?: number;
};

/** The summary's numbers from a client's stored earlier steps: only the ones present are set. */
export function finalExtras(stored: Record<string, { data?: unknown }> | undefined): Pick<FinalRow, "emails" | "followups" | "slots" | "alreadyLoaded" | "verifiedBefore" | "checked"> {
  const n = (step: number, k: string): number | undefined => {
    const v = (stored?.[stepKey(step)]?.data as Record<string, unknown> | undefined)?.[k];
    return typeof v === "number" && Number.isFinite(v) ? v : undefined;
  };
  const out: ReturnType<typeof finalExtras> = {};
  const set = (k: keyof typeof out, v: number | undefined) => { if (v !== undefined) out[k] = v; };
  set("emails", n(4, "totalSends"));
  set("followups", n(4, "followups"));
  set("slots", n(4, "slots"));
  set("alreadyLoaded", n(5, "alreadyLoaded"));
  set("verifiedBefore", n(7, "verifiedBefore"));
  set("checked", n(7, "toCheck"));
  return out;
}

export function finalRow(p: LeadPrep, toAdd: number): FinalRow {
  return { toAdd, spares: Math.max(0, p.target - toAdd), target: p.target, asListed: p.asListed, swapped: p.swapped, replaced: p.replaced, ready: p.ready, shortBy: p.shortBy };
}

export function finalTotals(rows: FinalRow[]): FinalRow {
  const sum = (k: keyof FinalRow) => rows.reduce((n, r) => n + (r[k] ?? 0), 0);
  return { toAdd: sum("toAdd"), spares: sum("spares"), target: sum("target"), asListed: sum("asListed"), swapped: sum("swapped"), replaced: sum("replaced"), ready: sum("ready"), shortBy: sum("shortBy") };
}

/** The most replacements one client can get in a week: half its listed leads, at least 5. Past it the client reads as not replaced. */
export function replacementCap(listed: number) {
  return Math.max(5, Math.ceil(Math.max(0, listed) / 2));
}

/** A bounce rate as shown in the bounce step: "2.1%", with its counts. Null when nothing was sent. */
export type BounceKpi = { sent: number; bounced: number; rate: string } | null;

/** "3 of 140 …" out of a War Room cell's detail (bounced of sent in the 7-day cell; delivered of sent in the since-launch one). */
export function countsIn(detail: string | null | undefined): { a: number; of: number } | null {
  const m = /(\d[\d,]*) of (\d[\d,]*)/.exec(detail ?? "");
  if (!m) return null;
  const a = Number(m[1].replace(/,/g, ""));
  const of = Number(m[2].replace(/,/g, ""));
  return Number.isFinite(a) && Number.isFinite(of) ? { a, of } : null;
}

export function bounceKpi(sent: number, bounced: number): BounceKpi {
  if (!(sent > 0)) return null;
  return { sent, bounced, rate: `${((bounced / sent) * 100).toFixed(1)}%` };
}

/** The bounce step's two numbers: the last 7 days, and every email since launch. */
export function bounceKpis(recentDetail: string | null | undefined, deliveryDetail: string | null | undefined): { recent: BounceKpi; total: BounceKpi } {
  const r = countsIn(recentDetail);
  const d = countsIn(deliveryDetail);
  return { recent: r ? bounceKpi(r.of, r.a) : null, total: d ? bounceKpi(d.of, d.of - d.a) : null };
}
