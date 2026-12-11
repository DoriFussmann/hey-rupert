// Rupert's evening email (CEO, 2026-12-11): one email per weekday to the admin, covering every live
// client, in place of the per-client Day done emails. Per client: sent X of Y (Y: the Day done's plan,
// the War Room's sum), bounces and their Swaps, follow-ups Instantly stopped, inbox and campaign, the
// Daily Check's verdict and its findings (what, and the fix now), and "Soft Launch day N of 10". Then
// the scheduled jobs. Test Pilot clients come last, marked, and never count in the subject. Pure
// module: the server (daily-summary-server.ts) loads and sends; sendAdminEmail masks every address.

import { dayVerdict } from "./day-summary.ts";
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
  bounces: Pick<BounceSwap, "fund" | "swap" | "replacement">[];
  /** Bounces today with no Swap or new address yet. */
  unhandledBounces: number;
  /** Follow-ups due today that Instantly stopped on a reply Rupert didn't count. */
  stopped: { person: string; fund: string }[];
  pendingReplies: number;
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

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const DATE = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
export const eveningDate = (day: string) => DATE.format(new Date(`${day}T12:00:00Z`));

const SWAP_TEXT: Record<BounceSwap["swap"], string> = {
  pushed: "Swapped, sent today",
  waiting: "Swap waits (day full or window closed)",
  corrected: "back with a new address",
  none: "no one left at the fund",
  handling: "being handled",
};

/** One client's verdict: the Day done's rules (dayVerdict) and the Daily Check's, worst wins. */
export function clientVerdict(c: EveningClient): { allWell: boolean; issues: string[] } {
  if (c.off) return { allWell: c.check == null || c.check.verdict === "ok", issues: c.check && c.check.verdict !== "ok" ? [`Daily Check: ${c.check.label}`] : [] };
  const day = dayVerdict({
    planned: c.planned,
    sent: c.sent,
    bounced: c.bounced,
    unhandledBounces: c.unhandledBounces,
    pendingReplies: c.pendingReplies,
    inboxOk: c.inbox.state === "ok",
    paused: c.paused,
    stopped: c.stopped.length,
  });
  const issues = [...day.issues];
  if (!c.check) issues.push("Daily Check couldn't run");
  else if (c.check.verdict !== "ok") issues.push(`Daily Check: ${c.check.label}`);
  return { allWell: issues.length === 0, issues };
}

const cellText = (c: CellLike) => (c.state === "ok" ? c.value : `${c.value} (${c.detail})`);

function clientBlock(c: EveningClient): string {
  const v = clientVerdict(c);
  const head = [c.company + (c.testPilot ? " (Test Pilot)" : ""), c.softLaunch, v.allWell ? "All well" : "Needs a look"].filter(Boolean).join(" · ");
  const lines = [head];
  if (c.off) lines.push(`${c.off}: nothing planned.`);
  else {
    const stopped = c.stopped.length ? ` · ${plural(c.stopped.length, "follow-up")} stopped by Instantly` : "";
    lines.push(`Sent ${c.sent} of ${c.planned} · ${plural(c.bounced, "bounce")}${stopped}`);
  }
  for (const b of c.bounces) lines.push(`- Bounce at ${b.fund}: ${SWAP_TEXT[b.swap]}${b.replacement && (b.swap === "pushed" || b.swap === "waiting") ? ` (${b.replacement})` : ""}.`);
  if (c.stopped.length) lines.push(`- Not sent, Instantly stopped the sequence on a reply Rupert didn't count: ${c.stopped.map((s) => `${s.person} (${s.fund})`).join(", ")}. Check the lead in Instantly.`);
  if (c.pendingReplies) lines.push(`- ${plural(c.pendingReplies, "reply", "replies")} to review.`);
  lines.push(`Inbox: ${cellText(c.inbox)} · Campaign: ${cellText(c.running)}`);
  if (!c.check) lines.push("Daily Check: couldn't run.");
  else {
    lines.push(`Daily Check: ${c.check.label}`);
    for (const f of c.check.findings) lines.push(`- ${f.what} Fix now: ${f.fix}`);
  }
  if (!v.allWell) lines.push(`Needs a look: ${v.issues.join(", ")}.`);
  lines.push(c.link);
  return lines.join("\n");
}

/** The evening email: subject and plain-text body. `needs`: clients (not Test Pilots) and jobs that need a look. */
export function eveningEmail(input: EveningInput): { subject: string; body: string; needs: number } {
  const real = input.clients.filter((c) => !c.testPilot);
  const pilots = input.clients.filter((c) => c.testPilot);
  const looking = real.filter((c) => !clientVerdict(c).allWell);
  const badJobs = jobProblems(input.jobs);
  const needs = looking.length + badJobs.length + input.errors.length;
  const subject = `Day done · ${eveningDate(input.day)} · ${needs === 0 ? "All well" : `Needs a look (${needs})`}`;

  const sentTotal = real.reduce((n, c) => n + c.sent, 0);
  const plannedTotal = real.reduce((n, c) => n + (c.off ? 0 : c.planned), 0);
  const top = [
    real.length === 0 ? "No live client." : `${plural(real.length, "live client")}: ${sentTotal} of ${plannedTotal} sent.`,
    needs === 0
      ? "All well: every client, every job."
      : `Needs a look: ${[...looking.map((c) => c.company), ...(input.errors.length ? [`${plural(input.errors.length, "client")} not loaded`] : []), ...(badJobs.length ? [plural(badJobs.length, "job")] : [])].join(", ")}.`,
  ].join("\n");

  // Worst first: the ones needing a look, then the rest, each by name.
  const ordered = [...real].sort((a, b) => Number(clientVerdict(a).allWell) - Number(clientVerdict(b).allWell) || a.company.localeCompare(b.company));
  const sections = [top];
  if (input.errors.length) sections.push(`Couldn't load:\n${input.errors.map((e) => `- ${e}`).join("\n")}`);
  sections.push(...ordered.map(clientBlock));
  if (pilots.length) sections.push(`Test Pilots (not counted above)\n\n${pilots.map(clientBlock).join("\n\n")}`);
  const jobLine = (j: JobStatus) => `- ${j.label} (${j.when}): ${j.text}`;
  sections.push(`Jobs${badJobs.length ? ` · ${plural(badJobs.length, "needs", "need")} a look` : " · all ran"}\n${[...badJobs, ...input.jobs.filter((j) => !badJobs.includes(j))].map(jobLine).join("\n")}`);
  sections.push(`War Room: ${input.warRoomLink}`);
  return { subject, body: sections.join("\n\n"), needs };
}
