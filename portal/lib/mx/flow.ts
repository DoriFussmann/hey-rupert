// The new engine's admin screen as four steps (CEO, 24 Dec 2026): which step
// is done, which one is next, which are locked, and one sentence saying what
// to press. Pure module: the page reads the run and hands the counts in.
//
// The engine's own steps 4 to 9 (list, conflicts, siblings, co-investors,
// waves, plan) run in one pass, so the screen shows them as one step: Step 4.

export type FlowStepId = 1 | 2 | 3 | 4;
export type FlowState = "done" | "now" | "locked";
export type FlowStep = { id: FlowStepId; title: string; purpose: string; state: FlowState; summary: string };

export type FlowInput = {
  /** mx_runs.steps, as stored. */
  steps: Partial<Record<string, { status?: string; proposed?: unknown }>>;
  /** Required profile fields still empty (Step 1 can't be confirmed while any is). */
  missing: string[];
  /** Companies proposed in Step 2 (0 before the AI has run). */
  proposed: number;
  /** Comparables confirmed in Step 2. */
  comparables: number;
  /** Confirmed comparables whose rounds have not been researched yet. */
  left: number;
  /** Rounds found by the Step 3 research so far. */
  rounds: number;
  /** Whether Step 4 has been run at least once. */
  built: boolean;
  /** Funds on the list. */
  onList: number;
};

export type Flow = {
  steps: FlowStep[];
  /** The step to work on, or null when all four are done. */
  current: FlowStepId | null;
  /** One sentence: what to do now. */
  next: string;
};

export const FLOW_TITLES: Record<FlowStepId, { title: string; purpose: string }> = {
  1: { title: "Profile", purpose: "What the engine knows about the client. Check it, fix it, confirm it." },
  2: { title: "Comparables", purpose: "Companies like the client. Their investors are where the list starts." },
  3: { title: "Rounds", purpose: "Who funded each comparable, and who led or took a board seat." },
  4: { title: "List and Plan", purpose: "The ranked fund list in waves, sized against the sending plan: how many funds, and how long the client is live." },
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function flow(input: FlowInput): Flow {
  const confirmed = (k: string) => input.steps[k]?.status === "confirmed";
  const done: Record<FlowStepId, boolean> = {
    1: confirmed("1"),
    2: confirmed("1") && confirmed("2"),
    3: confirmed("1") && confirmed("2") && confirmed("3"),
    4: confirmed("1") && confirmed("2") && confirmed("3") && input.built,
  };
  const current = (([1, 2, 3, 4] as FlowStepId[]).find((id) => !done[id]) ?? null) as FlowStepId | null;

  const summary: Record<FlowStepId, string> = {
    1: done[1] ? "Confirmed" : input.missing.length ? `Missing: ${input.missing.join(", ")}` : "Ready to confirm",
    2: done[2] ? `${plural(input.comparables, "comparable")} confirmed` : input.proposed ? `${input.proposed} proposed, not confirmed` : "Not started",
    3: done[3]
      ? "Confirmed"
      : input.rounds || (done[2] && input.left < input.comparables)
        ? `${input.rounds ? plural(input.rounds, "round") : "No new rounds"} found${input.left ? `, ${plural(input.left, "company", "companies")} left` : ""}`
        : "Not started",
    4: input.built ? `${plural(input.onList, "fund")} on the list` : "Not built",
  };

  let next: string;
  if (current === 1) {
    next = input.missing.length
      ? `Fill in the missing profile fields (${input.missing.join(", ")}), then press Confirm Profile.`
      : "Check the profile, then press Confirm Profile.";
  } else if (current === 2) {
    next = input.proposed
      ? `Review the ${input.proposed} proposed companies: untick any that don't belong, fix a tier if needed, then press Confirm Comparables.`
      : "Press Find Comparables. The AI searches the database and the web; it takes 1 to 2 minutes.";
  } else if (current === 3) {
    const started = input.rounds > 0 || input.left < input.comparables;
    if (!started) next = `Press Research Rounds to find who funded the ${plural(input.comparables, "comparable")}. It takes a few minutes; keep the page open.`;
    else if (input.left > 0) next = `${plural(input.left, "company", "companies")} still to research. Press Research Rounds to carry on.`;
    else if (input.rounds === 0) next = "The research found no new rounds. Press Confirm: No Rounds to Add; the list is then built from the rounds already in the Funds Database.";
    else next = `Review the ${plural(input.rounds, "round")} found, then press Confirm Rounds. That adds them to the Funds Database.`;
  } else if (current === 4) {
    next = "Set the lookalike similarity, press Recalculate to see how many funds and months it gives, then Build the List.";
  } else {
    next = `The list is built: ${plural(input.onList, "fund")}. Review it below. Nothing is sent, and the client doesn't see it.`;
  }

  const steps = ([1, 2, 3, 4] as FlowStepId[]).map((id) => ({
    id,
    ...FLOW_TITLES[id],
    state: (done[id] ? "done" : id === current ? "now" : "locked") as FlowState,
    summary: summary[id],
  }));
  return { steps, current, next };
}
