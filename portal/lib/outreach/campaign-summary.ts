// The client's Campaign Summary tab (CEO, 2026-12-21; replaces the Engagement Tracker): the
// highlights since launch, the replies waiting on the founder, a small tracker of every fund that
// answered (one row per fund, its stage set by the founder), why funds passed, and Rupert's note.
// Pure module: the page loads the replies and the numbers.

import type { ClientReplyStatus } from "./live.ts";

/** What the summary reads of a reply in the Investor Inbox. */
export type SummaryReply = {
  id: string;
  firm_id: string;
  fund: string;
  investor: string;
  preview: string;
  received_at: string;
  unread: boolean;
  /** Rupert's label ("interested", "pass"…). */
  label_key: string | null;
  status: ClientReplyStatus;
  recommendation: string;
};

export type TrackerRow = {
  /** The fund's latest reply: setting the stage writes to it. */
  replyId: string;
  fund: string;
  investor: string;
  day: string;
  said: string;
  status: ClientReplyStatus;
  next: string;
  /** Days the fund has waited on the founder (status "To Reply"), else null. */
  waiting: number | null;
  unread: boolean;
};

export type CampaignSummary = {
  reached: number;
  repliedInvestors: number;
  repliedFunds: number;
  interested: string[];
  meetings: number;
  todo: TrackerRow[];
  active: TrackerRow[];
  passed: { fund: string; investor: string; said: string; notNow: boolean }[];
  funnel: { status: ClientReplyStatus; count: number }[];
};

const PASSED_LABELS = new Set(["pass", "not_now"]);
/** From a meeting on: counted as a meeting. */
export const MEETING_OR_LATER: ClientReplyStatus[] = ["meeting", "due_diligence", "term_sheet"];
const FUNNEL: ClientReplyStatus[] = ["new", "replied", "in_discussions", "meeting", "due_diligence", "term_sheet"];
const DAY_MS = 24 * 60 * 60 * 1000;

/** The first sentence, at most `max` characters. */
export function firstSentence(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const one = flat.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? flat;
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}

export function campaignSummary(input: {
  replies: SummaryReply[];
  /** Investors whose first email arrived. */
  reached: number;
  /** Funds with a meeting recorded on a contact (meeting_at), by firm id. */
  meetingFirms: Iterable<string>;
  now: number;
}): CampaignSummary {
  const byFund = new Map<string, SummaryReply[]>();
  for (const r of input.replies) {
    const key = r.firm_id || r.fund;
    byFund.set(key, [...(byFund.get(key) ?? []), r]);
  }
  const meetings = new Set(input.meetingFirms);
  const interested: string[] = [];
  const active: TrackerRow[] = [];
  const passed: CampaignSummary["passed"] = [];
  for (const [key, list] of Array.from(byFund)) {
    const sorted = [...list].sort((a, b) => a.received_at.localeCompare(b.received_at));
    const latest = sorted[sorted.length - 1];
    if (list.some((r) => r.label_key === "interested")) interested.push(latest.fund);
    if (list.some((r) => MEETING_OR_LATER.includes(r.status))) meetings.add(key);
    const isPassed = latest.status === "closed" || (PASSED_LABELS.has(latest.label_key ?? "") && latest.status === "new");
    const said = firstSentence(latest.preview);
    if (isPassed) {
      passed.push({ fund: latest.fund, investor: latest.investor, said, notNow: latest.label_key === "not_now" });
      continue;
    }
    // Waiting on the founder: counted from the first reply they haven't moved on from.
    const waitingSince = latest.status === "new" ? (sorted.find((r) => r.status === "new")?.received_at ?? latest.received_at) : null;
    active.push({
      replyId: latest.id,
      fund: latest.fund,
      investor: latest.investor,
      day: latest.received_at,
      said,
      status: latest.status,
      next: firstSentence(latest.recommendation),
      waiting: waitingSince ? Math.max(0, Math.floor((input.now - Date.parse(waitingSince)) / DAY_MS)) : null,
      unread: list.some((r) => r.unread),
    });
  }
  active.sort((a, b) => a.day.localeCompare(b.day));
  passed.sort((a, b) => a.fund.localeCompare(b.fund));
  return {
    reached: input.reached,
    repliedInvestors: new Set(input.replies.map((r) => `${r.firm_id || r.fund}|${r.investor.toLowerCase()}`)).size,
    repliedFunds: byFund.size,
    interested: interested.sort(),
    meetings: meetings.size,
    todo: active.filter((r) => r.status === "new"),
    active,
    passed,
    funnel: FUNNEL.map((status) => ({ status, count: active.filter((r) => r.status === status).length })),
  };
}
