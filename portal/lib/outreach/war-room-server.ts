import "server-only";
import { isDemoCampaignRow } from "@/lib/demo";
import { demoClients, notTheseClients } from "@/lib/demo-server";
import { speedLog } from "@/lib/speed-log";
import type { createServiceClient } from "@/lib/supabase/admin";
import { getAccount, getCampaignsAnalytics, getWarmupAnalytics, isInstantlyConfigured, type WarmupAggregate } from "@/lib/instantly";
import { computeAnalytics } from "@/lib/outreach/analytics";
import { loadCampaignData, type CampaignData } from "@/lib/outreach/analytics-server";
import { CLAIM_NOTE } from "@/lib/outreach/bounce";
import { stoppedFollowups, withCountedReplies } from "@/lib/outreach/day-summary";
import { fillEmailFingerprints, loadOutreachMessages, loadOutreachMessagesSlim, type OutreachMessageView, type SlimOutreachMessageView } from "@/lib/outreach/core-server";
import { isApproved } from "@/lib/outreach/core";
import { EASTERN, addDays, clockIn, dayStatus, firstDayOf, goLiveReached, isWeekendDay, localDate, newInvestorRoom, paceCap, replyLabelText, roomCarry, sendingDayNumber, weekdaysBetween } from "@/lib/outreach/live";
import { activeCampaignIdsOf } from "@/lib/outreach/live-server";
import { targetSendDay } from "@/lib/outreach/presend";
import {
  BOUNCE_WINDOW_DAYS,
  attentionFor,
  bounceCell,
  bySeverity,
  campaignStatusText,
  comingUp,
  copyCell,
  type CopySyncNote,
  deliveryCell,
  inboxCell,
  jobCell,
  leadsCell,
  nextBatchCell,
  overall,
  repliesCell,
  runningCell,
  scheduleCell,
  sendingCell,
  weekAhead,
  type AttentionItem,
  type Cell,
  type Cells,
  type JobRun,
  type WeekDay,
} from "@/lib/outreach/war-room";

// The War Room's data: every live client's checks, read fresh on each page
// load from the portal's own tables and from Instantly. Read-only: nothing
// here writes to the database or changes anything in Instantly.

type ServiceClient = ReturnType<typeof createServiceClient>;

export type WarRoomClient = {
  id: string;
  company: string;
  href: string;
  state: "ok" | "watch" | "problem";
  note: string;
  cells: Cells;
  week: WeekDay[];
  /** "Live Nov 27 · sending day 5 · 15 a day". */
  line: string;
  /** Approved investors not in Instantly yet. */
  remaining: number;
  numbers: { label: string; value: string; sub: string }[];
  /** The next sending day after today, with how many of its new investors have passed the pre-send check. */
  nextDay: { day: string; firsts: number; loaded: number; followups: number; cap: number; ready: number } | null;
  /** Rupert's note on the client's plan ("December wave of 39 funds, pause from Dec 18"): planned gaps aren't alarms. */
  planNote: string | null;
  /** Rupert's "Worth Knowing" note on the client's Campaign Summary. */
  summaryNote: string | null;
  health: ClientHealth;
};

/** How a client's campaign is doing since its first sending day, in plain numbers (the Overview's table). */
export type ClientHealth = {
  phase: "Soft Launch" | "Full pace" | "Not started";
  sendingDay: number;
  sent: number;
  delivered: number;
  bounced: number;
  /** The day of the latest bounce, or null. */
  lastBounceDay: string | null;
  opened: number;
  openRate: number | null;
  replies: number;
  pending: number;
  /** "3 passes", "1 interested, 2 passes". */
  replyKinds: string;
  meetings: number;
};

export type LaunchingClient = {
  id: string;
  company: string;
  href: string;
  gates: { label: string; cell: Cell }[];
  holding: string;
};

export type WarRoom = {
  generatedAt: string;
  today: string;
  clients: WarRoomClient[];
  launching: LaunchingClient[];
  attention: AttentionItem[];
  jobs: { label: string; cell: Cell; at: string | null }[];
  lastEventAt: string | null;
  /** Why Instantly's live data is missing, when it is. */
  instantlyNote: string | null;
  /** Clients that couldn't be loaded, with the reason. */
  errors: string[];
};

const s = (value: unknown) => (value == null || value === "" ? null : String(value));
const pct = (n: number | null) => (n == null ? "n/a" : `${(Math.round(n * 1000) / 10).toFixed(1)}%`);
const shortDay = (day: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
const longDay = (day: string) => new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
const when = (at: string | null) =>
  at ? new Intl.DateTimeFormat("en-US", { weekday: "short", hour: "numeric", minute: "2-digit", timeZone: "America/New_York" }).format(new Date(at)) : "never";

type Instantly = {
  /** Inbox email (lower case) to its status now and warm-up score. */
  accounts: Map<string, { status: number | null; score: number | null }>;
  warmup: Map<string, WarmupAggregate>;
  /** Campaign id to Instantly's status. */
  campaigns: Map<string, number>;
  campaignsError: string | null;
  note: string | null;
};

async function loadInstantly(inboxes: string[], campaignIds: string[]): Promise<Instantly> {
  const out: Instantly = { accounts: new Map(), warmup: new Map(), campaigns: new Map(), campaignsError: null, note: null };
  if (!isInstantlyConfigured()) {
    out.campaignsError = "not configured";
    out.note = "Instantly is not configured here, so its live status is missing.";
    return out;
  }
  const chunks: string[][] = [];
  for (let i = 0; i < campaignIds.length; i += 40) chunks.push(campaignIds.slice(i, i + 40));
  const [accounts, warmup, campaigns] = await Promise.all([
    Promise.all(inboxes.map(async (email) => [email, await getAccount(email)] as const)),
    inboxes.length ? getWarmupAnalytics(inboxes) : null,
    Promise.all(chunks.map((ids) => getCampaignsAnalytics(ids))),
  ]);
  const failures: string[] = [];
  for (const [email, account] of accounts) {
    if (account.ok) out.accounts.set(email.toLowerCase(), { status: typeof account.value.status === "number" ? account.value.status : null, score: typeof account.value.stat_warmup_score === "number" ? account.value.stat_warmup_score : null });
    else failures.push(account.error);
  }
  if (warmup?.ok) for (const [email, data] of Object.entries(warmup.value?.aggregate_data ?? {})) out.warmup.set(email.toLowerCase(), data ?? {});
  else if (warmup) failures.push(warmup.error);
  for (const result of campaigns) {
    if (result.ok) {
      for (const c of Array.isArray(result.value) ? result.value : []) if (typeof c.campaign_status === "number") out.campaigns.set(String(c.campaign_id), c.campaign_status);
    }
    else {
      out.campaignsError = result.error;
      failures.push(result.error);
    }
  }
  if (failures.length) out.note = `Some of Instantly's live data is missing: ${failures[0]}`;
  return out;
}

type Row = Record<string, unknown>;

const KIND_PLURAL: Record<string, string> = { pass: "passes", question: "questions", bounce: "bounces", "opt-out": "opt-outs", "out of office": "out of office", "not labelled": "not labelled" };

function liveClient(input: {
  id: string;
  company: string;
  campaign: Row;
  copyStatus: string | null;
  copySync?: CopySyncNote | null;
  messages: RoomMessage[];
  data: CampaignData;
  instantly: Instantly;
  now: number;
}): WarRoomClient {
  const { campaign, messages, data, instantly, now } = input;
  const settings = data.settings;
  const tz = settings.timezone;
  const today = data.today;
  const href = `/admin/clients/${input.id}/analytics`;
  const paused = Boolean(campaign.paused_at);
  const inbox = s(campaign.inbox_email);

  // Leads: approved investors not in Instantly yet (a contact the check failed doesn't count).
  const active = messages.filter((m) => m.slot === "active");
  const started = active.filter((m) => m.pushed_at).length;
  const waiting = active.filter((m) => !m.pushed_at && isApproved(m) && m.send_check !== "fail" && !m.fund_stopped_at);
  const remaining = waiting.length;

  const nextPushDay = targetSendDay(now, tz);
  const week = weekAhead({ today, launchDay: data.launchDay, paceStart: data.paceStart, sendStartDay: data.sendStartDay, settings, followups: data.followups, contacts: messages, queued: paused ? 0 : remaining, nextPushDay, holds: data.holds });
  const todayDay = week[0];
  const todayStatus = dayStatus(today, data.holds, { startDay: data.sendStartDay });
  const next = week.slice(1).find((d) => d.sending) ?? null;

  const stats = (from: string | null) => computeAnalytics({ messages: data.messages, events: data.events, replies: data.replies, timeZone: tz, period: { from, to: from ? today : null }, days: [] }).totals;
  const allTime = stats(null);
  const recent = stats(addDays(today, -(BOUNCE_WINDOW_DAYS - 1)));
  const todayStats = stats(today);

  // What today was set to deliver: a same-day Swap fills its bounce's place, it doesn't add one.
  const sameDay = (at: string | null | undefined) => Boolean(at) && localDate(at as string, tz) === today;
  const bouncedToday = messages.filter((m) => sameDay(m.bounced_at));
  const bouncedIds = new Set(bouncedToday.map((m) => m.id));
  const swapsToday = messages.filter((m) => m.replaces_message_id && bouncedIds.has(m.replaces_message_id) && m.pushed_at && firstDayOf(m, settings) === today).length;
  // The same sum as the evening email (daily-summary-server.ts), so the two never disagree.
  const todayCap = paceCap(settings, data.paceStart, today, data.holds);
  // Follow-ups Instantly stopped on a "reply" Rupert didn't count can't go out: not planned (as the Day done email).
  const stopped = todayDay.sending
    ? stoppedFollowups({
        messages: data.messages,
        day: today,
        settings,
        followups: data.followups,
        startDay: data.sendStartDay,
        instantlyReplied: data.instantlyReplied,
        sentOnDay: data.events.filter((e) => e.event_type === "email_sent" && e.lead_email && sameDay(e.at)).map((e) => String(e.lead_email)),
      }).length
    : 0;
  // What still waits in Instantly from earlier days counts too (roomCarry, as the evening push): on the first day back from a break today is not empty.
  const planned = todayDay.sending ? Math.max(0, todayCap - newInvestorRoom(messages, today, settings, todayCap, data.followups, data.sendStartDay, false, roomCarry(data.holds, today)) - swapsToday - stopped) : 0;
  const unhandled = bouncedToday.filter((m) => !m.bounce || m.bounce.note === CLAIM_NOTE).length;

  const pending = data.replies.filter((r) => r.visibility === "pending" && !r.auto);
  const totalReplies = data.replies.filter((r) => !r.auto).length;

  const fresh = inbox ? instantly.accounts.get(inbox.toLowerCase()) : undefined;
  const ids = activeCampaignIdsOf(campaign);
  // Every running campaign must be accounted for: a missing or odd status means "unknown", never "running".
  const known = ids.map((id) => instantly.campaigns.get(id)).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const statuses = known.length === ids.length ? known : null;
  const unwritten = Array.isArray((campaign.summary as { unwritten?: unknown } | null)?.unwritten) ? ((campaign.summary as { unwritten: unknown[] }).unwritten.length) : 0;

  const cells: Cells = {
    running: runningCell({
      pausedAt: s(campaign.paused_at),
      holidayPausedAt: s(campaign.holiday_paused_at),
      stopReason: s(campaign.stop_reason),
      statuses,
      instantlyError: instantly.campaignsError,
    }),
    inbox: inboxCell({
      email: inbox,
      status: fresh ? fresh.status : campaign.inbox_status == null ? null : Number(campaign.inbox_status),
      checkedAt: fresh ? new Date(now).toISOString() : s(campaign.inbox_checked_at),
      now,
    }),
    sending: sendingCell({
      // Today by the one calendar rule (live.ts dayStatus), as the week strip reads it.
      weekday: todayStatus.reason !== "weekend",
      holiday: todayStatus.reason === "holiday" ? todayStatus.holiday : null,
      // Off by choice, or held for the day by the Send Day Guard alone (not a pause or a stop: that reads Paused).
      off: todayStatus.reason === "off" || (todayStatus.reason === "paused" && !paused),
      paused,
      planned,
      sent: todayStats.sent,
      bounced: todayStats.bounced,
      unhandledBounces: unhandled,
      clock: clockIn(now, tz),
      from: settings.from,
      to: settings.to,
      remaining,
      startsOn: data.sendStartDay && data.sendStartDay > today ? longDay(data.sendStartDay) : null,
    }),
    delivery: deliveryCell({ sent: allTime.sent, bounced: allTime.bounced }),
    bounce: bounceCell({ sent: recent.sent, bounced: recent.bounced }),
    replies: repliesCell({ pending: pending.length, oldestPendingAt: pending.length ? pending.map((r) => r.at).sort()[0] : null, total: totalReplies, now }),
    nextBatch: next
      ? nextBatchCell({
          dayLabel: longDay(next.day),
          paused,
          room: Math.max(0, next.cap - next.followups - next.loaded),
          loaded: next.loaded,
          followups: next.followups,
          ready: waiting.filter((m) => m.send_check === "pass").length,
          queued: remaining,
          pushAhead: nextPushDay <= next.day,
        })
      : { state: "na", value: "None", detail: "No sending day in the next 7 days." },
    leads: leadsCell({ remaining, dailyCap: next?.cap || todayDay.cap || todayCap || settings.daily_limit, started, total: started + remaining }),
    schedule: scheduleCell({ week, paused, remaining }),
    copy: copyCell({ status: input.copyStatus, version: campaign.copy_version == null ? null : Number(campaign.copy_version), unwritten, sync: input.copySync ?? null }),
  };

  // A plan note says the gaps are planned (a wave, a pause): the list running out and empty days aren't alarms.
  const planNote = s(campaign.plan_note)?.trim() || null;
  if (planNote) {
    for (const id of ["leads", "schedule"] as const) {
      if (cells[id].state === "watch") cells[id] = { state: "ok", value: cells[id].value, detail: `${cells[id].detail} Planned: ${planNote}` };
    }
  }

  const startDay = data.sendStartDay && data.sendStartDay > data.launchDay ? data.sendStartDay : data.launchDay;
  // The Send Day the client is on, as the pace counts it (a holiday, an off day, a break don't count).
  // Sends unreadable: no past day can be counted, so the weekday count as before rather than "day 1".
  const sendingDay = today < startDay ? 0 : data.holds.sent ? sendingDayNumber(data.paceStart, today, data.holds) : weekdaysBetween(startDay, today) + (isWeekendDay(startDay) ? 0 : 1);
  // No sending day in the strip (a break): the pace's cap for today, never the bare daily limit.
  const cap = todayDay.cap || next?.cap || todayCap || settings.daily_limit;
  const warm = inbox ? instantly.warmup.get(inbox.toLowerCase()) : undefined;
  const score = warm?.health_score ?? fresh?.score ?? null;
  const landed = warm && typeof warm.landed_inbox === "number" && typeof warm.landed_spam === "number" && warm.landed_inbox + warm.landed_spam > 0 ? warm.landed_inbox / (warm.landed_inbox + warm.landed_spam) : null;
  const { state, note } = overall(cells);

  const bounceDays = messages.map((m) => m.bounce?.at ?? m.bounced_at).filter((at): at is string => Boolean(at)).map((at) => localDate(at, tz)).sort();
  const kinds = new Map<string, number>();
  for (const r of data.replies.filter((x) => !x.auto)) {
    const label = r.visibility === "pending" ? "waiting for you" : replyLabelText(r.label).toLowerCase();
    kinds.set(label, (kinds.get(label) ?? 0) + 1);
  }
  const health: ClientHealth = {
    phase: sendingDay === 0 ? "Not started" : goLiveReached(settings, today) ? "Full pace" : "Soft Launch",
    sendingDay,
    sent: allTime.sent,
    delivered: allTime.delivered,
    bounced: allTime.bounced,
    lastBounceDay: bounceDays.length ? bounceDays[bounceDays.length - 1] : null,
    opened: allTime.opened,
    openRate: allTime.openRate,
    replies: totalReplies,
    pending: pending.length,
    replyKinds: Array.from(kinds.entries()).map(([k, n]) => `${n} ${n === 1 ? k : (KIND_PLURAL[k] ?? k)}`).join(", "),
    meetings: allTime.meetings,
  };

  return {
    id: input.id,
    company: input.company,
    href,
    state,
    note,
    cells,
    week,
    remaining,
    nextDay: next ? { day: next.day, firsts: next.firsts, loaded: next.loaded, followups: next.followups, cap: next.cap, ready: waiting.filter((m) => m.send_check === "pass").length } : null,
    planNote,
    summaryNote: s(campaign.summary_note)?.trim() || null,
    health,
    line: `Live ${shortDay(data.launchDay)} · ${sendingDay > 0 ? `sending day ${sendingDay}` : `starts ${shortDay(startDay)}`} · ${cap} a day`,
    numbers: [
      { label: "Today", value: `${Math.max(0, todayStats.sent - todayStats.bounced)} / ${planned}`, sub: `delivered of planned · window ${settings.from}–${settings.to} ET` },
      { label: "Delivered", value: pct(allTime.sent ? allTime.delivered / allTime.sent : null), sub: `${allTime.delivered} of ${allTime.sent} since launch` },
      { label: `Bounce, ${BOUNCE_WINDOW_DAYS} days`, value: pct(recent.sent ? recent.bounced / recent.sent : null), sub: `${recent.bounced} of ${recent.sent} · ${allTime.bounced} since launch` },
      { label: "Opens", value: pct(allTime.openRate), sub: `${allTime.opened} of ${allTime.delivered} delivered` },
      { label: "Replies", value: String(totalReplies), sub: `${pending.length} waiting for you · ${allTime.meetings} ${allTime.meetings === 1 ? "meeting" : "meetings"}` },
      { label: "Leads", value: String(remaining), sub: `waiting · ${started} started` },
      {
        label: "Inbox",
        value: cells.inbox.value,
        sub: `${inbox ?? "none"} · ${fresh ? "checked just now" : `checked ${when(s(campaign.inbox_checked_at))}`} · warm-up ${campaign.warmup_enabled ? "on" : "off"}`,
      },
      {
        label: "Sender health",
        value: score == null ? "n/a" : String(Math.round(score)),
        sub: score == null ? "Instantly scores an inbox only while warm-up is on" : landed == null ? "Instantly's warm-up score, out of 100" : `Instantly's score · ${pct(landed)} of warm-up email reached the inbox`,
      },
      { label: "Instantly", value: cells.running.value, sub: statuses && statuses.length ? statuses.map(campaignStatusText).join(", ") : "status not available" },
      { label: "Copy", value: campaign.copy_version == null ? "n/a" : `v${campaign.copy_version}`, sub: input.copyStatus ? input.copyStatus.replace(/_/g, " ") : "not started" },
    ],
  };
}

function launchingClient(id: string, company: string, campaign: Row | null, instantly: Instantly, now: number): LaunchingClient {
  const inbox = s(campaign?.inbox_email);
  const fresh = inbox ? instantly.accounts.get(inbox.toLowerCase()) : undefined;
  const done = (ok: boolean, yes: string, no: string, state: Cell["state"] = "pending"): Cell => (ok ? { state: "ok", value: "Done", detail: yes } : { state, value: "Not yet", detail: no });
  const inboxGate: Cell = inbox
    ? inboxCell({ email: inbox, status: fresh ? fresh.status : campaign?.inbox_status == null ? null : Number(campaign.inbox_status), checkedAt: fresh ? new Date(now).toISOString() : s(campaign?.inbox_checked_at), now })
    : { state: "pending", value: "Not yet", detail: "The client hasn't connected a sending inbox." };
  // An add that was claimed a while ago and never finished (launch.ts "stuck"); one in progress takes seconds.
  const stuck = Boolean(campaign?.leads_adding_at) && now - Date.parse(String(campaign?.leads_adding_at)) > 5 * 60 * 1000;
  const gates = [
    { label: "Campaign built", cell: done(Boolean(campaign?.built_at), "The campaign is built.", "The campaign isn't built yet.") },
    { label: "Inbox", cell: inboxGate },
    { label: "First invoice", cell: done(Boolean(campaign?.invoice_paid_at), "The first monthly invoice is paid.", campaign?.invoice_url ? "The first monthly invoice is sent, not paid." : "The first monthly invoice isn't sent yet.") },
    { label: "Launch confirmed", cell: done(Boolean(campaign?.launch_requested_at), "The client confirmed the launch.", "The client hasn't confirmed the launch.") },
    { label: "Leads added", cell: done(Boolean(campaign?.leads_added_at), `The first batch is in Instantly (${campaign?.leads_added_count ?? 0}); Activate is next.`, stuck ? "Adding leads started and never finished: check Instantly." : "The first batch isn't in Instantly yet.", stuck ? "problem" : "pending") },
  ];
  const first = gates.find((g) => g.cell.state !== "ok");
  return { id, company, href: `/admin/clients/${id}/setup`, gates, holding: first ? first.cell.detail : "Everything is in place: Activate in the Go Live panel." };
}

const JOBS: { job: string; label: string; staleMs?: number }[] = [
  { job: "presend", label: "The nightly Web & Hunter Check and push" },
  { job: "inbox-check", label: "The daily inbox check" },
  { job: "holidays", label: "The Send Day Guard" },
  // Weekdays only: the weekend is not a missed run.
  { job: "daily-summary", label: "The evening email", staleMs: 74 * 60 * 60 * 1000 },
  // Weekdays at 22:15 UTC (scheduled-jobs.ts holds every job's schedule).
  { job: "soft-launch", label: "The Soft Launch run", staleMs: 74 * 60 * 60 * 1000 },
];

/** One live client's loaded data, for a caller that needs more than the War Room's cells (the Daily Check). */
/** A contact as the War Room reads it: with its email text, or with the text's fingerprint in its place. */
type RoomMessage = OutreachMessageView | SlimOutreachMessageView;

/**
 * The client's contacts without their email text. A contact with no fingerprint yet (new, or its
 * emails changed) gets one and the read is tried once more; if that still isn't enough, the full
 * list is read, as before.
 */
async function contactsWithoutText(supabase: ServiceClient, clientId: string): Promise<{ ok: true; value: RoomMessage[] } | { ok: false; error: string }> {
  let slim = await loadOutreachMessagesSlim(supabase, clientId);
  if (!slim && (await fillEmailFingerprints(supabase, clientId)) !== null) slim = await loadOutreachMessagesSlim(supabase, clientId);
  return slim ? { ok: true, value: slim } : loadOutreachMessages(supabase, clientId);
}

export type WarRoomClientData = { messages: OutreachMessageView[]; data: CampaignData; campaign: Row };

/**
 * `keep`: filled with each live client's loaded data (by client id), so a caller doesn't load it twice.
 * `only`: one client's checks (the Soft Launch emails), without loading every other client.
 */
export async function loadWarRoom(
  supabase: ServiceClient,
  now: number = Date.now(),
  keep?: Map<string, WarRoomClientData>,
  only?: string,
  /**
   * `testPilots`: include Test Pilot clients (the Soft Launch tab); the War Room itself leaves them out.
   * The demo client is never loaded, whatever is asked.
   * `slim`: read the contacts without their email text (the overview page: it shows no email). Not
   * with `keep`: what is kept has the text, for the callers that write emails from it.
   */
  options: { testPilots?: boolean; slim?: boolean } = {},
): Promise<WarRoom> {
  const errors: string[] = [];
  const demoRead = demoClients(supabase);
  const [demo, clientsRes, campaignsRes, stepsRes, cronRes, eventRes] = await Promise.all([
    demoRead,
    supabase.from("clients").select("id, company_name, stage, archived_at, is_test_pilot").is("archived_at", null),
    supabase.from("outreach_campaigns").select("*"),
    supabase.from("setup_steps").select("client_id, step, status, version").eq("step", "email_copy"),
    supabase.from("cron_runs").select("job, started_at, ok").order("started_at", { ascending: false }).limit(200),
    demoRead.then(({ ids }) => {
      const events = supabase.from("outreach_events").select("received_at");
      return (ids.size ? events.or(notTheseClients(ids)) : events).order("received_at", { ascending: false }).limit(1);
    }),
  ]);
  for (const res of [clientsRes, campaignsRes, stepsRes, cronRes, eventRes]) if (res.error) errors.push(res.error.message);

  if (demo.note) errors.push(demo.note);
  const demoIds = new Set([...Array.from(demo.ids), ...((campaignsRes.data ?? []) as Row[]).filter(isDemoCampaignRow).map((row) => String(row.client_id))]);
  const clients = ((clientsRes.data ?? []) as Row[]).filter((c) => !demoIds.has(String(c.id)) && (options.testPilots || !c.is_test_pilot) && (!only || String(c.id) === only));
  const campaigns = new Map(((campaignsRes.data ?? []) as Row[]).map((row) => [String(row.client_id), row]));
  const copyStatus = new Map(((stepsRes.data ?? []) as Row[]).map((row) => [String(row.client_id), s(row.status)]));
  const copyVersion = new Map(((stepsRes.data ?? []) as Row[]).map((row) => [String(row.client_id), row.version == null ? null : Number(row.version)]));
  // Each client's last stored comparison with Instantly (newest first; a missing table reads as none).
  const copySync = new Map<string, CopySyncNote>();
  const syncRes = await supabase.from("copy_sync_log").select("client_id, identical, differing, copy_version, created_at").in("kind", ["check", "push"]).order("created_at", { ascending: false }).limit(300);
  for (const row of (syncRes.data ?? []) as Row[]) {
    const id = String(row.client_id);
    if (!copySync.has(id)) copySync.set(id, { identical: typeof row.identical === "boolean" ? row.identical : null, differing: Number(row.differing) || 0, at: String(row.created_at), current: copyVersion.get(id) != null && Number(row.copy_version) === copyVersion.get(id) });
  }

  const live = clients.filter((c) => campaigns.get(String(c.id))?.live_at);
  // Launching next: not live, and the client confirmed the email copy, which opens the Go Live step.
  const launching = clients.filter((c) => c.stage === "setup" && !campaigns.get(String(c.id))?.live_at && copyStatus.get(String(c.id)) === "confirmed");

  const inboxes = Array.from(new Set([...live, ...launching].map((c) => s(campaigns.get(String(c.id))?.inbox_email)).filter((e): e is string => Boolean(e))));
  const campaignIds = Array.from(new Set(live.flatMap((c) => activeCampaignIdsOf(campaigns.get(String(c.id)) ?? {}))));

  const split = { started: Date.now(), instantly: 0, contacts: 0 };
  const [instantly, loaded] = await Promise.all([
    loadInstantly(inboxes, campaignIds).finally(() => {
      split.instantly = Date.now() - split.started;
    }),
    Promise.all(
      live.map(async (c) => {
        const id = String(c.id);
        const full = options.slim && !keep ? null : await loadOutreachMessages(supabase, id);
        const messages = full ?? (await contactsWithoutText(supabase, id));
        if (!messages.ok) return { c, error: messages.error };
        const data = await loadCampaignData(supabase, id, messages.value);
        if (!data.ok) return { c, error: data.error };
        if (!data.value) return { c, error: "live, but no Instantly campaign is linked" };
        // A reply from another address counts as the contact's: no follow-up is due, and none was "stopped".
        const replies = data.value.replies;
        // `kept`: the contacts with their text, for `keep`. Null when they were read without it.
        return {
          c,
          messages: withCountedReplies<RoomMessage>(messages.value, replies),
          kept: full?.ok ? withCountedReplies(full.value, replies) : null,
          data: { ...data.value, messages: withCountedReplies(data.value.messages, replies) },
        };
      }),
    ).finally(() => {
      split.contacts = Date.now() - split.started;
    }),
  ]);
  speedLog(`war-room/load(${live.length} live)`, split.started, { instantly: split.instantly, contacts: split.contacts });

  const rows: WarRoomClient[] = [];
  for (const item of loaded) {
    const company = String(item.c.company_name ?? "Client");
    if ("error" in item) {
      errors.push(`${company}: ${item.error}`);
      continue;
    }
    if (item.kept) keep?.set(String(item.c.id), { messages: item.kept, data: item.data, campaign: campaigns.get(String(item.c.id)) ?? {} });
    try {
      rows.push(liveClient({ id: String(item.c.id), company, campaign: campaigns.get(String(item.c.id)) ?? {}, copyStatus: copyStatus.get(String(item.c.id)) ?? null, copySync: copySync.get(String(item.c.id)) ?? null, messages: item.messages, data: item.data, instantly, now }));
    } catch (err) {
      errors.push(`${company}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const sorted = bySeverity(rows);

  const latest = new Map<string, Row>();
  for (const run of (cronRes.data ?? []) as Row[]) if (!latest.has(String(run.job))) latest.set(String(run.job), run);
  const jobs = JOBS.map((j) => {
    const run = latest.get(j.job);
    const jobRun: JobRun = { job: j.job, label: j.label, startedAt: s(run?.started_at), ok: run?.ok == null ? null : Boolean(run.ok), staleMs: j.staleMs };
    return { label: j.label, cell: jobCell(jobRun, now), at: jobRun.startedAt };
  });

  const jobRows = JOBS.map((j, i) => ({ job: j.job, ...jobs[i] }));
  const attention: AttentionItem[] = [
    ...errors.map((e) => ({ key: `error:${e}`.slice(0, 300), group: `error:${e}`, level: "now" as const, who: "War Room", what: `Couldn't load: ${e}` })),
    ...jobRows
      .filter((j) => j.cell.state === "problem" || j.cell.state === "watch")
      .map((j) => ({ key: `job:${j.job}:${j.cell.state}`, group: `job:${j.job}`, level: j.cell.state === "problem" ? ("now" as const) : ("watch" as const), who: "Machinery", what: `${j.cell.detail} Last run: ${when(j.at)}.` })),
    // One bounce line per client: the recent bounce rate. "Delivered since launch" stays in the checks.
    ...sorted.flatMap((c) => attentionFor({ id: c.id, company: c.company, cells: c.cells, href: c.href }).filter((i) => !i.key.startsWith(`${c.id}:delivery:`))),
    ...sorted.flatMap((c) => comingUp({ id: c.id, company: c.company, week: c.week, remaining: c.remaining, href: c.href })),
  ];
  const order = { now: 0, watch: 1, soon: 2 };
  attention.sort((a, b) => order[a.level] - order[b.level]);

  return {
    generatedAt: new Date(now).toISOString(),
    today: localDate(now, EASTERN),
    clients: sorted,
    launching: launching
      .map((c) => launchingClient(String(c.id), String(c.company_name ?? "Client"), campaigns.get(String(c.id)) ?? null, instantly, now))
      .sort((a, b) => a.company.localeCompare(b.company)),
    attention,
    jobs,
    lastEventAt: s(((eventRes.data ?? []) as Row[])[0]?.received_at),
    instantlyNote: instantly.note,
    errors,
  };
}
