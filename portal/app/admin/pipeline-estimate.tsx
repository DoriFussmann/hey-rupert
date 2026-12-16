"use client";

import { useEffect, useId, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { saveEstimate } from "@/app/admin/pipeline-actions";
import type { PersonRef } from "@/lib/pipeline/core";
import { MIN_SCORED, QUIET_DAYS, brierText, cleanPercent, scoreSentence, type Score, type Scorecard } from "@/lib/pipeline/estimate";

const primary = "rounded-md bg-primary px-md py-sm text-body-sm text-white transition-colors duration-hover hover:bg-primary-hover disabled:opacity-40";
const secondary = "rounded-md border border-border bg-surface px-md py-sm text-body-sm text-secondary transition-colors duration-hover hover:text-heading disabled:opacity-40";
const chip = "rounded-full border border-border bg-surface px-sm py-xs text-body-sm text-secondary transition-colors duration-hover hover:text-heading disabled:opacity-40";
const label = "text-label uppercase tracking-label text-muted";
const field = "w-full rounded-md border border-border bg-background px-sm py-sm text-body-sm text-body outline-none";

const QUICK = [10, 25, 50, 75, 90];

/** What the Chance cell shows for one person; dates arrive formatted from the server. */
export type EstimateView = {
  person: PersonRef;
  who: string;
  current: number | null;
  /** Newest first. */
  history: { id: string; when: string; percent: number }[];
};

function EstimateEditor({ view, onDone }: { view: EstimateView; onDone: () => void }) {
  const router = useRouter();
  const [value, setValue] = useState(view.current === null ? "" : String(view.current));
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function save() {
    const percent = cleanPercent(value);
    if (percent === null) return setError("Enter a whole number from 0 to 100.");
    setError(null);
    start(async () => {
      const r = await saveEstimate(view.person, percent);
      if (!r.ok) return setError(r.error);
      router.refresh();
      onDone();
    });
  }

  return (
    <div>
      <label className="block max-w-[160px]">
        <span className={label}>Chance they sign and pay</span>
        <span className="mt-xs flex items-center gap-xs">
          <input
            className={field}
            type="number"
            inputMode="numeric"
            min={0}
            max={100}
            step={1}
            value={value}
            autoFocus
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") save();
            }}
          />
          <span className="text-body-sm text-muted">%</span>
        </span>
      </label>
      <div className="mt-sm flex flex-wrap gap-xs">
        {QUICK.map((n) => (
          <button key={n} type="button" className={chip} onClick={() => setValue(String(n))} disabled={pending}>
            {n}%
          </button>
        ))}
      </div>
      {error ? <p className="mt-sm text-body-sm text-error">{error}</p> : null}
      <div className="mt-md flex items-center justify-end gap-sm">
        <button type="button" className={secondary} onClick={onDone} disabled={pending}>
          Cancel
        </button>
        <button type="button" className={primary} onClick={save} disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </button>
      </div>
      <div className="mt-lg border-t border-border pt-md">
        <h4 className={label}>History</h4>
        {view.history.length === 0 ? (
          <p className="mt-sm text-body-sm text-muted">No estimate yet.</p>
        ) : (
          <ul className="mt-sm grid gap-xs">
            {view.history.map((line) => (
              <li key={line.id} className="flex justify-between gap-md text-body-sm">
                <span className="text-muted">{line.when}</span>
                <span className="text-body">{line.percent}%</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** The Chance cell of a pipeline row: the current estimate, or "Set", opening a small window. */
export function ChanceCell({ view }: { view: EstimateView }) {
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

  const text = view.current === null ? "Set" : `${view.current}%`;
  return (
    // Clicks stay here: a prospect's row opens its own Edit window on click.
    <span onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className={`rounded-md border border-transparent py-xs text-left text-body-sm underline decoration-border underline-offset-4 transition-colors duration-hover hover:border-border ${view.current === null ? "text-muted" : "text-body"}`}
        onClick={() => setOpen(true)}
        aria-label={`Chance ${view.who} becomes a client: ${view.current === null ? "not set" : text}`}
      >
        {text}
      </button>
      {open && typeof document !== "undefined"
        ? createPortal(
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-heading/40 p-md" onClick={() => setOpen(false)} role="presentation">
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                className="animate-slide-in max-h-[85vh] w-full max-w-sm overflow-auto rounded-card border border-border bg-surface px-lg py-md text-left shadow-lg"
                onClick={(e) => e.stopPropagation()}
              >
                <h3 id={titleId} className="mb-md text-h4 text-heading">
                  Chance: {view.who}
                </h3>
                <EstimateEditor view={view} onDone={() => setOpen(false)} />
              </div>
            </div>,
            document.body,
          )
        : null}
    </span>
  );
}

const pct = (value: number | null) => (value === null ? "–" : `${Math.round(value)}%`);

function ScoreBody({ score }: { score: Score }) {
  return (
    <>
      <p className={`text-body ${score.tooFew ? "text-muted" : ""}`}>{scoreSentence(score)}</p>
      {!score.tooFew ? (
        <p className="mt-xs text-body-sm text-muted">
          Brier score {brierText(score.brier)} (0 is perfect; always saying 50% scores 0.25).
        </p>
      ) : null}
      <div className="mt-md overflow-x-auto">
        <table className="w-full min-w-[480px] text-left text-body-sm">
          <thead>
            <tr className="border-b border-border text-label uppercase tracking-label text-muted">
              <th className="py-sm pr-md font-medium">Estimate</th>
              <th className="py-sm pr-md font-medium">People</th>
              <th className="py-sm pr-md font-medium">Became Clients</th>
              <th className="py-sm pr-md font-medium">Average Estimate</th>
              <th className="py-sm font-medium">Actual Rate</th>
            </tr>
          </thead>
          <tbody>
            {score.buckets.map((bucket) => (
              <tr key={bucket.label} className="border-b border-border last:border-b-0">
                <td className="py-sm pr-md text-body">{bucket.label}</td>
                <td className="py-sm pr-md text-body">{bucket.people}</td>
                <td className="py-sm pr-md text-body">{bucket.people ? bucket.converted : "–"}</td>
                <td className="py-sm pr-md text-body">{pct(bucket.averageEstimate)}</td>
                <td className="py-sm text-body">{pct(bucket.actualRate)}</td>
              </tr>
            ))}
            <tr className="text-heading">
              <td className="py-sm pr-md">All</td>
              <td className="py-sm pr-md">{score.people}</td>
              <td className="py-sm pr-md">{score.people ? score.converted : "–"}</td>
              <td className="py-sm pr-md">{pct(score.averageEstimate)}</td>
              <td className="py-sm">{pct(score.actualRate)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </>
  );
}

/** The scorecard's body: first or latest estimate, the overall line, buckets and coverage. */
export function ScorecardBody({ card }: { card: Scorecard }) {
  const [basis, setBasis] = useState<"first" | "latest">("first");
  const score = basis === "first" ? card.first : card.latest;
  const toggle = (active: boolean) =>
    `px-md py-xs text-body-sm transition-colors duration-hover ${active ? "bg-primary text-white" : "bg-surface text-secondary hover:text-heading"}`;
  const { coverage } = card;
  return (
    <div>
      <div className="mb-md flex flex-wrap items-center justify-between gap-sm">
        <p className="text-body-sm text-muted">
          Scored on people who signed and paid or were lost. Only estimates made before the onboarding link went out count. Lost means archived, Not a Fit, or no movement for {QUIET_DAYS} days with no next step ahead. At least {MIN_SCORED} are needed to judge.
        </p>
        <div className="inline-flex overflow-hidden rounded-md border border-border" role="group" aria-label="Which estimate to score">
          <button type="button" className={toggle(basis === "first")} aria-pressed={basis === "first"} onClick={() => setBasis("first")}>
            First Estimate
          </button>
          <button type="button" className={toggle(basis === "latest")} aria-pressed={basis === "latest"} onClick={() => setBasis("latest")}>
            Latest Estimate
          </button>
        </div>
      </div>
      <ScoreBody score={score} />
      <div className="mt-lg border-t border-border pt-md">
        <h4 className={label}>Coverage</h4>
        <p className="mt-xs text-body-sm text-body">
          {coverage.withEstimate} of {coverage.open} {coverage.open === 1 ? "person" : "people"} in the pipeline {coverage.withEstimate === 1 ? "has" : "have"} an estimate.
        </p>
        {coverage.missing.length ? <p className="mt-xs text-body-sm text-muted">No estimate yet: {coverage.missing.join(", ")}.</p> : null}
      </div>
    </div>
  );
}
