"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { saveFeedbackReplies, sendFeedbackReplies, type ReplyEdit } from "@/app/admin/feedback-reply-actions";
import { respondAndHandOver } from "@/app/admin/setup-actions";
import { askConfirm } from "@/components/confirm-dialog";
import { FlowPanel, flowButton, flowPrimaryButton } from "@/components/flow/flow-layout";
import { InfoButton, ModalButton } from "@/components/flow/modal-button";
import { formatDateAtTime } from "@/lib/format";
import {
  REPLY_MAX,
  REPLY_STATUSES,
  REPLY_STATUS_LABEL,
  isUnsent,
  type InboxItem,
  type ReplyStatus,
} from "@/lib/feedback-points";
import { VIEWER_COMMENT_STEP_LABEL, type ViewerCommentStep } from "@/lib/viewer-comments";

type Edit = { reply: string; status: ReplyStatus };

const STATUS_TONE: Record<ReplyStatus, string> = {
  open: "text-warning",
  changed: "text-success",
  not_changing: "text-secondary",
  needs_input: "text-primary",
};

/**
 * Rupert's inbox for one step: every point of the client's feedback and every
 * viewer comment, one by one. Each takes a reply and a status. Nothing reaches
 * the client until "Respond", which sends all new replies together.
 */
export function FeedbackInbox({
  clientId,
  step,
  items,
  handover = null,
}: {
  clientId: string;
  step: ViewerCommentStep;
  items: InboxItem[];
  /**
   * The Outreach Narrative, when the client asked for changes: Respond can
   * also move the step on (a new version for the client to confirm, or the
   * change applied and confirmed). `blocked`: what Rupert has to do first.
   */
  handover?: { blocked: string | null; clientName: string } | null;
}) {
  const router = useRouter();
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [busy, setBusy] = useState<"save" | "send" | "client" | "apply" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const current = (item: InboxItem): Edit => edits[item.id] ?? { reply: item.reply, status: item.status };
  const dirty = useMemo(
    () =>
      items.filter((item) => {
        const edit = edits[item.id];
        return edit && (edit.reply.trim() !== item.reply.trim() || edit.status !== item.status);
      }),
    [edits, items],
  );
  const toSend = items.filter((item) => isUnsent({ ...item, ...current(item) }));
  const open = items.filter((item) => current(item).status === "open").length;
  const needsInput = toSend.some((item) => current(item).status === "needs_input");
  const latest = items.length > 0 ? Math.max(...items.map((item) => item.version)) : 0;
  const now = items.filter((item) => item.version === latest);
  const older = items.filter((item) => item.version !== latest);

  if (items.length === 0) return null;

  function change(item: InboxItem, patch: Partial<Edit>) {
    setNotice(null);
    setEdits((all) => ({ ...all, [item.id]: { ...current(item), ...patch } }));
  }

  function payload(): ReplyEdit[] {
    return dirty.map((item) => ({ pointId: item.id, ...current(item) }));
  }

  async function run(kind: "save" | "send") {
    if (busy) return;
    setBusy(kind);
    setError(null);
    setNotice(null);
    try {
      const result =
        kind === "save"
          ? await saveFeedbackReplies(clientId, step, payload())
          : await sendFeedbackReplies(clientId, step, payload());
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setEdits({});
      setNotice(
        kind === "save"
          ? "Saved. The client hasn't seen these yet."
          : `Sent ${result.sent} ${result.sent === 1 ? "reply" : "replies"}. ${
              result.emailed ? "They are in the portal and in an email." : "They are in the portal, but the email did not go out."
            }`,
      );
      router.refresh();
    } catch {
      setError("That did not go through. Please try again.");
    } finally {
      setBusy(null);
    }
  }

  /** Respond, and move the narrative on: to the client to confirm, or applied and confirmed. */
  async function handOver(mode: "client" | "apply") {
    if (busy || !handover) return;
    const who = handover.clientName || "the client";
    const count = `${toSend.length} ${toSend.length === 1 ? "reply" : "replies"}`;
    const question =
      mode === "client"
        ? `Send ${count} and push the narrative as a new version for ${who} to confirm? One email goes out with both. It becomes their turn.`
        : `Send ${count}, save the narrative as a new version and mark it confirmed (no second confirmation)? One email goes out with both, and matching opens.`;
    if (!(await askConfirm(question))) return;
    setBusy(mode);
    setError(null);
    setNotice(null);
    try {
      const result = await respondAndHandOver(clientId, payload(), mode);
      if (!result.ok) {
        setError(result.error);
        router.refresh();
        return;
      }
      setEdits({});
      const done = `Sent ${result.sent} ${result.sent === 1 ? "reply" : "replies"}. Version ${result.version} is in the portal${
        mode === "client" ? `: it is ${who}'s turn to confirm.` : " and confirmed: matching is open."
      }`;
      if (result.emailed) setNotice(done);
      else setError(`${done} But the email did not go out: ${who} has not been told about version ${result.version}. Tell them yourself.`);
      router.refresh();
    } catch {
      setError("That did not go through. Refresh to see what was sent before trying again.");
    } finally {
      setBusy(null);
    }
  }

  const row = (item: InboxItem) => {
    const edit = current(item);
    const unsent = isUnsent({ ...item, ...edit });
    return (
      <li key={item.id} className="rounded-md border border-border bg-background px-md py-md">
        <p className="text-body-sm text-secondary">
          <span className="font-medium text-heading">{item.author}</span>
          {item.source === "viewer" ? " · viewer" : ""} · {item.label} · version {item.version}
          {item.at ? ` · ${formatDateAtTime(item.at)}` : ""}
        </p>
        <p className="mt-xs whitespace-pre-wrap text-body-sm text-body">{item.text}</p>
        <div className="mt-sm grid gap-sm">
          <select
            aria-label={`Status of the point from ${item.author}`}
            className={`w-full rounded-md border border-border bg-surface px-sm py-sm text-body-sm ${STATUS_TONE[edit.status]}`}
            value={edit.status}
            disabled={busy !== null}
            onChange={(event) => change(item, { status: event.target.value as ReplyStatus })}
          >
            {REPLY_STATUSES.map((status) => (
              <option key={status} value={status}>
                {REPLY_STATUS_LABEL[status]}
              </option>
            ))}
          </select>
          <textarea
            aria-label={`Reply to the point from ${item.author}`}
            className="w-full min-w-0 rounded-md border border-border bg-surface px-sm py-sm text-body-sm text-body outline-none focus:border-primary"
            rows={2}
            maxLength={REPLY_MAX}
            placeholder="Your reply"
            value={edit.reply}
            disabled={busy !== null}
            onChange={(event) => change(item, { reply: event.target.value })}
          />
        </div>
        <p className="mt-xs text-label uppercase tracking-label text-muted">
          {unsent
            ? item.publishedAt
              ? "Changed since it was sent"
              : "Not sent yet"
            : item.publishedAt
              ? `Sent ${formatDateAtTime(item.publishedAt)}`
              : "No reply yet"}
        </p>
      </li>
    );
  };

  return (
    <FlowPanel
      tone="client"
      title={`Feedback · ${VIEWER_COMMENT_STEP_LABEL[step]}`}
      meta={`${items.length} ${items.length === 1 ? "point" : "points"} · ${open} open · ${toSend.length} to send`}
      actions={
        <InfoButton title="Feedback">
          <p>
            Reply to each, then Respond: the client and their viewers see every reply in the portal and get one email.
          </p>
          {handover ? (
            <>
              <p>Respond sends the replies only. The step stays with you.</p>
              <p>
                Respond &amp; Client&apos;s Turn also pushes the narrative, as it is now, as a new version for the client to confirm. One email carries the replies and says the new version is ready.
              </p>
              <p>
                Respond &amp; Apply also saves the narrative as a new version and marks it confirmed, without a second confirmation. Matching opens. One email carries the replies and says the change is made.
              </p>
            </>
          ) : null}
        </InfoButton>
      }
    >
      <ol className="space-y-sm">{now.map(row)}</ol>
      {older.length > 0 ? (
        <ModalButton
          label={`Earlier Versions · ${older.length} ${older.length === 1 ? "point" : "points"}`}
          title="Earlier Versions"
          size="lg"
          className={`${flowButton} w-full`}
        >
          <ol className="space-y-sm">{older.map(row)}</ol>
        </ModalButton>
      ) : null}
      <div className="grid gap-xs">
        <button
          type="button"
          className={`${flowButton} w-full`}
          disabled={busy !== null || dirty.length === 0}
          onClick={() => void run("save")}
        >
          {busy === "save" ? "Saving…" : "Save"}
        </button>
        <button
          type="button"
          className={`${flowPrimaryButton} w-full`}
          disabled={busy !== null || toSend.length === 0}
          onClick={() => void run("send")}
        >
          {busy === "send"
            ? "Sending…"
            : toSend.length > 0
              ? `Respond: Send ${toSend.length} ${toSend.length === 1 ? "Reply" : "Replies"}`
              : "Respond"}
        </button>
        {handover ? (
          <>
            <button
              type="button"
              className={`${flowButton} w-full`}
              disabled={busy !== null || toSend.length === 0 || Boolean(handover.blocked)}
              onClick={() => void handOver("client")}
            >
              {busy === "client" ? "Sending…" : "Respond & Client's Turn"}
            </button>
            <button
              type="button"
              className={`${flowButton} w-full`}
              disabled={busy !== null || toSend.length === 0 || Boolean(handover.blocked) || needsInput}
              title={needsInput ? `A reply says "Need your input": a confirmed narrative has nowhere for the client to answer.` : undefined}
              onClick={() => void handOver("apply")}
            >
              {busy === "apply" ? "Applying…" : "Respond & Apply"}
            </button>
            {handover.blocked ? <p className="text-body-sm text-warning">To hand it over: {handover.blocked.replace(/^First /, "first ")}</p> : null}
          </>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-body-sm text-error">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="text-body-sm text-success">
          {notice}
        </p>
      ) : null}
    </FlowPanel>
  );
}
