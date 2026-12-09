"use client";

import Link from "next/link";
import { useState } from "react";
import { previewDigestAction, sendDigestNowAction } from "@/app/admin/outreach-live-actions";
import { formatDateTime } from "@/lib/format";
import type { DigestStatus } from "@/lib/outreach/reply-notify";

const button =
  "rounded-md border border-border bg-surface px-sm py-xs text-body-sm text-secondary transition-colors duration-hover hover:text-heading disabled:opacity-40";

export type ClientEmailRow = {
  clientId: string;
  clientName: string;
  pending: number;
  toSend: number;
  otherNew: number;
  status: DigestStatus;
  lastSentAt: string | null;
};

const STATUS_TEXT: Record<DigestStatus, (row: ClientEmailRow) => string> = {
  nothing: (row) => (row.pending ? `${row.pending} waiting for you · nothing passed yet` : "Nothing to send"),
  off: (row) => `Off · ${row.toSend} passed, not emailed`,
  held: (row) => `Held · ${row.pending} still waiting for you`,
  scheduled: (row) => `Goes at 5pm Eastern · ${row.toSend} ${row.toSend === 1 ? "reply" : "replies"}`,
  due: (row) => `Going now · ${row.toSend} ${row.toSend === 1 ? "reply" : "replies"}`,
};

function Row({ row, enabled }: { row: ClientEmailRow; enabled: boolean }) {
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ to: string; subject: string; body: string } | null>(null);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const [sent, setSent] = useState(false);

  async function showPreview() {
    if (preview) return setPreview(null);
    setBusy(true);
    setMessage(null);
    try {
      const result = await previewDigestAction(row.clientId);
      if (!result.ok) setMessage({ error: true, text: result.error });
      else setPreview(result);
    } finally {
      setBusy(false);
    }
  }

  async function sendNow() {
    if (!window.confirm(`Email ${row.clientName || "this client"} now about the ${row.toSend} ${row.toSend === 1 ? "reply" : "replies"} in their Investor Inbox?`)) return;
    setBusy(true);
    setMessage(null);
    try {
      const result = await sendDigestNowAction(row.clientId);
      if (!result.ok) setMessage({ error: true, text: result.error });
      else {
        setSent(true);
        setMessage({ error: false, text: "Sent." });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="px-lg py-sm text-body-sm">
      <div className="flex flex-wrap items-center gap-sm">
        <Link prefetch={false} href={`/admin/war-room/replies?client=${row.clientId}`} className="text-heading hover:text-primary">
          {row.clientName || "Unnamed client"}
        </Link>
        <span className="text-secondary">{sent ? "Sent just now" : STATUS_TEXT[row.status](row)}</span>
        {row.otherNew > 0 ? <span className="text-muted">· {row.otherNew} other to count in it</span> : null}
        {row.lastSentAt ? <span className="text-muted">· last email {formatDateTime(row.lastSentAt)}</span> : null}
        <span className="ml-auto flex gap-sm">
          {row.toSend > 0 ? (
            <button type="button" className={button} disabled={busy} onClick={showPreview}>
              {preview ? "Hide Email" : "Preview Email"}
            </button>
          ) : null}
          {row.toSend > 0 && enabled && !sent ? (
            <button type="button" className={button} disabled={busy} onClick={sendNow}>
              Send Now
            </button>
          ) : null}
        </span>
      </div>
      {message ? <p className={`mt-xs ${message.error ? "text-error" : "text-muted"}`}>{message.text}</p> : null}
      {preview ? (
        <div className="mt-sm rounded-md border border-border bg-background px-md py-sm">
          <p className="text-muted">To: {preview.to}</p>
          <p className="text-heading">Subject: {preview.subject}</p>
          <p className="mt-sm whitespace-pre-wrap text-body">{preview.body}</p>
        </div>
      ) : null}
    </li>
  );
}

export function ClientEmails({ enabled, rows }: { enabled: boolean; rows: ClientEmailRow[] }) {
  return (
    <section className="mb-lg rounded-card border border-border bg-surface">
      <div className="flex flex-wrap items-baseline gap-sm border-b border-border px-lg py-md">
        <h2 className="text-h4">Client Emails</h2>
        <span className={`text-body-sm ${enabled ? "text-secondary" : "text-error"}`}>{enabled ? "On" : "Off"}</span>
        <p className="w-full text-body-sm text-muted">
          One email per client at 5pm Eastern about what you passed to their Investor Inbox that day, held until none of their replies waits for you.
          {enabled ? " " : " Off: passing a reply puts it in the client's portal without emailing them. "}
          <Link prefetch={false} href="/admin/forms/emails" className="text-primary hover:text-primary-hover">
            Edit the wording or switch it {enabled ? "off" : "on"} in Forms → Emails (New in Your Investor Inbox)
          </Link>
          .
        </p>
      </div>
      {rows.length === 0 ? (
        <p className="px-lg py-sm text-body-sm text-muted">No client has anything waiting or to be told.</p>
      ) : (
        <ul className="divide-y divide-border">
          {rows.map((row) => (
            <Row key={row.clientId} row={row} enabled={enabled} />
          ))}
        </ul>
      )}
    </section>
  );
}
