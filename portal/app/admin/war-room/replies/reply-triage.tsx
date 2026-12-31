"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { decideReplyAction, prepareReplyAction } from "@/app/admin/outreach-live-actions";
import { DISMISSED_REASON, REPLY_LABELS, clientReplyStatusText, replyLabelText, suggestsRelease, type ReplyVisibility } from "@/lib/outreach/live";
import type { AdminReply, ReplyNoteField } from "@/lib/outreach/replies-server";
import { formatDateTime } from "@/lib/format";

const button =
  "rounded-md border border-border bg-surface px-sm py-xs text-body-sm text-secondary transition-colors duration-hover hover:text-heading disabled:opacity-40";
const primary =
  "rounded-md bg-primary px-sm py-xs text-body-sm text-white transition-colors duration-hover hover:bg-primary-hover disabled:opacity-40";
const field = "mt-xs w-full rounded-md border border-border bg-background px-sm py-xs text-body-sm text-body";

const VISIBILITY_TEXT: Record<ReplyVisibility, string> = {
  pending: "Waiting for you",
  released: "In the client's Investor Inbox",
  other: "In the client's Other Replies",
  withheld: "Withheld (the client never sees it)",
};

// The order the client reads them in.
const NOTES: { key: ReplyNoteField; label: string; rows: number; hint: string }[] = [
  { key: "recommendation", label: "Your Recommendation", rows: 4, hint: "What the client should do now, and why." },
  { key: "suggested_reply", label: "Suggested Answer", rows: 7, hint: "An answer they could send from their own inbox. Leave empty when they shouldn't answer." },
  { key: "fund_brief", label: "About the Fund", rows: 5, hint: "" },
  { key: "contact_brief", label: "About the Person Who Replied", rows: 4, hint: "" },
];

type Notes = Record<ReplyNoteField, string>;
const notesOf = (reply: AdminReply): Notes => ({
  recommendation: reply.recommendation,
  suggested_reply: reply.suggested_reply,
  fund_brief: reply.fund_brief,
  contact_brief: reply.contact_brief,
});

function ReplyCard({
  reply,
  drafting,
  claudeReady,
  onChange,
  onDismiss,
}: {
  reply: AdminReply;
  drafting: boolean;
  claudeReady: boolean;
  onChange: (next: AdminReply) => void;
  onDismiss: (next: AdminReply) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState(reply.withheld_reason);
  const [notes, setNotes] = useState<Notes>(notesOf(reply));
  const [senderName, setSenderName] = useState(reply.sender_name);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  // A draft that arrives while the card is open fills only the fields Rupert hasn't changed: what he
  // typed stays. (Redraft, which he confirms, replaces everything: see redraft.)
  const shown = useRef(reply);
  useEffect(() => {
    const before = shown.current;
    if (before === reply) return;
    shown.current = reply;
    if (reply.briefed_at === before.briefed_at) return;
    setNotes((current) => {
      const next = { ...current };
      for (const item of NOTES) if (!current[item.key].trim() || current[item.key] === before[item.key]) next[item.key] = reply[item.key];
      return next;
    });
    setSenderName((current) => (!current.trim() || current === before.sender_name ? reply.sender_name : current));
  }, [reply]);

  const dirty = NOTES.some((item) => notes[item.key] !== reply[item.key]) || senderName !== reply.sender_name;
  const otherSender = reply.sender_email !== reply.lead_email;
  const locked = busy || drafting;

  async function run(decision: Parameters<typeof decideReplyAction>[1], next: Partial<AdminReply>) {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const result = await decideReplyAction(reply.id, decision);
      if (!result.ok) setError(result.error);
      else onChange({ ...reply, ...next });
      return result.ok;
    } finally {
      setBusy(false);
    }
  }

  const edits = { notes, sender_name: senderName };
  const edited = { ...notes, sender_name: senderName.trim() };

  async function save() {
    if (await run(edits, edited)) {
      setSenderName(edited.sender_name);
      setSaved(true);
    }
  }

  // Passing a reply on saves what is typed in the same step, so the client never sees a half-saved card.
  function decide(visibility: ReplyVisibility) {
    return run({ ...edits, visibility, reason }, { ...edited, visibility, withheld_reason: visibility === "withheld" ? reason : "" });
  }

  // Not a reply to act on (a newsletter the fund signed the client up to): one click, nothing saved
  // from the fields, nothing reaches the client. Take Back under All replies undoes it.
  async function dismiss() {
    setBusy(true);
    setError(null);
    try {
      const result = await decideReplyAction(reply.id, { dismiss: true });
      if (!result.ok) setError(result.error);
      else {
        setReason(DISMISSED_REASON);
        onDismiss({ ...reply, visibility: "withheld", withheld_reason: DISMISSED_REASON, not_investor: true });
      }
    } finally {
      setBusy(false);
    }
  }

  async function redraft() {
    const typed = NOTES.some((item) => notes[item.key].trim());
    if ((reply.briefed_at || typed) && !window.confirm("Write the briefs, the recommendation and the suggested answer again? What is in the fields now is replaced.")) return;
    setBusy(true);
    setError(null);
    try {
      // Not labelled yet: label first, then the brief. Labelled: write the brief (again).
      const result = await prepareReplyAction(reply.id, { redraft: Boolean(reply.label) });
      if (!result.ok) setError(result.error);
      else {
        if (result.warning) setError(result.warning);
        // He asked for a new draft: it replaces what is in the fields.
        shown.current = result.reply;
        setNotes(notesOf(result.reply));
        setSenderName((current) => current.trim() || result.reply.sender_name);
        onChange(result.reply);
      }
    } finally {
      setBusy(false);
    }
  }

  const suggested = reply.label ? (suggestsRelease(reply.label) ? "Suggest: Investor Inbox" : "Suggest: Other Replies") : "";

  return (
    <li className="rounded-card border border-border bg-surface px-lg py-md">
      <div className="flex flex-wrap items-baseline gap-sm">
        <span className="text-body-sm text-heading">
          {reply.client_name ? (
            <Link prefetch={false} href={`/admin/clients/${reply.client_id}`} className="text-primary hover:text-primary-hover">
              {reply.client_name}
            </Link>
          ) : (
            "Unknown client"
          )}{" "}
          · {reply.fund_name || reply.lead_email}
        </span>
        <span className="text-body-sm text-muted">{formatDateTime(reply.received_at)}</span>
        <span className="ml-auto text-body-sm text-secondary">
          {VISIBILITY_TEXT[reply.visibility]}
          {reply.visibility === "released"
            ? reply.client_status !== "new"
              ? ` · Client: ${clientReplyStatusText(reply.client_status)}${reply.client_status_at ? `, ${formatDateTime(reply.client_status_at)}` : ""}`
              : reply.client_read_at
                ? " · Read by the client"
                : " · Not read yet"
            : ""}
        </span>
        {reply.visibility === "withheld" ? null : (
          <button type="button" className={button} disabled={locked} onClick={dismiss} title="Not a reply (a newsletter, say). The client never sees it and it isn't counted.">
            Dismiss
          </button>
        )}
      </div>
      <p className="mt-xs text-body-sm text-body">
        From {reply.sender_name ? `${reply.sender_name} · ` : ""}
        {reply.sender_email}
        {otherSender ? (
          <span className="text-muted">
            {" "}
            · we emailed {reply.person_name ? `${reply.person_name} · ` : ""}
            {reply.lead_email}
          </span>
        ) : reply.person_name && !reply.sender_name ? (
          <span className="text-muted"> · {reply.person_name}</span>
        ) : null}
      </p>
      <p className="mt-xs text-body-sm text-heading">{reply.subject || "(no subject)"}</p>
      <div className="mt-sm whitespace-pre-wrap rounded-md bg-background px-md py-sm text-body-sm text-body">{reply.body || "(empty)"}</div>
      {reply.sent.length > 0 ? (
        <details className="mt-sm text-body-sm">
          <summary className="cursor-pointer text-primary hover:text-primary-hover">
            What we sent ({reply.sent.length} email{reply.sent.length === 1 ? "" : "s"}
            {reply.sent_at ? `, first on ${formatDateTime(reply.sent_at)}` : ""})
          </summary>
          {reply.sent.map((email, index) => (
            <div key={index} className="mt-sm rounded-md border border-border px-md py-sm">
              <p className="text-heading">
                Email {index + 1}
                {email.subject ? ` · ${email.subject}` : ""}
              </p>
              <p className="mt-xs whitespace-pre-wrap text-body">{email.body}</p>
            </div>
          ))}
        </details>
      ) : null}
      <div className="mt-sm flex flex-wrap items-center gap-sm text-body-sm">
        <select
          className="rounded-md border border-border bg-background px-sm py-xs"
          value={reply.label ?? ""}
          disabled={locked}
          onChange={(event) => run({ label: event.target.value }, { label: event.target.value as AdminReply["label"] })}
          aria-label="Label"
        >
          <option value="" disabled>
            {replyLabelText(null)}
          </option>
          {REPLY_LABELS.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </select>
        {reply.summary ? <span className="text-secondary">{reply.summary}</span> : null}
        {suggested ? <span className="text-muted">· {suggested}</span> : null}
        {reply.unibox_url ? (
          <a href={reply.unibox_url} target="_blank" rel="noreferrer" className="ml-auto text-primary hover:text-primary-hover">
            Open in Instantly
          </a>
        ) : null}
      </div>

      {reply.not_investor || reply.auto_reply ? null : (
        <div className="mt-md border-t border-border pt-md">
          <div className="flex flex-wrap items-baseline gap-sm">
            <h3 className="text-body-sm text-heading">For the Client</h3>
            <span className="text-body-sm text-muted">
              {drafting
                ? "Drafting: label, research, recommendation. A minute or two…"
                : reply.briefed_at
                  ? `Drafted ${formatDateTime(reply.briefed_at)}. Edit anything before you pass it on.`
                  : "Not drafted. Write it yourself, or draft it."}
            </span>
            {claudeReady ? (
              <button type="button" className={`${button} ml-auto`} disabled={locked} onClick={redraft}>
                {reply.briefed_at ? "Redraft" : "Draft with AI"}
              </button>
            ) : null}
          </div>
          {reply.brief_error && !drafting ? <p className="mt-xs text-body-sm text-error">{reply.brief_error}</p> : null}
          <label className="mt-sm block text-body-sm text-secondary">
            Who Replied (name the client sees)
            <input className={field} value={senderName} maxLength={200} disabled={locked} placeholder={reply.sender_email} onChange={(event) => setSenderName(event.target.value)} />
          </label>
          {NOTES.map((item) => (
            <label key={item.key} className="mt-sm block text-body-sm text-secondary">
              {item.label}
              {item.hint ? <span className="text-muted"> · {item.hint}</span> : null}
              <textarea
                className={field}
                rows={item.rows}
                maxLength={6000}
                disabled={locked}
                value={notes[item.key]}
                onChange={(event) => {
                  setSaved(false);
                  setNotes((current) => ({ ...current, [item.key]: event.target.value }));
                }}
              />
            </label>
          ))}
          <div className="mt-sm flex items-center gap-sm">
            <button type="button" className={button} disabled={locked || !dirty} onClick={save}>
              Save
            </button>
            {saved && !dirty ? <span className="text-body-sm text-muted">Saved.</span> : null}
            {dirty ? <span className="text-body-sm text-muted">Not saved yet. Passing it on saves it too.</span> : null}
          </div>
        </div>
      )}

      <div className="mt-md flex flex-wrap items-center gap-sm border-t border-border pt-md">
        <button type="button" className={primary} disabled={locked || (reply.visibility === "released" && !dirty)} onClick={() => decide("released")}>
          Pass to Investor Inbox
        </button>
        <button type="button" className={button} disabled={locked || reply.visibility === "other"} onClick={() => decide("other")}>
          Pass to Other Replies
        </button>
        {reply.visibility !== "pending" ? (
          <button type="button" className={button} disabled={locked} onClick={() => decide("pending")}>
            Take Back
          </button>
        ) : null}
        <span className="ml-auto flex flex-wrap items-center gap-sm">
          <input
            className="w-[16rem] rounded-md border border-border bg-background px-sm py-xs text-body-sm"
            placeholder="Not an investor's reply? Say why"
            value={reason}
            maxLength={500}
            onChange={(event) => setReason(event.target.value)}
          />
          <button type="button" className={button} disabled={locked || reply.visibility === "withheld"} onClick={() => decide("withheld")}>
            Withhold
          </button>
        </span>
      </div>
      {error ? (
        <p role="alert" className="mt-xs text-body-sm text-error">
          {error}
        </p>
      ) : null}
    </li>
  );
}

export function ReplyTriage({
  replies,
  claudeReady,
  autoPrepare,
  hideDismissed,
}: {
  replies: AdminReply[];
  claudeReady: boolean;
  autoPrepare: boolean;
  /** On the lists a dismissed reply leaves the page; under All replies, and opened by itself, it stays and shows as withheld. */
  hideDismissed: boolean;
}) {
  const [items, setItems] = useState(replies);
  const [drafting, setDrafting] = useState<string | null>(null);
  const started = useRef(false);

  // A reply opened from its alert link that the webhook's own request didn't finish preparing (label,
  // brief) is prepared here. Not on the lists: a draft takes minutes, and the page's other buttons
  // wait behind it. There each card has Draft with AI.
  useEffect(() => {
    if (started.current || !claudeReady || !autoPrepare) return;
    started.current = true;
    const todo = replies.filter((reply) => reply.visibility === "pending" && !reply.auto_reply && !reply.not_investor && (!reply.label || (!reply.briefed_at && !reply.brief_error && suggestsRelease(reply.label))));
    if (todo.length === 0) return;
    void (async () => {
      for (const reply of todo) {
        setDrafting(reply.id);
        const result = await prepareReplyAction(reply.id).catch(() => null);
        if (result?.ok) setItems((current) => current.map((item) => (item.id === reply.id ? result.reply : item)));
      }
      setDrafting(null);
    })();
  }, [replies, claudeReady, autoPrepare]);

  if (items.length === 0) {
    return (
      <div className="rounded-card border border-border bg-surface px-lg py-xl">
        <h2 className="text-h4">Nothing Here</h2>
        <p className="mt-sm text-body-sm text-muted">New investor replies land under Waiting for you as they arrive.</p>
      </div>
    );
  }

  return (
    <ul className="grid gap-md">
      {items.map((reply) => (
        <ReplyCard
          key={reply.id}
          reply={reply}
          drafting={drafting === reply.id}
          claudeReady={claudeReady}
          onChange={(next) => setItems((current) => current.map((item) => (item.id === next.id ? next : item)))}
          onDismiss={(next) => setItems((current) => (hideDismissed ? current.filter((item) => item.id !== next.id) : current.map((item) => (item.id === next.id ? next : item))))}
        />
      ))}
    </ul>
  );
}
