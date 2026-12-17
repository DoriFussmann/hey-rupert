"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { StateIcon } from "@/app/admin/war-room/state-icon";
import {
  costOf,
  fundsNotReached,
  isReplacementRow,
  acceptedOf,
  leadPrep,
  leadProgress,
  nextVerifyWork,
  REPLACE_STEP,
  stepKey,
  verifiedLabel,
  verifyLine,
  verifySummary,
  VERIFY_STEP,
  type FundNotReached,
  type LeadProgress,
  type LeadRow,
  type SlotEnd,
} from "@/lib/outreach/readiness-flow";
import type { GuidedView } from "@/lib/outreach/readiness-server";
import type { CellState } from "@/lib/outreach/war-room";

// The week's lead table, shared by step 7 (the list), Email verification (the same rows, with the
// check running down the Verified column, client by client) and Replacements (the leads that ended
// not verified, each with the investor that replaced it). Every client has its own collapsible panel.
// Read-only.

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

/** Fund domains for the lead cells: security gateway by domain (flag only), and the domains that refuse our senders. */
type MailInfo = { gateways: Record<string, string>; blocked: Set<string> };
const MailContext = createContext<MailInfo>({ gateways: {}, blocked: new Set() });
const mailOf = (view: GuidedView): MailInfo => ({ gateways: view.mail?.gateways ?? {}, blocked: new Set((view.mail?.blocked ?? []).map((b) => b.domain)) });
const domainOfEmail = (email: string) => email.trim().toLowerCase().split("@")[1] ?? "";

/** The fund under a lead's name, with its gateway tag ("Mimecast"), and a line when its domain refuses our senders. */
function FundLine({ fund, email }: { fund: string; email: string }) {
  const { gateways, blocked } = useContext(MailContext);
  const domain = domainOfEmail(email);
  const gateway = gateways[domain];
  return (
    <>
      <span className="flex min-w-0 items-center gap-xs">
        <Clip text={fund} className="text-[12px] text-secondary" />
        {gateway ? (
          <span className="shrink-0 rounded-sm border border-border px-[4px] text-[10px] uppercase tracking-label text-secondary" title={`${domain} receives mail through ${gateway} (a security gateway). Flag only.`}>
            {gateway}
          </span>
        ) : null}
      </span>
      {blocked.has(domain) ? <Clip text={`Blocked: ${domain} refuses our mail`} className="text-[12px] text-error" /> : null}
    </>
  );
}

const swapLabel = (how: string) => `Verified · ${how === "hunter" ? "Hunter" : how === "web" ? "web" : "Swap"}`;

/** A lead's own line, then the person a Swap brought in at the same fund (struck through when the lead was Swapped out). */
function LeadLine({ l, p, label }: { l: LeadRow; p: LeadProgress | null; label?: string }) {
  const failed = l.swapState === "swapped" || l.swapState === "out";
  const r = l.swapState === "swapped" ? l.replacement : null;
  return (
    <>
      <div className={cellGrid}>
        <span className="font-mono text-[12px] text-secondary">{label ?? l.position + 1}</span>
        <span className="min-w-0">
          <Clip text={l.person} className={failed ? "text-secondary line-through" : "text-heading"} />
          <FundLine fund={l.fund} email={l.email} />
        </span>
        <Clip text={l.email} className={`font-mono text-[12px] ${failed ? "text-secondary line-through" : ""}`} />
        <span className="min-w-0">{p ? <Status p={p} /> : verifiedLabel(l, Date.now())}</span>
      </div>
      {/* The replacement a Swap brought in, in the same cell under the struck-through lead (it went through the web and Hunter checks). */}
      {r ? (
        <div className={`${cellGrid} mt-xs rounded-sm bg-background/60 py-[2px]`}>
          <span className="font-mono text-[12px] text-secondary" title="Swapped: another person at the same fund">
            ↳
          </span>
          <span className="min-w-0">
            <Clip text={r.person} className="text-heading" />
            <FundLine fund={l.fund} email={r.email} />
          </span>
          <Clip text={r.email} className="font-mono text-[12px]" />
          <span className="min-w-0">
            <Status p={r.pass ? { label: swapLabel(r.how), tone: "ok", detail: r.reason } : { label: "Not verified", tone: "error", detail: r.reason }} />
          </span>
        </div>
      ) : null}
    </>
  );
}

/** The end of a place that ended not verified, said in the lead-prep words. */
const SLOT_LABEL: Partial<Record<SlotEnd, LeadProgress>> = {
  toReplace: { label: "To replace", tone: "error", detail: null },
  notReplaced: { label: "Not replaced", tone: "error", detail: "The pipeline has no one left." },
};

/**
 * One listed lead, and under it, in the same cell, every investor that replaced it (a replacement
 * that failed is struck through and replaced in turn), labelled "Replaced by".
 */
function LeadCell({ l, chain, progress, end, sep = "" }: { l: LeadRow; chain: LeadRow[]; progress: ((l: LeadRow) => LeadProgress) | null; end?: SlotEnd; sep?: string }) {
  const all = [l, ...chain];
  const last = all[all.length - 1];
  const statusOf = (row: LeadRow) => {
    const p = progress ? progress(row) : null;
    // The last failed lead of the place says what happens next: to replace, or not replaced.
    if (p && row === last && row.swapState === "out" && end && SLOT_LABEL[end]) return { ...SLOT_LABEL[end]!, detail: row.reason ?? SLOT_LABEL[end]!.detail };
    return p;
  };
  return (
    <li className={`border-t border-border px-sm py-xs text-[13px] ${sep}`}>
      <LeadLine l={l} p={statusOf(l)} />
      {chain.map((r) => (
        <div key={r.messageId} className="mt-xs border-l-2 border-primary/40 pl-xs">
          <p className="text-[11px] uppercase tracking-label text-secondary">Replaced by</p>
          <LeadLine l={r} p={statusOf(r)} label="↳" />
        </div>
      ))}
    </li>
  );
}

/** The replacements that follow a listed lead, in order (each replaces the one before). */
function chainOf(l: LeadRow, rows: LeadRow[]) {
  const byTarget = new Map(rows.filter((r) => isReplacementRow(r) && r.replacesMessageId).map((r) => [r.replacesMessageId!, r]));
  const out: LeadRow[] = [];
  let cur = byTarget.get(l.messageId);
  while (cur && !out.includes(cur)) {
    out.push(cur);
    cur = byTarget.get(cur.messageId);
  }
  return out;
}

// Three leads to a row from ~1280px, two from ~900px, one below; a subtle left border + padding on columns 2 and 3.
const COLS = "grid grid-cols-1 gap-x-lg min-[900px]:grid-cols-2 min-[1280px]:grid-cols-3";
const SEP =
  "min-[900px]:max-[1279px]:[&:nth-child(2n)]:border-l min-[900px]:max-[1279px]:[&:nth-child(2n)]:border-l-border min-[900px]:max-[1279px]:[&:nth-child(2n)]:pl-md " +
  "min-[1280px]:[&:nth-child(3n+2)]:border-l min-[1280px]:[&:nth-child(3n+2)]:border-l-border min-[1280px]:[&:nth-child(3n+2)]:pl-md " +
  "min-[1280px]:[&:nth-child(3n)]:border-l min-[1280px]:[&:nth-child(3n)]:border-l-border min-[1280px]:[&:nth-child(3n)]:pl-md";

/** The leads in a table: header repeated over each column, leads left to right then down. Replacements sit inside their lead's cell. */
function Table({ listed, rows, progress, slots }: { listed: LeadRow[]; rows: LeadRow[]; progress: ((l: LeadRow) => LeadProgress) | null; slots?: Record<string, SlotEnd> }) {
  return (
    <div className="mt-xs">
      <div className={COLS}>
        <div className={SEP}>
          <Header />
        </div>
        {listed.length > 1 ? (
          <div className={`hidden min-[900px]:block ${SEP}`}>
            <Header />
          </div>
        ) : null}
        {listed.length > 2 ? (
          <div className={`hidden min-[1280px]:block ${SEP}`}>
            <Header />
          </div>
        ) : null}
      </div>
      <ul aria-label="Leads" className={COLS}>
        {listed.map((l) => (
          <LeadCell key={l.messageId} l={l} chain={chainOf(l, rows)} progress={progress} end={slots?.[l.messageId]} sep={SEP} />
        ))}
      </ul>
    </div>
  );
}

/**
 * The leads. `split` (steps 7 and 8): two bordered sub-tables, "Already verified" (verified in the last
 * 180 days, never re-checked) then "To verify" (what the check runs on; a lead stays there with its result).
 */
function Rows({ rows, progress, only, slots, split }: { rows: LeadRow[]; progress: ((l: LeadRow) => LeadProgress) | null; only?: (l: LeadRow) => boolean; slots?: Record<string, SlotEnd>; split?: boolean }) {
  const listed = rows.filter((r) => !isReplacementRow(r)).filter((r) => !only || only(r));
  if (!split) return <Table listed={listed} rows={rows} progress={progress} slots={slots} />;
  const already = listed.filter((l) => l.verifiedBefore);
  const toVerify = listed.filter((l) => !l.verifiedBefore);
  const section = (title: string, list: LeadRow[]) =>
    list.length ? (
      <section className="mt-xs rounded-md border border-border px-sm pb-xs pt-xs">
        <h4 className="text-[12px] font-medium uppercase tracking-label text-secondary">
          {title} ({list.length})
        </h4>
        <Table listed={list} rows={rows} progress={progress} slots={slots} />
      </section>
    ) : null;
  return (
    <>
      {section("Already verified", already)}
      {section("To verify", toVerify)}
    </>
  );
}

/** One client's panel: a one-line header (state, name, numbers) that opens and closes the leads under it. Shared by steps 7, 8 and Replacements. */
export function ClientPanel({ company, state, summary, open, onToggle, children }: { company: string; state: CellState; summary: ReactNode; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <div className="rounded-md border border-border">
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex w-full flex-wrap items-center gap-x-sm gap-y-[2px] px-md py-sm text-left text-[13px]">
        <StateIcon state={state} size={16} />
        <span className="font-medium text-heading">{company}</span>
        <span className="ml-auto text-secondary">{summary}</span>
        <span className="text-secondary">{open ? "▾" : "▸"}</span>
      </button>
      {open ? <div className="px-md pb-sm">{children}</div> : null}
    </div>
  );
}

/** Which panels are open: `defaultOpen` until the admin toggles one. */
export function usePanels(defaultOpen: string | null) {
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const isOpen = (id: string) => toggled[id] ?? id === defaultOpen;
  const toggle = (id: string) => setToggled((prev) => ({ ...prev, [id]: !(prev[id] ?? id === defaultOpen) }));
  return { isOpen, toggle };
}

const mono = (n: number) => <span className="font-mono text-heading">{n}</span>;

/** Step 7: the list, one panel per client (held clients not shown); the first open, the others collapsed. */
export function LeadList({ view }: { view: GuidedView }) {
  const clients = view.clients.filter((c) => !c.held);
  const first = clients.find((c) => view.leads.some((l) => l.clientId === c.id))?.id ?? null;
  const { isOpen, toggle } = usePanels(first);
  return (
    <div className="grid gap-sm">
      {clients.map((c) => {
        const mine = view.leads.filter((l) => l.clientId === c.id && !isReplacementRow(l)).sort((a, b) => a.position - b.position);
        const r = view.results[c.id]?.[stepKey(7)];
        const d = r?.data as { required?: number; spares?: number } | undefined;
        const before = mine.filter((l) => l.verifiedBefore).length;
        if (!mine.length) {
          return (
            <div key={c.id} className="rounded-md border border-border px-md py-sm text-[13px] text-secondary">
              {c.company}: {r?.detail ?? "nothing listed."}
            </div>
          );
        }
        return (
          <ClientPanel
            key={c.id}
            company={c.company}
            state={r?.state ?? "pending"}
            open={isOpen(c.id)}
            onToggle={() => toggle(c.id)}
            summary={
              <>
                {mono(mine.length)} leads: To add {mono(d?.required ?? 0)} + {mono(Math.max(0, d?.spares ?? mine.length - (d?.required ?? 0)))} spares · {mono(before)} already verified, {mono(mine.length - before)} to check
              </>
            }
          >
            <Rows rows={mine} progress={null} split />
          </ClientPanel>
        );
      })}
    </div>
  );
}

const targetOf = (view: GuidedView, id: string) => view.prep[id]?.target ?? 0;

/**
 * Email verification: the same table, with each lead's check in the Verified column. The client being
 * worked on is open; a client that is done collapses to one line (expandable); then the next one.
 */
export function VerifyTables({ view }: { view: GuidedView }) {
  const active = view.clients.filter((c) => !c.held);
  const running = Boolean(view.flow.ran[VERIFY_STEP]) && !view.flow.confirmed[VERIFY_STEP];
  const now = running ? nextVerifyWork(view.leads, active.map((c) => c.id), view.flow.held) : null;
  const summaries = active.map((c) => {
    const rows = view.leads.filter((l) => l.clientId === c.id).sort((a, b) => a.position - b.position);
    return { c, rows, sum: verifySummary(rows, targetOf(view, c.id)) };
  });
  // The open client: the one being worked on, else the first not done.
  const openId = now?.clientId ?? summaries.find((x) => !x.sum.done && x.rows.length)?.c.id ?? null;
  const { isOpen, toggle } = usePanels(openId);
  const cost = costOf(view.leads.filter((l) => !view.flow.held.includes(l.clientId)));
  const allDone = summaries.every((x) => x.sum.done || x.rows.length === 0);
  if (!view.leads.length) return <p className="text-body-sm text-secondary">No lead list yet: confirm the lead list first.</p>;
  return (
    <MailContext.Provider value={mailOf(view)}>
    <div className="grid gap-sm">
      {summaries.map(({ c, rows, sum }) => {
        const progress = (l: LeadRow) => leadProgress(l, now && now.clientId === c.id ? { ids: now.ids, stage: now.stage } : null, verifiedLabel(l, Date.now()));
        if (!rows.length) {
          return (
            <div key={c.id} className="rounded-md border border-border px-md py-sm text-[13px] text-secondary">
              {c.company}: nothing to add this week.
            </div>
          );
        }
        const checked = rows.filter((r) => !isReplacementRow(r) && (r.verifiedBefore || (r.webState !== "pending" && r.hunterState !== "pending" && r.swapState !== "pending"))).length;
        return (
          <ClientPanel
            key={c.id}
            company={c.company}
            state={!sum.done ? "pending" : sum.errors ? "watch" : "ok"}
            open={isOpen(c.id)}
            onToggle={() => toggle(c.id)}
            summary={
              <>
                {sum.done ? null : <span className="font-mono text-heading">{`${checked} of ${sum.total} verified · ${sum.total - checked} to check · `}</span>}
                {verifyLine(sum)}
                {sum.errors ? <span className="text-error"> · {sum.errors} to retry</span> : null}
              </>
            }
          >
            <Rows rows={rows} progress={progress} slots={leadPrep(rows, { target: targetOf(view, c.id) }).slots} split />
          </ClientPanel>
        );
      })}
      <p className="text-[12px] text-secondary">
        {allDone ? (
          <>
            All clients done: ready <span className="font-mono text-heading">{summaries.reduce((n, x) => n + x.sum.ready, 0)}</span> of{" "}
            <span className="font-mono text-heading">{summaries.reduce((n, x) => n + x.sum.target, 0)}</span>, to replace{" "}
            <span className="font-mono text-heading">{summaries.reduce((n, x) => n + x.sum.toReplace, 0)}</span>.{" "}
          </>
        ) : null}
        Cost so far: <span className="font-mono">${cost.usd.toFixed(2)}</span>, <span className="font-mono">{cost.searches}</span> searches, <span className="font-mono">{cost.hunter}</span> Hunter credits.
      </p>
    </div>
    </MailContext.Provider>
  );
}

/** "Funds not reached this week": fund, person, reason. */
export function NotReached({ funds }: { funds: FundNotReached[] }) {
  if (!funds.length) return null;
  return (
    <div className="mt-sm">
      <p className="text-label uppercase tracking-label text-secondary">Funds not reached this week</p>
      <ul className="mt-xs grid gap-[2px] text-[13px]">
        {funds.map((f) => (
          <li key={f.fund}>
            <span className="text-heading">{f.fund}</span> <span className="text-secondary">({f.person})</span>: <span className="text-secondary">{f.reason}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Replacements: per client, the leads that ended not verified, each with the investor from the
 * pipeline that replaced it (checked the same way), and the funds this week won't reach.
 */
export function ReplaceTables({ view }: { view: GuidedView }) {
  const active = view.clients.filter((c) => !c.held);
  const running = Boolean(view.flow.ran[REPLACE_STEP]) && !view.flow.confirmed[REPLACE_STEP];
  const now = running ? nextVerifyWork(view.leads, active.map((c) => c.id), view.flow.held) : null;
  const items = active.map((c) => {
    const rows = view.leads.filter((l) => l.clientId === c.id).sort((a, b) => a.position - b.position);
    const p = view.prep[c.id];
    const prep = leadPrep(rows, { target: p?.target ?? 0, exhausted: p?.exhausted });
    return { c, rows, prep, replacements: rows.filter(isReplacementRow) };
  });
  const openId = now?.clientId ?? items.find((x) => x.prep.toReplace || x.prep.notReplaced || x.replacements.length)?.c.id ?? null;
  const { isOpen, toggle } = usePanels(openId);
  if (!view.leads.length) return <p className="text-body-sm text-secondary">No lead list yet: confirm the lead list first.</p>;
  const cost = costOf(items.flatMap((x) => x.replacements));
  const accepted = acceptedOf(view.weekResults);
  const sumRows = items.map(({ c, prep }) => {
    const toAdd = view.prep[c.id]?.toAdd ?? 0;
    const failed = prep.swapped + prep.replaced + prep.toReplace + prep.notReplaced;
    return { c, toAdd, target: prep.target, failed, swapped: prep.swapped, replaced: prep.replaced, notReplaced: prep.notReplaced, ready: prep.ready, short: Math.max(0, toAdd - prep.ready), accepted: Boolean(accepted[c.id]) };
  });
  const tot = (k: "toAdd" | "target" | "failed" | "swapped" | "replaced" | "notReplaced" | "ready" | "short") => sumRows.reduce((n, x) => n + x[k], 0);
  const sth = "px-sm py-xs text-right text-label font-medium uppercase tracking-label text-secondary";
  const std = "border-t border-border px-sm py-xs text-right font-mono text-[13px] text-heading";
  const shortCell = (n: number, acc: boolean) => (n > 0 ? <span className={acc ? "text-[#7A4E10]" : "text-error"}>{n}{acc ? " accepted" : ""}</span> : n);
  return (
    <MailContext.Provider value={mailOf(view)}>
    <div className="grid gap-sm">
      <table className="w-full border-collapse text-[13px]">
        <thead>
          <tr>
            <th className="px-sm py-xs text-left text-label font-medium uppercase tracking-label text-secondary">Client</th>
            {["To add", "Target", "Failed verification", "Swapped", "Replaced", "Not replaced", "Ready", "Short by"].map((h) => (
              <th key={h} className={sth}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sumRows.map((x) => (
            <tr key={x.c.id}>
              <td className="border-t border-border px-sm py-xs font-medium text-heading">{x.c.company}</td>
              <td className={std}>{x.toAdd}</td>
              <td className={std}>{x.target}</td>
              <td className={std}>{x.failed}</td>
              <td className={std}>{x.swapped}</td>
              <td className={std}>{x.replaced}</td>
              <td className={std}>{x.notReplaced}</td>
              <td className={std}>{x.ready}</td>
              <td className={std}>{shortCell(x.short, x.accepted)}</td>
            </tr>
          ))}
          <tr>
            <td className="border-t border-border px-sm py-xs text-label uppercase tracking-label text-secondary">All clients</td>
            <td className={std}>{tot("toAdd")}</td>
            <td className={std}>{tot("target")}</td>
            <td className={std}>{tot("failed")}</td>
            <td className={std}>{tot("swapped")}</td>
            <td className={std}>{tot("replaced")}</td>
            <td className={std}>{tot("notReplaced")}</td>
            <td className={std}>{tot("ready")}</td>
            <td className={std}>{tot("short")}</td>
          </tr>
        </tbody>
      </table>
      {items.map(({ c, rows, prep, replacements }) => {
        const r = view.results[c.id]?.[stepKey(REPLACE_STEP)];
        const failedPlaces = (l: LeadRow) => ["replaced", "toReplace", "notReplaced"].includes(prep.slots[l.messageId]) || chainOf(l, rows).length > 0;
        const progress = (l: LeadRow) => leadProgress(l, now && now.clientId === c.id ? { ids: now.ids, stage: now.stage } : null, verifiedLabel(l, Date.now()));
        const places = rows.filter((l) => !isReplacementRow(l) && failedPlaces(l)).length;
        if (!places) {
          return (
            <div key={c.id} className="flex items-center gap-sm rounded-md border border-border px-md py-sm text-[13px] text-secondary">
              <StateIcon state={r?.state ?? "ok"} size={16} />
              <span className="font-medium text-heading">{c.company}</span>
              <span className="ml-auto">Nothing to replace · ready {prep.ready} of {prep.target}</span>
            </div>
          );
        }
        const funds = fundsNotReached(rows);
        return (
          <ClientPanel
            key={c.id}
            company={c.company}
            state={r?.state ?? "pending"}
            open={isOpen(c.id)}
            onToggle={() => toggle(c.id)}
            summary={
              <>
                To replace {mono(places)} · replaced {mono(prep.replaced)}
                {prep.notReplaced ? <span className="text-error"> · not replaced {prep.notReplaced}</span> : null} · ready {mono(prep.ready)} of {mono(prep.target)}
              </>
            }
          >
            <Rows rows={rows} progress={progress} only={failedPlaces} slots={prep.slots} />
            <NotReached funds={funds} />
            {replacements.length ? <p className="mt-xs text-[12px] text-secondary">{replacements.length} investors taken from the pipeline.</p> : null}
          </ClientPanel>
        );
      })}
      <p className="text-[12px] text-secondary">
        Replacements cost so far: <span className="font-mono">${cost.usd.toFixed(2)}</span>, <span className="font-mono">{cost.searches}</span> searches, <span className="font-mono">{cost.hunter}</span> Hunter credits.
      </p>
    </div>
    </MailContext.Provider>
  );
}
