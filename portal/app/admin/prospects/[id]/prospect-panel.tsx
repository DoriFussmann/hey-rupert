"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { refreshProspectBrief, resendProspectPrep } from "@/app/admin/prospect-actions";
import type { ProspectBrief, ProspectStatus } from "@/lib/prospects/core";

export type PanelProspect = {
  id: string;
  email: string;
  name: string | null;
  status: ProspectStatus;
  brief: ProspectBrief | null;
  briefStatus: "pending" | "running" | "ready" | "failed";
  briefError: string | null;
  briefAt: string | null;
  converted: boolean;
};

const card = "rounded-card border border-border bg-surface px-lg py-md";
const label = "text-label uppercase tracking-label text-muted";
const secondary = "rounded-md border border-border bg-surface px-md py-sm text-body-sm text-secondary transition-colors duration-hover hover:text-heading disabled:opacity-40";

const dateText = (iso: string | null) =>
  iso ? new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso)) : "";

function List({ items }: { items: string[] }) {
  if (!items.length) return null;
  return (
    <ul className="mt-xs list-disc pl-lg text-body-sm text-body">
      {items.map((item, i) => (
        <li key={i} className="mb-xs">
          {item}
        </li>
      ))}
    </ul>
  );
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mt-md">
      <p className={label}>{title}</p>
      {children}
    </div>
  );
}

// ---------------------------------------------------------------------------

export function PrepBrief({ prospect }: { prospect: PanelProspect }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const b = prospect.brief;

  function refresh() {
    setError(null);
    setNotice(null);
    start(async () => {
      const r = await refreshProspectBrief(prospect.id);
      if (!r.ok) setError(r.error);
      else {
        setNotice("Brief updated. A prep email still waiting to go out now carries it.");
        router.refresh();
      }
    });
  }

  return (
    <div className="grid content-start gap-lg">
      <section className={card}>
        <div className="flex flex-wrap items-baseline justify-between gap-sm">
          <h2 className="text-h4">Prep Brief</h2>
          <div className="flex items-center gap-sm">
            {prospect.briefAt ? <span className="text-body-sm text-muted">{dateText(prospect.briefAt)}</span> : null}
            <button type="button" className={secondary} onClick={refresh} disabled={pending}>
              {pending ? "Researching… (1–2 Min)" : b ? "Refresh Brief" : "Write Brief"}
            </button>
          </div>
        </div>
        {error ? <p className="mt-sm text-body-sm text-error">{error}</p> : null}
        {notice ? <p className="mt-sm text-body-sm text-success">{notice}</p> : null}
        {!b ? (
          <p className="mt-sm text-body-sm text-muted">
            {prospect.briefStatus === "failed"
              ? `The brief failed: ${prospect.briefError ?? "unknown error"}.`
              : prospect.briefStatus === "running"
                ? "Researching the founder and the company…"
                : "No brief yet."}
          </p>
        ) : (
          <>
            {b.company.oneLiner ? <p className="mt-sm text-body text-heading">{b.company.oneLiner}</p> : null}
            {b.company.what ? <p className="mt-xs text-body-sm text-body">{b.company.what}</p> : null}
            <p className="mt-xs text-body-sm text-muted">
              {[b.company.hqCountry && `HQ ${b.company.hqCountry}`, b.company.founded && `Founded ${b.company.founded}`, (b.raise.stage || b.raise.amount) && `Raising ${[b.raise.stage, b.raise.amount].filter(Boolean).join(", ")}`]
                .filter(Boolean)
                .join(" · ")}
              {b.company.website ? (
                <>
                  {" · "}
                  <a href={b.company.website} target="_blank" rel="noreferrer" className="text-primary">
                    {b.company.website.replace(/^https?:\/\//, "")}
                  </a>
                </>
              ) : null}
            </p>
            {b.person.summary || b.person.facts.length ? (
              <Block title="The Founder">
                <p className="mt-xs text-body-sm text-body">{b.person.summary}</p>
                <List items={b.person.facts} />
              </Block>
            ) : null}
            {b.company.rounds.length ? (
              <Block title="Rounds">
                <List items={b.company.rounds.map((r) => [r.round, r.amount, r.date].filter(Boolean).join(", ") + (r.investors ? `: ${r.investors}` : ""))} />
              </Block>
            ) : null}
            {b.signals.length ? (
              <Block title="Signals">
                <List items={b.signals} />
              </Block>
            ) : null}
            {b.questions.length ? (
              <Block title="Ask on the Call">
                <ol className="mt-xs list-decimal pl-lg text-body-sm text-body">
                  {b.questions.map((q, i) => (
                    <li key={i} className="mb-xs">
                      {q}
                    </li>
                  ))}
                </ol>
              </Block>
            ) : null}
            {b.watchOuts.length ? (
              <Block title="Watch Out">
                <List items={b.watchOuts} />
              </Block>
            ) : null}
            {b.sources.length ? (
              <Block title="Sources">
                <ul className="mt-xs text-body-sm">
                  {b.sources.map((s) => (
                    <li key={s.url} className="truncate">
                      <a href={s.url} target="_blank" rel="noreferrer" className="text-primary">
                        {s.title || s.url}
                      </a>
                    </li>
                  ))}
                </ul>
              </Block>
            ) : null}
          </>
        )}
      </section>

    </div>
  );
}

// ---------------------------------------------------------------------------

/** Sends the prep email again: the latest brief now, or in place of one still waiting. */
export function PrepEmail({ prospectId }: { prospectId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function send() {
    setError(null);
    setNotice(null);
    start(async () => {
      const r = await resendProspectPrep(prospectId);
      if (!r.ok) return setError(r.error);
      if (r.scheduled === 0) return setError(r.notes[0] ?? "No upcoming call to send it for.");
      setNotice("Prep email sent or rescheduled.");
      router.refresh();
    });
  }

  return (
    <section className={card}>
      <h2 className="text-h4">Prep Email</h2>
      <p className="mt-xs text-body-sm text-muted">Goes to you 30 minutes before each call, with the brief. Send it again to get the latest version now, or to replace one still waiting.</p>
      <button type="button" className={`${secondary} mt-sm`} disabled={pending} onClick={send}>
        {pending ? "Sending…" : "Send Prep Email Again"}
      </button>
      {error ? <p className="mt-sm text-body-sm text-error">{error}</p> : null}
      {notice ? <p className="mt-sm text-body-sm text-success">{notice}</p> : null}
    </section>
  );
}
