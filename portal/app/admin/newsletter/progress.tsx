"use client";

import { useEffect, useState } from "react";
import { clock, progressAt, type Stage } from "@/lib/newsletter/progress";

/**
 * The preloader for a long action: a bar, the stage that is probably running,
 * a percentage and the time so far. Shown only while `stages` is set. The
 * percentage is an estimate from usual timings (the server does the work in
 * one request), and the caption says so.
 */
export function ProgressMeter({ stages, className = "" }: { stages: readonly Stage[] | null; className?: string }) {
  const [started, setStarted] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!stages) {
      setStarted(null);
      return;
    }
    const start = Date.now();
    setStarted(start);
    setNow(start);
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [stages]);

  if (!stages || started === null) return null;
  const elapsed = now - started;
  const at = progressAt(stages, elapsed);
  return (
    <div className={`rounded-lg border border-border bg-surface p-md ${className}`} role="status" aria-live="polite">
      <div className="flex flex-wrap items-baseline justify-between gap-sm">
        <p className="text-body font-medium text-heading">
          {at.label}
          <span className="text-muted">…</span>
        </p>
        <p className="text-body-sm tabular-nums text-muted">
          {at.steps > 1 ? `Step ${at.step} of ${at.steps} · ` : ""}
          {at.percent}% · {clock(elapsed)}
        </p>
      </div>
      <div
        className="mt-sm h-2 w-full overflow-hidden rounded-full bg-background"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={at.percent}
        aria-label={at.label}
      >
        <div className="h-full rounded-full bg-primary transition-[width] duration-500 ease-linear" style={{ width: `${Math.max(at.percent, 2)}%` }} />
      </div>
      <p className="mt-xs text-body-sm text-muted">
        {at.overdue ? "Taking longer than usual. Still working: keep this page open." : "Estimated from how long this usually takes. Keep this page open."}
      </p>
    </div>
  );
}
