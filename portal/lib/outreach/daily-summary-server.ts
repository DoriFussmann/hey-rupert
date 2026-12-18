import "server-only";
import type { createServiceClient } from "@/lib/supabase/admin";
import { sendAdminEmail } from "@/lib/email";
import { computeAnalytics } from "@/lib/outreach/analytics";
import type { CampaignData } from "@/lib/outreach/analytics-server";
import { checkDay } from "@/lib/outreach/daily-check";
import { loadDailyCheck } from "@/lib/outreach/daily-check-server";
import { stoppedFollowups } from "@/lib/outreach/day-summary";
import { eveningEmail, type EveningClient } from "@/lib/outreach/evening-email";
import { EASTERN, firstDayOf, goLiveReached, isWeekendDay, localDate, newInvestorRoom, paceCap } from "@/lib/outreach/live";
import { jobStatuses, resultHadErrors, SCHEDULED_JOBS, type JobRunRow } from "@/lib/outreach/scheduled-jobs";
import { loadDayChoices } from "@/lib/outreach/sending-days-server";
import { federalHolidayOn } from "@/lib/outreach/holidays";
import { dayText, softLaunchProgress, todayDone } from "@/lib/outreach/soft-launch";
import type { WarRoomClientData } from "@/lib/outreach/war-room-server";
import { PORTAL_URL } from "@/lib/portal-url";
import { CLAIM_NOTE } from "@/lib/outreach/bounce";

// Rupert's evening email (CEO, 2026-12-11): one email a weekday (cron 00:45 UTC Tue–Sat, 4:45 pm
// Pacific Mon–Fri) to ADMIN_NOTIFY_EMAIL for every live client, built by evening-email.ts. Each run
// also saves the day's Daily Check row per client in daily_checks (loadDailyCheck's rules: sending
// days only, no Test Pilot, not for a client Instantly couldn't be read for). Claimed once per Eastern
// day in evening_emails (supabase/evening_email.sql), just before sending; without that table it sends
// without the claim. A federal holiday is skipped unless some client sends on it (day choices).
// Replaces the per-client Day done emails (and the webhook's kick that sent them).

type ServiceClient = ReturnType<typeof createServiceClient>;

const EVENING_TABLE = "evening_emails";

/** The Day done numbers for one client's today: the same sums as the War Room (war-room-server.ts). */
function dayNumbers(d: WarRoomClientData) {
  const data: CampaignData = d.data;
  const tz = data.settings.timezone;
  const today = data.today;
  const sameDay = (at: string | null | undefined) => Boolean(at) && localDate(at as string, tz) === today;
  const todayStats = computeAnalytics({ messages: data.messages, events: data.events, replies: data.replies, timeZone: tz, period: { from: today, to: today }, days: [today] }).totals;
  const toDate = computeAnalytics({ messages: data.messages, events: data.events, replies: data.replies, timeZone: tz, period: { from: null, to: today }, days: [] }).totals;
  const bouncedToday = data.messages.filter((m) => sameDay(m.bounced_at));
  const stopped = isWeekendDay(today)
    ? []
    : stoppedFollowups({
        messages: data.messages,
        day: today,
        settings: data.settings,
        followups: data.followups,
        startDay: data.sendStartDay,
        instantlyReplied: data.instantlyReplied,
        sentOnDay: data.events.filter((e) => e.event_type === "email_sent" && e.lead_email && sameDay(e.at)).map((e) => String(e.lead_email)),
      });
  const todayCap = paceCap(data.settings, data.paceStart, today, data.holds);
  // What the day was set to deliver: a same-day Swap fills its bounce's place, it doesn't add one.
  const bouncedIds = new Set(bouncedToday.map((m) => m.id));
  const swapsAddedToday = data.messages.filter((m) => m.replaces_message_id && bouncedIds.has(m.replaces_message_id) && m.pushed_at && firstDayOf(m, data.settings) === today).length;
  const planned = isWeekendDay(today)
    ? 0
    : Math.max(0, todayCap - newInvestorRoom(data.messages, today, data.settings, todayCap, data.followups, data.sendStartDay) - swapsAddedToday - stopped.length);
  return {
    sent: todayStats.sent,
    bounced: todayStats.bounced,
    planned,
    unhandled: bouncedToday.filter((m) => !m.bounce || m.bounce.note === CLAIM_NOTE).length,
    pending: data.replies.filter((r) => r.visibility === "pending" && !r.auto).length,
    stopped: stopped.map((m) => ({ person: m.person_name || "Contact", fund: m.fund_name })),
    repliesToday: data.replies.filter((r) => !r.auto && sameDay(r.at)).map((r) => ({ fund: r.fund_name, label: r.label })),
    toDate: { sent: toDate.sent, bounced: toDate.bounced, replies: toDate.replies },
  };
}

/** "Soft Launch day 4 of 10" while in it; after it, until Go Live, that the pace holds. */
function softLaunchLine(d: WarRoomClientData, now: number): string | null {
  const data = d.data;
  const p = softLaunchProgress({ start: data.paceStart, today: data.today, todayDone: todayDone({ now, settings: data.settings }), settings: data.settings, holds: data.holds });
  if (p.days <= 0 || p.today <= 0) return null;
  const from = data.settings.full_pace_from;
  const pending = from && !goLiveReached(data.settings, data.today) ? ` · Go Live from ${dayText(from)}` : "";
  if (p.today <= p.days) return `Soft Launch day ${p.today} of ${p.days}${pending}`;
  if (pending) return `Soft Launch over${pending}`;
  if (!goLiveReached(data.settings, data.today)) return `Soft Launch over · ${data.settings.ramp[data.settings.ramp.length - 1] ?? 15} a day until Go Live`;
  return null;
}

/** Each expected job's runs of the last 3 days, newest first (cron_runs). */
async function recentRuns(supabase: ServiceClient, now: number): Promise<{ map: Map<string, JobRunRow[]>; error: string | null }> {
  const jobs = SCHEDULED_JOBS.map((j) => j.job);
  const since = new Date(now - 3 * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await supabase.from("cron_runs").select("job, started_at, finished_at, ok, detail").in("job", jobs).gte("started_at", since).order("started_at", { ascending: false }).limit(1000);
  const map = new Map<string, JobRunRow[]>();
  for (const r of (data ?? []) as { job: unknown; started_at: unknown; finished_at: unknown; ok: unknown; detail: unknown }[]) {
    const job = String(r.job);
    const list = map.get(job) ?? [];
    list.push({ startedAt: String(r.started_at), finishedAt: r.finished_at ? String(r.finished_at) : null, ok: r.ok == null ? null : Boolean(r.ok), hadErrors: resultHadErrors(r.detail) });
    map.set(job, list);
  }
  // A job with no run in 3 days: its latest run ever, so the email can say when it last ran.
  for (const job of jobs.filter((j) => !map.has(j))) {
    const { data: last } = await supabase.from("cron_runs").select("started_at, finished_at, ok, detail").eq("job", job).order("started_at", { ascending: false }).limit(1);
    const r = (last ?? [])[0] as { started_at: unknown; finished_at: unknown; ok: unknown; detail: unknown } | undefined;
    if (r) map.set(job, [{ startedAt: String(r.started_at), finishedAt: r.finished_at ? String(r.finished_at) : null, ok: r.ok == null ? null : Boolean(r.ok), hadErrors: resultHadErrors(r.detail) }]);
  }
  return { map, error: error?.message ?? null };
}

/**
 * Whether the evening email goes for `day` (Eastern): a weekday that isn't a federal holiday; on a
 * federal holiday only if some live client sends that day (Weekly Readiness turned it on).
 */
async function sendingDay(supabase: ServiceClient, day: string): Promise<{ go: boolean; holidaySending: boolean }> {
  if (checkDay(day).isToday) return { go: true, holidaySending: false };
  if (isWeekendDay(day) || !federalHolidayOn(day)) return { go: false, holidaySending: false };
  const { data } = await supabase.from("outreach_campaigns").select("client_id").not("live_at", "is", null);
  const ids = ((data ?? []) as { client_id: unknown }[]).map((r) => String(r.client_id));
  if (!ids.length) return { go: false, holidaySending: false };
  const choices = await loadDayChoices(supabase, [day], ids);
  const any = Array.from(choices.values()).some((m) => m.get(day) === true);
  return { go: any, holidaySending: any };
}

const tableMissing = (error: { message: string; code?: string }) => error.code === "42P01" || error.code === "PGRST205" || new RegExp(EVENING_TABLE).test(error.message);

/**
 * The evening email. Skipped at the weekend and on a federal holiday (Eastern day) unless `force`
 * (Rupert's "send summary now", which also sends again on a day it already went: `resend`). Claimed
 * once per day; a failed send gives the claim back.
 */
export async function sendDailySummary(
  supabase: ServiceClient,
  { force = false, resend = false, now = Date.now() }: { force?: boolean; resend?: boolean; now?: number } = {},
): Promise<{ sent: boolean; clients: number; reason?: string; errors: string[] }> {
  const day = localDate(now, EASTERN);
  const when = await sendingDay(supabase, day);
  if (!force && !when.go) return { sent: false, clients: 0, reason: "not a sending day", errors: [] };
  // Cheap check first, so a second run doesn't build the email (the claim below is what holds).
  if (!resend) {
    const { data: done, error } = await supabase.from(EVENING_TABLE).select("day").eq("day", day).maybeSingle();
    if (!error && done) return { sent: false, clients: 0, reason: "already sent today", errors: [] };
  }

  {
    const keep = new Map<string, WarRoomClientData>();
    // A federal holiday some client sends on: the Daily Check is about today (the others show as off).
    const [check, runs] = await Promise.all([loadDailyCheck(supabase, now, { testPilots: true, keep, forceToday: when.holidaySending }), recentRuns(supabase, now)]);
    const { data: clientRows } = await supabase.from("clients").select("id, is_test_pilot").in("id", check.rows.map((r) => r.id));
    const pilots = new Set(((clientRows ?? []) as { id: unknown; is_test_pilot: unknown }[]).filter((c) => c.is_test_pilot === true).map((c) => String(c.id)));
    const errors = [...check.errors];
    const clients: EveningClient[] = [];
    for (const r of check.rows) {
      const d = keep.get(r.id);
      if (!d) continue;
      try {
        const n = dayNumbers(d);
        clients.push({
          id: r.id,
          company: r.company,
          testPilot: pilots.has(r.id),
          paused: Boolean(d.data.pausedAt),
          // Rupert's button at the weekend or on a holiday: the Daily Check is about the next sending day.
          off: check.isToday ? r.off : "Not a sending day",
          sent: n.sent,
          planned: n.planned,
          bounced: n.bounced,
          bounces: r.bounces,
          unhandledBounces: n.unhandled,
          stopped: n.stopped,
          pendingReplies: n.pending,
          repliesToday: n.repliesToday,
          toDate: n.toDate,
          inbox: r.inbox,
          running: r.running,
          check: check.isToday ? { verdict: r.result.verdict, label: r.result.label, findings: r.result.findings } : null,
          softLaunch: softLaunchLine(d, now),
          link: `${PORTAL_URL}/admin/clients/${r.id}/analytics`,
        });
      } catch (err) {
        errors.push(`${r.company}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const jobs = jobStatuses(runs.map, now);
    const email = eveningEmail({ day, clients, errors, jobs, warRoomLink: `${PORTAL_URL}/admin/war-room` });

    // The claim, just before sending (a run that times out while building leaves none): one email per
    // Eastern day; the button resends without it. Given back if the send fails.
    let claimed = false;
    let claimNote: string | null = null;
    if (!resend) {
      const { error } = await supabase.from(EVENING_TABLE).insert({ day, sent_at: new Date().toISOString() });
      if (error) {
        if (error.code === "23505") return { sent: false, clients: clients.length, reason: "already sent today", errors };
        if (!tableMissing(error)) return { sent: false, clients: clients.length, reason: error.message, errors: [...errors, error.message] };
        claimNote = "Sent without its once-a-day claim: apply portal/supabase/evening_email.sql.";
      } else claimed = true;
    }
    const notes = [claimNote, check.historyNote, runs.error ? `Jobs couldn't be read: ${runs.error}` : null].filter(Boolean);
    const body = notes.length ? `${email.body}\n\n${notes.join("\n")}` : email.body;
    const sent = await sendAdminEmail(email.subject, body).catch((err) => ({ ok: false as const, reason: err instanceof Error ? err.message : String(err) }));
    if (!sent.ok) {
      if (claimed) await supabase.from(EVENING_TABLE).delete().eq("day", day);
      return { sent: false, clients: clients.length, reason: "email failed", errors: [...errors, sent.reason] };
    }
    return { sent: true, clients: clients.length, errors };
  }
}
