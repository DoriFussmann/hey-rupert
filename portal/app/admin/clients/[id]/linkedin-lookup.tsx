"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { runLinkedinLookupNow } from "@/app/admin/clients/[id]/linkedin-lookup-actions";
import { FlowPanel, flowSmallButton } from "@/components/flow/flow-layout";
import { formatDateAtTime } from "@/lib/format";
import { STATUS_LABELS } from "@/lib/linkedin/lookup-status";
import type { LookupSummary } from "@/lib/linkedin/lookup-server";

/** Signal+ clients only: how the LinkedIn lookup of their contacts stands, and running it now. */
export function LinkedinLookup({ clientId, summary, loadError }: { clientId: string; summary: LookupSummary | null; loadError: string | null }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function onRun() {
    setPending(true);
    setMessage(null);
    try {
      const result = await runLinkedinLookupNow(clientId);
      if (!result.ok) {
        setMessage({ ok: false, text: result.error });
        return;
      }
      const { checked, results, waiting, errors } = result.run;
      const text = checked ? `${checked} checked, ${results.found ?? 0} found. ${waiting} still to look up.` : waiting ? `None finished in this run. ${waiting} still to look up.` : "Nothing to look up now.";
      setMessage(errors.length ? { ok: false, text: `${text} ${errors.length} problem${errors.length === 1 ? "" : "s"}: ${errors[0]}` } : { ok: true, text });
      router.refresh();
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : "The lookup did not finish. Try again." });
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mb-lg">
      <FlowPanel
        title="LinkedIn lookup"
        meta={summary?.lastCheckedAt ? `Last checked ${formatDateAtTime(summary.lastCheckedAt)}` : undefined}
        actions={
          <button type="button" className={flowSmallButton} onClick={() => void onRun()} disabled={pending || Boolean(loadError)}>
            {pending ? "Looking up…" : "Run lookup now"}
          </button>
        }
      >
        {loadError ? (
          <p role="alert" className="text-body-sm text-error">
            {loadError}
          </p>
        ) : summary?.counts.length ? (
          <ul className="flex flex-wrap gap-x-lg gap-y-xs text-body-sm text-secondary">
            {summary.counts.map(({ status, count }) => (
              <li key={status}>
                {STATUS_LABELS[status]}: <span className="text-heading">{count}</span>
                {status === "found" && summary.held ? ` (${summary.held} already on file)` : ""}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-body-sm text-muted">No contacts looked up yet. The lookup runs every night on approved contacts who haven&apos;t been emailed.</p>
        )}
        {message ? (
          <p role={message.ok ? "status" : "alert"} className={`mt-sm text-body-sm ${message.ok ? "text-success" : "text-error"}`}>
            {message.text}
          </p>
        ) : null}
      </FlowPanel>
    </div>
  );
}
