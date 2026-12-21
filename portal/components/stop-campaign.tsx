"use client";

import { useState } from "react";
import { ADMIN_STOP_REASONS, DEFAULT_STOP_REASON, STOP_NOTE_MAX, STOP_REASONS, type StopReason } from "@/lib/outreach/stop";

// The red Stop Campaign button, for the client (Live Campaign page) and for
// Rupert (Go Live panel). One click opens the reason; the second stops it.
// The first reason is "Stop now, I'll explain later", already chosen, so a
// stop in a hurry is two clicks.

const stopButton =
  "rounded-md bg-error px-md py-sm text-body-sm text-white transition-opacity duration-hover hover:opacity-90 disabled:opacity-40";
const cancelButton =
  "rounded-md border border-border bg-surface px-md py-sm text-body-sm text-secondary transition-colors duration-hover hover:text-heading disabled:opacity-40";
const field =
  "mt-xs w-full rounded-md border border-border bg-background px-sm py-sm text-body-sm text-body outline-none transition-colors duration-hover focus:border-primary";

export function StopCampaign({
  disabled,
  explain,
  onStop,
  admin = false,
}: {
  disabled?: boolean;
  /** Rupert's button: his own reasons too (a holiday break). */
  admin?: boolean;
  /** What stopping does and who restarts it, in the reader's terms. */
  explain: string;
  onStop: (input: { reason: StopReason; note: string }) => Promise<{ ok: true } | { ok: false; error: string }>;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<StopReason>(DEFAULT_STOP_REASON);
  const [note, setNote] = useState("");
  const [stopping, setStopping] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function stop() {
    setStopping(true);
    setProblem(null);
    try {
      const result = await onStop({ reason, note });
      if (!result.ok) setProblem(result.error);
      else setOpen(false);
    } catch {
      setProblem("That didn't go through. Try again.");
    } finally {
      setStopping(false);
    }
  }

  if (!open) {
    return (
      <button type="button" className={stopButton} disabled={disabled} onClick={() => setOpen(true)}>
        Stop Campaign
      </button>
    );
  }

  return (
    <div className="max-w-prose rounded-card border border-error bg-surface px-lg py-md text-body-sm">
      <p className="text-heading">Stop the campaign?</p>
      <p className="mt-xs text-secondary">{explain}</p>
      <label className="mt-md block text-secondary">
        Reason
        <select className={field} value={reason} disabled={stopping} onChange={(e) => setReason(e.target.value as StopReason)}>
          {(admin ? ADMIN_STOP_REASONS : STOP_REASONS).map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <label className="mt-sm block text-secondary">
        {reason === "other" ? "A few words on why" : reason === "holiday" ? 'When it is back ("Back Jan 4"): the client sees the day' : "Anything to add (optional)"}
        <textarea className={field} rows={3} maxLength={STOP_NOTE_MAX} value={note} disabled={stopping} onChange={(e) => setNote(e.target.value)} />
      </label>
      {problem ? (
        <p role="alert" className="mt-sm text-error">
          {problem}
        </p>
      ) : null}
      <div className="mt-md flex flex-wrap gap-sm">
        <button type="button" className={stopButton} disabled={stopping} onClick={stop}>
          {stopping ? "Stopping…" : "Stop Now"}
        </button>
        <button type="button" className={cancelButton} disabled={stopping} onClick={() => setOpen(false)}>
          Keep It Running
        </button>
      </div>
    </div>
  );
}
