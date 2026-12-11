"use client";

import Link from "next/link";
import { useState } from "react";
import { previewDigestAction } from "@/app/admin/outreach-live-actions";
import { formatDateTime } from "@/lib/format";
import { digestStatusText, type DigestStatus } from "@/lib/outreach/reply-notify";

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

function Row({ row }: { row: ClientEmailRow }) {
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ to: string; subject: string; body: string } | null>(null);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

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

  return (
    <li className="px-lg py-sm text-body-sm">
      <div className="flex flex-wrap items-center gap-sm">
        <Link prefetch={false} href={`/admin/war-room/replies?client=${row.clientId}`} className="text-heading hover:text-primary">
          {row.clientName || "Unnamed client"}
        </Link>
        <span className="text-secondary">{digestStatusText(row.status, row.toSend)}</span>
        {row.otherNew > 0 ? <span className="text-muted">· {row.otherNew} other to count in it</span> : null}
        {row.lastSentAt ? <span className="text-muted">· last email {formatDateTime(row.lastSentAt)}</span> : null}
        <span className="ml-auto flex gap-sm">
          {row.toSend > 0 ? (
            <button type="button" className={button} disabled={busy} onClick={showPreview}>
              {preview ? "Hide Email" : "Preview Email"}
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
          One email a day per client at 5pm Pacific about what you passed to their Investor Inbox since the last one, with a note on their Desk. Replies still waiting for you don&apos;t hold it.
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
            <Row key={row.clientId} row={row} />
          ))}
        </ul>
      )}
    </section>
  );
}
