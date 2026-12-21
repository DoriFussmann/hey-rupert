// The client's Campaign Summary tab (CEO, 2026-12-21; replaces the Engagement Tracker): the
// highlights since launch, the replies waiting on the founder, a small tracker of every fund that
// answered (one row per fund, its stage set by the founder), why funds passed, and Rupert's note.
// Pure module: the page loads the replies and the numbers.
//
// A fund's stage is the status the founder set most recently on any of its replies (the Investor
// Inbox sets it per reply; the Summary writes to the fund's latest). A reply that came in after that
// stage was set puts the fund back under Your Next Steps, keeping its stage.

import type { ClientReplyStatus } from "./live.ts";

/** What the summary reads of a reply in the Investor Inbox. */
export type SummaryReply = {
  id: string;
  firm_id: string;
  fund: string;
  investor: string;
  body: string;
  received_at: string;
  unread: boolean;
  /** Rupert's label ("interested", "pass"…). */
  label_key: string | null;
  status: ClientReplyStatus;
  /** When the founder last set `status`; null: never. */
  status_at: string | null;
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
  /** Days the fund's newest unanswered reply has waited on the founder; null when nothing waits. */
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

const PLEASANTRY = /^(?:thanks?|thx|thank you|many thanks|appreciate|great to|nice to|hope you|good to)\b[^.!?]*[.!?]$/i;
const SIGN_OFF = /^(?:best|cheers|regards|kind regards|warm regards|best regards|all the best|thanks|thank you|thx|sincerely|cordially|yours)\b[^.?]{0,40}[,.!]?$/i;
const RULE = /^[*_\-=\s]{3,}$|^--\s*$/;

/**
 * What an investor said, in their words: the reply without its greeting, links, the quoted thread,
 * the sign-off and signature, and thank-yous, up to `sentences` sentences and `max` characters.
 */
export function theirWords(body: string, sentences = 2, max = 240): string {
  const own = body.replace(/\u00a0/g, " ").split(/\n(?:On .{5,200}wrote:|-{2,}\s*Original Message|From: )/i)[0];
  const lines: string[] = [];
  for (const raw of own.split("\n")) {
    const line = raw.trim();
    if (line.startsWith(">")) continue;
    // The sign-off and everything under it (signature, address, legal notice).
    // Also a signed initial ("J") or a name in capitals: the signature starts there.
    if (lines.some((l) => l) && (SIGN_OFF.test(line) || RULE.test(line) || /^[A-Z]{1,2}\.?$/.test(line) || (/[A-Z]{2}/.test(line) && !/[a-z]/.test(line)))) break;
    lines.push(line);
  }
  while (lines.length && !lines[0]) lines.shift();
  if (lines.length && /^(?:hi|hello|hey|dear|good (?:morning|afternoon))\b[^.!?]{0,60},?$/i.test(lines[0])) lines.shift();
  const flat = lines
    .join("\n")
    .replace(/<[^>\n]*>/g, " ")
    .replace(/\(\s*https?:\/\/[^)]*\)/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\s+([,.!?])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  const all = flat.match(/[^.!?]+[.!?]+(?=\s|$)|[^.!?]+$/g)?.map((x) => x.trim()).filter(Boolean) ?? [];
  const kept = all.filter((x) => !PLEASANTRY.test(x));
  const picked = (kept.length ? kept : all).slice(0, sentences).join(" ");
  return picked.length > max ? `${picked.slice(0, max - 1).trimEnd()}…` : picked;
}

const later = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b);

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
    // The stage the founder set last, on any reply of the fund.
    const set = sorted.filter((r) => r.status_at).sort((a, b) => (a.status_at as string).localeCompare(b.status_at as string)).pop() ?? null;
    const status: ClientReplyStatus = set ? set.status : "new";
    const lastSetAt = sorted.reduce<string | null>((t, r) => later(t, r.status_at), null);
    // Replies after the founder last moved the fund wait on them.
    const unanswered = sorted.filter((r) => !lastSetAt || r.received_at > lastSetAt);
    if (MEETING_OR_LATER.includes(status)) meetings.add(key);
    const isPassed = status === "closed" || (!set && PASSED_LABELS.has(latest.label_key ?? ""));
    if (isPassed) {
      const theirs = PASSED_LABELS.has(latest.label_key ?? "");
      passed.push({ fund: latest.fund, investor: latest.investor, said: theirs ? theirWords(latest.body) : "", notNow: latest.label_key === "not_now" });
      continue;
    }
    if (list.some((r) => r.label_key === "interested")) interested.push(latest.fund);
    const waitingSince = unanswered[0]?.received_at ?? null;
    active.push({
      replyId: latest.id,
      fund: latest.fund,
      investor: latest.investor,
      day: latest.received_at,
      said: theirWords(latest.body, 1, 160),
      status,
      next: firstSentence(latest.recommendation),
      waiting: waitingSince ? Math.max(0, Math.floor((input.now - Date.parse(waitingSince)) / DAY_MS)) : null,
      unread: unanswered.some((r) => r.unread),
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
    todo: active.filter((r) => r.waiting != null),
    active,
    passed,
    funnel: FUNNEL.map((s) => ({ status: s, count: active.filter((r) => r.status === s).length })),
  };
}
