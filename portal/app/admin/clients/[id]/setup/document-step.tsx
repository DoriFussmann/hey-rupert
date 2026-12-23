"use client";
import { askConfirm } from "@/components/confirm-dialog";

import { AutoTextarea, EmailBodyField } from "@/components/email-body-field";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  draftSetupEmail,
  saveSetupDraft,
  pushCopyNoConfirmation,
  pushSetupDocument,
  sendSetupDocument,
} from "@/app/admin/setup-actions";
import { ADMIN_BLOCKED, inputClass } from "@/app/admin/clients/[id]/setup/shared";
import { FlowPanel, flowButton, flowPrimaryButton } from "@/components/flow/flow-layout";
import { InfoButton, ModalButton } from "@/components/flow/modal-button";
import { formatDateAtTime } from "@/lib/format";
import { investorListEmailHtml } from "@/lib/investor-list-email";
import { withClientNote } from "@/lib/investor-list-note";
import {
  EMAIL_BODY_MAX,
  EMAIL_SUBJECT_MAX,
  NOTE_MAX,
  clientEmailProblem,
  isSharedWithClient,
  type ClientEmailDraft,
  type SetupDocumentStep,
  type SetupItem,
  type SetupStepState,
} from "@/lib/setup";

type Pending = null | "save" | "draft" | "send" | "push";
/** Where the draft stands: all saved, a change waiting to be saved, being saved now, or a save that failed. */
export type DraftSaveState = "saved" | "unsaved" | "saving" | "failed";
/** Email Copy's three ways to push (CEO, 2026-12-23). */
type PushChoice = "confirm" | "fyi" | "silent";
const CHOICES: { key: PushChoice; label: string; detail: string }[] = [
  { key: "confirm", label: "Email, ask them to confirm", detail: "The client gets the email and confirms the new version in their portal." },
  { key: "fyi", label: "Email as an FYI, no confirmation", detail: "The client gets the email as an update. The version is recorded as agreed; they aren't asked to confirm." },
  { key: "silent", label: "No email, no confirmation", detail: "Nothing is sent. The version is recorded as agreed, as something Rupert did; they see it next time they open the portal." },
];
type Message = { kind: "ok" | "error"; text: string } | null;

const labelClass = "block text-label uppercase tracking-label text-muted";

function errorText(err: unknown, fallback: string) {
  return err instanceof Error ? err.message : fallback;
}

/** One line on where the step stands, for under the panel title. */
export function sendStatus(row: SetupStepState | null) {
  if (!row || !isSharedWithClient(row)) return "Not sent yet.";
  const entry = row.history.find((item) => item.version === row.version);
  const parts = [
    `Version ${row.version} sent${row.published_at ? ` ${formatDateAtTime(row.published_at)}` : ""}`,
    entry?.emailed_at ? "emailed" : "not emailed",
    row.client_viewed_at ? `opened ${formatDateAtTime(row.client_viewed_at)}` : "not opened yet",
    row.status === "with_client"
      ? "waiting for the client to confirm"
      : row.status === "changes_requested"
        ? "the client asked for changes"
        : "confirmed",
  ];
  return `${parts.join(" · ")}.`;
}

function answerText(row: SetupStepState, version: number) {
  const response = row.history.find((item) => item.version === version)?.response;
  if (response) {
    if (response.by === "rupert") return `No confirmation needed (recorded by Rupert) ${formatDateAtTime(response.at)}`;
    return `${response.decision === "confirmed" ? "Confirmed" : "Changes requested"} ${formatDateAtTime(response.at)}`;
  }
  if (version !== row.version) return "No answer";
  if (row.status === "published") return "Sent before confirming existed · counts as confirmed";
  return row.status === "with_client" ? "Waiting" : "—";
}

/**
 * The bottom of the Outreach Narrative and Investor Matching panels: the
 * email (drafted by AI, editable), Save draft, Push to
 * Client Portal & Send, an optional preview, and the send log. The panel owns
 * the document; the email is saved with it.
 */
export function DocumentStep({
  clientId,
  step,
  item,
  row,
  to,
  draft,
  initialEmail,
  dirty,
  onSaved,
  problem,
  warning = null,
  busy,
  pushSummary,
  clientPreview,
  sendHint,
  autoSave = false,
  confirmChoice = false,
  onSaveState,
  saveRef,
}: {
  clientId: string;
  step: SetupDocumentStep;
  item: SetupItem;
  row: SetupStepState | null;
  /** The client's email address. */
  to: string;
  /** The document as edited (without the email). */
  draft: object;
  initialEmail: ClientEmailDraft;
  /** The document has unsaved edits. */
  dirty: boolean;
  onSaved: () => void;
  /** Why the document cannot be sent yet. */
  problem: string | null;
  /** Worth knowing before pushing, but not blocking: asked in the confirm. */
  warning?: string | null;
  /** The panel is busy (analyzing, building): actions wait. */
  busy: boolean;
  /** What Push to Client Portal & Send puts in the portal. Empty: no line. */
  pushSummary: string;
  /** The client's page as it will look after the push. Adds Preview as client. */
  clientPreview?: React.ReactNode;
  /** Shown above Send. The investor list uses it to say sending makes the list visible. */
  sendHint?: string;
  /** Saves the draft by itself shortly after each change. The client still sees nothing until a push. */
  autoSave?: boolean;
  /** Email Copy: one push, three choices (email + confirm, email as FYI, no email). */
  confirmChoice?: boolean;
  /** Told whenever the draft's save state changes, so the editor itself can show it. */
  onSaveState?: (state: DraftSaveState) => void;
  /** Set to "save the draft now", for a Save button beside the editor. */
  saveRef?: React.MutableRefObject<(() => void) | null>;
}) {
  const router = useRouter();
  const [email, setEmail] = useState<ClientEmailDraft>(initialEmail);
  const [savedEmail, setSavedEmail] = useState(JSON.stringify(initialEmail));
  const [pausedNote, setPausedNote] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [message, setMessage] = useState<Message>(null);

  // A first version is always confirmed by the client; so is the answer to their change request.
  const mustConfirm = !row?.version || row.status === "changes_requested";
  const [choice, setChoice] = useState<PushChoice>("confirm");
  const effective: PushChoice = confirmChoice && !mustConfirm ? choice : "confirm";
  // Which choice the email in the box was drafted for (this visit): a draft for the other one says the wrong thing.
  const [draftedFor, setDraftedFor] = useState<PushChoice | null>(null);
  const reachable = item.status !== "open";
  const locked = busy || pending !== null;
  const unsaved = dirty || JSON.stringify(email) !== savedEmail;
  const nextVersion = (row?.version ?? 0) + 1;
  const fullDraft = { ...draft, client_email: email };

  function markSaved() {
    onSaved();
    setSavedEmail(JSON.stringify(email));
  }

  // Auto-save: a moment after the last change, the draft as it is then is
  // saved. One save at a time; a change made meanwhile is saved next. After
  // a failure it waits for the next change, and Save Draft still works.
  const [auto, setAuto] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  // A short notice each time an auto-save lands; it goes away by itself.
  const [notice, setNotice] = useState(0);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(0), 2500);
    return () => clearTimeout(timer);
  }, [notice]);
  const saving = useRef(false);
  const failedKey = useRef<string | null>(null);
  const fullKey = JSON.stringify(fullDraft);
  useEffect(() => {
    if (!autoSave || !unsaved || busy || pending !== null || saving.current || failedKey.current === fullKey) return;
    const timer = setTimeout(() => {
      saving.current = true;
      setAuto("saving");
      saveSetupDraft(clientId, step, fullDraft)
        .then((result) => {
          if (!result.ok) throw new Error(result.error);
          saving.current = false;
          failedKey.current = null;
          // Marks this version as saved; anything typed since stays unsaved.
          markSaved();
          setAuto("saved");
          setNotice((count) => count + 1);
        })
        .catch(() => {
          saving.current = false;
          failedKey.current = fullKey;
          setAuto("failed");
        });
    }, 2000);
    return () => clearTimeout(timer);
    // `fullDraft` and `markSaved` are this render's: exactly the version `fullKey` names.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoSave, unsaved, busy, pending, fullKey, auto, clientId, step]);

  const saveState: DraftSaveState = !unsaved ? "saved" : auto === "saving" || pending === "save" ? "saving" : auto === "failed" ? "failed" : "unsaved";
  useEffect(() => {
    onSaveState?.(saveState);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saveState]);
  useEffect(() => {
    if (!saveRef) return;
    saveRef.current = () => void onSave();
    return () => {
      saveRef.current = null;
    };
  });

  // Leaving with a change not saved yet asks first.
  useEffect(() => {
    if (!autoSave || !unsaved) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [autoSave, unsaved]);

  async function onSave() {
    setPending("save");
    setMessage(null);
    try {
      const result = await saveSetupDraft(clientId, step, fullDraft);
      if (!result.ok) {
        setMessage({ kind: "error", text: result.error });
        return;
      }
      markSaved();
      setMessage({ kind: "ok", text: "Draft saved. The client sees nothing until you send." });
    } catch (err) {
      setMessage({ kind: "error", text: errorText(err, "Unable to save.") });
    } finally {
      setPending(null);
    }
  }

  async function onDraftEmail() {
    if (
      (email.subject.trim() || email.body.trim()) &&
      !(await askConfirm("Replace the subject and email with a new draft?"))
    ) {
      return;
    }
    setPending("draft");
    setMessage(null);
    try {
      const result = await draftSetupEmail(clientId, step, fullDraft, effective === "fyi" ? "fyi" : "confirm");
      if (!result.ok) {
        setMessage({ kind: "error", text: result.error });
        return;
      }
      setEmail({ ...result.email, note: email.note });
      setDraftedFor(effective);
      setPausedNote(result.pausedNote);
      setMessage({ kind: "ok", text: "Email drafted. Read it through, edit it, then save or send." });
    } catch (err) {
      setMessage({ kind: "error", text: errorText(err, "Unable to draft the email.") });
    } finally {
      setPending(null);
    }
  }

  async function onSend() {
    const blocker = problem ?? clientEmailProblem(email);
    if (blocker) {
      setMessage({ kind: "error", text: blocker });
      return;
    }
    const question = [
      warning ? `${warning}\n\nPush anyway?` : "",
      `Push version ${nextVersion} to the client's portal and email ${to || "the client"}?`,
      row?.status === "confirmed" || row?.status === "published"
        ? "They already confirmed the current version: they will be asked to confirm again."
        : row?.status === "with_client"
          ? "This replaces the version they have now."
          : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    if (!(await askConfirm(question))) return;

    setPending("send");
    setMessage(null);
    try {
      const result = await sendSetupDocument(clientId, step, fullDraft);
      if (!result.ok) {
        setMessage({ kind: "error", text: result.error });
        return;
      }
      markSaved();
      setMessage(
        result.clientEmail.ok
          ? { kind: "ok", text: `Version ${result.version} is in the client's portal, and the email was sent.` }
          : {
              kind: "error",
              text: `Version ${result.version} is in the client's portal, but the email was not sent: ${result.clientEmail.reason}`,
            },
      );
      router.refresh();
    } catch (err) {
      setMessage({ kind: "error", text: errorText(err, "Unable to send.") });
    } finally {
      setPending(null);
    }
  }

  async function onPushOnly() {
    if (problem) {
      setMessage({ kind: "error", text: problem });
      return;
    }
    const question = [
      warning ? `${warning}\n\nPush anyway?` : "",
      `Push version ${nextVersion} to the client's portal without an email? Nothing is sent to ${to || "the client"}: they see it next time they open the portal.`,
      row?.status === "confirmed" || row?.status === "published"
        ? "They already confirmed the current version: they will be asked to confirm again."
        : row?.status === "with_client"
          ? "This replaces the version they have now."
          : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    if (!(await askConfirm(question))) return;

    setPending("push");
    setMessage(null);
    try {
      const result = await pushSetupDocument(clientId, step, fullDraft);
      if (!result.ok) {
        setMessage({ kind: "error", text: result.error });
        return;
      }
      markSaved();
      setMessage({ kind: "ok", text: `Version ${result.version} is in the client's portal. No email was sent.` });
      router.refresh();
    } catch (err) {
      setMessage({ kind: "error", text: errorText(err, "Unable to push.") });
    } finally {
      setPending(null);
    }
  }

  /** Email Copy, no confirmation needed: with the email as an FYI, or with no email at all. */
  async function onPushAgreed(withEmail: boolean) {
    const blocker = problem ?? (withEmail ? clientEmailProblem(email) : null);
    if (blocker) {
      setMessage({ kind: "error", text: blocker });
      return;
    }
    const question = [
      warning ? `${warning}\n\nPush anyway?` : "",
      withEmail
        ? `Push version ${nextVersion} to the client's portal and email ${to || "the client"} as an update?`
        : `Push version ${nextVersion} to the client's portal with no email? Nothing is sent to ${to || "the client"}.`,
      "They are NOT asked to confirm: the version is recorded as agreed with them, by you.",
      withEmail && draftedFor === "confirm" ? "Careful: the email in the box was drafted to ask for a confirmation. Read it once more, or draft it again." : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    if (!(await askConfirm(question))) return;
    setPending(withEmail ? "send" : "push");
    setMessage(null);
    try {
      const result = await pushCopyNoConfirmation(clientId, fullDraft, withEmail);
      if (!result.ok) {
        setMessage({ kind: "error", text: result.error });
        return;
      }
      markSaved();
      const base = `Version ${result.version} is in the client's portal, recorded as agreed (no confirmation asked).`;
      setMessage(
        !withEmail
          ? { kind: "ok", text: `${base} No email was sent.` }
          : result.clientEmail?.ok
            ? { kind: "ok", text: `${base} The email was sent.` }
            : { kind: "error", text: `${base} But the email was not sent: ${result.clientEmail && !result.clientEmail.ok ? result.clientEmail.reason : "unknown reason"}` },
      );
      router.refresh();
    } catch (err) {
      setMessage({ kind: "error", text: errorText(err, "Unable to push.") });
    } finally {
      setPending(null);
    }
  }

  const history = [...(row?.history ?? [])].sort((a, b) => b.version - a.version);
  const noEmail = confirmChoice && effective === "silent";
  const choicePanel = confirmChoice ? (
    <FlowPanel title="How to Push">
      <div className="grid gap-sm" role="radiogroup" aria-label="How to push this version">
        {CHOICES.map((c) => {
          const disabled = locked || (mustConfirm && c.key !== "confirm");
          return (
            <label key={c.key} className={`flex items-start gap-sm text-body-sm ${disabled ? "opacity-50" : "cursor-pointer"}`}>
              <input type="radio" name={`push-choice-${step}`} className="mt-[3px]" checked={effective === c.key} disabled={disabled} onChange={() => setChoice(c.key)} />
              <span>
                <span className="text-heading">{c.label}</span>
                <span className="block text-muted">{c.detail}</span>
              </span>
            </label>
          );
        })}
      </div>
      {mustConfirm ? (
        <p className="text-body-sm text-muted">{row?.version ? "The client asked for changes: they confirm the new version." : "A first version is confirmed by the client."}</p>
      ) : null}
    </FlowPanel>
  ) : null;

  return (
    <>
      {choicePanel}
      {noEmail ? null : (
      <FlowPanel
        title={confirmChoice ? (effective === "fyi" ? "Email to the Client: an Update" : "Email to the Client: Asks Them to Confirm") : "Email to the Client"}
        meta={to ? `To ${to}` : undefined}
        actions={
          <>
            <InfoButton title="Email to the Client">
              <p>Goes out when you push. Edit anything before it goes.</p>
            </InfoButton>
            <button type="button" className={flowButton} disabled={locked} onClick={onDraftEmail}>
              {pending === "draft" ? "Drafting…" : "Draft Email"}
            </button>
          </>
        }
      >
        {pausedNote ? <p className="text-body-sm text-warning">{pausedNote}</p> : null}
        <label className={labelClass}>
          Subject
          <input
            className={`${inputClass} mt-sm normal-case tracking-normal`}
            value={email.subject}
            maxLength={EMAIL_SUBJECT_MAX}
            onChange={(event) => setEmail({ ...email, subject: event.target.value })}
          />
        </label>
        {step === "investor_list" ? (
          <label className={labelClass}>
            Note to client
            <AutoTextarea
              className={`${inputClass} mt-sm min-h-[80px] normal-case tracking-normal`}
              value={email.note ?? ""}
              maxLength={NOTE_MAX}
              placeholder="Optional. Added after the opening paragraph, before the tier list."
              onChange={(event) => setEmail({ ...email, note: event.target.value })}
            />
          </label>
        ) : null}
        <div>
          <p className={labelClass}>Email</p>
          <EmailBodyField
            className={`${inputClass} min-h-[160px] normal-case tracking-normal`}
            value={email.body}
            maxLength={EMAIL_BODY_MAX}
            label="Email"
            placeholder="Click Draft Email to write it from everything above and the company information."
            onChange={(body) => setEmail({ ...email, body })}
          />
        </div>
        {step === "investor_list" && email.body.trim() ? (
          <ModalButton label="Preview Email" title="Email Preview" size="lg" lazy className={`${flowButton} w-full`}>
            <p className="text-body text-heading">{email.subject.trim() || "(no subject)"}</p>
            <iframe
              title="Email preview"
              className="mt-sm h-[28rem] w-full rounded-card border border-border bg-surface"
              srcDoc={investorListEmailHtml(withClientNote(email.body, email.note))}
            />
          </ModalButton>
        ) : null}
        {confirmChoice && draftedFor && draftedFor !== effective && email.body.trim() ? (
          <p className="text-body-sm text-warning">
            This email was drafted {draftedFor === "fyi" ? "as an update" : "to ask for a confirmation"}. Click Draft Email to write it {effective === "fyi" ? "as an update" : "as a request to confirm"}.
          </p>
        ) : null}
      </FlowPanel>
      )}

      <FlowPanel
        actions={
          pushSummary ? (
            <InfoButton title="What the Push Sends">
              <p>{pushSummary}</p>
            </InfoButton>
          ) : undefined
        }
      >
        {sendHint ? <p className="text-body-sm text-secondary">{sendHint}</p> : null}
        <div className="grid gap-xs">
          {confirmChoice ? (
            <button
              type="button"
              className={`${flowPrimaryButton} w-full`}
              disabled={locked || !reachable}
              title={!reachable ? ADMIN_BLOCKED[step] : undefined}
              onClick={() => (effective === "confirm" ? void onSend() : void onPushAgreed(effective === "fyi"))}
            >
              {pending === "send" || pending === "push"
                ? "Pushing…"
                : effective === "confirm"
                  ? `Push v${nextVersion} & Email: Ask to Confirm`
                  : effective === "fyi"
                    ? `Push v${nextVersion} & Email: FYI, No Confirmation`
                    : `Push v${nextVersion}: No Email, No Confirmation`}
            </button>
          ) : (
            <>
          <button
            type="button"
            className={`${flowPrimaryButton} w-full`}
            disabled={locked || !reachable}
            title={!reachable ? ADMIN_BLOCKED[step] : undefined}
            onClick={onSend}
          >
            {pending === "send"
              ? "Sending…"
              : nextVersion > 1
                ? `Push to Client Portal & Send Email (v${nextVersion})`
                : "Push to Client Portal & Send Email"}
          </button>
          {row?.version ? (
            <button
              type="button"
              className={`${flowButton} w-full`}
              disabled={locked || !reachable}
              title="Updates the client's portal without emailing them"
              onClick={onPushOnly}
            >
              {pending === "push" ? "Pushing…" : `Push to Client Portal, No Email (v${nextVersion})`}
            </button>
          ) : null}
            </>
          )}
          <button type="button" className={`${flowButton} w-full`} disabled={locked} onClick={onSave}>
            {pending === "save" ? "Saving…" : "Save Draft"}
          </button>
          {clientPreview ? (
            <ModalButton label="Preview as Client" title="Preview as Client" size="xl" lazy className={`${flowButton} w-full`}>
              <p className={labelClass}>Preview as the Client · nothing is saved or sent</p>
              <div className="mt-md rounded-card border border-border bg-surface px-lg py-md">
                <p className="text-body-sm text-muted">Their portal, after you push version {nextVersion}</p>
                <div className="mt-md">{clientPreview}</div>
              </div>
              <div className="mt-md rounded-card border border-border bg-surface px-lg py-md">
                <p className="text-body-sm text-muted">The email{to ? ` to ${to}` : ""}</p>
                {email.subject.trim() || email.body.trim() ? (
                  <>
                    <p className="mt-sm text-body text-heading">{email.subject.trim() || "(no subject)"}</p>
                    {step === "investor_list" ? (
                      <iframe
                        title="Email preview in the client preview"
                        className="mt-sm h-[28rem] w-full rounded-card border border-border bg-background"
                        srcDoc={investorListEmailHtml(withClientNote(email.body, email.note))}
                      />
                    ) : (
                      <p className="mt-sm whitespace-pre-wrap text-body-sm text-body">{email.body}</p>
                    )}
                  </>
                ) : (
                  <p className="mt-sm text-body-sm text-muted">No email yet. Click Draft Email above.</p>
                )}
              </div>
            </ModalButton>
          ) : null}
          {row && history.length > 0 ? (
            <ModalButton label={`Send Log (${history.length})`} title="Send Log" size="lg" className={`${flowButton} w-full`}>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-body-sm">
                  <thead>
                    <tr className="text-label uppercase tracking-label text-muted">
                      <th className="py-sm pr-lg font-medium">Version</th>
                      <th className="py-sm pr-lg font-medium">Sent</th>
                      <th className="py-sm pr-lg font-medium">Emailed</th>
                      <th className="py-sm pr-lg font-medium">Opened</th>
                      <th className="py-sm font-medium">Client</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.map((entry) => {
                      const current = entry.version === row.version;
                      return (
                        <tr key={entry.version} className="border-t border-border align-top">
                          <td className="py-sm pr-lg text-heading">v{entry.version}</td>
                          <td className="py-sm pr-lg text-muted">
                            {entry.published_at ? formatDateAtTime(entry.published_at) : "—"}
                          </td>
                          <td className="py-sm pr-lg text-muted">
                            {entry.emailed_at ? formatDateAtTime(entry.emailed_at) : "—"}
                          </td>
                          <td className="py-sm pr-lg text-muted">
                            {current && row.client_viewed_at
                              ? formatDateAtTime(row.client_viewed_at)
                              : current
                                ? "Not yet"
                                : "—"}
                          </td>
                          <td className="py-sm">
                            {answerText(row, entry.version)}
                            {entry.response?.note ? (
                              <span className="mt-xs block whitespace-pre-wrap text-muted line-clamp-3">
                                {entry.response.note}
                              </span>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </ModalButton>
          ) : null}
        </div>
        {autoSave ? (
          <p className={`text-body-sm ${auto === "failed" && unsaved ? "text-error" : "text-muted"}`} aria-live="polite">
            {auto === "saving"
              ? "Saving…"
              : unsaved
                ? auto === "failed"
                  ? "Not saved. Click Save Draft."
                  : ""
                : ""}
          </p>
        ) : unsaved ? (
          <p className="text-body-sm text-warning">Unsaved changes</p>
        ) : null}
        {clientPreview && email.body.trim() && !row?.version ? (
          <p className="text-body-sm text-muted">Before you send: Preview as Client shows their portal page and the email exactly as they&apos;ll get them.</p>
        ) : null}
        {!reachable ? (
          <p className="text-body-sm text-muted">{ADMIN_BLOCKED[step]}. You can draft now.</p>
        ) : null}
        {message ? (
          <p
            role={message.kind === "error" ? "alert" : "status"}
            className={`text-body-sm ${message.kind === "ok" ? "text-success" : "text-error"}`}
          >
            {message.text}
          </p>
        ) : null}
      </FlowPanel>

      {autoSave ? (
        <p
          role="status"
          aria-hidden={!notice}
          className={`pointer-events-none fixed bottom-lg right-lg z-50 rounded-md border border-border bg-surface px-md py-sm text-body-sm text-success shadow-[0_8px_24px_rgba(0,0,0,0.08)] transition-opacity duration-300 ${
            notice ? "opacity-100" : "opacity-0"
          }`}
        >
          Draft saved
        </p>
      ) : null}
    </>
  );
}
