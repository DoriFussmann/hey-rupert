// The client's Day Summary (Live Campaign page) and the period presets shared with Campaign
// Analytics: Day, 7 Days, 30 Days, Week to Date, Month to Date. Pure module.
//
// What the client sees, in calm words: what went out, what arrived, what came back, and the Web &
// Hunter Check at work: addresses checked, caught before sending (and Swapped), and the few that
// bounced anyway, each one handled.

import { addDays, firstDayOf, firstEmailDay, followupDaysFor, isWeekendDay, localDate } from "./live.ts";
import { inPeriod, type AnalyticsEvent, type AnalyticsReply, type Period } from "./analytics.ts";

export type RangePreset = "day" | "7d" | "30d" | "wtd" | "mtd";

export const RANGE_PRESETS: { value: RangePreset; label: string }[] = [
  { value: "day", label: "Day" },
  { value: "7d", label: "7 Days" },
  { value: "30d", label: "30 Days" },
  { value: "wtd", label: "Week to Date" },
  { value: "mtd", label: "Month to Date" },
];

export type ResolvedRange = { preset: RangePreset; from: string; to: string; label: string };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export const dayText = (day: string) =>
  new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

/** The latest weekday on or before `day`. */
export function lastSendingDay(day: string) {
  let d = day;
  while (isWeekendDay(d)) d = addDays(d, -1);
  return d;
}

/** The day `count` weekdays back from `day`, counting `day` itself when it is a weekday. */
export function weekdaysBack(day: string, count: number) {
  let d = day;
  let seen = isWeekendDay(d) ? 0 : 1;
  while (seen < count) {
    d = addDays(d, -1);
    if (!isWeekendDay(d)) seen += 1;
  }
  return d;
}

/**
 * Reads ?range= into dates, never before `launchDay` or after today. Null: no preset asked for.
 * Pass the client's first sending day as `launchDay` for a chart: the launch day itself can be the
 * day before (launched after the window closed), and would show as an empty first day.
 */
export function rangeFrom(
  params: { range?: string | string[] },
  today: string,
  launchDay: string,
  fallback: RangePreset | null = null,
): ResolvedRange | null {
  const asked = one(params.range) as RangePreset;
  const preset = RANGE_PRESETS.some((p) => p.value === asked) ? asked : fallback;
  if (!preset) return null;
  const clamp = (d: string) => (d < launchDay ? launchDay : d > today ? today : d);
  if (preset === "day") {
    const day = clamp(lastSendingDay(today));
    return { preset, from: day, to: day, label: day === today ? "Today" : dayText(day) };
  }
  if (preset === "7d" || preset === "30d") {
    // Sending days (weekdays), not calendar days: "7 Days" is seven bars on the chart, which shows weekdays only.
    const count = preset === "7d" ? 7 : 30;
    return { preset, from: clamp(weekdaysBack(today, count)), to: today, label: `Last ${count} sending days` };
  }
  if (preset === "wtd") {
    const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
    return { preset, from: clamp(addDays(today, -((weekday + 6) % 7))), to: today, label: "Week to date" };
  }
  return { preset, from: clamp(`${today.slice(0, 8)}01`), to: today, label: "Month to date" };
}

export type SummaryMessage = {
  id: string;
  email: string;
  old_emails?: string[];
  fund_name: string;
  send_check?: "pass" | "fail" | null;
  send_check_at?: string | null;
  send_check_note?: string | null;
  replaces_message_id?: string | null;
  pushed_at?: string | null;
  /** The weekly push's planned first-email day; null: worked out from pushed_at. */
  planned_send_day?: string | null;
  first_sent_at?: string | null;
  bounced_at?: string | null;
  meeting_at?: string | null;
  bounce?: { action: string; at: string; replaced_by?: string } | null;
};

export type DaySummary = {
  firsts: number;
  followups: number;
  sent: number;
  delivered: number;
  bounced: number;
  /** delivered / sent, or null with nothing sent. */
  deliveryRate: number | null;
  opened: number;
  replies: number;
  meetings: number;
  checks: { passedWeb: number; passedHunter: number; passedEarlier: number; caught: number };
  bounces: { total: number; swapped: number; corrected: number; inHand: number; funds: string[] };
  /** Funds with a Swapped-in contact in this period (from a bounce or a contact caught before sending). */
  swappedFunds: string[];
};

/** How a pass verdict was reached, from its note (presend.ts reasons). */
export function passKind(note: string | null | undefined): "web" | "hunter" | "earlier" {
  const n = note ?? "";
  if (/^A page shows/.test(n)) return "web";
  if (/^Hunter|^New address after a bounce|^The server accepts every address/.test(n)) return "hunter";
  return "earlier";
}

/** Rupert's own decision is not the check catching an address. */
const caughtByCheck = (note: string | null | undefined) => !/^Removed by Rupert/.test(note ?? "");

export function daySummary(input: {
  messages: SummaryMessage[];
  events: AnalyticsEvent[];
  replies: AnalyticsReply[];
  timeZone: string;
  /** The sending window's close ("17:00"): a check made after it (the evening run) counts for the next sending day. */
  windowTo?: string;
  period: Period;
}): DaySummary {
  const { timeZone, period } = input;
  const inP = (at: string | null | undefined) => Boolean(at) && inPeriod(localDate(at as string, timeZone), period);
  const checkedFor = (at: string | null | undefined) => Boolean(at) && inPeriod(firstEmailDay(at as string, { timezone: timeZone, to: input.windowTo ?? "17:00" }), period);
  // A pushed contact counts on its first day (live.ts firstDayOf: the weekly push's planned day, or from when it was pushed).
  const startsIn = (m: SummaryMessage) => {
    const day = firstDayOf(m, { timezone: timeZone, to: input.windowTo ?? "17:00" });
    return Boolean(day) && inPeriod(day as string, period);
  };
  const byEmail = new Map<string, SummaryMessage>();
  for (const m of input.messages) {
    byEmail.set(m.email.trim().toLowerCase(), m);
    for (const old of m.old_emails ?? []) byEmail.set(old.trim().toLowerCase(), m);
  }
  let firsts = 0;
  let followups = 0;
  let bounced = 0;
  const opens = new Set<string>();
  for (const e of input.events) {
    if (!inP(e.at)) continue;
    if (e.event_type === "email_sent") {
      if ((e.step ?? 1) <= 1) firsts += 1;
      else followups += 1;
    } else if (e.event_type === "email_bounced") bounced += 1;
    else if (e.event_type === "email_opened") opens.add(`${byEmail.get(String(e.lead_email ?? "").toLowerCase())?.id ?? e.lead_email}#${e.step ?? 0}`);
  }
  const sent = firsts + followups;
  const delivered = Math.max(0, sent - bounced);
  const checks = { passedWeb: 0, passedHunter: 0, passedEarlier: 0, caught: 0 };
  const bounces = { total: 0, swapped: 0, corrected: 0, inHand: 0, funds: [] as string[] };
  const swapped = new Set<string>();
  for (const m of input.messages) {
    // A pass counts on the day its first email goes out once pushed (a check made days ahead, e.g.
    // Weekly Readiness on Saturday, doesn't land on the next sending day); unpushed, by when it was checked.
    if (m.send_check === "pass" ? (m.pushed_at ? startsIn(m) : checkedFor(m.send_check_at)) : checkedFor(m.send_check_at)) {
      if (m.send_check === "pass") {
        const kind = passKind(m.send_check_note);
        if (kind === "web") checks.passedWeb += 1;
        else if (kind === "hunter") checks.passedHunter += 1;
        else checks.passedEarlier += 1;
      } else if (m.send_check === "fail" && caughtByCheck(m.send_check_note)) checks.caught += 1;
    }
    const bounceAt = m.bounce?.at ?? m.bounced_at;
    if (inP(bounceAt)) {
      bounces.total += 1;
      bounces.funds.push(m.fund_name);
      if (m.bounce?.action === "new_address") bounces.corrected += 1;
      else if (m.bounce?.replaced_by) bounces.swapped += 1;
      else bounces.inHand += 1;
    }
    if (m.replaces_message_id && (startsIn(m) || checkedFor(m.send_check_at))) swapped.add(m.fund_name);
  }
  return {
    firsts,
    followups,
    sent,
    delivered,
    bounced,
    deliveryRate: sent ? delivered / sent : null,
    opened: opens.size,
    replies: input.replies.filter((r) => !r.auto && inP(r.at)).length,
    meetings: input.messages.filter((m) => inP(m.meeting_at)).length,
    checks,
    bounces: { ...bounces, funds: Array.from(new Set(bounces.funds)) },
    swappedFunds: Array.from(swapped).sort(),
  };
}

/** The one calm line under the bounce count, for the client. */
export function bounceLine(b: DaySummary["bounces"]) {
  if (b.total === 0) return "No bounces.";
  const what = [b.swapped ? `${b.swapped} Swapped with another partner at the same fund` : "", b.corrected ? `${b.corrected} sent again to a corrected address` : "", b.inHand ? `${b.inHand} being handled` : ""]
    .filter(Boolean)
    .join(", ");
  return `${b.total} bounced (${b.funds.join(", ")}): ${what}. It happens with investor email, even after the check; your volume stays on plan.`;
}

/** The same, in a few words, for the Day Summary card. */
export function bounceShort(b: DaySummary["bounces"]) {
  if (b.total === 0) return "No bounces";
  const what = [b.swapped ? `${b.swapped} Swapped` : "", b.corrected ? `${b.corrected} resent to a corrected address` : "", b.inHand ? `${b.inHand} being handled` : ""]
    .filter(Boolean)
    .join(", ");
  return `${b.total} bounced (${b.funds.join(", ")})${what ? `: ${what}` : ""}`;
}

/**
 * Contacts with their reply counted: one that came from another address (a personal one, say) isn't
 * written on the contact when it arrives, only once Rupert passes it on (replies-server.ts
 * decideReply), and never was before 2026-12-21. `replies`: the investors' replies (CampaignData's).
 */
export function withCountedReplies<M extends { id: string; replied_at?: string | null }>(messages: M[], replies: { message_id: string | null; at: string; auto: boolean }[]): M[] {
  const first = new Map<string, string>();
  for (const r of replies) {
    if (r.auto || !r.message_id) continue;
    const had = first.get(r.message_id);
    if (!had || Date.parse(r.at) < Date.parse(had)) first.set(r.message_id, r.at);
  }
  return messages.map((m) => (m.replied_at || !first.has(m.id) ? m : { ...m, replied_at: first.get(m.id)! }));
}

/**
 * Follow-ups due on `day` that Instantly stopped on its own: it logged a reply for the lead
 * (reply_received) that Rupert didn't count as the investor's (no replied_at), so stop_on_reply
 * ended the sequence and the follow-up never went out. Rupert still counts them as due, so the
 * day's plan has to leave them out and the Day done email names them.
 */
export function stoppedFollowups<
  M extends {
    email: string;
    old_emails?: string[];
    slot: string;
    pushed_at: string | null;
    planned_send_day?: string | null;
    first_sent_at?: string | null;
    replied_at?: string | null;
    bounced_at?: string | null;
    unsubscribed_at?: string | null;
  },
>(input: {
  messages: M[];
  day: string;
  settings: { timezone: string; to?: string; followup_days: [number, number] };
  followups: number;
  startDay?: string | null;
  /** Lead addresses Instantly logged a reply for (any time). */
  instantlyReplied: Iterable<string>;
  /** Lead addresses that got an email on `day`. */
  sentOnDay: Iterable<string>;
}): M[] {
  const lower = (list: Iterable<string>) => new Set(Array.from(list, (e) => e.trim().toLowerCase()).filter(Boolean));
  const replied = lower(input.instantlyReplied);
  const sent = lower(input.sentOnDay);
  const addresses = (m: M) => [m.email, ...(m.old_emails ?? [])].map((e) => String(e ?? "").trim().toLowerCase()).filter(Boolean);
  return input.messages.filter((m) => {
    if (m.slot !== "active" || !m.pushed_at) return false;
    if (m.replied_at || m.bounced_at || m.unsubscribed_at) return false;
    const added = firstDayOf(m, input.settings);
    if (!added) return false;
    const first = input.startDay && input.startDay > added ? input.startDay : added;
    if (first === input.day || !followupDaysFor(first, input.settings.followup_days, input.followups).includes(input.day)) return false;
    const mine = addresses(m);
    return mine.some((e) => replied.has(e)) && !mine.some((e) => sent.has(e));
  });
}

/** Rupert's "Day done" verdict for one client: all well, or what needs a look. */
export function dayVerdict(input: {
  /** Emails the day was set to send (first emails added for it plus follow-ups due). */
  planned: number;
  sent: number;
  bounced: number;
  /** Bounces today not yet handled (no Swap or new address yet). */
  unhandledBounces: number;
  pendingReplies: number;
  inboxOk: boolean;
  paused: boolean;
  /** Follow-ups due today that Instantly stopped (stoppedFollowups); already left out of `planned`. */
  stopped?: number;
}) {
  const delivered = Math.max(0, input.sent - input.bounced);
  const issues: string[] = [];
  if (input.paused) issues.push("campaign paused");
  if (!input.inboxOk) issues.push("inbox needs a look");
  if (input.stopped) issues.push(`${input.stopped} follow-up${input.stopped === 1 ? "" : "s"} stopped by Instantly`);
  if (input.planned > 0 && delivered < input.planned) issues.push(`${delivered} of ${input.planned} delivered`);
  if (input.unhandledBounces > 0) issues.push(`${input.unhandledBounces} bounce${input.unhandledBounces === 1 ? "" : "s"} not handled`);
  if (input.pendingReplies > 0) issues.push(`${input.pendingReplies} repl${input.pendingReplies === 1 ? "y" : "ies"} to review`);
  return { delivered, allWell: issues.length === 0, issues, label: issues.length === 0 ? "All well" : `Needs a look: ${issues.join(", ")}` };
}

/** The day's sending is finished: everything planned went out and arrived (a bounce Swapped later still counts once it's delivered). */
export function dayFinished(input: { planned: number; sent: number; bounced: number; pendingSwaps?: number }) {
  return input.planned > 0 && !input.pendingSwaps && input.sent - input.bounced >= input.planned;
}
