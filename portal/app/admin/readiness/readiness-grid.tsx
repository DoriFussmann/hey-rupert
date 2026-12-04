"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, useEffect, useRef, useState } from "react";
import { startReadinessRun } from "@/app/admin/readiness-actions";
import { STATE_LABEL, StateIcon } from "@/app/admin/war-room/state-icon";
import {
  READINESS_STEPS,
  dayLabel,
  sendingDaysLabel,
  type InstantlyCampaignCheck,
  type Overall,
  type StepId,
  type StepResult,
  type Steps,
  type VerifyNumbers,
  type WeekPlan,
} from "@/lib/outreach/readiness";
import type { CellState } from "@/lib/outreach/war-room";

export type ReadinessViewRow = {
  clientId: string;
  company: string;
  href: string;
  /** "Live" or "Starts Wed 9 Dec". */
  startLine: string;
  steps: Steps;
  overall: Overall;
  updatedAt: string | null;
};

const OVERALL_STATE: Record<Overall, CellState> = { Ready: "ok", "Needs you": "watch", Blocked: "problem", "Not checked": "pending" };
const LEGEND: CellState[] = ["ok", "watch", "problem", "pending", "na"];
/** The page refreshes this often while a run is in progress. */
const POLL_MS = 5_000;
/** After a click, how long to wait for the run to show up before giving up on it. */
const START_GRACE_MS = 60_000;

const button =
  "rounded-md border border-border bg-surface px-sm py-xs text-body-sm text-secondary transition-colors duration-hover hover:text-heading disabled:opacity-40";
const primary = "rounded-md bg-primary px-md py-sm text-body-sm text-white transition-colors duration-hover hover:bg-primary-hover disabled:opacity-40";

const ranText = (at: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "numeric", minute: "2-digit" }).format(new Date(at));

function planOf(steps: Steps): WeekPlan | null {
  const data = steps.plan?.data as { plan?: WeekPlan } | undefined;
  return data?.plan && Array.isArray(data.plan.days) ? data.plan : null;
}

function verifyOf(steps: Steps): VerifyNumbers | null {
  const data = steps.verify?.data as VerifyNumbers | undefined;
  return data && typeof data.required === "number" ? data : null;
}

function instantlyTotal(steps: Steps): number | null {
  const data = steps.instantly?.data as { campaigns?: InstantlyCampaignCheck[] } | undefined;
  if (!data?.campaigns || data.campaigns.some((c) => !c.leads)) return null;
  return data.campaigns.reduce((n, c) => n + (c.leads?.total ?? 0), 0);
}

/** A number from a step: a quiet dash while the step hasn't run this week. */
function Num({ value, step, tone }: { value: number | string | null | undefined; step: StepResult | undefined; tone?: "warn" }) {
  if (!step || value == null) {
    return (
      <td className="border-t border-border px-xs py-sm text-center font-mono text-[13px] text-muted" title="Not run for this week yet">
        —
      </td>
    );
  }
  return <td className={`border-t border-border px-xs py-sm text-center font-mono text-[13px] ${tone === "warn" ? "text-[#7A4E10]" : "text-heading"}`}>{value}</td>;
}

function StepCell({ step, extra }: { step: StepResult | undefined; extra?: string | null }) {
  if (!step) {
    return (
      <td className="border-t border-border px-xs py-sm text-center" title="Not run for this week yet">
        <span className="inline-flex flex-col items-center gap-[2px]">
          <StateIcon state="pending" size={18} />
          <span className="sr-only">Not run for this week yet</span>
        </span>
      </td>
    );
  }
  const loud = step.state === "watch" || step.state === "problem";
  return (
    <td className="border-t border-border px-xs py-sm text-center align-middle" title={step.detail}>
      <span className="inline-flex flex-col items-center gap-[2px]">
        <StateIcon state={step.state} size={18} />
        {extra != null ? <span className="font-mono text-[11px] leading-none text-heading">{extra}</span> : null}
        {loud ? <span className={`font-mono text-[11px] leading-none ${step.state === "problem" ? "text-error" : "text-[#7A4E10]"}`}>{step.value}</span> : null}
        <span className="sr-only">{step.detail}</span>
      </span>
    </td>
  );
}

const HEAD = [
  "Client",
  "Sending Days",
  "Pace",
  "Total Sends",
  "Follow-ups",
  "New",
  "Required",
  "Waiting",
  "Shortfall",
  "Verified",
  "Swapped",
  "In Instantly",
  "Inbox",
  "Campaign",
  "Copy",
  "Bounce (7 Days)",
  "Overall",
];

export function ReadinessGrid({ rows, weekStart, running }: { rows: ReadinessViewRow[]; weekStart: string; /** The lock message while a run is in progress, else null. */ running: string | null }) {
  const router = useRouter();
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [pollUntil, setPollUntil] = useState<number>(0);
  const runningRef = useRef(running);
  runningRef.current = running;
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  // Buttons wait while a run holds the lock or the page is following one.
  const locked = Boolean(busy) || Boolean(running) || pollUntil > 0;

  // Follow any run in progress (one started here, the Saturday one, another tab) until it ends.
  useEffect(() => {
    if (running) setPollUntil((until) => until || Date.now());
  }, [running]);

  useEffect(() => {
    if (!pollUntil) return;
    const timer = setInterval(() => {
      router.refresh();
      // Stops once the run has finished (or the 15-minute lock has lapsed) and the start grace is over.
      if (!runningRef.current && Date.now() > pollUntil) setPollUntil(0);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [pollUntil, router]);

  async function start(key: string, input: Parameters<typeof startReadinessRun>[0]) {
    setBusy(key);
    setMessage(null);
    try {
      const res = await startReadinessRun(input);
      if (res.ok) {
        setMessage({ kind: "ok", text: "Started. The page refreshes as each step finishes; the Web & Hunter Check can take a few minutes." });
        setPollUntil(Date.now() + START_GRACE_MS);
      } else setMessage({ kind: "error", text: res.error });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "The run didn't start. Try again." });
    } finally {
      setBusy(null);
    }
  }

  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <section aria-label="Weekly readiness by client">
      <div className="mb-sm flex flex-wrap items-center justify-between gap-sm">
        <div className="flex flex-wrap gap-md text-[12px] text-secondary">
          {LEGEND.map((state) => (
            <span key={state} className="inline-flex items-center gap-xs">
              <StateIcon state={state} size={16} />
              {STATE_LABEL[state]}
            </span>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-sm">
          {pollUntil || running ? <span className="text-[12px] text-secondary">Running… refreshing</span> : null}
          <button type="button" className={primary} disabled={locked} onClick={() => start("recheck", { kind: "recheck", weekStart })}>
            {busy === "recheck" ? "Starting…" : "Run check"}
          </button>
        </div>
      </div>
      <p className="mb-sm text-[12px] text-secondary">
        Run check re-runs every step. Verify continues with the week&apos;s contacts not verified yet; a contact that already passed keeps its pass (a check is
        reused for 180 days), and the nightly run fails a held pass whose address has bounced since or that you removed. There is no re-verify of passes.
      </p>
      {running ? (
        <p role="status" className="mb-sm text-body-sm text-secondary">
          {running}
        </p>
      ) : null}
      {message ? (
        <p role={message.kind === "error" ? "alert" : "status"} className={`mb-sm text-body-sm ${message.kind === "error" ? "text-error" : "text-secondary"}`}>
          {message.text}
        </p>
      ) : null}

      <div className="overflow-x-auto rounded-card border border-border bg-surface">
        <table className="w-full min-w-[1280px] border-collapse text-left text-body-sm">
          <thead>
            <tr className="whitespace-nowrap text-label uppercase tracking-label text-secondary">
              {HEAD.map((h, i) => (
                <th key={h} scope="col" className={`py-sm font-medium ${i === 0 ? "px-md" : "px-xs text-center"}`}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={HEAD.length} className="border-t border-border px-md py-lg text-secondary">
                  No campaign is live.
                </td>
              </tr>
            ) : null}
            {rows.map((row) => {
              const { steps } = row;
              const plan = planOf(steps);
              const verify = verifyOf(steps);
              const inInstantly = instantlyTotal(steps);
              const isOpen = open.has(row.clientId);
              return (
                <Fragment key={row.clientId}>
                  <tr>
                    <td className="whitespace-nowrap border-t border-border px-md py-sm">
                      <button type="button" aria-expanded={isOpen} onClick={() => toggle(row.clientId)} className="flex min-h-[44px] items-center gap-sm text-left">
                        <span>
                          <span className="block font-medium text-heading">{row.company}</span>
                          <span className="block text-[12px] text-secondary">{row.startLine}</span>
                        </span>
                      </button>
                    </td>
                    <Num value={plan ? sendingDaysLabel(plan) : null} step={steps.plan} />
                    <Num value={plan?.pace} step={steps.plan} />
                    <Num value={plan?.totalSends} step={steps.plan} />
                    <Num value={plan?.followups} step={steps.plan} />
                    <Num value={plan?.newInvestors} step={steps.plan} />
                    <Num value={plan?.required} step={steps.plan} />
                    <Num value={plan?.waiting} step={steps.plan} />
                    <Num value={plan?.shortfall} step={steps.plan} tone={plan && plan.shortfall > 0 ? "warn" : undefined} />
                    <StepCell step={steps.verify} extra={verify ? `${verify.verified}/${verify.required}` : null} />
                    <Num value={verify?.swapped} step={steps.verify} />
                    <StepCell step={steps.instantly} extra={inInstantly == null ? null : String(inInstantly)} />
                    <StepCell step={steps.inbox} />
                    <StepCell step={steps.campaign} />
                    <StepCell step={steps.copy} />
                    <StepCell step={steps.bounce} />
                    <td className="whitespace-nowrap border-t border-border px-xs py-sm">
                      <span className="inline-flex items-center gap-xs">
                        <StateIcon state={OVERALL_STATE[row.overall]} size={18} />
                        <span className={row.overall === "Blocked" ? "text-error" : row.overall === "Needs you" ? "text-[#7A4E10]" : "text-heading"}>{row.overall}</span>
                      </span>
                    </td>
                  </tr>
                  {isOpen ? (
                    <tr>
                      <td colSpan={HEAD.length} className="border-t border-border bg-background px-md pb-md pt-sm">
                        {plan ? (
                          <table className="mb-md border-collapse text-left text-[13px]">
                            <thead>
                              <tr className="text-label uppercase tracking-label text-secondary">
                                {["Day", "Cap", "Follow-ups", "New", "Already Loaded", "Holiday"].map((h) => (
                                  <th key={h} scope="col" className="py-xs pr-lg font-medium">
                                    {h}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {plan.days.map((d) => (
                                <tr key={d.day} className={d.sending ? "" : "text-secondary"}>
                                  <td className="py-[2px] pr-lg">{dayLabel(d.day)}</td>
                                  <td className="py-[2px] pr-lg font-mono">{d.sending ? d.cap : "–"}</td>
                                  <td className="py-[2px] pr-lg font-mono">{d.sending ? d.followups : "–"}</td>
                                  <td className="py-[2px] pr-lg font-mono">{d.sending ? d.loaded + d.fits : "–"}</td>
                                  <td className="py-[2px] pr-lg font-mono">{d.sending ? d.loaded : "–"}</td>
                                  <td className="py-[2px] pr-lg">{d.holiday ?? (d.before ? "Not started" : "")}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        ) : (
                          <p className="mb-md text-[13px] text-secondary">The plan hasn&apos;t run for this week yet.</p>
                        )}
                        <ul className="grid gap-xs text-[13px]">
                          {READINESS_STEPS.map((s) => {
                            const step = steps[s.id];
                            const key = `${row.clientId}:${s.id}`;
                            return (
                              <li key={s.id} className="flex flex-wrap items-start gap-sm">
                                <span className="inline-flex w-[130px] flex-none items-center gap-xs">
                                  <StateIcon state={step?.state ?? "pending"} size={14} />
                                  <span className="text-heading">{s.label}</span>
                                </span>
                                <span className="min-w-0 flex-1 text-body">
                                  {step ? step.detail : "Not run for this week yet."}
                                  {step ? <span className="text-secondary"> · {ranText(step.ranAt)} ET</span> : null}
                                </span>
                                <button
                                  type="button"
                                  className={button}
                                  disabled={locked}
                                  onClick={() => start(key, { kind: "step", weekStart, clientId: row.clientId, step: s.id as StepId })}
                                >
                                  {busy === key ? "Starting…" : "Re-do"}
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                        <Link href={row.href} className="mt-sm inline-block text-body-sm text-primary hover:text-primary-hover">
                          Open client
                        </Link>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
