"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { lookAgain, rejectLinkedinProfile, runLinkedinLookupNow } from "@/app/admin/clients/[id]/linkedin-lookup-actions";
import { FlowPanel, flowSmallButton } from "@/components/flow/flow-layout";
import { formatDateAtTime } from "@/lib/format";
import { STATUS_LABELS } from "@/lib/linkedin/lookup-status";
import type { FoundRow, LookupSummary } from "@/lib/linkedin/lookup-server";

/** Signal+ clients only: how the LinkedIn lookup of their contacts stands, and running it now. */
export function LinkedinLookup({ clientId, summary, loadError }: { clientId: string; summary: LookupSummary | null; loadError: string | null }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function run(action: () => Promise<{ ok: boolean; text: string }>) {
    setPending(true);
    setMessage(null);
    try {
      setMessage(await action());
      router.refresh();
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : "That did not finish. Try again." });
    } finally {
      setPending(false);
    }
  }

  const onRun = () =>
    run(async () => {
      const result = await runLinkedinLookupNow(clientId);
      if (!result.ok) return { ok: false, text: result.error };
      const { checked, results, waiting, errors } = result.run;
      const text = checked ? `${checked} checked, ${results.found ?? 0} found. ${waiting} still to look up.` : waiting ? `None finished in this run. ${waiting} still to look up.` : "Nothing to look up now.";
      return errors.length ? { ok: false, text: `${text} ${errors.length} problem${errors.length === 1 ? "" : "s"}: ${errors[0]}` } : { ok: true, text };
    });
  const onLookAgain = () =>
    run(async () => {
      const result = await lookAgain(clientId);
      return result.ok ? { ok: true, text: `${result.count} contact${result.count === 1 ? "" : "s"} will be looked up again in the next run.` } : { ok: false, text: result.error };
    });
  const onNotThem = (row: FoundRow) =>
    run(async () => {
      const result = await rejectLinkedinProfile(clientId, row.id, row.url);
      return result.ok ? { ok: true, text: `Profile removed for ${row.name}. It won't be looked up again.` } : { ok: false, text: result.error };
    });

  return (
    <div className="mb-lg">
      <FlowPanel
        title="LinkedIn lookup"
        meta={summary?.lastCheckedAt ? `Last checked ${formatDateAtTime(summary.lastCheckedAt)}` : undefined}
        actions={
          <>
            {summary?.misses ? (
              <button type="button" className={flowSmallButton} onClick={() => void onLookAgain()} disabled={pending} title="Starts over for every contact not found. Not for the ones marked Not them.">
                Look again
              </button>
            ) : null}
            <button type="button" className={flowSmallButton} onClick={() => void onRun()} disabled={pending || Boolean(loadError)}>
              {pending ? "Working…" : "Run lookup now"}
            </button>
          </>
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
        {summary?.found.length ? (
          <div className="mt-md max-h-80 overflow-auto">
            <table className="w-full text-left text-body-sm">
              <thead className="text-label uppercase tracking-label text-muted">
                <tr>
                  <th className="py-xs pr-md font-normal">Contact</th>
                  <th className="py-xs pr-md font-normal">Fund</th>
                  <th className="py-xs pr-md font-normal">LinkedIn</th>
                  <th className="py-xs pr-md font-normal">Read From</th>
                  <th className="py-xs font-normal" />
                </tr>
              </thead>
              <tbody>
                {summary.found.map((row) => (
                  <tr key={row.id} className="border-t border-border align-top text-secondary">
                    <td className="py-xs pr-md text-heading">{row.name}</td>
                    <td className="py-xs pr-md">{row.fund}</td>
                    <td className="break-all py-xs pr-md">
                      <a href={row.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:text-primary-hover">
                        {row.url}
                      </a>
                    </td>
                    <td className="break-all py-xs pr-md">
                      {row.page ? (
                        <a href={row.page} target="_blank" rel="noopener noreferrer" className="text-primary hover:text-primary-hover">
                          {row.page}
                        </a>
                      ) : row.held ? (
                        "Funds Database"
                      ) : (
                        "–"
                      )}
                    </td>
                    <td className="py-xs text-right">
                      <button type="button" className={flowSmallButton} onClick={() => void onNotThem(row)} disabled={pending} aria-label={`Not them: ${row.name}`}>
                        Not them
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {message ? (
          <p role={message.ok ? "status" : "alert"} className={`mt-sm text-body-sm ${message.ok ? "text-success" : "text-error"}`}>
            {message.text}
          </p>
        ) : null}
      </FlowPanel>
    </div>
  );
}
