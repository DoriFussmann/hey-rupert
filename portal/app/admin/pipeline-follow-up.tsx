"use client";

import { useEffect, useId, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { savePipeline, snoozePipeline } from "@/app/admin/pipeline-actions";
import { addDays, type FollowUpView, type PersonRef } from "@/lib/pipeline/core";

export type { FollowUpView } from "@/lib/pipeline/core";

const primary = "rounded-md bg-primary px-md py-sm text-body-sm text-white transition-colors duration-hover hover:bg-primary-hover disabled:opacity-40";
const secondary = "rounded-md border border-border bg-surface px-md py-sm text-body-sm text-secondary transition-colors duration-hover hover:text-heading disabled:opacity-40";
const rowButton = "whitespace-nowrap rounded-md border border-border bg-surface px-sm py-xs text-body-sm text-secondary transition-colors duration-hover hover:text-heading disabled:opacity-40";
const chip = "rounded-full border border-border bg-surface px-sm py-xs text-body-sm text-secondary transition-colors duration-hover hover:text-heading disabled:opacity-40";
const label = "text-label uppercase tracking-label text-muted";
const field = "mt-xs w-full rounded-md border border-border bg-background px-sm py-sm text-body-sm text-body outline-none";

const QUICK_DAYS: { label: string; days: number }[] = [
  { label: "Tomorrow", days: 1 },
  { label: "3 Days", days: 3 },
  { label: "1 Week", days: 7 },
  { label: "2 Weeks", days: 14 },
  { label: "1 Month", days: 30 },
];

/**
 * The form for one person: what happened (a note), the next step and the day
 * to follow up, with their log underneath. A follow-up that is due opens with
 * the day empty, so saving means choosing the next one.
 */
export function FollowUpEditor({ view, onSaved, onCancel }: { view: FollowUpView; onSaved?: () => void; onCancel?: () => void }) {
  const router = useRouter();
  const due = view.state.kind === "due";
  const [note, setNote] = useState("");
  const [nextStep, setNextStep] = useState(view.nextStep);
  const [dueOn, setDueOn] = useState(due ? "" : view.dueOn ?? "");
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  function save() {
    setError(null);
    setSaved(false);
    start(async () => {
      const r = await savePipeline(view.person, { note, nextStep, dueOn });
      if (!r.ok) return setError(r.error);
      setNote("");
      setSaved(true);
      router.refresh();
      onSaved?.();
    });
  }

  return (
    <div>
      {due ? <p className="mb-md text-body-sm text-warning">Follow-up was due {view.state.text === "Today" ? "today" : view.state.text}. Pick the next day, or leave it empty if nothing is next.</p> : null}
      <div className="grid gap-md">
        <label className="block">
          <span className={label}>Note</span>
          <textarea className={`${field} min-h-[88px]`} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What happened or what was said. Kept with its date." />
        </label>
        <label className="block">
          <span className={label}>Next step</span>
          <input className={field} value={nextStep} onChange={(e) => setNextStep(e.target.value)} placeholder="e.g. Check in after their board meeting" maxLength={500} />
        </label>
        <div>
          <label className="block max-w-[220px]">
            <span className={label}>Follow up on</span>
            <input className={field} type="date" value={dueOn} onChange={(e) => setDueOn(e.target.value)} />
          </label>
          <div className="mt-sm flex flex-wrap gap-xs">
            {QUICK_DAYS.map((quick) => (
              <button key={quick.days} type="button" className={chip} onClick={() => setDueOn(addDays(view.today, quick.days))} disabled={pending}>
                {quick.label}
              </button>
            ))}
            <button type="button" className={chip} onClick={() => setDueOn("")} disabled={pending}>
              No Date
            </button>
          </div>
        </div>
      </div>
      {error ? <p className="mt-sm text-body-sm text-error">{error}</p> : null}
      <div className="mt-md flex items-center justify-end gap-sm">
        {saved && !error ? <span className="mr-auto text-body-sm text-success">Saved.</span> : null}
        {onCancel ? (
          <button type="button" className={secondary} onClick={onCancel} disabled={pending}>
            Cancel
          </button>
        ) : null}
        <button type="button" className={primary} onClick={save} disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </button>
      </div>

      <div className="mt-lg border-t border-border pt-md">
        <h4 className={label}>Notes &amp; History</h4>
        {view.log.length === 0 ? (
          <p className="mt-sm text-body-sm text-muted">Nothing yet.</p>
        ) : (
          <ul className="mt-sm grid gap-sm">
            {view.log.map((line) => (
              <li key={line.id} className="text-body-sm">
                <p className="text-muted">{line.when}</p>
                <p className={`whitespace-pre-line ${line.kind === "note" ? "text-body" : "text-secondary"}`}>{line.text}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/**
 * The Follow Up cell of a pipeline row: the day (or "Due", or "No next step")
 * as a button that opens the form in a window.
 */
export function FollowUpCell({ view, variant = "cell" }: { view: FollowUpView; variant?: "cell" | "button" }) {
  const titleId = useId();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const tone = view.state.kind === "due" || view.state.kind === "missing" ? "text-warning" : view.state.kind === "none" ? "text-muted" : "text-body";
  const text = view.state.kind === "due" ? `Due · ${view.state.text}` : view.state.text;

  return (
    // Clicks stay here: a prospect's row opens its own Edit window on click.
    <span onClick={(e) => e.stopPropagation()}>
      {variant === "button" ? (
        <button type="button" className={rowButton} onClick={() => setOpen(true)}>
          {view.state.kind === "missing" ? "Set Next Step" : "Done / Next"}
        </button>
      ) : (
        <button
          type="button"
          className={`rounded-md border border-transparent py-xs text-left text-body-sm underline decoration-border underline-offset-4 transition-colors duration-hover hover:border-border ${tone}`}
          onClick={() => setOpen(true)}
          aria-label={`Follow-up for ${view.who}: ${text}`}
        >
          {text}
        </button>
      )}
      {open && typeof document !== "undefined"
        ? createPortal(
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-heading/40 p-md" onClick={() => setOpen(false)} role="presentation">
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                className="animate-slide-in max-h-[85vh] w-full max-w-lg overflow-auto rounded-card border border-border bg-surface px-lg py-md text-left shadow-lg"
                onClick={(e) => e.stopPropagation()}
              >
                <h3 id={titleId} className="mb-md text-h4 text-heading">
                  Follow-Up: {view.who}
                </h3>
                <FollowUpEditor view={view} onSaved={() => setOpen(false)} onCancel={() => setOpen(false)} />
              </div>
            </div>,
            document.body,
          )
        : null}
    </span>
  );
}

/** Pushes the open follow-up a week out without opening anything. */
export function SnoozeButton({ person, days = 7, label: text = "+1 Week" }: { person: PersonRef; days?: number; label?: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <span onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className={rowButton}
        disabled={pending}
        title={error ?? "Move this follow-up a week from today"}
        onClick={() =>
          start(async () => {
            const r = await snoozePipeline(person, days);
            if (!r.ok) return setError(r.error);
            setError(null);
            router.refresh();
          })
        }
      >
        {pending ? "…" : error ? "Retry" : text}
      </button>
    </span>
  );
}
