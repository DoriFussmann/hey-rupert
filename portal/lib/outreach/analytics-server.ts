import "server-only";
import type { BounceRecord } from "@/lib/outreach/bounce";
import type { ResolvedRange } from "@/lib/outreach/day-summary";
import type { createServiceClient } from "@/lib/supabase/admin";
import { selectAll } from "@/lib/match/db-server";
import { loadOutreachMessages, type OutreachMessageView, type SlimOutreachMessageView } from "@/lib/outreach/core-server";
import { emailsPerContact } from "@/lib/outreach/campaign";
import { isApproved } from "@/lib/outreach/core";
import { computeAnalytics, contactActivity, type Activity, type Analytics, type AnalyticsEvent, type AnalyticsMessage, type AnalyticsReply } from "@/lib/outreach/analytics";
import { replyLabelText } from "@/lib/outreach/live";
import { campaignIdsOf } from "@/lib/outreach/live-server";
import {
  addDays,
  asLiveSettings,
  campaignWeek,
  paceStartOf,
  isWeekendDay,
  localDate,
  sendDayHolds,
  planPauseNote,
  sendingPlan,
  weekLabel,
  weekRange,
  type LiveSettings,
  type PlanWeek,
  type SendDayHolds,
} from "@/lib/outreach/live";
import { backDayOf, CHOICES_AHEAD_DAYS, loadDayCapsBetween, loadDayChoicesBetween } from "@/lib/outreach/sending-days-server";

type ServiceClient = ReturnType<typeof createServiceClient>;
type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export type CampaignData = {
  clientId: string;
  liveAt: string;
  launchDay: string;
  /** The client's first sending day (live.ts paceStartOf): the pace counts its sending days from here. */
  paceStart: string;
  /** The client's Send Day holds (live.ts SendDayHolds), read once with the rest: pass them to every pace function. */
  holds: SendDayHolds;
  today: string;
  /** Reporting week (weekdays from the launch day, as the charts have always counted); not the pace. */
  currentWeek: number;
  settings: LiveSettings;
  pausedAt: string | null;
  /** The campaign's start date in Instantly (Activate): nothing went out before it. */
  sendStartDay: string | null;
  messages: (AnalyticsMessage & {
    fund_name: string;
    firm_id: string;
    /** The person: for Rupert's views only, never shown to the client. */
    person_name: string;
    person_title: string;
    pushed_at: string | null;
    planned_send_day: string | null;
    first_sent_at: string | null;
    slot: string;
    bounce: BounceRecord | null;
    old_emails: string[];
    bounced_at: string | null;
    replied_at: string | null;
    unsubscribed_at: string | null;
    send_check: "pass" | "fail" | null;
    send_check_at: string | null;
    send_check_note: string | null;
    replaces_message_id: string | null;
  })[];
  events: AnalyticsEvent[];
  /** Lead addresses Instantly logged a reply for (investor or not): their sequences stopped. */
  instantlyReplied: string[];
  /** Every reply, with its visibility. */
  replies: (AnalyticsReply & { visibility: string; fund_name: string; label: string | null })[];
  plan: PlanWeek[];
  /** The line over the plan while the campaign is paused (live.ts planPauseNote). */
  planPause?: string | null;
  activeTotal: number;
  /** Follow-ups per contact: 2 for copy by fund type, 1 for copy by source. */
  followups: number;
};

/** Everything a live campaign's analytics need. Null: not live. */
/** `preloaded`: the client's contact rows, when the caller already has them (the War Room), so they aren't read twice. */
export async function loadCampaignData(supabase: ServiceClient, clientId: string, preloaded?: (OutreachMessageView | SlimOutreachMessageView)[]): Promise<Result<CampaignData | null>> {
  const { data: live, error } = await supabase
    .from("outreach_campaigns")
    .select("live_at, settings, paused_at, stop_note, plan_note, holiday_paused_at, instantly_campaign_id, instantly_campaign_ids, group_campaigns, send_start_day")
    .eq("client_id", clientId)
    .maybeSingle();
  if (error) return { ok: false, error: error.message };
  const campaignIds = live ? campaignIdsOf(live) : [];
  if (!live?.live_at || campaignIds.length === 0) return { ok: true, value: null };
  const settings = asLiveSettings(live.settings);
  const tz = settings.timezone;
  const now = Date.now();
  const launchDay = localDate(String(live.live_at), tz);
  const today = localDate(now, tz);
  const paceStart = paceStartOf({ liveAt: String(live.live_at), sendStartDay: live.send_start_day ? String(live.send_start_day) : null, settings }) ?? launchDay;

  const [messages, events, replies, instantlyReplies, choices, caps] = await Promise.all([
    preloaded ? Promise.resolve({ ok: true as const, value: preloaded }) : loadOutreachMessages(supabase, clientId),
    selectAll<Record<string, unknown>>((from, to) =>
      supabase
        .from("outreach_events")
        .select("event_type, lead_email, step, received_at")
        .eq("client_id", clientId)
        .in("instantly_campaign_id", campaignIds)
        .in("event_type", ["email_sent", "email_bounced", "email_opened"])
        .order("id")
        .range(from, to),
    ),
    selectAll<Record<string, unknown>>((from, to) =>
      supabase
        .from("outreach_replies")
        .select("message_id, lead_email, received_at, auto_reply, visibility, fund_name, label")
        .eq("client_id", clientId)
        // Mail in an investor's thread that no investor wrote is not a reply: never counted.
        .eq("not_investor", false)
        .order("received_at")
        .range(from, to),
    ),
    // Every lead Instantly logged a reply for, whoever wrote it: stop_on_reply ends its sequence.
    selectAll<Record<string, unknown>>((from, to) =>
      supabase
        .from("outreach_events")
        .select("lead_email")
        .eq("client_id", clientId)
        .eq("event_type", "reply_received")
        .order("id")
        .range(from, to),
    ),
    // The client's Weekly Readiness day choices, for its Send Days.
    loadDayChoicesBetween(supabase, clientId, paceStart, addDays(today, CHOICES_AHEAD_DAYS)),
    // Its own email caps by day (the War Room's Calendar).
    loadDayCapsBetween(supabase, clientId, paceStart, addDays(today, CHOICES_AHEAD_DAYS)),
  ]);
  if (!messages.ok) return messages;
  if (!events.ok) return events;
  if (!replies.ok) return replies;
  if (!instantlyReplies.ok) return instantlyReplies;

  const active = messages.value.filter((m) => m.slot === "active");
  // Every send of the client's campaigns is here (all pages): the Send Days need no other read.
  const holds = sendDayHolds({
    now,
    settings,
    pausedAt: live.paused_at ? String(live.paused_at) : null,
    backDay: backDayOf(live, settings.timezone),
    holidayPausedAt: live.holiday_paused_at ? String(live.holiday_paused_at) : null,
    choices,
    caps,
    capsUnread: caps === null,
    sentAt: events.rows.filter((e) => e.event_type === "email_sent").map((e) => String(e.received_at)),
    complete: true,
  });
  const activeTotal = active.filter((m) => isApproved(m)).length;
  const followups = emailsPerContact(messages.value) - 1;
  return {
    ok: true,
    value: {
      clientId,
      liveAt: String(live.live_at),
      launchDay,
      paceStart,
      holds,
      today,
      currentWeek: campaignWeek(launchDay, today),
      settings,
      pausedAt: live.paused_at ? String(live.paused_at) : null,
      sendStartDay: live.send_start_day ? String(live.send_start_day) : null,
      messages: messages.value.map((m) => ({
        id: m.id,
        email: m.person.email,
        tier: m.tier,
        fund_type: m.fund_type,
        meeting_at: m.meeting_at,
        fund_name: m.fund_name,
        firm_id: m.firm_id,
        person_name: m.person.name ?? "",
        person_title: m.person.title ?? "",
        pushed_at: m.pushed_at,
        planned_send_day: m.planned_send_day,
        first_sent_at: m.first_sent_at,
        slot: m.slot,
        bounced_at: m.bounced_at,
        bounce: m.bounce,
        old_emails: m.bounce?.action === "new_address" ? [m.bounce.email] : [],
        replied_at: m.replied_at,
        unsubscribed_at: m.unsubscribed_at,
        send_check: m.send_check,
        send_check_at: m.send_check_at,
        send_check_note: m.send_check_note,
        replaces_message_id: m.replaces_message_id,
      })),
      events: events.rows.map((e) => ({
        event_type: String(e.event_type),
        lead_email: e.lead_email ? String(e.lead_email) : null,
        step: e.step == null ? null : Number(e.step),
        at: String(e.received_at),
      })),
      instantlyReplied: Array.from(new Set(instantlyReplies.rows.map((r) => String(r.lead_email ?? "").trim().toLowerCase()).filter(Boolean))),
      replies: replies.rows.map((r) => ({
        message_id: r.message_id ? String(r.message_id) : null,
        lead_email: String(r.lead_email ?? ""),
        at: String(r.received_at),
        auto: Boolean(r.auto_reply),
        visibility: String(r.visibility ?? "pending"),
        fund_name: String(r.fund_name ?? ""),
        label: r.label ? String(r.label) : null,
      })),
      plan: sendingPlan({
        total: activeTotal,
        settings,
        // The plan's weeks are the pace's: 5 sending days each from the first sending day.
        launchDay: paceStart,
        today,
        followups,
        holds,
        tiers: [1, 2, 3, 4].map((tier) => ({
          label: ["", "Core", "Sphere", "Tier 3", "Tier 4"][tier],
          count: active.filter((m) => m.tier === tier && isApproved(m)).length,
        })),
      }),
      planPause: planPauseNote(holds),
      activeTotal,
      followups,
    },
  };
}

/** Weekdays from `from` to `to`, inclusive. */
export function weekdaysIn(from: string, to: string) {
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) if (!isWeekendDay(d)) days.push(d);
  return days;
}

export type PeriodChoice = { from: number; to: number } | null;

/** Reads ?from=&to= (campaign weeks) into a valid range, or null for all time. */
export function periodChoice(params: { from?: string | string[]; to?: string | string[] }, currentWeek: number): PeriodChoice {
  const num = (value: string | string[] | undefined) => Math.round(Number(Array.isArray(value) ? value[0] : value));
  const from = num(params.from);
  if (!Number.isFinite(from) || from < 1) return null;
  const toRaw = num(params.to);
  const to = Number.isFinite(toRaw) && toRaw >= from ? toRaw : from;
  return { from: Math.min(from, currentWeek), to: Math.min(to, currentWeek) };
}

export type ClientAnalytics = {
  data: CampaignData;
  choice: PeriodChoice;
  /** A Day / 7 Days / … preset, when one was picked instead of weeks. */
  range: ResolvedRange | null;
  label: string;
  dates: string;
  analytics: Analytics;
  /** The lists under the cards, one row per investor, newest first. */
  activity: Activity;
};

/** The client's Campaign Analytics: released replies only. */
export function clientAnalytics(
  data: CampaignData,
  choice: PeriodChoice,
  options: { allReplies?: boolean; people?: boolean; range?: ResolvedRange | null } = {},
): ClientAnalytics {
  const replies = options.allReplies ? data.replies : data.replies.filter((r) => r.visibility === "released");
  const range = options.range ?? null;
  const ranged = Boolean(choice || range);
  const start = range ? range.from : choice ? weekRange(data.launchDay, choice.from).start : data.launchDay;
  const endRaw = range ? range.to : choice ? weekRange(data.launchDay, choice.to).end : data.today;
  const end = endRaw > data.today ? data.today : endRaw;
  const label = range ? range.label : !choice ? "All time" : choice.from === choice.to ? `Week ${choice.from}` : `Weeks ${choice.from}–${choice.to}`;
  return {
    data,
    choice: range ? null : choice,
    range,
    label,
    dates: end >= start ? weekLabel(start, end) : weekLabel(start, start),
    analytics: computeAnalytics({
      messages: data.messages,
      events: data.events,
      replies,
      timeZone: data.settings.timezone,
      period: { from: ranged ? start : null, to: ranged ? end : null },
      days: weekdaysIn(start, end),
    }),
    activity: contactActivity({
      messages: data.messages,
      events: data.events,
      replies,
      timeZone: data.settings.timezone,
      period: { from: ranged ? start : null, to: ranged ? end : null },
      labelText: replyLabelText,
      people: options.people ?? false,
    }),
  };
}
