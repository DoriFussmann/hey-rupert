"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { PREP_POLL_MS, PREP_STALE_MS, type AutoStart, type CallPrep, type PrepStatus } from "@/lib/call-guide/prep";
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
      /** What to do on opening (autoStart in lib/call-guide/prep.ts). */
      auto: AutoStart;
    };

const label = "text-label uppercase tracking-label text-muted";
const spoken = "rounded-md border-l-2 border-primary bg-primary-tint px-sm py-xs text-body text-heading";
const primaryButton =
  "rounded-md bg-primary px-md py-sm text-body-sm text-white transition-colors duration-hover hover:bg-primary-hover disabled:opacity-40";
const secondary =
  "rounded-md border border-border bg-surface px-md py-sm text-body-sm text-secondary transition-colors duration-hover hover:text-heading disabled:opacity-40";

/**
 * The talking points for this call. On opening, when none are stored, they
 * are written with no button press; the page shows "Writing…" and fills in
 * when the run ends. A run going elsewhere (another tab, a reload mid-run)
 * is waited for, checking every few seconds. Stored points are never
 * rewritten by themselves: Rewrite is a click.
 */
export function TalkingPoints({ prospectId, view }: { prospectId: string; view: TalkingPointsView }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  /** Set when our start found another run going: wait for it. */
  const [waiting, setWaiting] = useState(false);
  const started = useRef<string | null>(null);

  const ready = view.kind === "ready" ? view : null;
  const auto = ready?.auto ?? "none";

  function write() {
    setError(null);
    start(async () => {
      try {
        const result = await writeTalkingPoints(prospectId);
        if (!result.ok) {
          if (result.running) setWaiting(true);
          else setError(result.error);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Writing the talking points failed.");
      }
      router.refresh();
    });
  }

  // Auto-write once per company opened in this tab. A second start elsewhere
  // (another tab, a reload mid-run) loses the server's claim and only waits.
  useEffect(() => {
    if (auto !== "start" || started.current === prospectId) return;
    started.current = prospectId;
    write();
    // write only closes over prospectId.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, prospectId]);

  // A run going elsewhere: refresh until the page shows it done or failed; give up after the stale limit.
  const polling = !pending && (auto === "wait" || waiting);
  useEffect(() => {
    if (!polling) return;
    const until = Date.now() + PREP_STALE_MS;
    const timer = window.setInterval(() => {
      if (Date.now() > until) window.clearInterval(timer);
      else router.refresh();
    }, PREP_POLL_MS);
    return () => window.clearInterval(timer);
  }, [polling, router]);

  // Once the refreshed page no longer shows a run going, stop waiting.
  const status = ready?.status;
  useEffect(() => {
    if (auto !== "wait" && status !== "running") setWaiting(false);
  }, [auto, status, ready?.written]);

  if (!ready) return <p className="text-body-sm text-muted">{view.kind === "missing" ? view.message : ""}</p>;

  const points = ready.points;
  const running = pending || polling || ready.status === "running" || (auto === "start" && started.current !== prospectId);
  const failed = !running && (ready.status === "failed" || Boolean(error));

  return (
    <div className="grid gap-md">
      {running && !points ? <p className="text-body text-secondary">Writing the points for this call… (under a minute)</p> : null}

      {points ? (
        <>
          <div>
            <p className={label}>Why Rupert fits them</p>
            {points.reasons.length ? (
              <ol className="mt-xs grid gap-sm">
                {points.reasons.map((reason, i) => (
                  <li key={i}>
                    <p className={spoken}>{reason.say}</p>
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
          <div>
            <p className={label}>Show you know their space</p>
            {points.remarks.length ? (
              <ul className="mt-xs grid gap-xs">
                {points.remarks.map((remark, i) => (
                  <li key={i} className={spoken}>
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
          {points.caution || points.cautionRemoved ? (
            <div className="rounded-md border border-warning p-sm">
              <p className={label}>Fit caution</p>
              <p className="mt-xs text-body-sm text-body">
                {points.caution ?? "The AI wrote a caution that broke the rules and was removed; read the stored data yourself."}
              </p>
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
      ) : null}

      {ready.written ? <p className="text-body-sm text-muted">Written {ready.written}.</p> : null}
      {points && ready.stale.length ? (
        <p className="text-body-sm text-warning">The stored data has changed since these were written: {ready.stale.join(", ")}. Rewrite to use the latest.</p>
      ) : null}
      {failed && ready.status === "failed" && ready.error && !error ? <p className="text-body-sm text-error">Writing the points failed: {ready.error}</p> : null}
      {error ? <p className="text-body-sm text-error">{error}</p> : null}
      {points || failed || !running ? (
        <div>
          <button type="button" onClick={write} disabled={running} className={points ? secondary : primaryButton}>
            {running ? "Writing…" : points ? "Rewrite" : failed ? "Try Again" : "Write Talking Points"}
          </button>
        </div>
      ) : null}
    </div>
  );
}
