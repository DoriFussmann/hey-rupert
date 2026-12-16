"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { previewSoftLaunchEmailAction, releaseAndGoLiveAction, saveSoftLaunchNoteAction, undoGoLiveAction, undoSummaryAction } from "@/app/admin/war-room/actions";
import { askConfirm } from "@/components/confirm-dialog";

const BUTTON = "rounded-md border border-border bg-surface px-sm py-[3px] text-[12px] text-secondary transition-colors duration-hover hover:border-secondary/40 hover:text-heading disabled:opacity-40";
const PRIMARY = "rounded-md border border-primary bg-primary px-sm py-[3px] text-[12px] text-white transition-colors duration-hover hover:opacity-90 disabled:opacity-40";
const NOTE_MAX = 1000;

type Props = {
  clientId: string;
  company: string;
  tableReady: boolean;
  testPilot: boolean;
  /** Why the release can't be used yet (the Soft Launch's last day isn't done), or null. */
  wait?: string | null;
  /** `continuingSent`: the client was already emailed that they continue at 15 (before the one action). */
  goLive: { approved: boolean; effect: string; undo: string | null; by: string | null; continuingSent: boolean; /** The first full-pace day as the page shows it (approved, or if released now). */ from: string | null };
  summary: { approved: boolean; sent: boolean; effect: string; undoable: boolean; by: string | null; note: string };
};

type Preview = { to: string; subject: string; body: string; variant: string; summary: string[]; from: string | null; final: boolean; edited?: boolean };
const SUBJECT_MAX = 200;
const BODY_MAX = 10000;
const FIELD = "mt-[2px] block w-full rounded-md border border-border bg-surface px-sm py-xs text-[13px] text-heading";

/**
 * Rupert's one action for a client, "Release summary + Go Live": the preview of the client's email
 * (Live variant) and the client's numbers come first, with the note; confirming does both. Go Live and
 * the summary each keep their own undo while it can still be undone.
 */
export function SoftLaunchControls({ clientId, company, tableReady, testPilot, wait = null, goLive, summary }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const [note, setNote] = useState(summary.note);
  const [preview, setPreview] = useState<Preview | null>(null);
  // The client's email as Rupert words it in the preview: what he confirms is sent word for word.
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");

  const released = goLive.approved && (testPilot || summary.approved || summary.sent);
  const needsSummary = !testPilot && !summary.approved && !summary.sent;

  async function run(action: () => Promise<{ ok: true; value?: unknown } | { ok: false; error: string }>, success: (value: unknown) => string) {
    setBusy(true);
    setMessage(null);
    try {
      const result = await action();
      if (!result.ok) setMessage({ error: true, text: result.error });
      else {
        setMessage({ error: false, text: success(result.value) });
        setPreview(null);
        router.refresh();
      }
    } catch (err) {
      setMessage({ error: true, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  }

  async function loadPreview() {
    setBusy(true);
    setMessage(null);
    try {
      const result = await previewSoftLaunchEmailAction(clientId, note);
      if (!result.ok) setMessage({ error: true, text: result.error });
      else {
        setPreview(result.value);
        setSubject(result.value.subject);
        setBody(result.value.body);
      }
    } catch (err) {
      setMessage({ error: true, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  }

  // Editable only in the release's own preview (the summary not released yet).
  const canEdit = Boolean(preview) && needsSummary;
  const emailEdited = canEdit && preview !== null && (subject.trim() !== preview.subject.trim() || body.replace(/\r\n/g, "\n").trim() !== preview.body.trim());
  const emailEmpty = canEdit && (!subject.trim() || !body.trim());

  async function release() {
    const parts = [
      goLive.approved ? "" : goLive.effect.replace(/^Approving now: /, "Go Live: "),
      needsSummary ? `Client summary: ${summary.effect.replace(/^Releasing /, "it ")}` : testPilot ? "Test Pilot client: Go Live only, no client email." : "",
      goLive.continuingSent && !goLive.approved ? "The client was already emailed that they continue at 15 a day: tell them about the full pace yourself, separately." : "",
      emailEdited ? "The client's email goes with your edits, word for word." : "",
    ].filter(Boolean);
    if (!(await askConfirm(`Release summary + Go Live for ${company}? ${parts.join(" ")}`))) return;
    await run(
      () => releaseAndGoLiveAction(clientId, note, preview?.from ?? goLive.from, emailEdited ? { subject, body } : null),
      (value) => {
        const v = value as { sent?: boolean; reason?: string } | undefined;
        return v?.sent ? "Released: Go Live approved and the client summary sent." : `Released.${v?.reason ? ` ${v.reason}` : ""}`;
      },
    );
  }

  async function undoGoLive() {
    const withdraw = summary.approved && !summary.sent ? " The client summary, not sent yet, is withdrawn with it." : "";
    if (!(await askConfirm(`Undo Go Live for ${company}? The campaign stays at the Soft Launch pace.${withdraw}`))) return;
    await run(() => undoGoLiveAction(clientId), () => "Go Live undone.");
  }

  const noteChanged = note.trim() !== summary.note.trim();

  return (
    <div className="space-y-md text-[13px]">
      <div>
        <p className="font-medium text-heading">Release summary + Go Live</p>
        <p className="text-secondary">
          {goLive.approved ? `Go Live approved${goLive.by ? ` by ${goLive.by}` : ""}. ` : ""}
          {goLive.effect}
        </p>
        <p className="text-secondary">
          {summary.approved && summary.by && !summary.sent ? `Summary released by ${summary.by}. ` : ""}
          {summary.effect}
        </p>
        {!released && wait ? <p className="mt-[2px] text-[12px] text-warning">{wait}</p> : null}
        {released ? null : (
          <p className="mt-[2px] text-[12px] text-secondary">To hold, don&apos;t release: the campaign stays at the Soft Launch pace and the client gets no email.</p>
        )}
      </div>

      {testPilot ? null : (
        <label className="block">
          <span className="text-[12px] text-secondary">Note to the client (optional; goes under &ldquo;What happens next&rdquo;)</span>
          <textarea
            className="mt-[2px] block w-full rounded-md border border-border bg-surface px-sm py-xs text-[13px] text-heading"
            rows={3}
            maxLength={NOTE_MAX}
            value={note}
            disabled={busy || summary.sent || summary.approved || !tableReady}
            onChange={(e) => {
              setNote(e.target.value);
              setPreview(null);
            }}
          />
        </label>
      )}

      <div className="flex flex-wrap gap-sm">
        {released ? null : needsSummary && !preview ? (
          <button type="button" className={PRIMARY} disabled={busy || !tableReady || Boolean(wait)} title={wait ?? undefined} onClick={loadPreview}>
            Release summary + Go Live…
          </button>
        ) : (
          <button type="button" className={PRIMARY} disabled={busy || !tableReady || Boolean(wait) || emailEmpty} title={wait ?? (emailEmpty ? "The email needs a subject and a body." : undefined)} onClick={release}>
            {needsSummary ? "Confirm: Release summary + Go Live" : testPilot ? "Approve Go Live" : "Release summary + Go Live"}
          </button>
        )}
        {preview ? (
          <button type="button" className={BUTTON} disabled={busy} onClick={() => setPreview(null)}>
            Cancel
          </button>
        ) : null}
        {goLive.approved ? (
          <button type="button" className={BUTTON} disabled={busy || Boolean(goLive.undo)} title={goLive.undo ?? undefined} onClick={undoGoLive}>
            Undo Go Live
          </button>
        ) : null}
        {summary.approved && !summary.sent ? (
          <button type="button" className={BUTTON} disabled={busy || !summary.undoable} onClick={() => run(() => undoSummaryAction(clientId), () => "Client summary withdrawn.")}>
            Undo Summary
          </button>
        ) : null}
        {!summary.sent && !summary.approved && noteChanged && !testPilot && goLive.approved ? (
          <button type="button" className={BUTTON} disabled={busy || !tableReady} onClick={() => run(() => saveSoftLaunchNoteAction(clientId, note), () => "Note saved.")}>
            Save Note
          </button>
        ) : null}
        {!testPilot && !preview && !needsSummary ? (
          <button type="button" className={BUTTON} disabled={busy} onClick={loadPreview}>
            Preview Client Email
          </button>
        ) : null}
      </div>
      {goLive.approved && goLive.undo ? <p className="text-[12px] text-secondary">{goLive.undo}</p> : null}

      {message ? (
        <p role={message.error ? "alert" : "status"} className={message.error ? "text-error" : "text-[#2F6B4F]"}>
          {message.text}
        </p>
      ) : null}

      {preview ? (
        <div className="space-y-sm rounded-md border border-border bg-background px-sm py-xs">
          <div>
            <p className="text-[12px] text-secondary">
              Client email · to {preview.to} · {preview.variant === "live" ? "Live at full pace" : "continuing at 15 a day"}
              {preview.final ? "" : " · numbers as of now; final numbers after day 10"}
              {preview.edited ? " · as you edited it" : ""}
            </p>
            {canEdit ? (
              <>
                <label className="mt-xs block">
                  <span className="text-[12px] text-secondary">Subject</span>
                  <input type="text" className={`${FIELD} font-medium`} maxLength={SUBJECT_MAX} value={subject} disabled={busy} onChange={(e) => setSubject(e.target.value)} />
                </label>
                <label className="mt-xs block">
                  <span className="text-[12px] text-secondary">Email (edit anything; lines starting with &ldquo;- &rdquo; become bullets, a web address becomes a link)</span>
                  <textarea className={`${FIELD} font-sans leading-relaxed`} rows={Math.min(40, Math.max(16, body.split("\n").length + 2))} maxLength={BODY_MAX} value={body} disabled={busy} onChange={(e) => setBody(e.target.value)} />
                </label>
                <p className="mt-[2px] flex flex-wrap items-center gap-sm text-[12px] text-secondary">
                  {emailEdited ? (
                    <>
                      <span className="text-warning">Edited: the client gets this text word for word, numbers included. Changing the note or cancelling discards the edits.</span>
                      <button
                        type="button"
                        className={BUTTON}
                        disabled={busy}
                        onClick={() => {
                          setSubject(preview.subject);
                          setBody(preview.body);
                        }}
                      >
                        Reset to generated
                      </button>
                    </>
                  ) : (
                    <span>Not edited: the email goes as generated.</span>
                  )}
                </p>
              </>
            ) : (
              <>
                <p className="mt-xs font-medium text-heading">{preview.subject}</p>
                <pre className="mt-xs whitespace-pre-wrap font-sans text-[13px] text-[#2D2D2D]">{preview.body}</pre>
              </>
            )}
          </div>
          <div>
            <p className="text-[12px] text-secondary">
              Client summary · the client&apos;s numbers (replies passed to their Investor Inbox only)
              {preview.final ? "" : " · numbers as of now; final numbers after day 10"}
            </p>
            <ul className="mt-xs text-[13px] text-[#2D2D2D]">
              {preview.summary.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}
    </div>
  );
}
