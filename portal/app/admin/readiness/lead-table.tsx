"use client";

import { useState } from "react";
import { StateIcon } from "@/app/admin/war-room/state-icon";
import { costOf, leadProgress, nextVerifyWork, stepKey, verifiedLabel, verifySummary, VERIFY_STEP, type LeadProgress, type LeadRow } from "@/lib/outreach/readiness-flow";
import type { GuidedView } from "@/lib/outreach/readiness-server";

// The week's lead table, shared by step 7 (the list) and Email verification (the same rows, with the
// check running down the Verified column, client by client). Read-only.


const TONE: Record<LeadProgress["tone"], string> = {
  ok: "text-[#2F5A3F]",
  running: "text-heading",
  waiting: "text-secondary",
  out: "text-secondary line-through",
  error: "text-error",
  muted: "text-muted",
};

function Spinner() {
  return <span aria-hidden className="inline-block h-[10px] w-[10px] animate-spin rounded-full border-2 border-border border-t-primary align-[-1px]" />;
}

function Status({ p }: { p: LeadProgress }) {
  return (
    <span className={`inline-flex items-center gap-xs ${TONE[p.tone]}`} title={p.detail ?? undefined}>
      {p.tone === "ok" ? <StateIcon state="ok" size={14} /> : p.tone === "running" ? <Spinner /> : p.tone === "error" ? <StateIcon state="problem" size={14} /> : null}
      <span className={p.tone === "out" ? "line-through" : ""}>{p.label}</span>
    </span>
  );
}

// One lead cell: [#][name over fund][address][Verified]. Fixed columns so the cells line up down each column.
const cellGrid = "grid grid-cols-[28px_minmax(0,1fr)_minmax(0,1.15fr)_128px] items-start gap-x-sm";
const hd = "py-xs text-left text-label font-medium uppercase tracking-label text-secondary";

function Header({ className = "" }: { className?: string }) {
  return (
    <div className={`${cellGrid} px-sm ${className}`} aria-hidden>
      <span className={hd}>#</span>
      <span className={hd}>Name / Fund</span>
      <span className={hd}>Address</span>
      <span className={hd}>Verified</span>
    </div>
  );
}

/** Truncated with the full text on hover. */
function Clip({ text, className = "" }: { text: string; className?: string }) {
  return (
    <span className={`block truncate ${className}`} title={text}>
      {text}
    </span>
  );
}

function LeadCell({ l, p }: { l: LeadRow; p: LeadProgress | null }) {
  const out = l.swapState === "swapped" || l.swapState === "out";
  const r = l.swapState === "swapped" ? l.replacement : null;
  return (
    <li className="border-t border-border px-sm py-xs text-[13px]">
      <div className={cellGrid}>
        <span className="font-mono text-[12px] text-secondary">{l.position + 1}</span>
        <span className="min-w-0">
          <Clip text={l.person} className={out ? "text-secondary line-through" : "text-heading"} />
          <Clip text={l.fund} className="text-[12px] text-secondary" />
        </span>
        <Clip text={l.email} className={`font-mono text-[12px] ${out ? "text-secondary line-through" : ""}`} />
        <span className="min-w-0">{p ? <Status p={p} /> : verifiedLabel(l, Date.now())}</span>
      </div>
      {/* The replacement a Swap brought in, in the same cell under the struck-through lead (it went through the web and Hunter checks). */}
      {r ? (
        <div className={`${cellGrid} mt-xs rounded-sm bg-background/60 py-[2px]`}>
          <span className="font-mono text-[12px] text-secondary">↳</span>
          <span className="min-w-0">
            <Clip text={r.person} className="text-heading" />
            <Clip text={l.fund} className="text-[12px] text-secondary" />
          </span>
          <Clip text={r.email} className="font-mono text-[12px]" />
          <span className="min-w-0">
            <Status p={r.pass ? { label: `Verified · ${r.how === "hunter" ? "Hunter" : r.how === "web" ? "web" : "Swap"}`, tone: "ok", detail: r.reason } : { label: "Not verified", tone: "error", detail: r.reason }} />
          </span>
        </div>
      ) : null}
    </li>
  );
}

/**
 * The leads, two to a row on wide screens (1 | 2, then 3 | 4: left to right, then down) and one
 * column on narrow ones. The header repeats over each column.
 */
function Rows({ rows, progress }: { rows: LeadRow[]; progress: ((l: LeadRow) => LeadProgress) | null }) {
  return (
    <div className="mt-xs">
      <div className="grid grid-cols-1 gap-x-lg xl:grid-cols-2">
        <Header />
        {rows.length > 1 ? <Header className="hidden xl:grid" /> : null}
      </div>
      <ul aria-label="Leads" className="grid grid-cols-1 gap-x-lg xl:grid-cols-2">
        {rows.map((l) => (
          <LeadCell key={l.messageId} l={l} p={progress ? progress(l) : null} />
        ))}
      </ul>
    </div>
  );
}

/** Step 7: the list, client by client. */
export function LeadList({ view }: { view: GuidedView }) {
  return (
    <>
      {view.clients
        .filter((c) => !c.held)
        .map((c) => {
          const mine = view.leads.filter((l) => l.clientId === c.id).sort((a, b) => a.position - b.position);
          const r = view.results[c.id]?.[stepKey(7)];
          return (
            <div key={c.id} className="mb-md">
              <div className="flex items-center gap-sm">
                <StateIcon state={r?.state ?? "pending"} size={16} />
                <h3 className="font-medium text-heading">{c.company}</h3>
                <span className="ml-auto text-[12px] text-secondary">{r?.detail}</span>
              </div>
              {mine.length ? <Rows rows={mine} progress={null} /> : null}
            </div>
          );
        })}
    </>
  );
}

/**
 * Email verification: the same table, with each lead's check in the Verified column. The client being
 * worked on is open; a client that is done collapses to one line (expandable); then the next one.
 */
export function VerifyTables({ view }: { view: GuidedView }) {
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const active = view.clients.filter((c) => !c.held);
  const running = Boolean(view.flow.ran[VERIFY_STEP]) && !view.flow.confirmed[VERIFY_STEP];
  const now = running ? nextVerifyWork(view.leads, active.map((c) => c.id), view.flow.held) : null;
  const toAddOf = (id: string) => Number((view.results[id]?.[stepKey(6)]?.data as { required?: number } | undefined)?.required ?? 0);
  const summaries = active.map((c) => {
    const rows = view.leads.filter((l) => l.clientId === c.id).sort((a, b) => a.position - b.position);
    return { c, rows, sum: verifySummary(rows, toAddOf(c.id)), toAdd: toAddOf(c.id) };
  });
  // The open client: the one being worked on, else the first not done.
  const openId = now?.clientId ?? summaries.find((x) => !x.sum.done && x.rows.length)?.c.id ?? null;
  const cost = costOf(view.leads.filter((l) => !view.flow.held.includes(l.clientId)));
  const allDone = summaries.every((x) => x.sum.done || x.rows.length === 0);
  const toggle = (id: string) =>
    setOpened((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  if (!view.leads.length) return <p className="text-body-sm text-secondary">No lead list yet: confirm the lead list first.</p>;
  return (
    <div className="grid gap-sm">
      {summaries.map(({ c, rows, sum, toAdd }) => {
        const open = c.id === openId || opened.has(c.id);
        const progress = (l: LeadRow) => leadProgress(l, now && now.clientId === c.id ? { ids: now.ids, stage: now.stage } : null, verifiedLabel(l, Date.now()));
        if (!rows.length) {
          return (
            <div key={c.id} className="rounded-md border border-border px-md py-sm text-[13px] text-secondary">
              {c.company}: nothing to add this week.
            </div>
          );
        }
        return (
          <div key={c.id} className="rounded-md border border-border">
            <button type="button" aria-expanded={open} onClick={() => toggle(c.id)} className="flex w-full items-center gap-sm px-md py-sm text-left text-[13px]">
              <StateIcon state={!sum.done ? "pending" : sum.short ? "problem" : "ok"} size={16} />
              <span className="font-medium text-heading">{c.company}</span>
              <span className={`ml-auto font-mono ${sum.short ? "text-error" : "text-heading"}`}>
                {sum.done ? `${sum.verified} verified` : `${rows.filter((r) => r.webState !== "pending" && r.hunterState !== "pending" && r.swapState !== "pending").length} / ${rows.length}`}
              </span>
              {sum.swapped ? <span className="text-secondary">· {sum.swapped} swapped</span> : null}
              {sum.notVerified ? <span className="text-error">· {sum.notVerified} not verified</span> : null}
              {sum.done && sum.short ? <span className="text-error">· short of {toAdd}</span> : null}
              <span className="text-secondary">{open ? "▾" : "▸"}</span>
            </button>
            {open ? (
              <div className="px-md pb-sm">
                <Rows rows={rows} progress={progress} />
              </div>
            ) : null}
          </div>
        );
      })}
      <p className="text-[12px] text-secondary">
        {allDone ? (
          <>
            All clients done: <span className="font-mono text-heading">{summaries.reduce((n, x) => n + x.sum.verified, 0)}</span> verified,{" "}
            <span className="font-mono text-heading">{summaries.reduce((n, x) => n + x.sum.swapped, 0)}</span> swapped.{" "}
          </>
        ) : null}
        Cost so far: <span className="font-mono">${cost.usd.toFixed(2)}</span>, <span className="font-mono">{cost.searches}</span> searches, <span className="font-mono">{cost.hunter}</span> Hunter credits.
      </p>
    </div>
  );
}
