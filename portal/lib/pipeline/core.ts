// Pipeline: the people Rupert is selling to, from the first email or booked
// call to a signed and paid Service Order, each with notes and one open
// follow-up. Pure module, safe in the browser and in tests: the stages, when a
// follow-up is due, and the lines of a person's log. The database side is in
// ./server.ts; the table is supabase/pipeline_items.sql.

/**
 * Whose entries these are: a prospect's row, or a clients row. A clients row
 * exists from the agreements on (the person is still a prospect until the
 * Service Order is signed and the Setup Fee paid, lib/relationship.ts). When
 * the agreements go out, a prospect's entries move to the clients row.
 */
export type PersonRef = { prospectId: string; clientId?: never } | { clientId: string; prospectId?: never };

export const personKey = (person: PersonRef) => (person.clientId ? `client:${person.clientId}` : `prospect:${person.prospectId}`);

export type PipelineItem = {
  id: string;
  prospectId: string | null;
  clientId: string | null;
  kind: "note" | "follow_up";
  /** A note's text, or a follow-up's next step. */
  body: string | null;
  /** Follow-ups: the day to get back to them, "YYYY-MM-DD". */
  dueOn: string | null;
  /** Follow-ups set by the app name the rule; null when a person set it. */
  auto: string | null;
  /** Follow-ups: when it was closed. Null while it is the open one. */
  doneAt: string | null;
  createdBy: string | null;
  createdAt: string;
};

// ---------------------------------------------------------------------------
// Stages

export const PIPELINE_STAGES = ["call_booked", "call_done", "link_sent", "lead"] as const;
export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export const STAGE_LABEL: Record<PipelineStage, string> = {
  call_booked: "Call Booked",
  call_done: "Call Done",
  link_sent: "Agreements",
  lead: "Lead",
};

export const STAGE_HINT: Record<PipelineStage, string> = {
  call_booked: "A call is coming up.",
  call_done: "Had the call. No onboarding link yet.",
  link_sent: "The agreements went out (SoW, Service Order, invoice). Not signed and paid yet, so still a prospect.",
  lead: "No call yet, or the call didn't happen.",
};

/**
 * Where a prospect stands, or null when they are out of the pipeline (not a
 * fit, or already a client: clients have their own stage). Nothing is logged
 * after a call: a call whose time has passed is a call done.
 */
export function prospectStage(prospect: { status: string; hasUpcomingCall: boolean; hadCall?: boolean }): PipelineStage | null {
  if (prospect.status === "not_a_fit" || prospect.status === "converted") return null;
  if (prospect.hasUpcomingCall) return "call_booked";
  if (prospect.status === "potential" || prospect.status === "no_show" || prospect.status === "cancelled") return "lead";
  // No call still to come: the call is behind them, so they need a next step
  // (a booking that was never confirmed lands here too, rather than waiting forever).
  return "call_done";
}

// ---------------------------------------------------------------------------
// Days

/** A "YYYY-MM-DD" date that exists, or null. */
export function cleanDay(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) return null;
  const day = value.trim();
  const date = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day ? day : null;
}

export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

const DAY_FORMAT = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const DAY_YEAR_FORMAT = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** "Mon, Jan 5" (with the year when it isn't this one) for a "YYYY-MM-DD" date. */
export function formatDay(day: string, today: string): string {
  return (day.slice(0, 4) === today.slice(0, 4) ? DAY_FORMAT : DAY_YEAR_FORMAT).format(new Date(`${day}T12:00:00Z`));
}

// ---------------------------------------------------------------------------
// Follow-ups

/** The standard nudge: this many days after the onboarding link goes out (CEO, 2026-12-15). */
export const LINK_SENT_FOLLOW_UP_DAYS = 7;

/** What a follow-up set by the app says when no next step was typed. */
export const AUTO_NEXT_STEP: Record<string, string> = {
  link_sent: "Standard nudge: has the onboarding link, hasn't signed.",
};

export function nextStepText(item: Pick<PipelineItem, "body" | "auto"> | null): string {
  if (!item) return "";
  return item.body?.trim() || (item.auto ? AUTO_NEXT_STEP[item.auto] ?? "" : "");
}

/** The person's open follow-up: the newest one not closed. */
export function openFollowUp(items: PipelineItem[]): PipelineItem | null {
  return (
    items
      .filter((item) => item.kind === "follow_up" && !item.doneAt && cleanDay(item.dueOn))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null
  );
}

export type FollowUpState =
  /** Nothing is set and something should be: nobody is left without a next step. */
  | { kind: "missing"; text: string }
  /** Nothing is set and nothing is needed: the booked call is the next step. */
  | { kind: "none"; text: string }
  | { kind: "scheduled"; day: string; text: string }
  | { kind: "due"; day: string; daysLate: number; text: string };

/**
 * What the Follow Up column says. With a call coming up, the call is the next
 * step: a follow-up day that has come waits until the call is over.
 */
export function followUpState(stage: PipelineStage, open: Pick<PipelineItem, "dueOn"> | null, today: string): FollowUpState {
  const day = cleanDay(open?.dueOn);
  if (!day) return stage === "call_booked" ? { kind: "none", text: "After the call" } : { kind: "missing", text: "No next step" };
  if (day > today || stage === "call_booked") return { kind: "scheduled", day, text: formatDay(day, today) };
  const daysLate = daysBetween(day, today);
  return { kind: "due", day, daysLate, text: daysLate === 0 ? "Today" : `${formatDay(day, today)} · ${daysLate} ${daysLate === 1 ? "day" : "days"} ago` };
}

/** On the Follow Up Today list: due, or left without a next step. */
export const needsAttention = (state: FollowUpState) => state.kind === "due" || state.kind === "missing";

/** Due first (longest overdue first), then those with no next step; ties keep their order. */
export function byUrgency<T extends { state: FollowUpState }>(rows: T[]): T[] {
  const rank = (s: FollowUpState) => (s.kind === "due" ? 0 : s.kind === "missing" ? 1 : s.kind === "scheduled" ? 2 : 3);
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const x = a.row.state;
      const y = b.row.state;
      if (rank(x) !== rank(y)) return rank(x) - rank(y);
      if ((x.kind === "due" || x.kind === "scheduled") && (y.kind === "due" || y.kind === "scheduled") && x.day !== y.day) return x.day.localeCompare(y.day);
      return a.index - b.index;
    })
    .map((entry) => entry.row);
}

/**
 * What saving the follow-up form does to the open follow-up.
 *   keep     nothing changed.
 *   close    the day was cleared: the open one is closed and nothing replaces it.
 *   replace  a new day or next step: the open one is closed and a new one is written,
 *            so the log shows each follow-up as it was set.
 */
export function followUpChange(
  open: Pick<PipelineItem, "dueOn" | "body" | "auto"> | null,
  form: { dueOn: string; nextStep: string },
): { action: "keep" } | { action: "close" } | { action: "replace"; dueOn: string; body: string | null } | { action: "error"; error: string } {
  const raw = form.dueOn.trim();
  const day = cleanDay(raw);
  const step = form.nextStep.trim().slice(0, 500);
  if (raw && !day) return { action: "error", error: "Enter a valid day to follow up." };
  if (!day) {
    if (step && step !== nextStepText(open)) return { action: "error", error: "Pick a day for the next step." };
    return open ? { action: "close" } : { action: "keep" };
  }
  // The app's own wording, left as it was, is not a typed next step.
  const body = open?.auto && !open.body?.trim() && step === nextStepText(open) ? null : step || null;
  if (open && cleanDay(open.dueOn) === day && (open.body?.trim() || null) === body) return { action: "keep" };
  return { action: "replace", dueOn: day, body };
}

/** What the follow-up form shows for one person. Dates arrive formatted from the server (../pipeline/view.ts). */
export type FollowUpView = {
  person: PersonRef;
  who: string;
  /** Today in the admin's time zone, "YYYY-MM-DD". */
  today: string;
  state: FollowUpState;
  /** The open follow-up's day and next step, when there is one. */
  dueOn: string | null;
  nextStep: string;
  log: { id: string; when: string; text: string; kind: "note" | "follow_up" }[];
};

// ---------------------------------------------------------------------------
// The log

export type LogLine = { id: string; at: string; by: string | null; kind: "note" | "follow_up"; text: string };

/** A person's entries as lines, newest first. `today` only decides whether a day shows its year. */
export function logLines(items: PipelineItem[], today: string): LogLine[] {
  return [...items]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((item) => {
      if (item.kind === "note") return { id: item.id, at: item.createdAt, by: item.createdBy, kind: "note" as const, text: item.body?.trim() ?? "" };
      const day = cleanDay(item.dueOn);
      const step = nextStepText(item);
      return {
        id: item.id,
        at: item.createdAt,
        by: item.createdBy,
        kind: "follow_up" as const,
        text: `Follow-up set for ${day ? formatDay(day, today) : "no day"}${step ? `: ${step}` : ""}`,
      };
    })
    .filter((line) => line.text);
}

/** The newest note's text, for the list. */
export function lastNote(items: PipelineItem[]): string | null {
  const notes = items.filter((item) => item.kind === "note" && item.body?.trim()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return notes[0]?.body?.trim() ?? null;
}

/** Each person's entries, keyed by personKey. */
export function groupByPerson(items: PipelineItem[]): Map<string, PipelineItem[]> {
  const map = new Map<string, PipelineItem[]>();
  for (const item of items) {
    const key = item.clientId ? `client:${item.clientId}` : `prospect:${item.prospectId}`;
    const list = map.get(key);
    if (list) list.push(item);
    else map.set(key, [item]);
  }
  return map;
}

// ---------------------------------------------------------------------------
// Last interaction

/**
 * The latest of the moments we were in touch with a person (a call held, a
 * note, an email, their own activity), as an ISO time, or null when none is
 * known. Moments still ahead (a booked call) are not interactions yet.
 */
export function lastInteraction(moments: (string | null | undefined)[], nowMs: number = Date.now()): string | null {
  let latest: number | null = null;
  for (const moment of moments) {
    const at = moment ? Date.parse(moment) : NaN;
    if (Number.isNaN(at) || at > nowMs) continue;
    if (latest === null || at > latest) latest = at;
  }
  return latest === null ? null : new Date(latest).toISOString();
}
