// Stop Campaign: the reasons a client or Rupert can give, and how a stop
// reads afterwards. Pure module: the pages load it in the browser too.

export const STOP_REASONS = [
  { id: "explain_later", label: "Stop now, I'll explain later" },
  { id: "round_closed", label: "The round is closed or closing" },
  { id: "change_needed", label: "I need to change the emails or the list" },
  { id: "reply_problem", label: "A problem with a reply or an investor" },
  { id: "other", label: "Other" },
] as const;

export type StopReason = (typeof STOP_REASONS)[number]["id"];
export type StoppedBy = "client" | "admin";

export const STOP_NOTE_MAX = 1000;
/** The first option: for someone who wants it stopped this second and will explain afterwards. */
export const DEFAULT_STOP_REASON: StopReason = "explain_later";

export function isStopReason(value: unknown): value is StopReason {
  return STOP_REASONS.some((reason) => reason.id === value);
}

export function stopReasonLabel(id: string | null | undefined) {
  return STOP_REASONS.find((reason) => reason.id === id)?.label ?? "No reason given";
}

/** The reason and note as given, checked. "Other" needs a few words; every other reason stands on its own. */
export function checkStop(input: { reason: unknown; note: unknown }): { ok: true; reason: StopReason; note: string } | { ok: false; error: string } {
  if (!isStopReason(input.reason)) return { ok: false, error: "Choose a reason." };
  const note = String(input.note ?? "").trim();
  if (note.length > STOP_NOTE_MAX) return { ok: false, error: `Keep the note under ${STOP_NOTE_MAX} characters.` };
  if (input.reason === "other" && !note) return { ok: false, error: "Add a few words on why, or choose another reason." };
  return { ok: true, reason: input.reason, note };
}

/** A stop in words, for Rupert's email and the pages: the reason, then what they wrote. */
export function stopDetails(stop: { reason: string | null; note: string | null }) {
  const lines = [`Reason: ${stopReasonLabel(stop.reason)}.`];
  if (stop.note?.trim()) lines.push(`They wrote: ${stop.note.trim()}`);
  return lines.join("\n");
}

/** The campaign is sending: live and not stopped. A federal-holiday pause still counts as running. */
export function campaignRunning(live: { liveAt: string | null; pausedAt: string | null }) {
  return Boolean(live.liveAt) && !live.pausedAt;
}
