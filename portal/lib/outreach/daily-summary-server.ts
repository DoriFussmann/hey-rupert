import "server-only";
import { demoClients } from "@/lib/demo-server";
import type { createServiceClient } from "@/lib/supabase/admin";
import { sendAdminEmail } from "@/lib/email";
import type { CampaignData } from "@/lib/outreach/analytics-server";
import { checkDay, daySplit } from "@/lib/outreach/daily-check";
import { loadDailyCheck } from "@/lib/outreach/daily-check-server";
import { stoppedFollowups } from "@/lib/outreach/day-summary";
import { bounceTrend, eveningEmail, investorsReached, quietReason, returnDate, type EveningClient, type EveningInput, type EveningPause } from "@/lib/outreach/evening-email";
import { classifyBounce, type BounceKind } from "@/lib/outreach/firm-block";
import { EASTERN, firstDayOf, goLiveReached, isWeekendDay, localDate, newInvestorRoom, paceCap, roomCarry } from "@/lib/outreach/live";
import { jobStatuses, resultHadErrors, SCHEDULED_JOBS, type JobRunRow } from "@/lib/outreach/scheduled-jobs";
import { loadDayChoices } from "@/lib/outreach/sending-days-server";
import { federalHolidayOn } from "@/lib/outreach/holidays";
import { dayText, softLaunchProgress, todayDone } from "@/lib/outreach/soft-launch";
import type { WarRoomClientData } from "@/lib/outreach/war-room-server";
import { loadWelcomeAccess, loadWelcomeLog } from "@/lib/pipeline/server";
import { welcomeLines } from "@/lib/pipeline/welcome";
import { unseenWelcomes, type Unseen } from "@/lib/pipeline/welcome-unseen";
import { PORTAL_URL } from "@/lib/portal-url";
import { inAgreements } from "@/lib/relationship";

// Rupert's evening email (CEO, 2026-12-11): one email a weekday (cron 00:45 UTC Tue–Sat, 4:45 pm
// Pacific Mon–Fri) to ADMIN_NOTIFY_EMAIL for every live client, built by evening-email.ts. Each run
// also saves the day's Daily Check row per client in daily_checks (loadDailyCheck's rules: sending
// days only, no Test Pilot, not for a client Instantly couldn't be read for). Claimed once per Eastern
// day in evening_emails (supabase/evening_email.sql), just before sending; without that table it sends
// without the claim. A federal holiday is skipped unless some client sends on it (day choices).
// With every client paused and nothing new, no email goes (evening-email.ts quietReason); the job still
// runs, and the button always sends. Replaces the per-client Day done emails (and the webhook's kick that sent them).

type ServiceClient = ReturnType<typeof createServiceClient>;

const EVENING_TABLE = "evening_emails";

/** The Day done numbers for one client's today: `planned` is the War Room's sum (war-room-server.ts). */
function dayNumbers(d: WarRoomClientData) {
  const data: CampaignData = d.data;
  const tz = data.settings.timezone;
  const today = data.today;
  const sameDay = (at: string | null | undefined) => Boolean(at) && localDate(at as string, tz) === today;
  const split = daySplit(data.events, today, tz);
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
  const swaps = data.messages.filter((m) => m.replaces_message_id && bouncedIds.has(m.replaces_message_id) && m.pushed_at && firstDayOf(m, data.settings) === today);
  const planned = isWeekendDay(today)
    ? 0
    : Math.max(0, todayCap - newInvestorRoom(data.messages, today, data.settings, todayCap, data.followups, data.sendStartDay, false, roomCarry(data.holds, today)) - swaps.length - stopped.length);
  const bounceKinds: Record<BounceKind, number> = { address: 0, firm: 0, unknown: 0 };
  for (const m of bouncedToday) {
    // What Instantly said, or a corrected address. A fund Rupert blocked on its own inference isn't a stated reason.
    bounceKinds[classifyBounce({ email: m.bounce?.email || m.email, reason: m.bounce?.reason, action: m.bounce?.action }, new Set())] += 1;
  }
  const replies = data.replies.filter((r) => !r.auto);
  return {
    firsts: split.firsts,
    followups: split.followups,
    bounced: split.bounced,
    bounceKinds,
    trend: bounceTrend(data.events, tz),
    planned,
    swapsSent: swaps.filter((m) => sameDay(m.first_sent_at)).length,
    stopped: stopped.map((m) => ({ person: m.person_name || "Contact", fund: m.fund_name })),
    toDate: {
      reached: investorsReached(data.events, tz),
      repliedBy: new Set(replies.map((r) => r.message_id ?? r.lead_email.toLowerCase())).size,
      interested: new Set(replies.filter((r) => r.label === "interested").map((r) => r.message_id ?? r.lead_email.toLowerCase())).size,
    },
  };
}

const text = (v: unknown) => (v == null || v === "" ? null : String(v));

/** The client's pause, if it is paused: who, why, when it is due back (its plan note first, then the stop's own note). */
function pauseOf(d: WarRoomClientData, since: string | null): EveningPause | null {
  const at = d.data.pausedAt;
  if (!at) return null;
  const note = text(d.campaign.stop_note);
  return {
    by: text(d.campaign.stopped_by),
    reason: text(d.campaign.stop_reason),
    note,
    back: returnDate([text(d.campaign.plan_note), note], localDate(at, d.data.settings.timezone)),
    isNew: !since || Date.parse(at) > Date.parse(since),
  };
}

/** A reply the client hasn't opened is chased from a day after it was passed on, for a month. */
const CHASE_AFTER_MS = 24 * 60 * 60 * 1000;
const CHASE_FOR_MS = 30 * 24 * 60 * 60 * 1000;
const CHASE_LABELS = ["interested", "question", "other"];

type ClientReplyNews = Pick<EveningClient, "pendingReplies" | "replies" | "chase">;

/**
 * Per client, read directly (loadCampaignData leaves out mail not yet accepted as an investor's):
 * replies waiting for review, that mail included; replies since the last email, and those from another
 * address accepted since; replies that want an answer and that the client hasn't opened.
 */
async function replyNews(supabase: ServiceClient, clientIds: string[], since: string | null, now: number): Promise<{ map: Map<string, ClientReplyNews>; error: string | null }> {
  const map = new Map<string, ClientReplyNews>();
  if (!clientIds.length) return { map, error: null };
  const { data, error } = await supabase
    .from("outreach_replies")
    .select("client_id, fund_name, label, received_at, summary, visibility, not_investor, sender_email, lead_email, decided_at, client_status, client_read_at")
    .in("client_id", clientIds)
    .eq("auto_reply", false)
    .order("received_at", { ascending: false })
    .limit(1000);
  if (error) return { map, error: error.message };
  const ms = (v: unknown) => (v ? Date.parse(String(v)) : NaN);
  const isNew = (v: unknown) => (since ? ms(v) > Date.parse(since) : Boolean(v) && localDate(String(v), EASTERN) === localDate(now, EASTERN));
  for (const r of ((data ?? []) as Record<string, unknown>[]).reverse()) {
    const id = String(r.client_id);
    const news = map.get(id) ?? { pendingReplies: 0, replies: [], chase: [] };
    map.set(id, news);
    const fund = String(r.fund_name ?? "");
    const label = text(r.label);
    if (r.visibility === "pending") news.pendingReplies += 1;
    if (r.not_investor === true) continue;
    const elsewhere = Boolean(r.sender_email) && String(r.sender_email).toLowerCase() !== String(r.lead_email ?? "").toLowerCase();
    if (isNew(r.received_at) || (elsewhere && isNew(r.decided_at))) news.replies.push({ fund, label });
    const waiting = r.visibility === "released" && (r.client_status ?? "new") === "new" && !r.client_read_at && CHASE_LABELS.includes(label ?? "");
    if (waiting && now - ms(r.decided_at) >= CHASE_AFTER_MS && now - ms(r.received_at) <= CHASE_FOR_MS) {
      news.chase.push({ fund, label, day: localDate(String(r.received_at), EASTERN), summary: String(r.summary ?? "") });
    }
  }
  return { map, error: null };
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

/** Prospects at Agreements (lib/relationship.ts) whose welcome email shows no sign of life. */
async function unseenWelcomeNews(supabase: ServiceClient, day: string, now: number): Promise<{ unseen: Unseen[]; error: string | null }> {
  const failed = { unseen: [], error: "the welcome emails' status" };
  const { data, error } = await supabase.from("clients").select("id, company_name, email, archived_at, is_test_pilot, is_match_only, is_match_sandbox, service_order_agreed_at, payment_received_at");
  if (error) return failed;
  const open = (data ?? []).filter((c) => inAgreements(c) && !c.is_match_sandbox);
  const ids = open.map((c) => String(c.id));
  const [log, access] = await Promise.all([loadWelcomeLog(supabase, ids, { strict: true }), loadWelcomeAccess(supabase, ids)]);
  if (!access) return failed;
  const lines = welcomeLines(log, access);
  return { unseen: unseenWelcomes(open.map((c) => ({ company: String(c.company_name || c.email || "Prospect"), lines: lines[String(c.id)] ?? [] })), day, now), error: null };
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
  const { ids: demo } = await demoClients(supabase);
  const ids = ((data ?? []) as { client_id: unknown }[]).map((r) => String(r.client_id)).filter((id) => !demo.has(id));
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
    const [check, runs, last] = await Promise.all([
      loadDailyCheck(supabase, now, { testPilots: true, keep, forceToday: when.holidaySending }),
      recentRuns(supabase, now),
      // The last email before today's: replies and pauses since then are new. Unreadable: today's replies, and a pause counts as new.
      supabase.from(EVENING_TABLE).select("sent_at").lt("day", day).order("day", { ascending: false }).limit(1).maybeSingle(),
    ]);
    const since = text((last.data as { sent_at?: unknown } | null)?.sent_at);
    const news = await replyNews(supabase, check.rows.map((r) => r.id), since, now);
    const { data: clientRows } = await supabase.from("clients").select("id, is_test_pilot").in("id", check.rows.map((r) => r.id));
    const pilots = new Set(((clientRows ?? []) as { id: unknown; is_test_pilot: unknown }[]).filter((c) => c.is_test_pilot === true).map((c) => String(c.id)));
    const errors = [...check.errors, ...(news.error ? [`the replies: ${news.error}`] : []), ...(last.error && !tableMissing(last.error) ? [`the last email's time: ${last.error.message}`] : [])];
    const clients: EveningClient[] = [];
    for (const r of check.rows) {
      const d = keep.get(r.id);
      if (!d) continue;
      try {
        clients.push({
          id: r.id,
          company: r.company,
          testPilot: pilots.has(r.id),
          pause: pauseOf(d, since),
          // Rupert's button at the weekend or on a holiday: the Daily Check is about the next sending day.
          off: check.isToday ? r.off : "Not a sending day",
          ...dayNumbers(d),
          ...(news.map.get(r.id) ?? { pendingReplies: 0, replies: [], chase: [] }),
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
    // Never stops the email: a failure or a hang is reported in it instead.
    const welcomeFailed = { unseen: [] as Unseen[], error: "the welcome emails' status" };
    const welcome = await Promise.race([
      unseenWelcomeNews(supabase, day, now).catch(() => welcomeFailed),
      new Promise<typeof welcomeFailed>((resolve) => setTimeout(() => resolve(welcomeFailed), 20_000).unref()),
    ]);
    if (welcome.error) errors.push(welcome.error);
    const input: EveningInput = { day, clients, errors, jobs, warRoomLink: `${PORTAL_URL}/admin/war-room`, unseen: welcome.unseen, prospectsLink: `${PORTAL_URL}/admin` };
    const quiet = force || runs.error ? null : quietReason(input);
    if (quiet) return { sent: false, clients: clients.length, reason: quiet, errors };
    const email = eveningEmail(input);

    // The claim, just before sending (a run that times out while building leaves none): one email per
    // Eastern day, stamped with the time its data was read (what comes in while it builds is new to the next). The button resends without it. Given back if the send fails.
    let claimed = false;
    let claimNote: string | null = null;
    if (!resend) {
      const { error } = await supabase.from(EVENING_TABLE).insert({ day, sent_at: new Date(now).toISOString() });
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
