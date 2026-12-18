"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { aiFillStep } from "@/app/admin/fund-database/db/actions";
import type { FillOutcome } from "@/lib/fdb/ai-server";
import { buttonClass, card, inputClass, primaryClass } from "@/app/admin/fund-database/db/ui";

const AMOUNTS = [4, 12, 20, 40, 100, 200];

/** Fill Required / Fill All with AI for firms or companies (next ones missing fields, or the given keys). */
export function AiFill({ kind: fixedKind, keys, compact }: { kind?: "firm" | "company"; keys?: string[]; compact?: boolean }) {
  const router = useRouter();
  const [kind, setKind] = useState<"firm" | "company">(fixedKind ?? "firm");
  const [amount, setAmount] = useState(12);
  const [busy, setBusy] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<FillOutcome[]>([]);
  const [error, setError] = useState<string | null>(null);
  const stop = useRef(false);

  async function run(scope: "required" | "all") {
    setError(null);
    setOutcomes([]);
    stop.current = false;
    const all: FillOutcome[] = [];
    const total = keys?.length ? keys.length : amount;
    while (all.length < total) {
      setBusy(`Looking up ${all.length + 1}–${Math.min(all.length + 4, total)} of ${total} on the web (each takes up to two minutes)…`);
      const result = await aiFillStep({ kind, scope, keys: keys?.slice(all.length, all.length + 4) });
      if (!result.ok) {
        setError(result.error);
        break;
      }
      all.push(...result.outcomes);
      setOutcomes([...all]);
      if (!result.outcomes.length || keys?.length) break;
      if (stop.current) break;
    }
    setBusy(null);
    router.refresh();
  }

  const found = outcomes.filter((outcome) => outcome.filled.length).length;
  return (
    <div className={compact ? "" : `${card} p-lg`}>
      {compact ? null : (
        <p className="mb-md max-w-prose text-body-sm text-muted">
          The AI looks each one up on the web and reports only what it can support. Results are staged as fills of empty fields: they reach the database at
          Publish, and a value that differs from one already there goes to Review. Firms with contacts and deals go first; companies that are client comparables
          go first, then those with the most investors.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-sm">
        {fixedKind ? null : (
          <select className={inputClass} value={kind} onChange={(event) => setKind(event.target.value as "firm" | "company")} disabled={!!busy}>
            <option value="firm">Firms</option>
            <option value="company">Companies</option>
          </select>
        )}
        {keys?.length ? null : (
          <select className={inputClass} value={amount} onChange={(event) => setAmount(Number(event.target.value))} disabled={!!busy}>
            {AMOUNTS.map((value) => (
              <option key={value} value={value}>
                Next {value}
              </option>
            ))}
          </select>
        )}
        <button type="button" className={primaryClass} disabled={!!busy} onClick={() => void run("required")}>
          Fill Required With AI
        </button>
        <button type="button" className={buttonClass} disabled={!!busy} onClick={() => void run("all")}>
          Fill All With AI
        </button>
        {busy && !keys?.length ? (
          <button type="button" className="text-label text-secondary underline" onClick={() => {
              stop.current = true;
            }}>
            stop after this round
          </button>
        ) : null}
      </div>
      {busy ? <p className="mt-sm text-body-sm text-secondary">{busy}</p> : null}
      {error ? <p className="mt-sm text-body-sm text-error">{error}</p> : null}
      {outcomes.length ? (
        <div className="mt-md text-body-sm">
          <p className="text-heading">
            {found} of {outcomes.length} had something to stage.
          </p>
          <ul className="mt-xs space-y-xs text-secondary">
            {outcomes.map((outcome) => (
              <li key={outcome.key} className={outcome.ok ? "" : "text-error"}>
                {outcome.name} ({outcome.key}): {outcome.filled.length ? `staged ${outcome.filled.join(", ")}` : outcome.ok ? "nothing new" : "failed"} · {outcome.note}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
