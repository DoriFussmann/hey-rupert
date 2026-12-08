"use client";

import { useEffect, useRef, useState } from "react";
import { markReplyRead } from "@/app/portal/setup/actions";
import { setReplyStatusAction } from "@/app/portal/live-campaign/actions";
import { formatDateTime } from "@/lib/format";
import { CLIENT_REPLY_STATUSES, clientReplyStatusText, type ClientReplyStatus } from "@/lib/outreach/live";
import type { ClientReplies, ClientReply } from "@/lib/outreach/replies-server";

const card = "rounded-card border border-border bg-surface";
const label = "text-label uppercase tracking-label text-muted";
const chip = "rounded-md border border-border px-xs text-label uppercase tracking-label text-secondary";

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-lg">
      <h3 className={label}>{title}</h3>
      <div className="mt-xs max-w-prose whitespace-pre-wrap text-body-sm leading-relaxed text-body [overflow-wrap:anywhere]">{children}</div>
    </section>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="rounded-md border border-border bg-surface px-sm py-xs text-body-sm text-secondary transition-colors duration-hover hover:text-heading"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          // The text is on the page: it can still be selected and copied by hand.
        }
      }}
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

function Detail({ reply, readOnly, onStatus }: { reply: ClientReply; readOnly: boolean; onStatus: (status: ClientReplyStatus) => Promise<string | null> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = reply.investor.replace(/^(Mr|Ms|Mrs|Dr)\.?\s+/i, "").split(" ")[0] || "the investor";

  async function set(status: ClientReplyStatus) {
    setBusy(true);
    setError(null);
    try {
      setError(await onStatus(status));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-w-0 px-lg pb-lg pt-md">
      <p className="text-body-sm text-muted [overflow-wrap:anywhere]">
        {reply.email} · {formatDateTime(reply.received_at)}
        {reply.answered_for ? ` · answered for ${reply.answered_for}, who we emailed` : ""}
      </p>

      <Block title="Their Reply">{reply.body || "(empty)"}</Block>

      {reply.recommendation ? (
        <section className="mt-lg max-w-prose rounded-md bg-primary-tint px-md py-md">
          <h3 className={label}>Rupert&apos;s Recommendation</h3>
          <p className="mt-xs whitespace-pre-wrap text-body-sm leading-relaxed text-heading [overflow-wrap:anywhere]">{reply.recommendation}</p>
        </section>
      ) : null}

      {reply.suggested_reply ? (
        <section className="mt-lg max-w-prose">
          <div className="flex items-center justify-between gap-sm">
            <h3 className={label}>Suggested Answer</h3>
            <CopyButton text={reply.suggested_reply} />
          </div>
          <p className="mt-xs whitespace-pre-wrap rounded-md border border-border px-md py-sm text-body-sm leading-relaxed text-body [overflow-wrap:anywhere]">{reply.suggested_reply}</p>
        </section>
      ) : null}

      <p className="mt-lg max-w-prose rounded-md bg-background px-md py-sm text-body-sm text-secondary">
        This reply is in your email too. Answer it there, in the same thread, so the conversation stays between you and {first}. From here on it is
        yours: Rupert sends {first}&apos;s fund nothing more.
      </p>

      <section className="mt-lg">
        <h3 className={label}>Where It Stands</h3>
        <div className="mt-xs flex flex-wrap gap-xs">
          {CLIENT_REPLY_STATUSES.map((item) => {
            const on = reply.status === item.value;
            return (
              <button
                key={item.value}
                type="button"
                aria-pressed={on}
                disabled={busy || readOnly || on}
                onClick={() => set(item.value)}
                className={`inline-flex min-h-[40px] items-center rounded-md border px-md text-body-sm transition-colors duration-hover ${on ? "border-heading bg-heading text-white" : "border-border bg-surface text-secondary hover:text-heading disabled:opacity-50"}`}
              >
                {item.label}
              </button>
            );
          })}
        </div>
        {error ? (
          <p role="alert" className="mt-xs text-body-sm text-error">
            {error}
          </p>
        ) : null}
      </section>

      {reply.fund_brief ? <Block title={`About ${reply.fund || "the Fund"}`}>{reply.fund_brief}</Block> : null}
      {reply.contact_brief ? <Block title={`About ${first}`}>{reply.contact_brief}</Block> : null}

      {reply.sent.length > 0 ? (
        <details className="mt-lg max-w-prose text-body-sm">
          <summary className="cursor-pointer text-primary hover:text-primary-hover">
            What we sent {reply.answered_for || first}
            {reply.sent_at ? ` (${formatDateTime(reply.sent_at)})` : ""}
          </summary>
          {reply.sent.map((email, index) => (
            <div key={index} className="mt-sm rounded-md border border-border px-md py-sm">
              <p className="text-heading">{email.subject || `Email ${index + 1}`}</p>
              <p className="mt-xs whitespace-pre-wrap leading-relaxed text-body [overflow-wrap:anywhere]">{email.body}</p>
            </div>
          ))}
        </details>
      ) : null}
    </div>
  );
}

export function InboxView({ replies, readOnly }: { replies: ClientReplies; readOnly: boolean }) {
  const [items, setItems] = useState(replies.inbox);
  const [other, setOther] = useState(replies.other);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const toHandle = items.filter((item) => item.status === "new").length;

  function read(id: string, list: ClientReply[], update: (next: ClientReply[]) => void) {
    const item = list.find((reply) => reply.id === id);
    if (!item?.unread) return;
    update(list.map((reply) => (reply.id === id ? { ...reply, unread: false } : reply)));
    if (!readOnly) void markReplyRead(id);
  }

  const detailRef = useRef<HTMLDivElement>(null);
  const selected = items.find((item) => item.id === selectedId) ?? null;

  /** Shows a reply in the card under the list (a second click on its row closes it). */
  function show(id: string) {
    if (id === selectedId) {
      setSelectedId(null);
      return;
    }
    setSelectedId(id);
    read(id, items, setItems);
  }

  // Bring the card into view when a reply is picked.
  useEffect(() => {
    if (selectedId) detailRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [selectedId]);

  async function setStatus(id: string, status: ClientReplyStatus) {
    const result = await setReplyStatusAction(id, status);
    if (!result.ok) return result.error;
    setItems((current) => current.map((reply) => (reply.id === id ? { ...reply, status, unread: false } : reply)));
    return null;
  }

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-xl">
      <section aria-label="Investor Inbox" className="min-w-0">
        <div className="mb-sm flex flex-wrap items-baseline gap-sm">
          <h2 className="text-h4">Investor Inbox</h2>
          <p className="text-body-sm text-muted">
            {items.length === 0
              ? "Replies worth your time, each with Rupert's recommendation."
              : toHandle > 0
                ? `${toHandle} to handle · ${items.length} in all`
                : `All ${items.length} handled`}
          </p>
        </div>
        {items.length === 0 ? (
          <div className={`${card} px-lg py-xl`}>
            <h3 className="text-h4">No Replies Yet</h3>
            <p className="mt-sm max-w-prose text-body-sm text-muted">
              When an investor answers, Rupert reads it first and passes it here with what he recommends you do, what we sent them, and a short brief on
              the fund and the person.
            </p>
          </div>
        ) : (
          <>
            <div className={`${card} overflow-hidden`}>
              <table className="w-full table-fixed border-collapse text-left text-body-sm">
                <thead>
                  <tr className="bg-background text-label uppercase tracking-label text-muted">
                    <th scope="col" className="w-[34%] px-md py-xs font-medium">Investor</th>
                    <th scope="col" className="hidden w-[30%] px-md py-xs font-medium sm:table-cell">Fund</th>
                    <th scope="col" className="px-md py-xs font-medium">Status</th>
                    <th scope="col" className="hidden w-[9.5rem] px-md py-xs text-right font-medium md:table-cell">Received</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => {
                    const on = item.id === selectedId;
                    return (
                      <tr
                        key={item.id}
                        onClick={() => show(item.id)}
                        className={`cursor-pointer border-t border-border transition-colors duration-hover ${on ? "bg-primary-tint" : "hover:bg-background"}`}
                      >
                        <td className="px-md py-sm">
                          <button
                            type="button"
                            aria-pressed={on}
                            onClick={(event) => {
                              event.stopPropagation();
                              show(item.id);
                            }}
                            className="flex w-full min-w-0 items-center gap-xs text-left text-heading"
                          >
                            <span className="truncate">{item.investor}</span>
                            {item.unread ? <span aria-label="Unread" className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" /> : null}
                          </button>
                        </td>
                        <td className="hidden truncate px-md py-sm text-muted sm:table-cell">{item.fund}</td>
                        <td className="px-md py-sm">
                          <span className="flex flex-wrap gap-xs">
                            {item.label ? <span className={chip}>{item.label}</span> : null}
                            <span className={chip}>{clientReplyStatusText(item.status)}</span>
                          </span>
                        </td>
                        <td className="hidden whitespace-nowrap px-md py-sm text-right text-[12px] text-muted md:table-cell">{formatDateTime(item.received_at)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {selected ? (
              <div ref={detailRef} className={`mt-md scroll-mt-lg ${card} shadow-sm`}>
                <div className="flex items-start justify-between gap-md border-b border-border px-lg py-md">
                  <div className="min-w-0">
                    <p className="text-h4 text-heading">{selected.investor}</p>
                    <p className="text-body-sm text-muted">
                      {selected.fund}
                      {selected.label ? ` · ${selected.label}` : ""}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedId(null)}
                    className="shrink-0 rounded-md border border-border px-sm py-xs text-body-sm text-secondary transition-colors duration-hover hover:text-heading"
                  >
                    Close
                  </button>
                </div>
                <Detail key={selected.id} reply={selected} readOnly={readOnly} onStatus={(status) => setStatus(selected.id, status)} />
              </div>
            ) : (
              <p className="mt-sm text-body-sm text-muted">Click a reply to read it, with Rupert&apos;s recommendation.</p>
            )}
          </>
        )}
      </section>

      <section aria-label="Other Replies" className="min-w-0">
        <div className="mb-sm flex flex-wrap items-baseline gap-sm">
          <h2 className="text-h4">Other Replies</h2>
          <p className="text-body-sm text-muted">Everything else that came back: automatic replies, opt-outs, people who moved on. Nothing to do here.</p>
        </div>
        {other.length === 0 ? (
          <p className={`${card} px-lg py-md text-body-sm text-muted`}>None so far.</p>
        ) : (
          <ul className={`${card} divide-y divide-border`}>
            {other.map((item) => (
              <li key={item.id}>
                <details onToggle={(event) => (event.currentTarget.open ? read(item.id, other, setOther) : undefined)}>
                  <summary className="flex min-w-0 cursor-pointer items-baseline gap-sm px-lg py-sm text-body-sm">
                    <span className="w-[7.5rem] shrink-0 text-muted">{formatDateTime(item.received_at)}</span>
                    <span className="shrink-0 text-heading">{item.fund || item.email}</span>
                    <span className="hidden shrink-0 text-muted md:inline">{item.investor}</span>
                    {item.label ? <span className={`shrink-0 ${chip}`}>{item.label}</span> : null}
                    <span className="hidden min-w-0 flex-1 truncate text-muted sm:block">{item.preview}</span>
                  </summary>
                  <div className="px-lg pb-md">
                    <p className="text-body-sm text-muted">
                      {item.email}
                      {item.answered_for ? ` · answered for ${item.answered_for}` : ""} · {item.subject}
                    </p>
                    <p className="mt-xs max-w-prose whitespace-pre-wrap text-body-sm leading-relaxed text-body [overflow-wrap:anywhere]">{item.body || "(empty)"}</p>
                  </div>
                </details>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
