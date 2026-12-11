"use client";

import Link from "next/link";
import { Fragment, useState } from "react";
import { StateIcon } from "@/app/admin/war-room/state-icon";
import { dayLabel, dayShort, monthDay, type StepResult } from "@/lib/outreach/readiness";
import { NotReached } from "@/app/admin/readiness/lead-table";
import { TOO_LATE, acceptedOf, isChecked, paceTotals, stepKey, weekCalendar, type DayChoices, type FinalRow, type FundNotReached, type PaceCell, type Required } from "@/lib/outreach/readiness-flow";
import type { GuidedView } from "@/lib/outreach/readiness-server";

// The clients-by-days tables and the math tables of the guided Weekly Readiness page (steps 1 to 6).
// One row per client; numbers in mono, right-aligned under right-aligned headers.

export const th = "px-sm py-xs text-left text-label font-medium uppercase tracking-label text-secondary";
export const thr = `${th} text-right`;
const thc = `${th} text-center`;
export const td = "border-t border-border px-sm py-xs";
export const num = "border-t border-border px-sm py-xs text-right font-mono text-[13px] text-heading";
const op = "border-t border-border px-[2px] py-xs text-center font-mono text-[13px] text-secondary";

const resultOf = (view: GuidedView, clientId: string, n: number): StepResult | undefined => view.results[clientId]?.[stepKey(n)];
const dataOf = <T,>(view: GuidedView, clientId: string, n: number) => resultOf(view, clientId, n)?.data as T | undefined;

function Computing() {
  return <p className="text-body-sm text-secondary">Computing…</p>;
}

/** The week as its five dates. */
export function WeekTiles({ weekStart }: { weekStart: string }) {
  return (
    <div className="grid grid-cols-5 gap-xs">
      {weekCalendar(weekStart).map((d) => (
        <div key={d.day} className={`rounded-md border border-border px-sm py-sm text-center ${d.holiday ? "bg-background text-secondary" : "bg-primary-tint/50 text-heading"}`} title={d.holiday ?? undefined}>
          <div className="text-[15px]">{dayLabel(d.day)}</div>
          <div className="min-h-[16px] text-[11px] leading-tight">{d.holiday ?? ""}</div>
        </div>
      ))}
    </div>
  );
}

/** Step 1: the week, with arrows to the other weeks allowed. */
export function Step1({ view, weekNav }: { view: GuidedView; weekNav: { prev: { weekStart: string; label: string } | null; next: { weekStart: string; label: string } | null } }) {
  const arrow = "rounded-md border border-border px-sm py-xs text-body-sm text-secondary hover:text-heading";
  return (
    <div>
      <div className="mb-sm flex items-center justify-between gap-sm">
        {weekNav.prev ? (
          <Link href={`/admin/war-room/readiness?week=${weekNav.prev.weekStart}&step=1`} prefetch={false} className={arrow} aria-label={`Previous week: ${weekNav.prev.label}`}>
            ‹ {weekNav.prev.label}
          </Link>
        ) : (
          <span />
        )}
        <span className="text-body-sm text-heading">
          {monthDay(view.weekStart)} – {monthDay(weekCalendar(view.weekStart)[4].day)}
        </span>
        {weekNav.next ? (
          <Link href={`/admin/war-room/readiness?week=${weekNav.next.weekStart}&step=1`} prefetch={false} className={arrow} aria-label={`Next week: ${weekNav.next.label}`}>
            {weekNav.next.label} ›
          </Link>
        ) : (
          <span />
        )}
      </div>
      <WeekTiles weekStart={view.weekStart} />
    </div>
  );
}

function DayHead({ weekStart }: { weekStart: string }) {
  return (
    <>
      {weekCalendar(weekStart).map((d) => (
        <th key={d.day} className={thc} title={d.holiday ?? undefined}>
          {dayShort(d.day)} {new Date(`${d.day}T12:00:00Z`).getUTCDate()}
        </th>
      ))}
    </>
  );
}

/**
 * Step 2: one row per client (every non-archived client, Test Pilots marked) and whether it sends this
 * week: "Sending" with its days, or "Not sending" with the reason. The clients sending are the week's
 * scope: every later step covers only them.
 */
export function Step2({ view }: { view: GuidedView }) {
  const rows = view.scopeRows ?? [];
  if (rows.length === 0) return <p className="text-body-sm text-secondary">No clients.</p>;
  return (
    <table className="w-full border-collapse text-[13px]">
      <thead>
        <tr>
          <th className={th}>Client</th>
          <th className={th}>This Week</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} className={r.status.sending ? "" : "text-secondary"}>
            <td className={`${td} font-medium ${r.status.sending ? "text-heading" : ""}`}>
              {r.company}
              {r.testPilot ? <span className="ml-xs rounded-full bg-background px-sm text-[11px] font-normal text-secondary">Test Pilot</span> : null}
            </td>
            <td className={td}>
              <span className={r.status.sending ? "text-heading" : ""}>{r.status.sending ? "Sending" : "Not sending"}</span>
              <span className="text-secondary"> · {r.status.reason}</span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The Soft Launch (a client's first 10 sending days at 15 a day). Not Instantly's warm-up. */
function SoftLaunchIcon({ hint }: { hint: string }) {
  return (
    <svg role="img" aria-label={hint} width="12" height="12" viewBox="0 0 12 12" className="inline-block">
      <title>{hint}</title>
      <path d="M6 1c1.6 2 3 3.4 3 5.4A3 3 0 0 1 6 11a3 3 0 0 1-3-4.6C3.7 5 5 4.2 6 1z" fill="#C07C2A" />
    </svg>
  );
}

/** Full pace from Send Day 11, planned before Go Live is approved (approved on the day-10 email). */
function GoLiveForecastIcon({ hint }: { hint: string }) {
  return (
    <svg role="img" aria-label={hint} width="12" height="12" viewBox="0 0 12 12" className="inline-block">
      <title>{hint}</title>
      <circle cx="6" cy="6" r="5.25" fill="none" stroke="#2F5A3F" strokeWidth="1.2" />
      <path d="M6 8.6V3.6M3.9 5.6 6 3.4l2.1 2.2" fill="none" stroke="#2F5A3F" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Step 3's cell layout, shared by the client rows and the totals row so the columns line up: [checkbox][number][icon]. */
const paceGrid = "inline-grid grid-cols-[16px_30px_14px] items-center gap-[4px]";

/**
 * Step 3: a checkbox per client and day, with the emails that day would send (15 or 30, Soft Launch
 * marked). Totals over checked days: per client, per day and in all.
 */
export function Step3({ view, busy, onDayChoice }: { view: GuidedView; busy: boolean; onDayChoice: (clientId: string, day: string, sending: boolean) => void }) {
  // Step 3's clients ignore step 3's own choices: one turned off for the whole week stays, to be turned back on.
  const step3 = new Set(view.step3Clients ?? view.clients.filter((c) => !c.held).map((c) => c.id));
  const active = view.clients.filter((c) => step3.has(c.id));
  const rows = active.map((c) => ({ clientId: c.id, cells: dataOf<{ cells?: PaceCell[] }>(view, c.id, 3)?.cells ?? [] }));
  if (rows.every((r) => r.cells.length === 0)) return <Computing />;
  const choices = ((view.weekResults["3"] as { choices?: DayChoices } | undefined)?.choices ?? {}) as DayChoices;
  const confirmed = Boolean(view.flow.confirmed[3]);
  // War Room → This Week's choices win over step 3's: shown set and locked here.
  const thisWeek = (view.thisWeek ?? {}) as DayChoices;
  const totals = paceTotals(rows, choices, confirmed, thisWeek);
  const frozen = busy || confirmed;
  const days = weekCalendar(view.weekStart);
  return (
    <table className="w-full border-collapse text-[13px]">
      <thead>
        <tr>
          <th className={th}>Client</th>
          <DayHead weekStart={view.weekStart} />
          <th className={thr}>Total</th>
        </tr>
      </thead>
      <tbody>
        {active.map((c, i) => (
          <tr key={c.id}>
            <td className={`${td} font-medium text-heading`}>{c.company}</td>
            {days.map((d) => {
              const cell = rows[i].cells.find((x) => x.day === d.day);
              if (!cell) return <td key={d.day} className={`${td} text-center text-muted`}>—</td>;
              const choice = choices[c.id]?.[d.day];
              const set = cell.locked ? undefined : thisWeek[c.id]?.[d.day];
              const checked = set ?? isChecked(cell, choice, confirmed ? choice : undefined);
              const title = cell.locked
                ? "Before the campaign starts: Instantly won't send"
                : set !== undefined
                  ? `Set ${set ? "on" : "off"} on the War Room's This Week tab: change it there.`
                  : cell.tooLate
                  ? TOO_LATE
                  : cell.offReason && !checked
                    ? `Off by default: ${cell.offReason}`
                    : cell.offReason
                      ? `${cell.offReason}: sending anyway`
                      : cell.forecast
                        ? (cell.paceHint ?? undefined)
                        : undefined;
              return (
                <td key={d.day} className={`${td} whitespace-nowrap text-center`} title={title}>
                  {/* Fixed columns: [checkbox][number][icon slot], so boxes and numbers line up down the table. */}
                  <label className={paceGrid}>
                    <input type="checkbox" aria-label={`${c.company} sends on ${dayLabel(d.day)}`} checked={checked} disabled={frozen || cell.locked || cell.tooLate || set !== undefined} onChange={(e) => onDayChoice(c.id, d.day, e.target.checked)} />
                    <span className={`text-right font-mono ${checked ? "text-heading" : "text-muted line-through"}`}>{cell.cap}</span>
                    <span className="flex justify-center">
                      {cell.forecast ? (
                        <GoLiveForecastIcon hint={cell.paceHint ?? "Full pace from day 11 once Go Live is approved"} />
                      ) : cell.warmup ? (
                        <SoftLaunchIcon hint={cell.paceHint ?? "Soft Launch"} />
                      ) : set !== undefined ? (
                        <span aria-label="Set on This Week" className="text-[10px] text-secondary">TW</span>
                      ) : null}
                    </span>
                  </label>
                </td>
              );
            })}
            <td className={num}>{totals.perClient[c.id] ?? 0}</td>
          </tr>
        ))}
        <tr>
          <td className={`${td} text-label uppercase tracking-label text-secondary`}>All clients</td>
          {days.map((d) => (
            <td key={d.day} className={`${td} whitespace-nowrap text-center`}>
              {/* The same [checkbox][number][icon] grid as the rows above, so each total sits under its day's numbers. */}
              <span className={paceGrid}>
                <span aria-hidden="true" />
                <span className="text-right font-mono text-[13px] text-heading">{totals.perDay[d.day] ?? 0}</span>
                <span aria-hidden="true" />
              </span>
            </td>
          ))}
          <td className={`${num} font-medium`}>{totals.total}</td>
        </tr>
      </tbody>
    </table>
  );
}

/** Step 4: the week's sends per client: follow-ups and new-lead slots. */
/** Step 4, Emails this week: per client, the week's emails less the follow-ups already due gives the room for new leads. */
export function Step4({ view }: { view: GuidedView }) {
  const rows = view.clients.filter((c) => !c.held).map((c) => ({ c, d: dataOf<{ totalSends: number; followups: number; slots: number }>(view, c.id, 4) }));
  if (rows.every((r) => !r.d)) return <Computing />;
  const sum = (k: "totalSends" | "followups" | "slots") => rows.reduce((n, r) => n + (r.d?.[k] ?? 0), 0);
  return (
    <table className="w-full border-collapse text-[13px]">
      <thead>
        <tr>
          <th className={th}>Client</th>
          <th className={thr}>Emails This Week</th>
          <th className={thc} aria-label="minus">{"−"}</th>
          <th className={thr}>Follow-Ups</th>
          <th className={thc} aria-label="equals">{"="}</th>
          <th className={thr}>New-Lead Slots</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ c, d }) => (
          <tr key={c.id}>
            <td className={`${td} font-medium text-heading`}>{c.company}</td>
            <td className={num}>{d?.totalSends ?? "—"}</td>
            <td className={op}>−</td>
            <td className={num}>{d?.followups ?? "—"}</td>
            <td className={op}>=</td>
            <td className={num}>{d?.slots ?? "—"}</td>
          </tr>
        ))}
        <tr>
          <td className={`${td} text-label uppercase tracking-label text-secondary`}>All clients</td>
          <td className={num}>{sum("totalSends")}</td>
          <td className={op}>−</td>
          <td className={num}>{sum("followups")}</td>
          <td className={op}>=</td>
          <td className={num}>{sum("slots")}</td>
        </tr>
      </tbody>
    </table>
  );
}

type Step5Data = {
  slots: number;
  alreadyLoaded: number;
  toAdd: number;
  instantlyNotEmailed?: number | null;
  inInstantly?: number | null;
  testMode?: boolean;
  reconcile?: {
    matches: boolean;
    instantlyCount: number;
    rupertCount: number;
    onlyInstantly: { count: number; sample: string[] };
    onlyRupert: { count: number; sample: string[] };
    oldAddresses?: { count: number; sample: { email: string; person: string }[] };
  } | null;
  /** Pushed in Rupert's record, unsent, not stopped, not in Instantly, no email_sent event: Sync may put them back in the queue. */
  syncable?: SyncContact[];
  syncNote?: string;
  syncLog?: { at: string; by: string | null; contacts: SyncContact[] }[];
  campaigns?: { id: string; label: string; inInstantly: number | null; notEmailed: number | null; rupert: number; rupertNotEmailed: number; error: string | null }[];
};

type SyncContact = { id: string; name: string; fund: string; email: string; pushedAt: string | null };

/** Step 5: New-lead slots − Already loaded = To add, one row per client; the Instantly match in a detail row. */
export function Step5({ view, busy, onSync }: { view: GuidedView; busy: boolean; onSync: (clientId: string, company: string, contacts: SyncContact[]) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const rows = view.clients.filter((c) => !c.held).map((c) => ({ c, r: resultOf(view, c.id, 5), d: dataOf<Step5Data>(view, c.id, 5) }));
  if (rows.every((x) => !x.d)) return <Computing />;
  const sum = (k: "slots" | "alreadyLoaded" | "toAdd") => rows.reduce((n, x) => n + (x.d?.[k] ?? 0), 0);
  return (
    <table className="w-full border-collapse text-[13px]">
      <thead>
        <tr>
          <th className={th}>Client</th>
          <th className={thr}>New-Lead Slots</th>
          <th className={thc} aria-label="minus">−</th>
          <th className={thr}>Already Loaded</th>
          <th className={thc} aria-label="equals">=</th>
          <th className={thr}>To Add</th>
          <th className={`${thc} whitespace-nowrap`}>Matches Instantly</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ c, r, d }) => (
          <Fragment key={c.id}>
            <tr>
              <td className={`${td} font-medium text-heading`}>
                <button type="button" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)} className="text-left">
                  {open === c.id ? "▾" : "▸"} {c.company}
                </button>
              </td>
              <td className={num}>{d?.slots ?? "—"}</td>
              <td className={op}>−</td>
              <td className={num}>{d?.alreadyLoaded ?? "—"}</td>
              <td className={op}>=</td>
              <td className={num}>
                {d ? d.toAdd : "—"}
                {d && d.toAdd === 0 ? <span className="block text-[11px] font-sans text-secondary">week already full</span> : null}
              </td>
              <td className={`${td} align-middle`} title={r?.detail}>
                {r ? (
                  <span className="flex items-center justify-center">
                    <StateIcon state={r.state === "ok" ? "ok" : r.state === "na" ? "na" : "watch"} size={16} />
                  </span>
                ) : null}
              </td>
            </tr>
            {open === c.id && d ? (
              <tr>
                <td colSpan={7} className="border-t border-border bg-background px-md py-sm text-[12px]">
                  {r ? (
                    <p className="flex items-center gap-xs text-label uppercase tracking-label text-secondary">
                      <StateIcon state={r.state === "ok" ? "ok" : r.state === "na" ? "na" : "watch"} size={14} />
                      <span>{r.state === "ok" ? "Matches Instantly" : "Matches Instantly: check"}</span>
                    </p>
                  ) : null}
                  <p className="mt-xs text-body">{r?.detail}</p>
                  <p className="mt-xs text-secondary">
                    &quot;Already loaded&quot; counts the leads that will really still send: pushed, first email not gone, not stopped (a reply, their fund&apos;s reply, a bounce, an unsubscribe) and present in Instantly. Every later step subtracts it. Instantly&apos;s own count of leads not yet emailed:{" "}
                    <span className="font-mono text-heading">{d.instantlyNotEmailed ?? "?"}</span>.
                  </p>
                  {d.campaigns?.length ? (
                    <table className="mt-sm w-full border-collapse">
                      <thead>
                        <tr>
                          <th className={th}>Campaign</th>
                          <th className={thr}>In Instantly</th>
                          <th className={thr}>Not Yet Emailed (Instantly)</th>
                          <th className={thr}>Pushed (Rupert)</th>
                          <th className={thr}>Not Yet Emailed (Rupert)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {d.campaigns.map((x) => (
                          <tr key={x.id}>
                            <td className={td}>
                              {x.label}
                              {x.error ? <span className="block text-error">{x.error}</span> : null}
                            </td>
                            <td className={num}>{x.inInstantly ?? "?"}</td>
                            <td className={num}>{x.notEmailed ?? "?"}</td>
                            <td className={num}>{x.rupert}</td>
                            <td className={num}>{x.rupertNotEmailed}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : null}
                  {d.reconcile?.oldAddresses?.count ? (
                    <div className="mt-sm">
                      <p className="text-label uppercase tracking-label text-secondary">
                        Old addresses of bounced contacts <span className="font-mono">({d.reconcile.oldAddresses.count})</span>
                      </p>
                      <ul className="mt-[2px] text-[11px] text-body">
                        {d.reconcile.oldAddresses.sample.map((o) => (
                          <li key={o.email}>
                            <span className="font-mono">{o.email}</span> · old address of a bounced contact ({o.person}) · nothing to do
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {d.syncable?.length ? (
                    <div className="mt-sm rounded-md border border-border bg-surface p-sm">
                      <p className="text-body">
                        {d.syncable.length} contact{d.syncable.length === 1 ? "" : "s"} Rupert counts as pushed but Instantly doesn&apos;t have (never sent, not stopped). Sync puts {d.syncable.length === 1 ? "it" : "them"} back in the queue, verification kept.
                      </p>
                      <ul className="mt-[2px] text-[11px] text-body">
                        {d.syncable.map((x) => (
                          <li key={x.id}>
                            {x.name} · {x.fund} · <span className="font-mono">{x.email}</span>
                            {x.pushedAt ? <span className="text-secondary"> · pushed {x.pushedAt.slice(0, 10)}</span> : null}
                          </li>
                        ))}
                      </ul>
                      <button
                        type="button"
                        className="mt-xs rounded-md border border-border px-sm py-[2px] text-[12px] font-medium text-heading disabled:opacity-50"
                        disabled={busy || Boolean(view.flow.confirmed[5])}
                        title={view.flow.confirmed[5] ? "Step 5 is confirmed: re-do it first." : undefined}
                        onClick={() => onSync(c.id, c.company, d.syncable ?? [])}
                      >
                        Sync
                      </button>
                    </div>
                  ) : null}
                  {d.syncNote ? <p className="mt-sm text-[11px] text-secondary">{d.syncNote}</p> : null}
                  {d.syncLog?.length ? (
                    <div className="mt-sm text-[11px] text-secondary">
                      {d.syncLog.map((e) => (
                        <p key={e.at}>
                          Synced {e.at.slice(0, 16).replace("T", " ")} UTC{e.by ? ` by ${e.by}` : ""}: {e.contacts.map((x) => `${x.name} (${x.email})`).join(", ")} back in the queue.
                        </p>
                      ))}
                    </div>
                  ) : null}
                  {d.reconcile && !d.reconcile.matches ? (
                    <div className="mt-sm grid gap-sm md:grid-cols-2">
                      {(
                        [
                          ["In Instantly, not in Rupert", d.reconcile.onlyInstantly],
                          ["In Rupert, not in Instantly", d.reconcile.onlyRupert],
                        ] as const
                      ).map(([title, list]) => (
                        <div key={title}>
                          <p className="text-label uppercase tracking-label text-secondary">
                            {title} <span className="font-mono">({list.count})</span>
                          </p>
                          <ul className="mt-[2px] font-mono text-[11px] text-body">
                            {list.sample.map((e) => (
                              <li key={e}>{e}</li>
                            ))}
                            {list.count > list.sample.length ? <li className="text-secondary">and {list.count - list.sample.length} more</li> : null}
                          </ul>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </td>
              </tr>
            ) : null}
          </Fragment>
        ))}
        <tr>
          <td className={`${td} text-label uppercase tracking-label text-secondary`}>All clients</td>
          <td className={num}>{sum("slots")}</td>
          <td className={op}>−</td>
          <td className={num}>{sum("alreadyLoaded")}</td>
          <td className={op}>=</td>
          <td className={num}>{sum("toAdd")}</td>
          <td className={td} />
        </tr>
      </tbody>
    </table>
  );
}

/**
 * Step 6: To add against Approved and waiting → Short by (red above 0). A shortfall can be accepted
 * for the week with a reason (amber, doesn't block Confirm); undo until the client's week is pushed.
 */
export function Step6({ view, busy, onAccept }: { view: GuidedView; busy: boolean; onAccept: (clientId: string, company: string, accept: boolean) => void }) {
  const rows = view.clients.filter((c) => !c.held).map((c) => ({ c, d: dataOf<Required>(view, c.id, 6) }));
  if (rows.every((x) => !x.d)) return <Computing />;
  const accepted = acceptedOf(view.weekResults);
  const sum = (f: (r: Required) => number) => rows.reduce((n, x) => n + (x.d ? f(x.d) : 0), 0);
  const unaccepted = rows.reduce((n, x) => n + (x.d && !accepted[x.c.id] ? x.d.shortfall : 0), 0);
  const pushed = (id: string) => Number(dataOf<{ weekPushed?: number }>(view, id, 17)?.weekPushed ?? 0) > 0;
  const button = "rounded-md border border-border px-sm py-[2px] text-[12px] font-sans font-medium text-heading disabled:opacity-50";
  return (
    <table className="w-full border-collapse text-[13px]">
      <thead>
        <tr>
          <th className={th}>Client</th>
          <th className={thr}>To Add</th>
          <th className={thc} aria-label="against">{"vs"}</th>
          <th className={thr}>Approved and Waiting</th>
          <th className={thc} aria-label="gives">→</th>
          <th className={thr}>Short By</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ c, d }) => {
          const a = accepted[c.id];
          const short = d ? d.shortfall : 0;
          return (
            <tr key={c.id}>
              <td className={`${td} font-medium text-heading`}>{c.company}</td>
              <td className={num}>{d?.required ?? "—"}</td>
              <td className={op}>vs</td>
              <td className={num} title={d && d.waiting > d.available ? `${d.waiting} approved; ${d.waiting - d.available} held by the second-contact delay or a repeated address` : undefined}>
                {d?.available ?? "—"}
              </td>
              <td className={op}>→</td>
              <td className={`${num} ${short > 0 ? (a ? "text-[#7A4E10]" : "text-error") : ""}`}>
                {d ? (short > 0 && a ? `${short} short · accepted: ${a.reason}` : d.shortfall) : "—"}
                {short > 0 ? (
                  <span className="mt-[2px] block">
                    {a ? (
                      pushed(c.id) ? null : (
                        <button type="button" className={button} disabled={busy} onClick={() => onAccept(c.id, c.company, false)}>
                          Undo
                        </button>
                      )
                    ) : (
                      <button type="button" className={button} disabled={busy} onClick={() => onAccept(c.id, c.company, true)}>
                        Accept shortfall
                      </button>
                    )}
                  </span>
                ) : null}
              </td>
            </tr>
          );
        })}
        <tr>
          <td className={`${td} text-label uppercase tracking-label text-secondary`}>All clients</td>
          <td className={num}>{sum((r) => r.required)}</td>
          <td className={op}>vs</td>
          <td className={num}>{sum((r) => r.available)}</td>
          <td className={op}>→</td>
          <td className={`${num} ${unaccepted > 0 ? "text-error" : sum((r) => r.shortfall) > 0 ? "text-[#7A4E10]" : ""}`}>{sum((r) => r.shortfall)}</td>
        </tr>
      </tbody>
    </table>
  );
}

type FinalKey = keyof FinalRow;
const FINAL_GROUPS: { label: string; cols: { key: FinalKey; label: string }[] }[] = [
  { label: "Plan", cols: [{ key: "emails", label: "Emails this week" }, { key: "followups", label: "Follow-ups" }, { key: "slots", label: "New-lead slots" }] },
  { label: "Leads", cols: [{ key: "alreadyLoaded", label: "Already loaded" }, { key: "toAdd", label: "To add" }, { key: "spares", label: "Spares" }, { key: "target", label: "Target" }] },
  {
    label: "Verification",
    cols: [{ key: "verifiedBefore", label: "Verified before" }, { key: "checked", label: "Checked this run" }, { key: "asListed", label: "Passed" }, { key: "swapped", label: "Swapped" }, { key: "replaced", label: "Replaced" }, { key: "notReplaced", label: "Not replaced" }],
  },
  { label: "Result", cols: [{ key: "ready", label: "Ready" }, { key: "shortBy", label: "Short by" }] },
];
const FINAL_COLUMNS = FINAL_GROUPS.flatMap((g) => g.cols);
const fth = "px-sm py-xs text-right text-[11px] font-medium uppercase tracking-label text-secondary whitespace-nowrap";
const fgh = "border-b border-border px-sm pt-xs pb-[2px] text-center text-[11px] font-medium uppercase tracking-label text-secondary";
const fnum = "border-t border-border px-sm py-xs text-right font-mono text-[13px] text-heading whitespace-nowrap";

/**
 * Final list: the lead-prep summary, one row per client and a totals row. Ready = verified as listed +
 * swapped + replaced; Target = To add + spares. Red under To add, amber under Target. Then the funds
 * this week won't reach.
 */
export function FinalList({ view }: { view: GuidedView }) {
  const rows = view.clients.filter((c) => !c.held).map((c) => ({ c, r: resultOf(view, c.id, 11), d: dataOf<FinalRow & { notReached?: FundNotReached[] }>(view, c.id, 11) }));
  if (rows.every((x) => !x.d)) return <Computing />;
  const full = rows.filter((x): x is typeof x & { d: FinalRow } => Boolean(x.d && typeof x.d.ready === "number"));
  const accepted = acceptedOf(view.weekResults);
  // Red under To add (amber once the client's shortfall is accepted), amber under Target.
  const tone = (d: FinalRow, id?: string) => (d.ready < d.toAdd && !(id && accepted[id]) ? "text-error" : d.ready < d.target || d.ready < d.toAdd ? "text-[#7A4E10]" : "text-heading");
  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-[13px]">
          <thead>
            <tr>
              <th rowSpan={2} className={`${th} align-bottom`}>Client</th>
              {FINAL_GROUPS.map((g) => (
                <th key={g.label} colSpan={g.cols.length} className={fgh}>
                  {g.label}
                </th>
              ))}
            </tr>
            <tr>
              {FINAL_COLUMNS.map((col) => (
                <th key={col.key} className={fth}>
                  {col.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ c, r, d }) => (
              <tr key={c.id}>
                <td className={`${td} whitespace-nowrap font-medium text-heading`}>
                  <span className="inline-flex items-center gap-xs">
                    <StateIcon state={r?.state ?? "pending"} size={14} />
                    {c.company}
                  </span>
                </td>
                {FINAL_COLUMNS.map((col) => {
                  const v = d?.[col.key];
                  const colored = d && (col.key === "ready" || col.key === "shortBy") && typeof d.ready === "number" ? tone(d, c.id) : "";
                  return (
                    <td key={col.key} className={`${fnum} ${colored}`}>
                      {typeof v === "number" ? v : "–"}
                      {col.key === "shortBy" && typeof v === "number" && v > 0 && accepted[c.id] ? <span className="ml-xs font-sans text-[11px] text-[#7A4E10]">accepted</span> : null}
                    </td>
                  );
                })}
              </tr>
            ))}
            <tr className="font-bold">
              <td className="border-t-2 border-border px-sm py-xs text-[11px] font-bold uppercase tracking-label text-heading">All clients</td>
              {FINAL_COLUMNS.map((col) => {
                const vals = full.map((x) => x.d[col.key]);
                const have = vals.filter((v): v is number => typeof v === "number");
                return (
                  <td key={col.key} className={`${fnum} border-t-2 font-bold`}>
                    {have.length ? have.reduce((n, v) => n + v, 0) : "–"}
                  </td>
                );
              })}
            </tr>
          </tbody>
        </table>
      </div>
      {rows.map(({ c, r }) =>
        r && r.state !== "ok" && r.state !== "na" ? (
          <p key={`${c.id}-detail`} className={`mt-xs text-[12px] ${r.state === "problem" ? "text-error" : "text-[#7A4E10]"}`}>
            {c.company}: {r.detail}
          </p>
        ) : null,
      )}
      {rows.map(({ c, d }) =>
        d?.notReached?.length ? (
          <div key={`${c.id}-funds`}>
            <p className="mt-sm text-[13px] font-medium text-heading">{c.company}</p>
            <NotReached funds={d.notReached} />
          </div>
        ) : null,
      )}
    </>
  );
}
