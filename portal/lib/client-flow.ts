// The steps of the admin client page, from the Statement of Work to Go Live:
// one row on top of the page, one step open below it. Each step shows one or
// more of the page's work panels (lib/step-order.ts). Pure module: it only
// groups the panels and reads their state; whose turn a panel is still comes
// from the Turn Engine (lib/onboarding.ts, lib/setup.ts).

import type { StepState } from "./step-order.ts";

export type FlowStepId =
  | "sow"
  | "service_order"
  | "nda"
  | "intake"
  | "narrative"
  | "investor_list"
  | "email_copy"
  | "campaign"
  | "go_live";

/**
 * - "done"
 * - "admin":  Rupert's move
 * - "client": waiting on the client
 * - "closed": not reachable yet
 */
export type FlowState = "done" | "admin" | "client" | "closed";

export type FlowStepDefinition = {
  id: FlowStepId;
  /** Short: the row has nine of these. */
  label: string;
  /** The keys of the work panels this step shows, in order. */
  panels: string[];
};

export const FLOW_STEPS: FlowStepDefinition[] = [
  { id: "sow", label: "SOW", panels: ["sow"] },
  { id: "service_order", label: "Service Order", panels: ["service_order"] },
  { id: "nda", label: "NDA", panels: ["nda"] },
  { id: "intake", label: "Intake", panels: ["intake", "materials"] },
  { id: "narrative", label: "Narrative", panels: ["brief", "framing"] },
  { id: "investor_list", label: "Investor List", panels: ["investor_list"] },
  { id: "email_copy", label: "Email Copy", panels: ["email_copy"] },
  { id: "campaign", label: "Campaign", panels: ["core_contacts", "campaign"] },
  { id: "go_live", label: "Go Live", panels: ["go_live"] },
];

export function isFlowStepId(value: unknown): value is FlowStepId {
  return typeof value === "string" && FLOW_STEPS.some((step) => step.id === value);
}

/** The step a work panel belongs to. */
export function flowStepOf(panelKey: string): FlowStepId | null {
  return FLOW_STEPS.find((step) => step.panels.includes(panelKey))?.id ?? null;
}

/** A step's panels, in the step's own order. */
export function panelsOf<T extends StepState>(step: FlowStepDefinition, panels: T[]): T[] {
  return step.panels.map((key) => panels.find((panel) => panel.key === key)).filter((panel): panel is T => Boolean(panel));
}

/**
 * A step's state from its panels: done when every panel it has is done;
 * otherwise Rupert's move if any open panel is his, then the client's; and
 * closed when nothing in it can move yet (or it has no panel at all).
 */
export function flowState(panels: StepState[]): FlowState {
  if (panels.length === 0) return "closed";
  const pending = panels.filter((panel) => !panel.done);
  if (pending.length === 0) return "done";
  if (pending.some((panel) => panel.turn === "admin")) return "admin";
  if (pending.some((panel) => panel.turn === "client")) return "client";
  return "closed";
}

/**
 * The step the page opens on: the pinned one (Go Live while the client is
 * live: the daily controls), else the one holding the page's current panel
 * (arrangeSteps), else the last step that has anything to show.
 */
export function defaultFlowStep(
  steps: { id: FlowStepId; hasPanels: boolean }[],
  currentPanelKey: string | null,
  pinnedPanelKey: string | null = null,
): FlowStepId {
  const fromPinned = pinnedPanelKey ? flowStepOf(pinnedPanelKey) : null;
  if (fromPinned) return fromPinned;
  const fromCurrent = currentPanelKey ? flowStepOf(currentPanelKey) : null;
  if (fromCurrent) return fromCurrent;
  const shown = steps.filter((step) => step.hasPanels);
  return shown[shown.length - 1]?.id ?? "sow";
}

/** Whole days since a moment; null without one. Never negative. */
export function daysSince(since: string | null | undefined, now: number): number | null {
  if (!since) return null;
  const at = Date.parse(since);
  if (Number.isNaN(at)) return null;
  return Math.max(0, Math.floor((now - at) / 86_400_000));
}

/** The few words behind a step's icon (its tooltip, and what a screen reader says). */
export function flowHint(state: FlowState, facts: { days?: number | null; doneOn?: string | null } = {}): string {
  const days = facts.days ?? null;
  const waited = days === null ? "" : days === 0 ? " · today" : ` · ${days} ${days === 1 ? "day" : "days"}`;
  if (state === "done") return facts.doneOn ? `Done · ${facts.doneOn}` : "Done";
  if (state === "admin") return `Your move${waited}`;
  if (state === "client") return `With the client${waited}`;
  return "Not open yet";
}
