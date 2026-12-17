"use client";

import type { ReactNode } from "react";
import { StateIcon } from "@/app/admin/war-room/state-icon";
import { dayShort, type StepResult } from "@/lib/outreach/readiness";
import { bounceKpi, countsIn, displayNo, REPLACE_STEP, stepKey, stepTitle, type BounceKpi } from "@/lib/outreach/readiness-flow";
import { FinalList, Step1, Step2, Step3, Step4, Step5, Step6 } from "@/app/admin/readiness/step-tables";
import { CopyPanels } from "@/app/admin/readiness/copy-panels";
import { LeadList, ReplaceTables, VerifyTables } from "@/app/admin/readiness/lead-table";
import type { GuidedView } from "@/lib/outreach/readiness-server";

// The right side of the guided Weekly Readiness page: the selected step's result. Read-only.

const card = "rounded-card border border-border bg-surface";
const th = "px-sm py-xs text-left text-label font-medium uppercase tracking-label text-secondary";
/** A header over right-aligned numbers is right-aligned too. */
const thr = `${th} text-right`;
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
          <span className="font-mono text-secondary">{displayNo(n)}</span> {stepTitle(n)}
        </h2>
        {view.flow.ran[n] ? <span className="text-[12px] text-secondary">Result from the last run</span> : null}
      </div>
      {note ? <div className="mt-xs text-body-sm text-secondary">{note}</div> : null}
      <div className="mt-md">{children}</div>
    </div>
  );
}

function NotRun() {
  return <p className="text-body-sm text-secondary">Not computed yet for this week: it computes on its own once the steps before it are confirmed.</p>;
}



/** Each client's state, value and detail for a step: the default view. */
function ClientCells({ n, view, extra }: { n: number; view: GuidedView; extra?: (c: Client, r: StepResult) => ReactNode }) {
  // Only the clients sending this week (step 2).
  const rows = view.clients.filter((c) => !c.held).map((c) => ({ c, r: resultOf(view, c.id, n) }));
  if (rows.every((x) => !x.r)) return <NotRun />;
  return (
    <ul className="grid gap-sm">
      {rows.map(({ c, r }) => (
        <li key={c.id} className="rounded-md border border-border p-sm">
          <div className="flex items-center gap-sm">
            <StateIcon state={r?.state ?? "pending"} size={18} />
            <span className="text-[13px] font-medium text-heading">{c.company}</span>
            {r ? <span className="ml-auto font-mono text-[13px] text-heading">{r.value}</span> : null}
          </div>
          <p className="mt-xs text-[13px] text-body">{r ? r.detail : "Not run for this client."}</p>
          {r && extra ? extra(c, r) : null}
        </li>
      ))}
    </ul>
  );
}


export function StepView({
  n,
  view,
  busy,
  onDayChoice,
  onSync,
  onAccept,
  weekNav,
}: {
  n: number;
  view: GuidedView;
  busy: boolean;
  onDayChoice: (clientId: string, day: string, sending: boolean) => void;
  onSync: (clientId: string, company: string, contacts: { id: string; name: string; email: string }[]) => void;
  onAccept: (clientId: string, company: string, accept: boolean) => void;
  weekNav: { prev: { weekStart: string; label: string } | null; next: { weekStart: string; label: string } | null };
}) {
  switch (n) {
    case 1:
      return (
        <Frame n={1} view={view}>
          <Step1 view={view} weekNav={weekNav} />
        </Frame>
      );
    case 2:
      return (
        <Frame n={2} view={view} note="A client is in this week when it sends at least one day of it. Every later step covers only the clients sending. To take a client out, turn its days off in step 3 or on the War Room's This Week tab.">
          <Step2 view={view} />
        </Frame>
      );
    case 3:
      return (
        <Frame n={3} view={view} note={`${view.flow.confirmed[3] ? "Confirmed: these days apply to sending. Change them to edit." : "Uncheck a day to send nothing that day (as on a holiday); check a holiday to send anyway. Applies once confirmed."} A day marked TW was set on the War Room's This Week tab: it applies already, whatever happens here, and is changed there. The arrow marks full pace from Send Day 11 planned before Go Live is approved: later steps prepare leads for it, and step 17 loads only today's cap (15) until approval.`}>
          <Step3 view={view} busy={busy} onDayChoice={onDayChoice} />
        </Frame>
      );
    case 4:
      return (
        <Frame n={4} view={view}>
          <Step4 view={view} />
        </Frame>
      );
    case 5:
      return (
        <Frame n={5} view={view} note="Leads already loaded take the week's first slots, so we add fewer.">
          <Step5 view={view} busy={busy} onSync={onSync} />
        </Frame>
      );
    case 6:
      return (
        <Frame n={6} view={view}>
          <Step6 view={view} busy={busy} onAccept={onAccept} />
        </Frame>
      );
    case 7:
      return (
        <Frame n={7} view={view} note={view.leads.length ? "Spares are on top of To add: the week's target is To add + spares, all verified. A lead verified in the last 180 days isn't checked again." : undefined}>
          {view.leads.length === 0 ? <ClientCells n={7} view={view} /> : <LeadList view={view} />}
        </Frame>
      );
    case 8:
      return (
        <Frame
          n={8}
          view={view}
          note={
            view.flow.ran[8]
              ? "Ready = verified as listed + swapped (another person at the same fund passed) + replaced. A lead to replace goes to the next step."
              : "Verify all checks the list name by name, client by client: web first, Hunter if needed, and a Swap for a lead that fails both."
          }
        >
          <VerifyTables view={view} />
        </Frame>
      );
    case REPLACE_STEP:
      return (
        <Frame
          n={REPLACE_STEP}
          view={view}
          note="A lead that ended not verified, with no one else at its fund to Swap in, is replaced by the next investor in the pipeline, checked the same way, until each client has To add + spares ready or the pipeline runs out."
        >
          <ReplaceTables view={view} />
        </Frame>
      );
    case 11:
      return (
        <Frame n={11} view={view} note="Ready = verified as listed + swapped + replaced; Target = To add + spares. Red under To add, amber under Target.">
          <FinalList view={view} />
        </Frame>
      );
    case 14: {
      const rows = view.clients.filter((c) => !c.held).map((c) => ({ c, r: resultOf(view, c.id, n) }));
      if (rows.every((x) => !x.r)) return <Frame n={n} view={view}><NotRun /></Frame>;
      const kpi = (k: BounceKpi | undefined) =>
        k ? (
          <>
            <span className="font-mono text-heading">{k.rate}</span>
            <span className="ml-xs text-secondary">
              {k.bounced} of {k.sent}
            </span>
          </>
        ) : (
          <span className="text-secondary">No sends</span>
        );
      return (
        <Frame n={n} view={view}>
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr>
                <th className={th}>Client</th>
                <th className={thr}>Last 7 Days</th>
                <th className={thr}>Since Launch</th>
                <th className={thr} title="Last 7 days' bounces by cause">Firm Refused Us</th>
                <th className={thr}>Wrong Address</th>
                <th className={thr}>Unknown</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ c, r }) => {
                const stored = (r?.data ?? {}) as { recent?: BounceKpi; total?: BounceKpi; split?: { firm: number; address: number; unknown: number } | null };
                const split = stored.split;
                // A result stored before the two rates existed: the 7-day rate is read from its text, and
                // the since-launch rate needs a Refresh.
                const old = r != null && !("recent" in stored) && !("total" in stored);
                const fromText = old ? countsIn(r.detail) : null;
                const d = old ? { recent: fromText ? bounceKpi(fromText.of, fromText.a) : null, total: undefined } : stored;
                return (
                  <tr key={c.id} title={r?.detail ?? ""}>
                    <td className={td}>
                      <span className="inline-flex items-center gap-xs">
                        <StateIcon state={r?.state ?? "pending"} size={16} />
                        {c.company}
                      </span>
                    </td>
                    <td className={`${td} text-right`}>{r ? kpi(d.recent) : "—"}</td>
                    <td className={`${td} text-right`}>{!r ? "—" : old ? <span className="text-secondary">Loading…</span> : kpi(d.total)}</td>
                    <td className={num}>{split ? split.firm : "—"}</td>
                    <td className={num}>{split ? split.address : "—"}</td>
                    <td className={num}>{split ? split.unknown : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {view.mail?.blocked.length ? (
            <div className="mt-md">
              <p className="text-label uppercase tracking-label text-secondary">Funds that refuse our mail (every client)</p>
              <p className="mt-[2px] text-[12px] text-secondary">Nothing was ever delivered there, and the bounces point at the firm, not the address. No email goes there until something is delivered.</p>
              <table className="mt-xs w-full border-collapse text-[13px]">
                <thead>
                  <tr>
                    <th className={th}>Domain</th>
                    <th className={thr}>Bounces</th>
                  </tr>
                </thead>
                <tbody>
                  {view.mail.blocked.map((b) => (
                    <tr key={b.domain}>
                      <td className={`${td} font-mono text-[12px]`}>
                        {b.domain}
                        {view.mail.gateways[b.domain] ? <span className="ml-xs text-secondary">· {view.mail.gateways[b.domain]}</span> : null}
                      </td>
                      <td className={num}>{b.bounces}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </Frame>
      );
    }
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
                        <th key={h} className={h === "Daily limit" ? thr : th}>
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
        <Frame n={16} view={view} note="Confirmed by the client in Rupert, and Instantly's emails against Rupert's, email by email: open a client to see what differs, side by side. Formatting alone is information, not a warning.">
          <CopyPanels view={view} />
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
                const d = dataOf<{ perCampaign?: Record<string, number>; byDay?: string; weekPushed?: number; waitGoLive?: number; waitGoLiveByDay?: string | null; waitGoLiveLeads?: string[] }>(view, c.id, 17);
                if (!d) return null;
                return (
                  <>
                    <p className="mt-xs text-[12px] text-secondary">
                      In Instantly for the week: <span className="font-mono text-heading">{d.weekPushed ?? 0}</span>
                      {d.byDay ? ` (planned ${d.byDay})` : ""}
                      {d.perCampaign && Object.keys(d.perCampaign).length ? ` · this run: ${Object.entries(d.perCampaign).map(([k, v]) => `${k} ${v}`).join(", ")}` : ""}
                    </p>
                    {d.waitGoLive ? (
                      <p className="mt-xs text-[12px] text-[#2F5A3F]" title={d.waitGoLiveLeads?.join("; ")}>
                        Waiting for Go Live: <span className="font-mono">{d.waitGoLive}</span> verified {d.waitGoLive === 1 ? "lead" : "leads"}
                        {d.waitGoLiveByDay ? ` (planned ${d.waitGoLiveByDay})` : ""}, not pushed: the evening push adds them once Go Live is approved on the day-10 email.
                      </p>
                    ) : null}
                  </>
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
                        {p.waiting?.length ? ` · ${p.waiting.length} wait for Go Live` : ""}
                      </span>
                    </div>
                    {p.error ? <p className="text-[13px] text-error">{p.error}</p> : null}
                    {p.failedRecheck?.length ? (
                      <p className="text-[13px] text-error">
                        Won&apos;t be pushed, failed the re-check (Retry failed in Email verification to Swap them): {p.failedRecheck.join("; ")}
                      </p>
                    ) : null}
                    {p.waiting?.length ? (
                      <p className="text-[13px] text-[#2F5A3F]">
                        {p.waiting.length} verified {p.waiting.length === 1 ? "lead waits" : "leads wait"} for Go Live: {p.waiting.length === 1 ? "its day is" : "their days are"} planned at full pace from Send Day 11, but Instantly&apos;s cap stays 15 until Go Live is approved on the day-10 email. They stay verified and unpushed; the evening push adds them once it is approved.
                      </p>
                    ) : null}
                    {p.leads.length || p.waiting?.length ? (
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
                          {p.waiting?.map((l) => (
                            <tr key={l.id} className="text-secondary" title="Verified, not pushed now: this day's full pace waits for Go Live. The evening push adds it once Go Live is approved on the day-10 email.">
                              <td className={td}>{l.person}</td>
                              <td className={td}>{l.fund}</td>
                              <td className={td}>{l.campaign}</td>
                              <td className={`${td} font-mono text-[12px]`}>
                                {dayShort(l.plannedDay)} {l.plannedDay.slice(5)} <span className="font-sans text-[#2F5A3F]">· waits for Go Live</span>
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
                        <th key={h} className={h === "Campaign" ? th : thr}>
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
        <Frame n={19} view={view} note={`Send Summary emails this to ${view.adminTo.length ? view.adminTo.join(", ") : "the admin address (not set)"} only. Nothing goes to clients.`}>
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

