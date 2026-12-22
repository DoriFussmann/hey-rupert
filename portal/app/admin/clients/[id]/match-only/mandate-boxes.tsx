"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { saveMandateBoxes } from "@/app/admin/match-only-actions";
import { flowButton } from "@/components/flow/flow-layout";
import { MANDATES, MANDATE_LABELS } from "@/lib/fdb/mandates";
import { DEDICATED_SHARE_WARNING } from "@/lib/match/dedicated";

/**
 * The Mandate Match boxes of a Matching Only company, as in the new engine's
 * Step 1. Ticked by the admin only, from what the company told us: nothing in
 * the app fills or suggests them here.
 */
export function MandateBoxes({
  clientId,
  saved,
  groupPublished,
}: {
  clientId: string;
  saved: string[];
  /** The partner sees a Dedicated Funds group now. */
  groupPublished: boolean;
}) {
  const router = useRouter();
  const [ticked, setTicked] = useState(saved);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const has = (label: string) => ticked.includes(label);
  const changed = MANDATE_LABELS.some((label) => has(label) !== saved.includes(label));

  async function save() {
    setPending(true);
    setError(null);
    try {
      const result = await saveMandateBoxes(clientId, ticked);
      if (result.ok) router.refresh();
      else setError(result.error);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to save the boxes.");
    } finally {
      setPending(false);
    }
  }

  const group = (key: "founder" | "business", title: string) => (
    <div>
      <p className="text-body-sm text-heading">{title}</p>
      <div className="mt-xs grid gap-x-md gap-y-xs sm:grid-cols-2 lg:grid-cols-3">
        {MANDATES.filter((item) => item.group === key).map((item) => (
          <label key={item.label} className="flex items-start gap-xs text-body-sm text-secondary">
            <input
              type="checkbox"
              className="mt-[3px] accent-primary"
              checked={has(item.label)}
              disabled={pending}
              onChange={(event) => {
                const on = event.target.checked;
                setTicked((current) => MANDATE_LABELS.filter((label) => (label === item.label ? on : current.includes(label))));
              }}
            />
            <span>{item.label}</span>
          </label>
        ))}
      </div>
    </div>
  );

  return (
    <fieldset className="rounded-md border border-border p-md">
      <legend className="px-xs text-label uppercase tracking-label text-muted">Mandate Match</legend>
      <p className="text-body-sm text-secondary">
        Tick only what the company has told us; never guess from a name or a photo. Nothing ticked adds no funds.
      </p>
      {ticked.length > 0 || groupPublished ? <p className="mt-xs text-body-sm text-warning">{DEDICATED_SHARE_WARNING}</p> : null}
      <div className="mt-sm space-y-sm">
        {group("founder", "Founders")}
        {group("business", "Business")}
      </div>
      <div className="mt-md flex flex-wrap items-center gap-sm">
        <button type="button" className={flowButton} disabled={pending || !changed} onClick={() => void save()}>
          {pending ? "Saving…" : "Save Boxes"}
        </button>
        {changed && !pending ? <p className="text-body-sm text-warning">Not saved yet. The list below follows the saved boxes.</p> : null}
        {error ? (
          <p role="alert" className="text-body-sm text-error">
            {error}
          </p>
        ) : null}
      </div>
    </fieldset>
  );
}
