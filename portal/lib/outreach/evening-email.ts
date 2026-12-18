// Rupert's evening email, "Day done" (CEO, 2026-12-11; rewritten 2026-12-17 to be a 60-second read):
// one email per weekday to the admin, covering every live client. It opens with the numbers (today
// and to date: sent, delivered %, replies %), then the replies that came in today, then "Check": only
// what needs Rupert, each with its reason and the client's link, then "Fine": one line per client.
// Healthy states (inbox connected, campaign running, every job ran) are not spelled out. Bounces are
// one line per fund, saying whether the fund is still in play. Test Pilot clients come last, marked,
// and never count in the numbers or the subject. Pure module: the server (daily-summary-server.ts)
// loads and sends; sendAdminEmail masks every address.

import type { BounceSwap, Finding, Verdict } from "./daily-check.ts";
import { jobProblems, type JobStatus } from "./scheduled-jobs.ts";

type CellLike = { state: string; value: string; detail: string };

export type EveningClient = {
  id: string;
  company: string;
  testPilot: boolean;
  /** The campaign is paused (paused_at). */
  paused: boolean;
  /** "Off today (Weekly Readiness)", "Starts …": nothing was meant to go. */
  off: string | null;
  sent: number;
  planned: number;
  bounced: number;
  bounces: Pick<BounceSwap, "fund" | "swap" | "replacement" | "domain">[];
  /** Bounces today with no Swap or new address yet. */
  unhandledBounces: number;
  /** Follow-ups due today that Instantly stopped on a reply Rupert didn't count. */
  stopped: { person: string; fund: string }[];
  pendingReplies: number;
  /** Investor replies received today (auto-replies left out): the fund and Rupert's label. */
  repliesToday: { fund: string; label: string | null }[];
  /** Since launch, today included: sent, bounced, investor replies (auto-replies left out). */
  toDate: { sent: number; bounced: number; replies: number };
  inbox: CellLike;
  running: CellLike;
  /** The Daily Check's result; null when it couldn't be worked out. */
  check: { verdict: Verdict; label: string; findings: Pick<Finding, "level" | "what" | "fix">[] } | null;
  /** "Soft Launch day 4 of 10", "Soft Launch over · 15 a day until Go Live", or null. */
  softLaunch: string | null;
  link: string;
};

export type EveningInput = {
  /** The Eastern day, YYYY-MM-DD. */
  day: string;
  clients: EveningClient[];
  /** Clients that couldn't be loaded ("Acme: …"). */
  errors: string[];
  jobs: JobStatus[];
  warRoomLink: string;
};

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const num = (n: number) => n.toLocaleString("en-US");
/** #,##0.0% */
export const pctText = (part: number, whole: number) =>
  whole > 0 ? `${((part / whole) * 100).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%` : "–";
const DATE = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
export const eveningDate = (day: string) => DATE.format(new Date(`${day}T12:00:00Z`));

/** A day's bounces at or above this share (with at least DAY_BOUNCE_MIN of them) need a look. */
export const DAY_BOUNCE_CHECK = 0.1;
export const DAY_BOUNCE_MIN = 3;

// Worst first: what one fund's line says when it had several bounces.
const SWAP_ORDER: BounceSwap["swap"][] = ["blocked", "none", "handling", "waiting", "corrected", "pushed"];

function swapText(b: Pick<BounceSwap, "swap" | "domain">): string {
  switch (b.swap) {
    case "blocked":
      return `fund closed, ${b.domain ?? "its domain"} rejects our inbox`;
    case "none":
      return "fund closed, no one left to try";
    case "handling":
      return "being handled tonight";
    case "waiting":
      return "Swap goes out the next send day";
    case "corrected":
      return "resent to a corrected address";
    case "pushed":
      return "Swapped, sent today";
  }
}

/** One line per fund: "DN Capital (2): fund closed, dncapital.com rejects our inbox". */
export function fundLines(bounces: EveningClient["bounces"]): string[] {
  const byFund = new Map<string, EveningClient["bounces"]>();
  for (const b of bounces) byFund.set(b.fund, [...(byFund.get(b.fund) ?? []), b]);
  return Array.from(byFund, ([fund, list]) => {
    const worst = [...list].sort((a, b) => SWAP_ORDER.indexOf(a.swap) - SWAP_ORDER.indexOf(b.swap))[0];
    return `${fund || "Unknown fund"}${list.length > 1 ? ` (${list.length})` : ""}: ${swapText(worst)}`;
  });
}

const replyLabel = (label: string | null) => (label ? label.replace(/_/g, " ") : "not labelled yet");

/** A Daily Check finding worth Rupert's time: a problem, or a watch with something to do now. The day's sending is judged here, not by the War Room's cell. */
const actionable = (f: Pick<Finding, "level" | "what" | "fix">) =>
  f.what !== f.fix && (f.level === "problem" || (f.level === "watch" && !/^Nothing to do/.test(f.fix)));

/** What needs Rupert for one client, each as one sentence. Empty: fine. */
export function clientChecks(c: EveningClient): string[] {
  const out: string[] = [];
  if (c.paused) out.push("Campaign paused.");
  else if (c.running.state !== "ok" && c.running.state !== "na") out.push(`Campaign: ${c.running.detail}`);
  if (c.inbox.state !== "ok" && c.inbox.state !== "na") out.push(`Inbox: ${c.inbox.detail}`);
  if (!c.off) {
    if (c.planned > 0 && c.sent < c.planned) out.push(`${c.sent} of ${c.planned} planned emails went out.`);
    if (c.bounced >= DAY_BOUNCE_MIN && c.sent > 0 && c.bounced / c.sent >= DAY_BOUNCE_CHECK) {
      out.push(`${c.bounced} bounces of ${c.sent} sent: ${pctText(c.bounced, c.sent)} today, ${pctText(c.toDate.bounced, c.toDate.sent)} to date.`);
    }
    if (c.stopped.length) {
      out.push(`${plural(c.stopped.length, "follow-up")} not sent: Instantly stopped on a reply Rupert didn't count (${c.stopped.map((s) => `${s.person}, ${s.fund}`).join("; ")}). Check the lead in Instantly.`);
    }
  }
  if (c.pendingReplies) out.push(`${plural(c.pendingReplies, "reply", "replies")} waiting for review.`);
  if (!c.check) out.push("Daily Check couldn't run.");
  else for (const f of c.check.findings.filter(actionable)) out.push(`${f.what} Fix: ${f.fix}`);
  return out;
}

/** One client's verdict: all well, or what needs a look. */
export function clientVerdict(c: EveningClient): { allWell: boolean; issues: string[] } {
  const issues = clientChecks(c);
  return { allWell: issues.length === 0, issues };
}

/** "27 delivered (target 28) · 6 bounces · Soft Launch day 4 of 10" */
function statsText(c: EveningClient): string {
  if (c.off) return [`off today (${c.off})`, c.softLaunch].filter(Boolean).join(" · ");
  const delivered = Math.max(0, c.sent - c.bounced);
  return [`${num(delivered)} delivered${c.planned > 0 ? ` (target ${num(c.planned)})` : ""}`, plural(c.bounced, "bounce"), c.softLaunch].filter(Boolean).join(" · ");
}

function checkBlock(c: EveningClient): string {
  const lines = [`${c.company}${c.testPilot ? " (Test Pilot)" : ""} · ${statsText(c)}`];
  for (const issue of clientChecks(c)) lines.push(`- ${issue}`);
  for (const f of fundLines(c.bounces)) lines.push(`- ${f}`);
  lines.push(`Open: ${c.link}`);
  return lines.join("\n");
}

function fineLine(c: EveningClient): string {
  const funds = fundLines(c.bounces);
  return `- ${c.company}${c.testPilot ? " (Test Pilot)" : ""}: ${statsText(c)}${funds.length ? ` · ${funds.join("; ")}` : ""}`;
}

function totalsLine(label: string, t: { sent: number; bounced: number; replies: number }): string {
  const delivered = Math.max(0, t.sent - t.bounced);
  return `${label}: ${num(t.sent)} sent · ${num(delivered)} delivered (${pctText(delivered, t.sent)}) · ${plural(t.replies, "reply", "replies")} (${pctText(t.replies, delivered)})`;
}

/** The evening email: subject and plain-text body. `needs`: clients (not Test Pilots), jobs and load errors that need a look. */
export function eveningEmail(input: EveningInput): { subject: string; body: string; needs: number } {
  const real = input.clients.filter((c) => !c.testPilot);
  const pilots = input.clients.filter((c) => c.testPilot);
  const looking = real.filter((c) => !clientVerdict(c).allWell).sort((a, b) => a.company.localeCompare(b.company));
  const fine = real.filter((c) => clientVerdict(c).allWell).sort((a, b) => a.company.localeCompare(b.company));
  const badJobs = jobProblems(input.jobs);
  const needs = looking.length + badJobs.length + input.errors.length;

  const named = [...looking.map((c) => c.company), ...(badJobs.length ? [plural(badJobs.length, "job")] : []), ...(input.errors.length ? [`${plural(input.errors.length, "client")} not loaded`] : [])];
  const subject = `Day done · ${eveningDate(input.day)} · ${needs === 0 ? "All well" : `Check: ${named.join(", ")}`}`;

  const sections: string[] = [];
  if (real.length === 0) sections.push("No live client.");
  else {
    const today = real.reduce((t, c) => ({ sent: t.sent + c.sent, bounced: t.bounced + c.bounced, replies: t.replies + c.repliesToday.length }), { sent: 0, bounced: 0, replies: 0 });
    const toDate = real.reduce((t, c) => ({ sent: t.sent + c.toDate.sent, bounced: t.bounced + c.toDate.bounced, replies: t.replies + c.toDate.replies }), { sent: 0, bounced: 0, replies: 0 });
    sections.push([totalsLine("Today", today), totalsLine("To date", toDate)].join("\n"));
  }

  const replies = [...real].sort((a, b) => a.company.localeCompare(b.company)).flatMap((c) => c.repliesToday.map((r) => `- ${c.company} · ${r.fund}: ${replyLabel(r.label)}`));
  if (replies.length) sections.push([`Replies today: ${replies.length}`, ...replies].join("\n"));

  const checks: string[] = [];
  if (input.errors.length) checks.push(`Couldn't load:\n${input.errors.map((e) => `- ${e}`).join("\n")}`);
  checks.push(...looking.map(checkBlock));
  if (badJobs.length) checks.push(`Jobs:\n${badJobs.map((j) => `- ${j.label} (${j.when}): ${j.text}`).join("\n")}`);
  sections.push(checks.length ? `CHECK\n\n${checks.join("\n\n")}` : "Nothing to check.");

  if (fine.length) sections.push(`FINE\n${fine.map(fineLine).join("\n")}`);
  if (pilots.length) sections.push(`Test Pilots (not counted above)\n${pilots.map((c) => { const issues = clientChecks(c); return `${fineLine(c)}${issues.length ? ` · check: ${issues.join(" ")}` : ""}`; }).join("\n")}`);

  sections.push(`${badJobs.length ? "" : `All ${input.jobs.length} jobs ran · `}War Room: ${input.warRoomLink}`);
  return { subject, body: sections.join("\n\n"), needs };
}
