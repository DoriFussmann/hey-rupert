"use client";

import { useEffect, useState, type ComponentProps } from "react";
import { InvestorListPanel } from "@/app/admin/clients/[id]/setup/investor-list-panel";
import type { SetupStepState } from "@/lib/setup";

type PanelProps = ComponentProps<typeof InvestorListPanel>;

/**
 * The investor list panel, with its row fetched after the page has loaded
 * instead of sent inside it: the list is megabytes, and the rest of the client
 * page doesn't need it. `stamp` changes when the row does (lib/setup-list-row),
 * which is when the row is fetched again; the list on screen stays until the
 * new one arrives.
 */
export function LazyInvestorListPanel({ stamp, ...props }: Omit<PanelProps, "row"> & { stamp: string }) {
  const { clientId } = props;
  const [loaded, setLoaded] = useState<{ row: SetupStepState | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let stale = false;
    setError(null);
    fetch(`/admin/clients/${clientId}/list-row`, { cache: "no-store", credentials: "same-origin" })
      .then((response) => response.json())
      .then((body: { ok: boolean; row?: SetupStepState | null; error?: string }) => {
        if (stale) return;
        if (body.ok) setLoaded({ row: body.row ?? null });
        else setError(body.error ?? "The investor list did not load.");
      })
      .catch(() => {
        if (!stale) setError("The investor list did not load.");
      });
    return () => {
      stale = true;
    };
  }, [clientId, stamp, attempt]);

  const problem = error ? (
    <p className="text-body-sm text-muted">
      {loaded ? "The investor list below may be out of date: the latest version did not load." : error}{" "}
      <button type="button" className="underline" onClick={() => setAttempt((n) => n + 1)}>
        Try again
      </button>
    </p>
  ) : null;

  if (!loaded) return problem ?? <p className="text-body-sm text-muted">Loading the investor list…</p>;
  return (
    <>
      {problem}
      <InvestorListPanel {...props} row={loaded.row} />
    </>
  );
}
