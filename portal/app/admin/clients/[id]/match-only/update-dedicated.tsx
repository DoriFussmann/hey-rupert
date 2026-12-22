"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { updateDedicatedOnPortal } from "@/app/admin/match-only-actions";
import { flowButton } from "@/components/flow/flow-layout";

/** The published Dedicated Funds are out of date: says so, and replaces only them. */
export function UpdateDedicated({ clientId, note }: { clientId: string; note: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function update() {
    setPending(true);
    setError(null);
    try {
      const result = await updateDedicatedOnPortal(clientId);
      if (result.ok) router.refresh();
      else setError(result.error);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The Dedicated Funds could not be updated.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mt-md rounded-md border border-warning/40 px-md py-sm">
      <p role="status" className="text-body-sm text-warning">
        {note}
      </p>
      <button type="button" className={`${flowButton} mt-sm`} disabled={pending} onClick={() => void update()}>
        {pending ? "Updating…" : "Update Dedicated Funds on the Portal"}
      </button>
      <p className="mt-xs text-body-sm text-muted">Replaces only this group, from the saved boxes. The rest of the published match stays as it is.</p>
      {error ? (
        <p role="alert" className="mt-xs text-body-sm text-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}
