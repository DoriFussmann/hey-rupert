"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { confirmStatementOfWork } from "@/app/portal/actions";
import { PackageChoice } from "@/components/package-choice";
import { formatDate } from "@/lib/format";
import type { ClientPackage } from "@/lib/package";

export function AcknowledgeButton({
  acknowledgedAt,
  readOnly = false,
  choosePackage = false,
}: {
  acknowledgedAt: string | null;
  readOnly?: boolean;
  /** The client must choose Signal+ or Signal before confirming. */
  choosePackage?: boolean;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<ClientPackage | null>(null);
  const mustChoose = choosePackage && chosen === null;

  if (acknowledgedAt) {
    return (
      <p className="text-body-sm text-muted">
        Confirmed on {formatDate(acknowledgedAt)}.
      </p>
    );
  }

  async function onClick() {
    if (readOnly || mustChoose) return;
    setPending(true);
    setError(null);

    try {
      const result = await confirmStatementOfWork(chosen ?? undefined);
      if (!result?.ok) {
        setError(result?.error ?? "Unable to submit.");
        setPending(false);
        return;
      }

      router.push("/portal/onboarding");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to submit.");
      setPending(false);
    }
  }

  return (
    <div>
      {choosePackage ? (
        <div className="mb-md">
          <PackageChoice value={chosen} onChange={setChosen} disabled={pending || readOnly} />
        </div>
      ) : null}
      <button
        type="button"
        onClick={onClick}
        disabled={pending || readOnly || mustChoose}
        className="rounded-md bg-primary px-md py-sm text-body-sm text-white transition-colors duration-hover hover:bg-primary-hover disabled:opacity-40"
      >
        {pending ? "Submitting…" : "I Confirm the Statement of Work"}
      </button>
      {error ? <p className="mt-sm text-body-sm text-error">{error}</p> : null}
      <p className="mt-md text-body-sm text-body">
        Confirmation of the Statement of Work is not a commitment.
      </p>
      <p className="mt-sm text-body-sm text-body">
        Next step: you will receive a Service Order to sign and a Setup Fee invoice.
      </p>
    </div>
  );
}
