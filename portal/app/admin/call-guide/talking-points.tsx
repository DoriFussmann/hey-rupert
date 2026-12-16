"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { CallPrep, PrepStatus } from "@/lib/call-guide/prep";
import { writeTalkingPoints } from "./actions";

export type TalkingPointsView =
  | { kind: "missing"; message: string }
  | {
      kind: "ready";
      status: PrepStatus;
      points: CallPrep | null;
      /** "Dec 16, 10:42 AM PST · by …" */
      written: string | null;
      error: string | null;
      /** What changed since they were written. */
      stale: string[];
    };

const label = "text-label uppercase tracking-label text-muted";
const primaryButton =
  "rounded-md bg-primary px-md py-sm text-body-sm text-white transition-colors duration-hover hover:bg-primary-hover disabled:opacity-40";
const secondary =
  "rounded-md border border-border bg-surface px-md py-sm text-body-sm text-secondary transition-colors duration-hover hover:text-heading disabled:opacity-40";

export function TalkingPoints({ prospectId, view }: { prospectId: string; view: TalkingPointsView }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  if (view.kind === "missing") return <p className="mt-sm text-body-sm text-muted">{view.message}</p>;

  const points = view.points;
  const running = pending || view.status === "running";

  function write() {
    setError(null);
    start(async () => {
      try {
        const result = await writeTalkingPoints(prospectId);
        if (!result.ok) setError(result.error);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Writing the talking points failed.");
      }
      router.refresh();
    });
  }

  return (
    <div className="mt-sm grid gap-md">
      {points ? (
        <>
          <div>
            <p className={label}>Show you know their space</p>
            {points.remarks.length ? (
              <ul className="mt-xs grid gap-xs">
                {points.remarks.map((remark, i) => (
                  <li key={i} className="rounded-md border-l-2 border-primary bg-primary-tint px-sm py-xs text-body text-heading">
                    {remark}
                  </li>
                ))}
              </ul>
            ) : points.remarksRemoved ? (
              <p className="mt-xs text-body-sm text-warning">
                The AI&apos;s {points.remarksRemoved === 1 ? "remark broke the rules and was" : "remarks broke the rules and were"} removed (see below). Use what is stored instead.
              </p>
            ) : (
              <p className="mt-xs text-body-sm text-muted">{points.remarksNote}</p>
            )}
          </div>
          <div>
            <p className={label}>Why Rupert fits them</p>
            {points.reasons.length ? (
              <ol className="mt-xs grid gap-sm">
                {points.reasons.map((reason, i) => (
                  <li key={i}>
                    <p className="rounded-md border-l-2 border-primary bg-primary-tint px-sm py-xs text-body text-heading">{reason.say}</p>
                    <p className="mt-xs text-body-sm text-muted">
                      Rests on: {reason.basis.label}: {reason.basis.value}
                    </p>
                    {reason.rupert ? <p className="text-body-sm text-muted">Rupert: {reason.rupert}</p> : null}
                  </li>
                ))}
              </ol>
            ) : points.reasonsRemoved ? (
              <p className="mt-xs text-body-sm text-warning">
                The AI wrote {points.reasonsRemoved === 1 ? "a reason" : `${points.reasonsRemoved} reasons`}, and the checks removed {points.reasonsRemoved === 1 ? "it" : "all of them"} (see below). Build the case from what is stored.
              </p>
            ) : (
              <p className="mt-xs text-body-sm text-muted">No strong reason rests on what is stored. Ask the discovery questions first.</p>
            )}
            {!points.guideUsed ? <p className="mt-xs text-body-sm text-warning">The Call Guide was not available, so the reasons rest on the stored data only.</p> : null}
          </div>
          {points.cautionRemoved ? (
            <div className="rounded-md border border-warning p-sm">
              <p className={label}>Fit caution</p>
              <p className="mt-xs text-body-sm text-body">The AI wrote a caution that broke the rules and was removed; read the stored data yourself.</p>
            </div>
          ) : null}
          {points.caution ? (
            <div className="rounded-md border border-warning p-sm">
              <p className={label}>Fit caution</p>
              <p className="mt-xs text-body-sm text-body">{points.caution}</p>
            </div>
          ) : null}
          {points.dropped.length ? (
            <div className="text-body-sm text-muted">
              <p>Removed by the checks:</p>
              <ul className="list-disc pl-lg">
                {points.dropped.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {points.basedOn.length ? <p className="text-body-sm text-muted">Based on: {points.basedOn.map((b) => b.label).join(", ")}.</p> : null}
        </>
      ) : (
        <p className="text-body-sm text-muted">
          A remark that shows you know their space and the reasons Rupert fits them, written from what is stored. Takes under a minute.
        </p>
      )}

      {view.written ? <p className="text-body-sm text-muted">Written {view.written}.</p> : null}
      {points && view.stale.length ? (
        <p className="text-body-sm text-warning">May be out of date: since they were written, {view.stale.join(", ")}. Rewrite to use the latest.</p>
      ) : null}
      {view.status === "failed" && view.error ? <p className="text-body-sm text-error">The last run failed: {view.error}</p> : null}
      {error ? <p className="text-body-sm text-error">{error}</p> : null}
      <div>
        <button type="button" onClick={write} disabled={running} className={points ? secondary : primaryButton}>
          {running ? "Writing…" : points ? "Rewrite" : "Write Talking Points"}
        </button>
      </div>
    </div>
  );
}
