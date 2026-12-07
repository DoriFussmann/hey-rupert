"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  archiveSowSend,
  generateStatementOfWork,
  sendStatementOfWork,
  unarchiveSowSend,
} from "@/app/admin/actions";
import { FlowLayout, FlowPanel, flowButton, flowPrimaryButton, flowSmallButton } from "@/components/flow/flow-layout";
import { InfoButton, ModalButton } from "@/components/flow/modal-button";
import { MarkdownBody } from "@/components/markdown-body";
import { formatDateAtTime } from "@/lib/format";
import type { SowSend } from "@/lib/types";

export function GenerateStatementOfWork({
  clientId,
  sentContent,
  sends,
}: {
  clientId: string;
  sentContent: string;
  sends: SowSend[];
}) {
  const router = useRouter();
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<"generate" | "send" | string | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [view, setView] = useState<"active" | "archived">("active");

  const hasDraft = Boolean(draft.trim());
  const activeSend = sends.find((send) => !send.archived_at) ?? null;
  const hasActiveSend = Boolean(activeSend);
  const archivedCount = sends.filter((send) => send.archived_at).length;
  const canSend = hasDraft && !hasActiveSend && pending === null;
  const status = hasDraft
    ? "Ready to send"
    : hasActiveSend
      ? "Sent to client"
      : "Not generated";

  const visibleSends = useMemo(
    () =>
      sends.filter((send) =>
        view === "archived" ? Boolean(send.archived_at) : !send.archived_at,
      ),
    [sends, view],
  );

  const tabClass = (active: boolean) =>
    `rounded-md px-md py-sm text-body-sm transition-colors duration-hover ${
      active
        ? "bg-primary text-white"
        : "border border-border bg-surface text-secondary hover:text-heading"
    }`;

  async function onGenerate() {
    setPending("generate");
    setError(null);
    setSuccess(null);

    try {
      const result = await generateStatementOfWork(clientId);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (!result.content) {
        setError("Unable to generate.");
        return;
      }
      setDraft(result.content);
      setSuccess("Generated from the Statement of Work template.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to generate.");
    } finally {
      setPending(null);
    }
  }

  async function onSend() {
    if (!canSend) return;
    setPending("send");
    setError(null);
    setSuccess(null);

    try {
      const result = await sendStatementOfWork(clientId, draft);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (result.firstPush) {
        setSuccess(
          "Sent to the client portal. No email sent: it goes with your welcome email.",
        );
      } else if (result.clientEmail.ok) {
        setSuccess("Sent to the client portal and emailed the client.");
      } else {
        setSuccess("Sent to the client portal.");
        setError(`The client was not emailed. ${result.clientEmail.reason}`);
      }
      setDraft("");
      setView("active");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to send.");
    } finally {
      setPending(null);
    }
  }

  async function onArchive(sendId: string, archived: boolean) {
    setPending(sendId);
    setError(null);
    setSuccess(null);

    try {
      const result = archived
        ? await unarchiveSowSend(clientId, sendId)
        : await archiveSowSend(clientId, sendId);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setSuccess(archived ? "Restored to the send log." : "Archived.");
      router.refresh();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to update that record.",
      );
    } finally {
      setPending(null);
    }
  }

  const shownText = hasDraft ? draft : sentContent.trim() ? sentContent : "";

  return (
    <section className="mt-lg">
      <FlowLayout
        left={
          <>
            <FlowPanel
              title="Statement of Work"
              tone="mine"
              actions={
                <InfoButton title="Statement of Work">
                  <p>
                    Generate from the Forms template, then send it to this client. A
                    send can happen once; archive the record to send again.
                  </p>
                </InfoButton>
              }
            >
              <button
                type="button"
                onClick={onGenerate}
                disabled={pending !== null}
                className={`${flowButton} w-full`}
              >
                {pending === "generate"
                  ? "Generating…"
                  : "Generate Statement of Work"}
              </button>
              <button
                type="button"
                onClick={onSend}
                disabled={!canSend}
                title={
                  hasActiveSend
                    ? "Already sent. Archive that record to send again."
                    : undefined
                }
                className={`${flowPrimaryButton} w-full`}
              >
                {pending === "send" ? "Pushing…" : "Push to Client Portal"}
              </button>
              {error ? <p className="text-body-sm text-error">{error}</p> : null}
              {success ? (
                <p className="text-body-sm text-success">{success}</p>
              ) : null}
              <dl className="grid gap-xs text-body-sm">
                <div className="flex justify-between gap-sm">
                  <dt className="text-muted">Status</dt>
                  <dd>{status}</dd>
                </div>
                <div className="flex justify-between gap-sm">
                  <dt className="text-muted">Updated</dt>
                  <dd className="text-muted">
                    {hasDraft
                      ? "Just now"
                      : activeSend
                        ? formatDateAtTime(activeSend.sent_at)
                        : "—"}
                  </dd>
                </div>
              </dl>
              <ModalButton label="History" title="Send Log" size="lg">
{/* Archive and Restore are in this dialog: their result shows here too. */}
{error ? (
  <p role="alert" className="mb-md text-body-sm text-error">
    {error}
  </p>
) : null}
{success ? <p className="mb-md text-body-sm text-success">{success}</p> : null}
                <div className="flex flex-wrap items-end justify-between gap-md">
                  <p className="text-body-sm text-muted">
                    One record is written when you send. Archive a row to hide it.
                  </p>
                  <div className="flex gap-sm">
                    <button
                      type="button"
                      className={tabClass(view === "active")}
                      onClick={() => setView("active")}
                    >
                      Active
                    </button>
                    <button
                      type="button"
                      className={tabClass(view === "archived")}
                      onClick={() => setView("archived")}
                    >
                      Archived{archivedCount > 0 ? ` (${archivedCount})` : ""}
                    </button>
                  </div>
                </div>
                {visibleSends.length === 0 ? (
                  <p className="mt-md text-body-sm text-muted">
                    {view === "archived"
                      ? "No archived sends."
                      : "No statements of work sent yet."}
                  </p>
                ) : (
                  <div className="mt-md overflow-x-auto">
                    <table className="w-full text-left text-body-sm">
                      <thead>
                        <tr className="border-b border-border text-label uppercase tracking-label text-muted">
                          <th className="py-sm pr-md font-medium">Document</th>
                          <th className="py-sm pr-md font-medium">Sent</th>
                          <th className="py-sm pr-md font-medium">Status</th>
                          <th className="py-sm font-medium"> </th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleSends.map((send) => (
                          <tr
                            key={send.id}
                            className="border-t border-border first:border-t-0"
                          >
                            <td className="py-md pr-md text-heading">
                              Statement of Work
                            </td>
                            <td className="py-md pr-md text-muted">
                              {formatDateAtTime(send.sent_at)}
                            </td>
                            <td className="py-md pr-md">
                              {send.archived_at ? "Archived" : "Sent to client"}
                            </td>
                            <td className="py-md text-right">
                              <button
                                type="button"
                                onClick={() => onArchive(send.id, Boolean(send.archived_at))}
                                disabled={pending !== null}
                                className={flowSmallButton}
                              >
                                {pending === send.id
                                  ? send.archived_at
                                    ? "Restoring…"
                                    : "Archiving…"
                                  : send.archived_at
                                    ? "Restore"
                                    : "Archive"}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </ModalButton>
            </FlowPanel>
          </>
        }
        right={
          <FlowPanel
            title={
              hasDraft
                ? "Statement of Work Text — Template from Forms"
                : sentContent.trim()
                  ? "Statement of Work Text — Sent to Client"
                  : "Statement of Work Text"
            }
          >
            {shownText ? (
              <MarkdownBody
                content={shownText}
                emptyLabel={hasDraft ? "Nothing generated yet." : "Nothing sent yet."}
              />
            ) : (
              <p className="text-body-sm text-muted">Not generated yet.</p>
            )}
          </FlowPanel>
        }
      />
    </section>
  );
}
