"use client";

import type { ReactNode } from "react";
import { StateIcon } from "@/app/admin/war-room/state-icon";
import { dayShort, type InstantlyCampaignCheck, type StepResult } from "@/lib/outreach/readiness";
import { costOf, stageOf, stageProgress, stepKey, stepTitle, weekCalendar, type LeadRow, type Required, type Stage } from "@/lib/outreach/readiness-flow";
import type { GuidedView } from "@/lib/outreach/readiness-server";

// The right side of the guided Weekly Readiness page: the selected step's result. Read-only.

const card = "rounded-card border border-border bg-surface";
const th = "px-sm py-xs text-left text-label font-medium uppercase tracking-label text-secondary";
const td = "border-t border-border px-sm py-xs";
const num = "border-t border-border px-sm py-xs text-right font-mono text-[13px] text-heading";

type Client = GuidedView["clients"][number];

const resultOf = (view: GuidedView, clientId: string, n: number): StepResult | undefined => view.results[clientId]?.[stepKey(n)];
const dataOf = <T,>(view: GuidedView, clientId: string, n: number) => resultOf(view, clientId, n)?.data as T | undefined;

function Frame({ n, view, children, note }: { n: number; view: GuidedView; children: ReactNode; note?: ReactNode }) {
  return (
    <div className={`${card} p-md`}>
      <div className="flex flex-wrap items-baseline justify-between gap-sm">
        <h2 className="text-h3 font-light">
          <span className="font-mono text-secondary">{n}</span> {stepTitle(n)}
        </h2>
        {view.flow.ran[n] ? <span className="text-[12px] text-secondary">Result from the last run</span> : null}
      </div>
      {note ? <div className="mt-xs text-body-sm text-secondary">{note}</div> : null}
      <div className="mt-md">{children}</div>
    </div>
  );
}

function NotRun() {
  return <p className="text-body-sm text-secondary">Not run yet for this week. Run it from the left when it opens.</p>;
}

function Calendar({ weekStart }: { weekStart: string }) {
  return (
    <div className="grid grid-cols-5 gap-xs">
      {weekCalendar(weekStart).map((d) => (
        <div key={d.day} className={`rounded-md border border-border px-sm py-sm text-center ${d.holiday ? "bg-background text-secondary" : "bg-primary-tint/50 text-heading"}`}>
          <div className="text-label uppercase tracking-label text-secondary">{dayShort(d.day)}</div>
          <div className="font-mono text-[18px]">{new Date(`${d.day}T12:00:00Z`).getUTCDate()}</div>
          <div className="min-h-[16px] text-[11px] leading-tight">{d.holiday ?? ""}</div>
        </div>
      ))}
    </div>
  );
}

function HeldTag({ client }: { client: Client }) {
  return client.held ? <span className="ml-xs rounded-full bg-background px-sm text-[11px] text-secondary">Held out</span> : null;
}

/** Each client's state, value and detail for a step: the default view. */
function ClientCells({ n, view, extra }: { n: number; view: GuidedView; extra?: (c: Client, r: StepResult) => ReactNode }) {
  const rows = view.clients.map((c) => ({ c, r: resultOf(view, c.id, n) }));
  if (rows.every((x) => !x.r)) return <NotRun />;
  return (
    <ul className="grid gap-sm">
      {rows.map(({ c, r }) => (
        <li key={c.id} className={`rounded-md border border-border p-sm ${c.held ? "opacity-60" : ""}`}>
          <div className="flex items-center gap-sm">
            <StateIcon state={r?.state ?? "pending"} size={18} />
            <span className="font-medium text-heading">{c.company}</span>
            <HeldTag client={c} />
            {r ? <span className="ml-auto font-mono text-[13px] text-heading">{r.value}</span> : null}
          </div>
          <p className="mt-xs text-[13px] text-body">{r ? r.detail : c.held ? "Held out: not run for this client." : "Not run for this client."}</p>
          {r && extra ? extra(c, r) : null}
        </li>
      ))}
    </ul>
  );
}

function Bar({ pct }: { pct: number }) {
  return (
    <div className="h-[8px] w-full overflow-hidden rounded-full bg-background" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
      <div className="h-full rounded-full bg-primary transition-[width] duration-500" style={{ width: `${pct}%` }} />
    </div>
  );
}

const STAGE_LABEL: Record<Stage, string> = { web: "Web check", hunter: "Hunter check", swap: "Swaps" };
const stateFor = (l: LeadRow, stage: Stage) => (stage === "web" ? l.webState : stage === "hunter" ? l.hunterState : l.swapState);

function StageLive({ n, view }: { n: number; view: GuidedView }) {
  const stage = stageOf(n)!;
  const company = new Map(view.clients.map((c) => [c.id, c.company]));
  const leads = view.leads.filter((l) => !view.flow.held.includes(l.clientId));
  const prog = stageProgress(leads, stage);
  const latest = leads
    .filter((l) => stateFor(l, stage) && stateFor(l, stage) !== "pending")
    .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))
    .slice(0, 15);
  const swaps = leads.filter((l) => l.swapState && l.swapState !== "pending");
  const cost = costOf(leads);
  const running = view.flow.ran[n] && !view.flow.confirmed[n] && prog.total.done < prog.total.total;
  if (!view.flow.ran[n] && prog.total.total === 0) return <NotRun />;
  return (
    <div className="grid gap-md">
      <div>
        <div className="flex items-baseline justify-between text-body-sm">
          <span className="text-heading">
            {running ? `Running: ${STAGE_LABEL[stage]}` : STAGE_LABEL[stage]}
            {view.lock ? <span className="ml-sm text-[12px] text-secondary">checking now…</span> : running ? <span className="ml-sm text-[12px] text-secondary">continues while this page is open</span> : null}
          </span>
          <span className="font-mono text-[13px] text-heading">
            {prog.total.done} of {prog.total.total} · {prog.total.pct}%
          </span>
        </div>
        <div className="mt-xs">
          <Bar pct={prog.total.pct} />
        </div>
        <p className="mt-xs text-[12px] text-secondary">
          Cost so far: <span className="font-mono">${cost.usd.toFixed(2)}</span>, <span className="font-mono">{cost.searches}</span> searches, <span className="font-mono">{cost.hunter}</span> Hunter credits.
        </p>
      </div>
      <ul className="grid gap-sm">
        {view.clients
          .filter((c) => !c.held && prog.byClient[c.id])
          .map((c) => {
            const p = prog.byClient[c.id];
            return (
              <li key={c.id}>
                <div className="flex items-baseline justify-between text-[13px]">
                  <span className="text-heading">{c.company}</span>
                  <span className="font-mono text-heading">
                    {p.done} of {p.total} · {p.pct}%
                  </span>
                </div>
                <Bar pct={p.pct} />
              </li>
            );
          })}
      </ul>
      <div>
        <h3 className="text-label uppercase tracking-label text-secondary">Latest Results</h3>
        {latest.length === 0 ? (
          <p className="mt-xs text-[13px] text-secondary">No results yet.</p>
        ) : (
          <table className="mt-xs w-full border-collapse text-[13px]">
            <thead>
              <tr>
                {["Person", "Fund", "Result", "How"].map((h) => (
                  <th key={h} className={th}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {latest.map((l) => (
                <tr key={l.messageId}>
                  <td className={td}>
                    {l.person}
                    <span className="block text-[11px] text-secondary">{company.get(l.clientId)}</span>
                  </td>
                  <td className={td}>{l.fund}</td>
                  <td className={td}>
                    <span className="font-medium">{stateFor(l, stage)}</span>
                    {l.reason ? <span className="block text-[11px] text-secondary">{l.reason}</span> : null}
                  </td>
                  <td className={`${td} font-mono text-[12px]`}>{l.how ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div>
        <h3 className="text-label uppercase tracking-label text-secondary">Swaps</h3>
        {swaps.length === 0 ? (
          <p className="mt-xs text-[13px] text-secondary">No Swaps yet.</p>
        ) : (
          <table className="mt-xs w-full border-collapse text-[13px]">
            <thead>
              <tr>
                {["Out", "In", "Reason", "Replacement's check"].map((h) => (
                  <th key={h} className={th}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {swaps.map((l) => (
                <tr key={l.messageId}>
                  <td className={td}>
                    {l.person}
                    <span className="block text-[11px] text-secondary">{l.fund}</span>
                  </td>
                  <td className={td}>{l.swapState === "swapped" && l.replacement ? l.replacement.person : l.swapState === "out" ? "No one left at the fund" : l.swapState}</td>
                  <td className={td}>{l.reason}</td>
                  <td className={td}>{l.replacement ? `${l.replacement.pass ? "Passed" : "Failed"} (${l.replacement.how}): ${l.replacement.reason}` : "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

export function StepView({ n, view }: { n: number; view: GuidedView }) {
  const w = view.weekStart;
  const days = weekCalendar(w);
  switch (n) {
    case 1:
      return (
        <Frame n={1} view={view} note="Monday to Friday. A federal holiday sends nothing.">
          <Calendar weekStart={w} />
        </Frame>
      );
    case 2:
      return (
        <Frame n={2} view={view} note="Live clients, and those whose campaign starts this week. Hold a client out on the left.">
          <Calendar weekStart={w} />
          <div className="mt-md">
            <ClientCells n={2} view={view} />
          </div>
        </Frame>
      );
    case 3:
      return (
        <Frame n={3} view={view} note="Emails a day per client: 15 in the warm-up weeks, then 30. Off on a holiday or before the campaign starts.">
          <Calendar weekStart={w} />
          <table className="mt-sm w-full table-fixed border-collapse text-[13px]">
            <tbody>
              {view.clients.map((c) => {
                const d = dataOf<{ days: { day: string; cap: number; off: string | null }[] }>(view, c.id, 3);
                return (
                  <tr key={c.id} className={c.held ? "opacity-60" : ""}>
                    <th scope="row" className="w-0 whitespace-nowrap border-t border-border py-xs pr-sm text-left font-medium text-heading">
                      {c.company}
                      <HeldTag client={c} />
                    </th>
                    {days.map((day) => {
                      const x = d?.days.find((y) => y.day === day.day);
                      return (
                        <td key={day.day} className="border-t border-border px-xs py-xs text-center">
                          {!x ? <span className="text-muted">—</span> : x.off ? <span className="text-[11px] text-secondary">{x.off}</span> : <span className="font-mono text-heading">{x.cap}</span>}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Frame>
      );
    case 4: {
      const rows = view.clients.map((c) => ({ c, d: dataOf<{ totalSends: number; followups: number; slots: number }>(view, c.id, 4) }));
      const active = rows.filter((r) => !r.c.held && r.d);
      const sum = (k: "totalSends" | "followups" | "slots") => active.reduce((n2, r) => n2 + (r.d?.[k] ?? 0), 0);
      return (
        <Frame n={4} view={view}>
          {rows.every((r) => !r.d) ? (
            <NotRun />
          ) : (
            <table className="w-full border-collapse text-[13px]">
              <thead>
                <tr>
                  <th className={th}>Client</th>
                  <th className={`${th} text-right`}>Total Sends</th>
                  <th className={`${th} text-right`}>Follow-Ups Due</th>
                  <th className={`${th} text-right`}>Slots for New Leads</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ c, d }) => (
                  <tr key={c.id} className={c.held ? "opacity-60" : ""}>
                    <td className={td}>
                      {c.company}
                      <HeldTag client={c} />
                    </td>
                    <td className={num}>{d?.totalSends ?? "—"}</td>
                    <td className={num}>{d?.followups ?? "—"}</td>
                    <td className={num}>{d?.slots ?? "—"}</td>
                  </tr>
                ))}
                <tr>
                  <td className={`${td} text-label uppercase tracking-label text-secondary`}>All clients</td>
                  <td className={num}>{sum("totalSends")}</td>
                  <td className={num}>{sum("followups")}</td>
                  <td className={num}>{sum("slots")}</td>
                </tr>
              </tbody>
            </table>
          )}
        </Frame>
      );
    }
    case 5:
      return (
        <Frame n={5} view={view} note="Leads in each Instantly campaign against Rupert's record. A mismatch is a watch with both numbers.">
          <ClientCells
            n={5}
            view={view}
            extra={(c) => {
              const d = dataOf<{ campaigns?: InstantlyCampaignCheck[] }>(view, c.id, 5);
              if (!d?.campaigns?.length) return null;
              return (
                <table className="mt-xs w-full border-collapse text-[12px]">
                  <thead>
                    <tr>
                      {["Campaign", "In Instantly", "Unsent", "Rupert: pushed", "Rupert: unsent"].map((h) => (
                        <th key={h} className={th}>
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {d.campaigns.map((x) => (
                      <tr key={x.id}>
                        <td className={td}>{x.label}</td>
                        <td className={num}>{x.leads ? x.leads.total : "?"}</td>
                        <td className={num}>{x.leads ? x.leads.notContacted : "?"}</td>
                        <td className={num}>{x.pushed}</td>
                        <td className={num}>{x.waitingToSend}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              );
            }}
          />
        </Frame>
      );
    case 6: {
      const rows = view.clients.map((c) => ({ c, r: resultOf(view, c.id, 6), d: dataOf<Required>(view, c.id, 6) }));
      return (
        <Frame n={6} view={view} note="Slots for new leads minus leads already in Instantly and unsent. A shortfall blocks Confirm: approve more investors or hold the client out.">
          {rows.every((x) => !x.d) ? (
            <NotRun />
          ) : (
            <table className="w-full border-collapse text-[13px]">
              <thead>
                <tr>
                  <th className={th}>Client</th>
                  {["Slots", "Unsent", "Required", "Waiting", "Available", "Shortfall"].map((h) => (
                    <th key={h} className={`${th} text-right`}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map(({ c, r, d }) => (
                  <tr key={c.id} className={c.held ? "opacity-60" : ""}>
                    <td className={td}>
                      <span className="inline-flex items-center gap-xs">
                        <StateIcon state={r?.state ?? "pending"} size={14} />
                        {c.company}
                      </span>
                      <HeldTag client={c} />
                    </td>
                    <td className={num}>{d?.slots ?? "—"}</td>
                    <td className={num}>{d?.unsent ?? "—"}</td>
                    <td className={num}>{d?.required ?? "—"}</td>
                    <td className={num}>{d?.waiting ?? "—"}</td>
                    <td className={num}>{d?.available ?? "—"}</td>
                    <td className={`${num} ${d && d.shortfall > 0 ? "text-error" : ""}`}>{d?.shortfall ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Frame>
      );
    }
    case 7: {
      const verifiedBefore = view.leads.filter((l) => l.verifiedBefore && !view.flow.held.includes(l.clientId)).length;
      return (
        <Frame
          n={7}
          view={view}
          note={view.leads.length ? `${verifiedBefore} of ${view.leads.length} leads were verified in the last 180 days: they are not checked again (only the free re-check for a bounce or a removal).` : "Required plus spares per client, in the order the push takes them."}
        >
          {view.leads.length === 0 ? (
            <ClientCells n={7} view={view} />
          ) : (
            view.clients.map((c) => {
              const mine = view.leads.filter((l) => l.clientId === c.id);
              const r = resultOf(view, c.id, 7);
              return (
                <div key={c.id} className={`mb-md ${c.held ? "opacity-60" : ""}`}>
                  <div className="flex items-center gap-sm">
                    <StateIcon state={r?.state ?? "pending"} size={16} />
                    <h3 className="font-medium text-heading">{c.company}</h3>
                    <HeldTag client={c} />
                    <span className="ml-auto text-[12px] text-secondary">{r?.detail}</span>
                  </div>
                  {mine.length ? (
                    <table className="mt-xs w-full border-collapse text-[13px]">
                      <thead>
                        <tr>
                          {["#", "Name", "Fund", "Address", "Verified"].map((h) => (
                            <th key={h} className={th}>
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {mine.map((l) => (
                          <tr key={l.messageId}>
                            <td className={`${td} font-mono text-[12px] text-secondary`}>{l.position + 1}</td>
                            <td className={td}>{l.person}</td>
                            <td className={td}>{l.fund}</td>
                            <td className={`${td} font-mono text-[12px]`}>{l.email}</td>
                            <td className={td}>{l.verifiedBefore ? "Yes, not re-checked" : "To check"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : null}
                </div>
              );
            })
          )}
        </Frame>
      );
    }
    case 8:
    case 9:
    case 10:
      return (
        <Frame
          n={n}
          view={view}
          note={n === 8 ? "Every lead without a valid check gets the web search. Leads verified before get only the free re-check." : n === 9 ? "Only leads the web search didn't settle." : "Leads that failed: the next contact at the same fund takes their place, after the same web and Hunter checks."}
        >
          <StageLive n={n} view={view} />
        </Frame>
      );
    case 11:
      return (
        <Frame n={11} view={view} note="Required against verified per client. Short is a problem.">
          <ClientCells
            n={11}
            view={view}
            extra={(c) => {
              const d = dataOf<{ required: number; verified: number; swapped: number }>(view, c.id, 11);
              return d ? (
                <p className="mt-xs text-[12px] text-secondary">
                  Required <span className="font-mono text-heading">{d.required}</span> · verified <span className="font-mono text-heading">{d.verified}</span> · swapped{" "}
                  <span className="font-mono text-heading">{d.swapped}</span>
                </p>
              ) : null;
            }}
          />
        </Frame>
      );
    case 15:
      return (
        <Frame n={15} view={view} note="Active, Monday to Friday, the client's timezone and window, and a daily limit that fits the week's first sending day.">
          <ClientCells
            n={15}
            view={view}
            extra={(c) => {
              const d = dataOf<{ campaigns?: { id: string; label: string; status: number | null; dailyLimit: number | null; schedules: { from: string; to: string; timezone: string }[] | null; error: string | null }[]; firstCap?: number }>(view, c.id, 15);
              if (!d?.campaigns?.length) return null;
              return (
                <table className="mt-xs w-full border-collapse text-[12px]">
                  <thead>
                    <tr>
                      {["Campaign", "Status", "Window", "Timezone", "Daily limit"].map((h) => (
                        <th key={h} className={th}>
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {d.campaigns.map((x) => (
                      <tr key={x.id}>
                        <td className={td}>{x.label}</td>
                        <td className={`${td} font-mono`}>{x.status ?? "?"}</td>
                        <td className={`${td} font-mono`}>{x.schedules?.[0] ? `${x.schedules[0].from}–${x.schedules[0].to}` : "?"}</td>
                        <td className={td}>{x.schedules?.[0]?.timezone ?? "?"}</td>
                        <td className={num}>
                          {x.dailyLimit ?? "?"}
                          {d.firstCap ? <span className="text-secondary"> / {d.firstCap}</span> : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              );
            }}
          />
        </Frame>
      );
    case 16:
      return (
        <Frame n={16} view={view} note="Confirmed by the client in Rupert, and Instantly's words and links match Rupert's (formatting ignored). Instantly's HTML is kept for the formatting fix.">
          <ClientCells
            n={16}
            view={view}
            extra={(c) => {
              const d = dataOf<{ campaigns?: { id: string | null; label: string; differ: number[] | null; note: string | null }[] }>(view, c.id, 16);
              if (!d?.campaigns?.length) return null;
              return (
                <ul className="mt-xs text-[12px] text-secondary">
                  {d.campaigns.map((x) => (
                    <li key={`${x.id}-${x.label}`}>
                      {x.label}: {x.note ? x.note : x.differ?.length ? `email ${x.differ.join(", ")} differ` : "words and links match"}
                    </li>
                  ))}
                </ul>
              );
            }}
          />
        </Frame>
      );
    case 17: {
      const ran = Boolean(view.flow.ran[17]);
      return (
        <Frame
          n={17}
          view={view}
          note="The week's verified leads go to Instantly through the usual push, each with a planned day from the plan. The days are planned, not scheduled: Instantly decides the real day within its daily limit. The nightly job keeps running: with the week's days full it adds only what fills a gap (a failed group, a Swap, a second contact released later)."
        >
          {ran ? (
            <ClientCells
              n={17}
              view={view}
              extra={(c) => {
                const d = dataOf<{ perCampaign?: Record<string, number>; byDay?: string; weekPushed?: number }>(view, c.id, 17);
                if (!d) return null;
                return (
                  <p className="mt-xs text-[12px] text-secondary">
                    In Instantly for the week: <span className="font-mono text-heading">{d.weekPushed ?? 0}</span>
                    {d.byDay ? ` (planned ${d.byDay})` : ""}
                    {d.perCampaign && Object.keys(d.perCampaign).length ? ` · this run: ${Object.entries(d.perCampaign).map(([k, v]) => `${k} ${v}`).join(", ")}` : ""}
                  </p>
                );
              }}
            />
          ) : Object.keys(view.pushPreview).length === 0 ? (
            <NotRun />
          ) : (
            view.clients
              .filter((c) => !c.held)
              .map((c) => {
                const p = view.pushPreview[c.id];
                if (!p) return null;
                const byCampaign = new Map<string, number>();
                for (const l of p.leads) byCampaign.set(l.campaign, (byCampaign.get(l.campaign) ?? 0) + 1);
                return (
                  <div key={c.id} className="mb-md">
                    <div className="flex flex-wrap items-baseline gap-sm">
                      <h3 className="font-medium text-heading">{c.company}</h3>
                      <span className="text-[12px] text-secondary">
                        Will push <span className="font-mono text-heading">{p.leads.length}</span> of <span className="font-mono">{p.limit}</span> slots
                        {byCampaign.size ? ` · ${Array.from(byCampaign.entries()).map(([k, v]) => `${k} ${v}`).join(", ")}` : ""}
                        {p.already ? ` · ${p.already} already in Instantly` : ""}
                      </span>
                    </div>
                    {p.error ? <p className="text-[13px] text-error">{p.error}</p> : null}
                    {p.failedRecheck?.length ? (
                      <p className="text-[13px] text-error">
                        Won&apos;t be pushed, failed the re-check (re-do step 10 to Swap them): {p.failedRecheck.join("; ")}
                      </p>
                    ) : null}
                    {p.leads.length ? (
                      <table className="mt-xs w-full border-collapse text-[13px]">
                        <thead>
                          <tr>
                            {["Person", "Fund", "Campaign", "Planned day"].map((h) => (
                              <th key={h} className={th}>
                                {h}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {p.leads.map((l) => (
                            <tr key={l.id}>
                              <td className={td}>{l.person}</td>
                              <td className={td}>{l.fund}</td>
                              <td className={td}>{l.campaign}</td>
                              <td className={`${td} font-mono text-[12px]`}>
                                {dayShort(l.plannedDay)} {l.plannedDay.slice(5)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    ) : null}
                  </div>
                );
              })
          )}
        </Frame>
      );
    }
    case 18:
      return (
        <Frame n={18} view={view} note="Instantly's lead count per campaign, against what it had at step 5 plus everything pushed since.">
          <ClientCells
            n={18}
            view={view}
            extra={(c) => {
              const d = dataOf<{ campaigns?: { label: string; expected: number; actual: number | null; pushedByStep17: number }[] }>(view, c.id, 18);
              if (!d?.campaigns?.length) return null;
              return (
                <table className="mt-xs w-full border-collapse text-[12px]">
                  <thead>
                    <tr>
                      {["Campaign", "Expected", "In Instantly", "From this push"].map((h) => (
                        <th key={h} className={th}>
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {d.campaigns.map((x) => (
                      <tr key={x.label}>
                        <td className={td}>{x.label}</td>
                        <td className={num}>{x.expected}</td>
                        <td className={num}>{x.actual ?? "?"}</td>
                        <td className={num}>{x.pushedByStep17}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              );
            }}
          />
        </Frame>
      );
    case 19: {
      const preview = view.weekResults["19"] as { subject?: string; text?: string; sentAt?: string | null } | undefined;
      return (
        <Frame n={19} view={view} note="Confirm sends this to the admin address only. Nothing goes to clients.">
          {preview?.text ? (
            <>
              {preview.sentAt ? <p className="mb-sm text-[13px] text-[#2F5A3F]">Sent {new Date(preview.sentAt).toLocaleString("en-US", { timeZone: "America/New_York" })} ET.</p> : null}
              <p className="text-body-sm font-medium text-heading">{preview.subject}</p>
              <pre className="mt-sm whitespace-pre-wrap rounded-md bg-background p-md font-sans text-[13px] text-body">{preview.text}</pre>
            </>
          ) : (
            <p className="text-body-sm text-secondary">Build the preview from the left.</p>
          )}
        </Frame>
      );
    }
    default:
      return (
        <Frame n={n} view={view}>
          <ClientCells n={n} view={view} />
        </Frame>
      );
  }
}

