"use client";

import { useMemo, useState } from "react";
import { scanForTopics } from "@/app/admin/newsletter-actions";
import { primaryButton } from "@/app/admin/newsletter/styles";
import { ProgressMeter } from "@/app/admin/newsletter/progress";
import { STAGES } from "@/lib/newsletter/progress";
import type { ScanResult } from "@/lib/newsletter/scan";

export type Where = "ideas" | "sources";
export type ScanState = {
  pending: boolean;
  /** The button that was pressed, so the result shows beside it. */
  where: Where | null;
  result: ScanResult | null;
  run: (where: Where) => Promise<void>;
};

export function useScan(): ScanState {
  const [pending, setPending] = useState(false);
  const [where, setWhere] = useState<Where | null>(null);
  const [result, setResult] = useState<ScanResult | null>(null);

  async function run(from: Where) {
    setPending(true);
    setWhere(from);
    setResult(null);
    try {
      setResult(await scanForTopics());
    } catch (err) {
      setResult({ ok: false, error: err instanceof Error ? err.message : "The scan did not finish. Try again." });
    } finally {
      setPending(false);
    }
  }

  return { pending, where, result, run };
}

export function ScanButton({ scan, where }: { scan: ScanState; where: Where }) {
  return (
    <button type="button" className={primaryButton} disabled={scan.pending} onClick={() => scan.run(where)}>
      {scan.pending && scan.where === where ? "Scanning…" : "Scan for Potential Topics"}
    </button>
  );
}

/** The preloader for a running scan, shown where its result will appear. */
export function ScanProgress({ scan, where, sources = 0 }: { scan: ScanState; where: Where; sources?: number }) {
  const mine = scan.pending && scan.where === where;
  // One list for the whole scan, so the meter does not restart on each render.
  const stages = useMemo(() => (mine ? STAGES.scan(sources) : null), [mine, sources]);
  return <ProgressMeter stages={stages} className="mx-lg my-md" />;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The plain result of a scan, shown under the button that was pressed. */
export function ScanResultView({ scan, where }: { scan: ScanState; where: Where }) {
  const { result } = scan;
  if (scan.pending || !result || scan.where !== where) return null;
  const sourceLines = (result.perSource ?? []).map((source) => (
    <li key={source.name} className={source.ok ? "text-body" : "text-error"}>
      {source.name}: {source.ok ? `${plural(source.count, "recent post", "recent posts")} read` : source.error}
    </li>
  ));
  return (
    <div className="mt-sm rounded-md border border-border bg-background px-md py-sm text-body-sm">
      {result.ok ? (
        <>
          <p role="status" className="text-heading">
            {result.added === 0 ? "No new ideas were added." : `${plural(result.added, "idea was", "ideas were")} added to the Idea Bank.`}
            {result.skipped > 0 ? ` ${plural(result.skipped, "idea was", "ideas were")} skipped as already known.` : ""}
          </p>
          {result.notes.length > 0 ? (
            <ul className="mt-xs grid gap-xs text-muted">
              {result.notes.map((note, index) => (
                <li key={index}>{note}</li>
              ))}
            </ul>
          ) : null}
        </>
      ) : (
        <p role="alert" className="text-error">
          {result.error}
        </p>
      )}
      {sourceLines.length > 0 ? <ul className="mt-xs grid gap-xs">{sourceLines}</ul> : null}
    </div>
  );
}
