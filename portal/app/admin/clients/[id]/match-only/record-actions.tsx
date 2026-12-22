"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { archiveClient, unarchiveClient } from "@/app/admin/actions";
import { deleteTestClient } from "@/app/admin/test-pilot-actions";
import { askConfirm } from "@/components/confirm-dialog";
import { flowButton } from "@/components/flow/flow-layout";

/** Archive, or delete with its files, matching and logins. */
export function RecordActions({ clientId, archived }: { clientId: string; archived: boolean }) {
  const router = useRouter();
  const [pending, setPending] = useState<null | "archive" | "delete">(null);
  const [error, setError] = useState<string | null>(null);

  async function run(kind: "archive" | "delete") {
    if (kind === "delete" && !(await askConfirm("Delete this company with its files, its profile and its portal? This cannot be undone."))) return;
    setPending(kind);
    setError(null);
    try {
      const result = kind === "delete" ? await deleteTestClient(clientId) : archived ? await unarchiveClient(clientId) : await archiveClient(clientId);
      if (!result.ok) {
        setError(result.error);
        setPending(null);
        return;
      }
      if (kind === "delete") router.push("/admin");
      else setPending(null);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That did not work. Try again.");
      setPending(null);
    }
  }

  return (
    <div className="mt-lg flex flex-wrap items-center justify-end gap-sm">
      {error ? (
        <p role="alert" className="mr-auto text-body-sm text-error">
          {error}
        </p>
      ) : null}
      <p className="text-body-sm text-muted">
        {archived ? "Archived: partners have no access until you unarchive." : "Archiving ends partner access."}
      </p>
      <button type="button" className={flowButton} disabled={pending !== null} onClick={() => void run("archive")}>
        {pending === "archive" ? "Saving…" : archived ? "Unarchive" : "Archive"}
      </button>
      <button
        type="button"
        className="inline-flex min-h-[40px] items-center rounded-md px-sm text-body-sm text-error transition-colors duration-hover hover:bg-error/10 disabled:opacity-40"
        disabled={pending !== null}
        onClick={() => void run("delete")}
      >
        {pending === "delete" ? "Deleting…" : "Delete"}
      </button>
    </div>
  );
}
