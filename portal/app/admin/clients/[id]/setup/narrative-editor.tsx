"use client";
import { askConfirm } from "@/components/confirm-dialog";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { saveNarrativeInternalUpdate } from "@/app/admin/setup-actions";
import { DocumentStep, sendStatus } from "@/app/admin/clients/[id]/setup/document-step";
import { FilesLinksEditor } from "@/app/admin/clients/[id]/setup/files-links-editor";
import { MarkdownBody } from "@/components/markdown-body";
import { NarrativeStatementView } from "@/components/setup/narrative-statement";
import { NarrativeView } from "@/components/setup/narrative-view";
import { NarrativeReview } from "@/components/setup/narrative-review";
import { FounderQuestions } from "@/components/setup/founder-questions";
import {
  ClientAnswer,
  ClientQuestions,
  adminStatus,
  inputClass,
} from "@/app/admin/clients/[id]/setup/shared";
import { FlowLayout, FlowPanel, flowButton, flowPrimaryButton } from "@/components/flow/flow-layout";
import { InfoButton } from "@/components/flow/modal-button";
import { formatDateAtTime } from "@/lib/format";
import {
  asClientEmail,
  asNarrative,
  internalNarrativeUpdate,
  narrativeHasEarlierDraft,
  narrativeBanner,
  narrativeProblem,
  type NarrativePayload,
  type SetupItem,
  type SetupStepState,
} from "@/lib/setup";

const labelClass = "block text-label uppercase tracking-label text-muted";


type Message = { kind: "ok" | "error"; text: string } | null;

/** The narrative as Rupert edits it: the client's questions live on the published version. */
function editable(value: unknown): NarrativePayload {
  return { ...asNarrative(value), questions: undefined };
}

/** The draft in its stored shape, to tell whether there are unsaved edits. */
function snapshot(narrative: unknown) {
  return JSON.stringify(editable(narrative));
}

/** Two drafts are the same text when only spacing differs (the server tidies what it saves). */
const loose = (value: string) => value.replace(/\s+/g, "");

type EditorState = { dirty: boolean; text: string };
type EditorProps = Parameters<typeof NarrativeEditorInner>[0];

/**
 * The editor starts again from the stored draft when that draft changed
 * somewhere else (the Company Brief rebuilds the narrative). Its own saves,
 * auto-saves included, leave it as it is: nothing typed since is lost and
 * the cursor stays where it was.
 */
export function NarrativeEditor(props: Omit<EditorProps, "live">) {
  const stamp = props.row?.updated_at ?? "new";
  const [key, setKey] = useState(stamp);
  const seen = useRef(stamp);
  const live = useRef<EditorState | null>(null);
  const stored = loose(snapshot(props.row?.draft ?? props.row?.published));
  useEffect(() => {
    if (seen.current === stamp) return;
    seen.current = stamp;
    const now = live.current;
    if (now && (now.dirty || now.text === stored)) return;
    setKey(stamp);
  }, [stamp, stored]);
  return <NarrativeEditorInner key={key} {...props} live={live} />;
}

/**
 * Rupert's one turn after the intake: Analyze writes the Company Materials
 * Feedback, Build narrative writes the narrative from it, and one push sends
 * both. The client confirms the narrative; the feedback is for them to read.
 */
function NarrativeEditorInner({
  clientId,
  item,
  row,
  to,
  materialsSubmitted,
  legacyFeedback,
  claudeReady,
  fileLinks,
  live,
  aside,
}: {
  /** Shown at the very top of the left column: the step's feedback inbox. */
  aside?: React.ReactNode;
  /** Where the editor stands, for the wrapper that decides when to start it again. */
  live: React.MutableRefObject<EditorState | null>;
  clientId: string;
  item: SetupItem;
  row: SetupStepState | null;
  /** The client's email address. */
  to: string;
  materialsSubmitted: boolean;
  /** The client received feedback as its own step earlier: the narrative can build from it. */
  legacyFeedback: boolean;
  claudeReady: boolean;
  /** Signed links for files already saved on the draft. */
  fileLinks: Record<string, string>;
}) {
  const initial = editable(row?.draft ?? row?.published);
  const initialEmail = asClientEmail(
    row?.draft && typeof row.draft === "object"
      ? (row.draft as Record<string, unknown>).client_email
      : null,
  );
  const [narrative, setNarrative] = useState<NarrativePayload>(initial);
  const [saved, setSaved] = useState(snapshot(initial));
  const [pending, setPending] = useState<null | "analyze" | "build" | "internal">(null);
  const [message, setMessage] = useState<Message>(null);
  const [internalAt, setInternalAt] = useState(internalNarrativeUpdate(row?.draft)?.at ?? null);

  const current = snapshot(narrative);
  useEffect(() => {
    live.current = { dirty: current !== saved, text: loose(current) };
  });

  const changesRequested = row?.status === "changes_requested";
  const confirmed = row?.status === "confirmed";
  const feedback = narrative.feedback;
  const hasText = [narrative.summary, narrative.core, narrative.key_messages, narrative.approach].some(
    (value) => value.trim(),
  );

  function update(patch: Partial<NarrativePayload>) {
    setNarrative((current) => ({ ...current, ...patch }));
  }



  async function onInternalUpdate() {
    if (
      !(await askConfirm(
        "Save this as an internal update? The email copy will be written from it. The client is not emailed and is not asked to confirm again; their page keeps the version they confirmed.",
      ))
    ) {
      return;
    }
    setPending("internal");
    setMessage(null);
    try {
      const result = await saveNarrativeInternalUpdate(clientId, narrative);
      if (!result.ok) {
        setMessage({ kind: "error", text: result.error });
        return;
      }
      setInternalAt(result.at);
      setSaved(snapshot(narrative));
      setMessage({ kind: "ok", text: "Internal update saved. The email copy will be written from it." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Unable to save." });
    } finally {
      setPending(null);
    }
  }

  const finalized = Boolean(narrative.finalized_at);
  const feedbackReady = Boolean(feedback?.improvements.trim()) || legacyFeedback;
  // The narrative and the feedback are written and finalized in the Company Brief; this step sends them.
  const sendProblem = !finalized
    ? "Finalize the Outreach Narrative in the Company Brief (stage 2) first."
    : !feedbackReady
      ? "Confirm the Company Materials Feedback in the Company Brief (stage 3) first."
      : narrative.statement && !narrative.questions_confirmed_at
        ? "Confirm the questions for the founder in the Company Brief (stage 4) first."
        : narrativeProblem(narrative);

  const status = adminStatus(item);

  const left = (
    <>
      {aside}
      <FlowPanel tone={item.status === "waiting" ? "mine" : "plain"} title={item.title} meta={status.label}>
        <Link prefetch={false}
          href={`/admin/clients/${clientId}#setup-brief`}
          className={`${hasText ? flowButton : flowPrimaryButton} w-full no-underline`}
        >
          {changesRequested ? "Rewrite in the Company Brief" : "Edit in the Company Brief"}
        </Link>
        <p className="text-body-sm text-muted" aria-live="polite">
          {!claudeReady
            ? "Claude is not configured (ANTHROPIC_API_KEY)."
            : !hasText
              ? materialsSubmitted || legacyFeedback
                ? "Stage 5 of the Company Brief: write and finalize the narrative and the feedback there, then draft the email and push here."
                : "The Company Brief opens once the client's intake is in."
              : changesRequested
                ? "The client asked for changes. Unlock the narrative in the Company Brief, Rewrite With Client's Changes, Finalize, then send again here."
                : sendProblem ?? "Ready: draft the email and push."}{" "}
          {sendStatus(row)}
        </p>
        {message ? (
          <p
            role={message.kind === "error" ? "alert" : "status"}
            className={`text-body-sm ${message.kind === "ok" ? "text-success" : "text-error"}`}
          >
            {message.text}
          </p>
        ) : null}
        <ClientAnswer row={row} hideWaiting />
        <ClientQuestions clientId={clientId} step="framing" row={row} />
      </FlowPanel>
      {confirmed ? (
        <FlowPanel
          title="Internal Update"
          actions={
            <InfoButton title="Internal Update">
              <p>
                The client confirmed this narrative. To use new facts without asking them again: update the
                Company Brief, Rewrite From Brief, edit, then Save as Internal Update. The email copy is
                written from it; the client&apos;s page keeps the version they confirmed.
              </p>
            </InfoButton>
          }
        >
          {internalAt ? <p className="text-body-sm text-secondary">Internal update saved {formatDateAtTime(internalAt)}.</p> : null}
          <button
            type="button"
            className={`${flowButton} w-full`}
            disabled={pending !== null}
            onClick={() => void onInternalUpdate()}
          >
            {pending === "internal" ? "Saving…" : "Save as Internal Update"}
          </button>
        </FlowPanel>
      ) : null}
      <FlowPanel>
        <div>
          <div className="flex items-center justify-between gap-sm">
            <p className={labelClass}>What happens next</p>
            <InfoButton title="What Happens Next">
              <p>Shown to the client above Confirm. Edit it for this client if you need to.</p>
            </InfoButton>
          </div>
          <textarea
            aria-label="What happens next"
            className={`${inputClass} mt-sm min-h-[96px] resize-y`}
            value={narrative.next_steps}
            maxLength={2000}
            onChange={(event) => update({ next_steps: event.target.value })}
          />
        </div>
        <FilesLinksEditor
          clientId={clientId}
          attachments={narrative.attachments}
          links={narrative.links}
          fileLinks={fileLinks}
          disabled={pending !== null}
          onChange={(patch) => update(patch)}
        />
      </FlowPanel>
      <DocumentStep
        clientId={clientId}
        step="framing"
        item={item}
        row={row}
        to={to}
        draft={narrative}
        initialEmail={initialEmail}
        dirty={snapshot(narrative) !== saved}
        onSaved={() => setSaved(snapshot(narrative))}
        problem={sendProblem}
        clientPreview={hasText ? <NarrativeClientPreview narrative={narrative} fileLinks={fileLinks} version={(row?.version ?? 0) + 1} /> : undefined}
        busy={pending !== null}
        autoSave
        pushSummary="Pushes The Outreach Narrative (and what happens next), the Company Materials Feedback, the questions for the founder, and the files and links above to the client's portal as a new version, and sends them this email. They confirm the narrative there, ask a question or ask for changes, and can comment on the feedback. The core story, key messages and approach stay with you; the emails are written from them."
      />
    </>
  );

  const right = (
    <>
      {changesRequested && narrative.change_summary ? (
        <FlowPanel tone="mine">
          <p className={labelClass}>What Changed · only you see this</p>
          <MarkdownBody
            content={narrative.change_summary}
            emptyLabel=""
            className="sow-markdown text-body-sm"
          />
          <p className="text-body-sm text-muted">
            Draft Email uses this list. If you change more by hand, edit the email to match.
          </p>
        </FlowPanel>
      ) : null}

      {hasText ? (
        <FlowPanel>
          <p className={labelClass}>The Outreach Narrative · what the client reads and confirms</p>
          {narrative.statement ? (
            <div>
              <NarrativeStatementView statement={narrative.statement} />
            </div>
          ) : (
            <MarkdownBody content={narrative.summary} emptyLabel="Not written yet." className="sow-markdown text-body-sm" />
          )}
          {narrative.core.trim() ? (
          <details className="text-body-sm">
            <summary className="cursor-pointer text-label uppercase tracking-label text-muted">Core Story, Key Messages and Approach · Stay with You</summary>
            <div className="mt-sm grid gap-md">
              <MarkdownBody content={narrative.core} emptyLabel="" className="sow-markdown" />
              <MarkdownBody content={narrative.key_messages} emptyLabel="" className="sow-markdown" />
              <MarkdownBody content={narrative.approach} emptyLabel="" className="sow-markdown" />
            </div>
          </details>
          ) : null}
        </FlowPanel>
      ) : (
        <FlowPanel title="Outreach Narrative">
          <p className="text-body-sm text-muted">Not written yet.</p>
        </FlowPanel>
      )}

      {feedback?.improvements.trim() ? (
        <FlowPanel>
          <p className={labelClass}>Company Materials Feedback · for the client to read</p>
          <MarkdownBody content={feedback.improvements} emptyLabel="" className="sow-markdown text-body-sm" />
        </FlowPanel>
      ) : null}

      {narrative.founder_questions && narrative.founder_questions.length > 0 ? (
        <FlowPanel>
          <p className={labelClass}>Questions for the founder · answered on their page</p>
          <ul className="list-disc space-y-xs pl-md text-body-sm">
            {narrative.founder_questions.map((item) => (
              <li key={item.id}>{item.question}</li>
            ))}
          </ul>
        </FlowPanel>
      ) : null}
      {narrativeHasEarlierDraft(narrative) ? (
        <p className="text-body-sm text-muted">
          This narrative also carries email and LinkedIn copy from before Email Copy became its
          own step. It is read only; the client sees it as Earlier draft.
        </p>
      ) : null}
    </>
  );

  return (
    <section id={`setup-${item.id}`} className={`mt-lg ${item.status === "open" ? "opacity-60" : ""}`}>
      <FlowLayout left={left} right={right} />
    </section>
  );
}

/**
 * The client's Outreach Narrative page as it will look after this push, built
 * from the draft with the same components the portal uses. Read only.
 */
function NarrativeClientPreview({
  narrative,
  fileLinks,
  version,
}: {
  narrative: NarrativePayload;
  fileLinks: Record<string, string>;
  version: number;
}) {
  const questions = (narrative.founder_questions ?? []).map((item) => ({ ...item, answer: "" }));
  return (
    <div aria-label="The client's Outreach Narrative page">
      <h2 className="text-h3 text-heading">Outreach Narrative</h2>
      <p className="mt-xs text-body-sm text-muted">How Rupert will present your company to investors. With it, his feedback on your materials.</p>
      <div className="mt-md rounded-card border border-primary/30 bg-primary-tint px-lg py-md">
        <p className="text-body text-heading">{narrativeBanner(narrative)}</p>
      </div>
      <div className="mt-md grid gap-md">
        <NarrativeView
          narrative={narrative}
          fileLinks={fileLinks}
          questions={<FounderQuestions items={questions} readOnly />}
          actions={<NarrativeReview version={version} hasFeedback={Boolean(narrative.feedback)} readOnly />}
        />
      </div>
    </div>
  );
}
