"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  approveGoLiveAction,
  approveSummaryAction,
  previewSoftLaunchEmailAction,
  saveSoftLaunchNoteAction,
  undoGoLiveAction,
  undoSummaryAction,
} from "@/app/admin/war-room/actions";
import { askConfirm } from "@/components/confirm-dialog";

const BUTTON = "rounded-md border border-border bg-surface px-sm py-[3px] text-[12px] text-secondary transition-colors duration-hover hover:border-secondary/40 hover:text-heading disabled:opacity-40";
const PRIMARY = "rounded-md border border-primary bg-primary px-sm py-[3px] text-[12px] text-white transition-colors duration-hover hover:opacity-90 disabled:opacity-40";
const NOTE_MAX = 1000;

type Props = {
  clientId: string;
  company: string;
  tableReady: boolean;
  testPilot: boolean;
  /** `continuingSent`: the client was already emailed that they continue at 15. */
  goLive: { approved: boolean; effect: string; undo: string | null; by: string | null; continuingSent: boolean };
  summary: { approved: boolean; sent: boolean; effect: string; undoable: boolean; by: string | null; note: string };
};

/** Rupert's two independent approvals for one client, each with its undo while it still can be undone. */
export function SoftLaunchControls({ clientId, company, tableReady, testPilot, goLive, summary }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const [note, setNote] = useState(summary.note);
  const [preview, setPreview] = useState<{ to: string; subject: string; body: string; variant: string } | null>(null);

  async function run(action: () => Promise<{ ok: true; value?: unknown } | { ok: false; error: string }>, success: (value: unknown) => string) {
    setBusy(true);
    setMessage(null);
    try {
      const result = await action();
      if (!result.ok) setMessage({ error: true, text: result.error });
      else {
        setMessage({ error: false, text: success(result.value) });
        router.refresh();
      }
    } catch (err) {
      setMessage({ error: true, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  }

  async function approveGoLive() {
    const told = goLive.continuingSent ? " The client was already emailed that they continue at 15 a day: tell them about the full pace yourself, separately." : "";
    if (!(await askConfirm(`Approve Go Live for ${company}? ${goLive.effect.replace(/^Approving now: /, "")}${told}`))) return;
    await run(() => approveGoLiveAction(clientId), () => "Go Live approved.");
  }

  async function undoGoLive() {
    if (!(await askConfirm(`Undo Go Live for ${company}? The campaign stays at the Soft Launch pace.`))) return;
    await run(() => undoGoLiveAction(clientId), () => "Go Live undone.");
  }

  async function approveSummary() {
    if (!(await askConfirm(`Approve the client summary for ${company}? ${summary.effect.replace(/^Approving /, "It ")}`))) return;
    await run(
      () => approveSummaryAction(clientId, note),
      (value) => {
        const v = value as { sent?: boolean; reason?: string } | undefined;
        return v?.sent ? "Approved and sent." : `Approved.${v?.reason ? ` ${v.reason}` : ""}`;
      },
    );
  }

  async function showPreview() {
    if (preview) return setPreview(null);
    setBusy(true);
    setMessage(null);
    try {
      const result = await previewSoftLaunchEmailAction(clientId, note);
      if (!result.ok) setMessage({ error: true, text: result.error });
      else setPreview(result.value);
    } finally {
      setBusy(false);
    }
  }

  const noteChanged = note.trim() !== summary.note.trim();

  return (
    <div className="space-y-md text-[13px]">
      <div>
        <p className="font-medium text-heading">Go Live</p>
        <p className="text-secondary">
          {goLive.approved ? `Approved${goLive.by ? ` by ${goLive.by}` : ""}. ` : ""}
          {goLive.effect}
        </p>
        <div className="mt-xs flex flex-wrap gap-sm">
          {goLive.approved ? (
            <button type="button" className={BUTTON} disabled={busy || Boolean(goLive.undo)} title={goLive.undo ?? undefined} onClick={undoGoLive}>
              Undo Go Live
            </button>
          ) : (
            <button type="button" className={PRIMARY} disabled={busy || !tableReady} onClick={approveGoLive}>
              Approve Go Live
            </button>
          )}
        </div>
        {goLive.approved && goLive.undo ? <p className="mt-[2px] text-[12px] text-secondary">{goLive.undo}</p> : null}
      </div>

      <div>
        <p className="font-medium text-heading">Client Summary</p>
        <p className="text-secondary">
          {summary.approved && summary.by && !summary.sent ? `By ${summary.by}. ` : ""}
          {summary.effect}
        </p>
        <label className="mt-xs block">
          <span className="text-[12px] text-secondary">Note to the client (shown when continuing at 15)</span>
          <textarea
            className="mt-[2px] block w-full rounded-md border border-border bg-surface px-sm py-xs text-[13px] text-heading"
            rows={3}
            maxLength={NOTE_MAX}
            value={note}
            disabled={busy || summary.sent || !tableReady || testPilot}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        <div className="mt-xs flex flex-wrap gap-sm">
          {summary.approved ? (
            <button type="button" className={BUTTON} disabled={busy || !summary.undoable} onClick={() => run(() => undoSummaryAction(clientId), () => "Client summary approval undone.")}>
              Undo Client Summary
            </button>
          ) : (
            <button type="button" className={PRIMARY} disabled={busy || !tableReady || testPilot} onClick={approveSummary}>
              Approve Client Summary
            </button>
          )}
          {!summary.sent && noteChanged ? (
            <button type="button" className={BUTTON} disabled={busy || !tableReady} onClick={() => run(() => saveSoftLaunchNoteAction(clientId, note), () => "Note saved.")}>
              Save Note
            </button>
          ) : null}
          <button type="button" className={BUTTON} disabled={busy} onClick={showPreview}>
            {preview ? "Hide Client Email" : "Preview Client Email"}
          </button>
        </div>
      </div>

      {message ? (
        <p role={message.error ? "alert" : "status"} className={message.error ? "text-error" : "text-[#2F6B4F]"}>
          {message.text}
        </p>
      ) : null}

      {preview ? (
        <div className="rounded-md border border-border bg-background px-sm py-xs">
          <p className="text-[12px] text-secondary">
            To {preview.to} · {preview.variant === "live" ? "Live at full pace" : "continuing at 15 a day"} (as Go Live stands now)
          </p>
          <p className="mt-xs font-medium text-heading">{preview.subject}</p>
          <pre className="mt-xs whitespace-pre-wrap font-sans text-[13px] text-[#2D2D2D]">{preview.body}</pre>
        </div>
      ) : null}
    </div>
  );
}
