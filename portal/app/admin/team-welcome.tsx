"use client";

import { useState } from "react";
import { askConfirm } from "@/components/confirm-dialog";
import { CopyButton } from "@/app/admin/setup-link-result";
import { sendTeamWelcome, type TeamSendLine } from "@/app/admin/welcome-team-actions";
import { formatDate } from "@/lib/format";

const fieldClass =
  "mt-sm w-full rounded-md border border-border bg-background px-sm py-sm text-body-sm text-body outline-none";
const labelClass = "block text-label uppercase tracking-label text-muted";
const sendButtonClass =
  "shrink-0 rounded-md bg-primary px-sm py-xs text-body-sm text-white transition-colors duration-hover hover:bg-primary-hover disabled:opacity-40";

export type TeamWelcomePerson = {
  role: "signer" | "viewer";
  name: string;
  email: string;
  /** Their own set-password link; null when the login wasn't created. */
  setupUrl: string | null;
  error: string | null;
};

const ROLE_LABEL = { signer: "Signer", viewer: "View only" } as const;

/**
 * The welcome email for a signer and their colleagues: who gets it, each
 * person's own link, one editable draft, one Send. The fill-ins in curly
 * brackets differ per person and are filled in when the email is sent.
 */
export function TeamWelcome({
  clientId,
  people,
  expiresAt,
  subject,
  draft,
  setDraft,
}: {
  clientId: string;
  people: TeamWelcomePerson[];
  expiresAt: string;
  subject: string;
  draft: string;
  setDraft: (value: string) => void;
}) {
  const [sending, setSending] = useState(false);
  const [lines, setLines] = useState<TeamSendLine[]>([]);
  const [error, setError] = useState<string | null>(null);

  const reachable = people.filter((person) => person.setupUrl);
  const sentTo = lines.filter((line) => line.outcome === "sent").map((line) => line.email);
  // Someone skipped (already in, or no link to send) is not waiting on this window either.
  const settled = lines.filter((line) => line.outcome !== "failed").map((line) => line.email);
  const left = reachable.filter((person) => !settled.includes(person.email));
  const lineFor = (email: string) => lines.find((line) => line.email === email);

  async function send() {
    const names = left.map((person) => person.email).join(", ");
    const question =
      sentTo.length > 0
        ? `Send this email to the ${left.length === 1 ? "person" : `${left.length} people`} not reached yet (${names})?`
        : `Send this email now to ${left.length} people (${names}), each with their own link, from the portal's address?`;
    if (!(await askConfirm(question))) return;
    setSending(true);
    setError(null);
    try {
      const result = await sendTeamWelcome(clientId, subject, draft, sentTo);
      if (!result.ok) {
        setError(result.error);
      } else {
        // Keep earlier "sent" lines; a later run reports only whoever it tried.
        setLines((current) => [
          ...current.filter((line) => line.outcome !== "failed" && !result.lines.some((next) => next.email === line.email)),
          ...result.lines,
        ]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "The emails weren't sent.");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="grid gap-lg">
      <div className="grid gap-sm">
        <span className={labelClass}>Who Gets the Welcome Email</span>
        {people.map((person) => {
          const line = lineFor(person.email);
          return (
            <div key={person.email} className="rounded-md border border-border bg-background px-sm py-sm">
              <div className="flex flex-wrap items-center justify-between gap-sm">
                <span className="min-w-0 break-all text-body-sm text-body">
                  <span className="text-heading">{person.name}</span>
                  <span className="text-muted"> · {ROLE_LABEL[person.role]} · </span>
                  {person.email}
                </span>
                {person.setupUrl ? <CopyButton value={person.setupUrl} label="Copy Link" /> : null}
              </div>
              {person.error ? (
                <p role="alert" className="mt-xs text-body-sm text-error">
                  Not added: {person.error}
                </p>
              ) : null}
              {line ? (
                <p
                  role={line.outcome === "failed" ? "alert" : "status"}
                  className={`mt-xs text-body-sm ${line.outcome === "sent" ? "text-success" : line.outcome === "failed" ? "text-error" : "text-muted"}`}
                >
                  {line.outcome === "sent" ? "Sent." : line.outcome === "failed" ? `Not sent: ${line.detail}` : `Skipped: ${line.detail}`}
                </p>
              ) : null}
            </div>
          );
        })}
        <p className="text-body-sm text-muted">
          Only the signer can confirm and sign. Everyone else can read everything and leave comments. Each link is
          valid until {formatDate(expiresAt)} and works once.
        </p>
      </div>

      <div className="flex items-center justify-between gap-sm rounded-md border border-border bg-background px-sm py-sm">
        <span className="min-w-0 break-words text-body-sm text-body">
          <span className="text-muted">Subject: </span>
          {subject}
        </span>
        <CopyButton value={subject} />
      </div>

      <div>
        <div className="flex items-center justify-between gap-sm">
          <span className={labelClass}>Email (editable)</span>
          <button type="button" className={sendButtonClass} disabled={sending || left.length === 0} onClick={() => void send()}>
            {sending
              ? "Sending…"
              : left.length === 0
                ? "Sent"
                : sentTo.length > 0
                  ? `Send to the ${left.length} Left`
                  : `Send to All ${left.length}`}
          </button>
        </div>
        <p className="mt-sm text-body-sm text-muted">
          One email per person. The words in curly brackets are filled in for each: their name, their own link and
          login, when their link expires, and a line saying who can confirm. Leave them as they are.
        </p>
        {error ? (
          <p role="alert" className="mt-sm text-body-sm text-error">
            {error}
          </p>
        ) : null}
        <textarea
          aria-label="Email body"
          className={fieldClass + " font-mono"}
          rows={18}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          spellCheck={false}
        />
      </div>
    </div>
  );
}
