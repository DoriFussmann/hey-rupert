"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { archiveInboxItems } from "@/app/admin/desk-actions";
import { secondaryButton } from "@/app/admin/clients/[id]/setup/shared";

const small = "text-body-sm text-muted hover:text-heading disabled:opacity-50";

async function archive(ids: string[], router: ReturnType<typeof useRouter>) {
  const result = await archiveInboxItems(ids);
  router.refresh();
  return result.ok ? null : result.error;
}

/** Archives one inbox item: closes it with no note and no email. */
export function ArchiveButton({ itemId }: { itemId: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <button
      type="button"
      className={small}
      disabled={pending}
      title={error ?? "Close it without a note or an email. It stays on the client's record."}
      onClick={async () => {
        setPending(true);
        setError(await archive([itemId], router).catch((err) => String(err?.message ?? err)));
        setPending(false);
      }}
    >
      {pending ? "Archiving…" : error ? "Retry" : "Archive"}
    </button>
  );
}

/** Archives every item shown in the inbox, after one inline confirm. */
export function ArchiveAllButton({ itemIds }: { itemIds: string[] }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (itemIds.length === 0) return null;

  if (!confirming) {
    return (
      <button type="button" className={secondaryButton} onClick={() => setConfirming(true)}>
        Archive All
      </button>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-sm">
      <span className="text-body-sm text-secondary">
        Archive {itemIds.length} {itemIds.length === 1 ? "item" : "items"}?
      </span>
      <button
        type="button"
        className={secondaryButton}
        disabled={pending}
        onClick={async () => {
          setPending(true);
          const problem = await archive(itemIds, router).catch((err) => String(err?.message ?? err));
          setError(problem);
          setPending(false);
          if (!problem) setConfirming(false);
        }}
      >
        {pending ? "Archiving…" : "Yes, Archive All"}
      </button>
      <button type="button" className={small} disabled={pending} onClick={() => setConfirming(false)}>
        Cancel
      </button>
      {error ? <span className="text-body-sm text-error">{error}</span> : null}
    </span>
  );
}
