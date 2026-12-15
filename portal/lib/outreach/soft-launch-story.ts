// The client's Soft Launch Summary page (portal, /portal/live-campaign/soft-launch; CEO 2026-12-15):
// the first 10 sending days told as a short visual story. Pure module: it turns what the client may
// see (released replies only, never a person's name, never a pass by name) into the numbers and
// lines the page animates. Loading: soft-launch-story-server.ts.

import { percent } from "./analytics.ts";
import type { SoftLaunchResults } from "./soft-launch.ts";

export type StoryFund = { fund: string; bucket: string | null; hook: string | null };

export type SoftLaunchStory = {
  company: string;
  days: number;
  softPace: number;
  fullPace: number;
  /** The first day at full pace (Go Live approved), or null while it isn't. */
  liveFrom: string | null;
  funnel: { sent: number; delivered: number; opened: number; replies: number; interested: number };
  rates: { delivered: string; opened: string; replied: string; interested: string };
  /** Investors who opened again at least an hour later. */
  openedAgain: number;
  /** Replies prove the emails land in the inbox investors read; 0: not shown. */
  inboxProof: number;
  firsts: number;
  followups: number;
  daily: { day: string; sent: number }[];
  /** Days that reached the soft pace. */
  fullDays: number;
  protection: { caught: number; bounced: number; swapped: number; corrected: number };
  replyMix: { interested: number; questions: number; notNow: number; passes: number; other: number };
  /** Funds whose reply showed interest (released ones only). */
  interestedFunds: string[];
  /** Funds reached because they backed a competitor or a similar company, with that company. */
  evidenceFunds: { fund: string; company: string; kind: "competitor" | "lookalike" }[];
  fundsReached: number;
  /** Investors still to receive a first email, and when the first emails should be done at full pace. */
  remaining: number;
  doneBy: string | null;
};

/** Distinct funds, first seen first, that the outreach reached for a competitor or similar company. */
export function evidenceFunds(reached: StoryFund[]) {
  const seen = new Set<string>();
  const out: SoftLaunchStory["evidenceFunds"] = [];
  for (const f of reached) {
    if ((f.bucket !== "competitor" && f.bucket !== "lookalike") || !f.hook || seen.has(f.fund)) continue;
    seen.add(f.fund);
    out.push({ fund: f.fund, company: f.hook, kind: f.bucket });
  }
  return out;
}

/**
 * Sending days the remaining first emails need at full pace: each new investor takes two emails (the
 * first and one follow-up), so a full day starts about half its number of new investors.
 */
export function daysToFinish(remaining: number, fullPace: number, emailsPerInvestor = 2) {
  if (remaining <= 0) return 0;
  const perDay = Math.max(1, Math.floor(fullPace / Math.max(1, emailsPerInvestor)));
  return Math.ceil(remaining / perDay);
}

export function buildStory(input: {
  company: string;
  days: number;
  softPace: number;
  fullPace: number;
  liveFrom: string | null;
  results: SoftLaunchResults;
  opened: number;
  /** Released, non-automatic replies in the Soft Launch, with their label. */
  replies: { fund: string; label: string | null }[];
  reached: StoryFund[];
  remaining: number;
  doneBy: string | null;
}): SoftLaunchStory {
  const r = input.results;
  const labelled = (l: string) => input.replies.filter((x) => x.label === l).length;
  const interested = labelled("interested");
  const questions = labelled("question");
  const notNow = labelled("not_now");
  const passes = labelled("pass");
  const replies = input.replies.length;
  const interestedFunds = Array.from(new Set(input.replies.filter((x) => x.label === "interested").map((x) => x.fund).filter(Boolean)));
  return {
    company: input.company,
    days: input.days,
    softPace: input.softPace,
    fullPace: input.fullPace,
    liveFrom: input.liveFrom,
    funnel: { sent: r.sent, delivered: r.delivered, opened: input.opened, replies, interested },
    rates: {
      delivered: percent(r.sent ? r.delivered / r.sent : null),
      opened: percent(r.delivered ? input.opened / r.delivered : null),
      replied: percent(r.delivered ? replies / r.delivered : null),
      interested: percent(r.delivered ? interested / r.delivered : null),
    },
    openedAgain: r.openedAgain,
    inboxProof: replies,
    firsts: r.firsts,
    followups: r.followups,
    daily: r.daily,
    fullDays: r.daily.filter((d) => d.sent >= input.softPace).length,
    protection: { caught: r.caught, bounced: r.bounced, swapped: r.swapped, corrected: r.corrected },
    replyMix: { interested, questions, notNow, passes, other: Math.max(0, replies - interested - questions - notNow - passes) },
    interestedFunds,
    evidenceFunds: evidenceFunds(input.reached),
    fundsReached: new Set(input.reached.map((f) => f.fund)).size,
    remaining: input.remaining,
    doneBy: input.doneBy,
  };
}
