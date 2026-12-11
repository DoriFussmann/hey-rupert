import "server-only";
import type { createServiceClient } from "@/lib/supabase/admin";
import { sendAdminEmail } from "@/lib/email";
import { getAccount, isInstantlyConfigured } from "@/lib/instantly";
import { computeAnalytics, percent, TIER_LABEL } from "@/lib/outreach/analytics";
import { loadCampaignData, type CampaignData } from "@/lib/outreach/analytics-server";
import { dayFinished, dayVerdict, stoppedFollowups } from "@/lib/outreach/day-summary";
import {
  addDays,
  paceCap,
  inboxHealthy,
  firstDayOf,
  SAME_DAY_SWAP_OVER_CAP,
  sameDaySwapOpen,
  inboxStatusText,
  isWeekendDay,
  localDate,
  newInvestorRoom,
  nextWeekday,
  replyLabelText,
  weekLabel,
} from "@/lib/outreach/live";
import { PORTAL_URL } from "@/lib/portal-url";
import { CLAIM_NOTE } from "@/lib/outreach/bounce";
import { afterDayDone } from "@/lib/outreach/soft-launch-server";

// Rupert's daily summary, weekdays at 5pm Eastern: per live client, what was
// sent today, what needs him (replies to review, bounces to replace), the
// campaign so far and tomorrow's batch.

type ServiceClient = ReturnType<typeof createServiceClient>;

const plural = (n: number, word: string) => `${n} ${n === 1 ? word : word.endsWith("y") ? `${word.slice(0, -1)}ies` : `${word}s`}`;

type ClientSummary = { text: string; sent: number; pending: number; bounces: number; planned: number; bounced: number; unhandled: number; pendingSwaps: number; stopped: number; needs: number };

const NOTHING_NEEDED = "Needs you: nothing.";

function summarize(data: CampaignData, company: string, test: boolean, inbox: string): ClientSummary {
  const tz = data.settings.timezone;
  const today = data.today;
  const sameDay = (at: string | null | undefined) => Boolean(at) && localDate(at as string, tz) === today;

  const todayStats = computeAnalytics({
    messages: data.messages,
    events: data.events,
    replies: data.replies,
    timeZone: tz,
    period: { from: today, to: today },
    days: [today],
  }).totals;
  const allTime = computeAnalytics({
    messages: data.messages,
    events: data.events,
    replies: data.replies,
    timeZone: tz,
    period: { from: null, to: null },
    days: [],
  }).totals;

  const pending = data.replies.filter((r) => r.visibility === "pending" && !r.auto);
  const bouncedToday = data.messages.filter((m) => sameDay(m.bounced_at));
  // Investors whose first email went out today: added the evening before (or earlier, held for the campaign's start day).
  const startedOn = (m: { pushed_at: string | null; planned_send_day?: string | null; first_sent_at?: string | null }) => {
    const added = firstDayOf(m, data.settings)!;
    return data.sendStartDay && data.sendStartDay > added ? data.sendStartDay : added;
  };
  const startedToday = data.messages.filter((m) => m.slot === "active" && m.pushed_at && startedOn(m) === today);
  const byTier = [1, 2, 3, 4]
    .map((t) => [TIER_LABEL[t], startedToday.filter((m) => m.tier === t).length] as const)
    .filter(([, n]) => n > 0)
    .map(([name, n]) => `${name} ${n}`)
    .join(", ");
  const started = data.messages.filter((m) => m.pushed_at).length;

  const tomorrow = nextWeekday(addDays(today, 1));
  const tomorrowCap = paceCap(data.settings, data.paceStart, tomorrow, data.holds);
  const remaining = Math.max(0, data.activeTotal - started);
  const tomorrowRoom = newInvestorRoom(data.messages, tomorrow, data.settings, tomorrowCap, data.followups);
  const tomorrowNew = Math.min(tomorrowRoom, remaining);
  const lastFirst = [...data.plan].reverse().find((w) => w.newInvestors > 0);

  // Follow-ups due today that Instantly stopped on a "reply" Rupert didn't count as the investor's.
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

  const needs: string[] = [];
  if (stopped.length > 0) {
    const names = stopped.map((m) => `${m.person_name || "Contact"} (${m.fund_name})`).join(", ");
    needs.push(
      `- ${plural(stopped.length, "follow-up")} not sent: Instantly logged a reply and stopped the sequence, but Rupert found no reply from the investor: ${names}. Check the lead in Instantly. ${PORTAL_URL}/admin/clients/${data.clientId}/analytics#who-we-sent-to`,
    );
  }
  if (pending.length > 0) {
    const names = pending.slice(0, 5).map((r) => `${r.fund_name || r.lead_email}${r.label ? ` (${replyLabelText(r.label).toLowerCase()})` : ""}`);
    needs.push(`- ${plural(pending.length, "reply")} to review: ${names.join(", ")}${pending.length > 5 ? "…" : ""}. ${PORTAL_URL}/admin/replies`);
  }
  // Bounces are handled on their own (new address or a Swap); only one with no one left at the fund needs Rupert.
  const bounceLines: string[] = [];
  for (const m of bouncedToday) {
    const b = m.bounce;
    const who = `${m.person_name || "Contact"} (${m.fund_name})`;
    if (b?.action === "new_address") bounceLines.push(`- ${who}: new address ${b.new_email}, first in the next batch.`);
    else if (b?.replaced_by) bounceLines.push(`- ${who}: Swapped: ${b.replaced_by}.`);
    else if (b?.blocked) needs.push(`- ${m.fund_name}'s mail server rejects this inbox: fund set aside. Check the inbox's reputation if it spreads.`);
    else if (b?.note === CLAIM_NOTE) needs.push(`- Bounce at ${m.fund_name}: handling didn't finish; the nightly check retries it. ${PORTAL_URL}/admin/clients/${data.clientId}/analytics#who-we-sent-to`);
    else if (b) needs.push(`- Bounce at ${m.fund_name}: no one else at the fund to Swap in. ${PORTAL_URL}/admin/clients/${data.clientId}/setup`);
    else needs.push(`- Bounce at ${m.fund_name}: not handled yet (the nightly check retries). ${PORTAL_URL}/admin/clients/${data.clientId}/analytics#who-we-sent-to`);
  }

  const lines = [
    `${company}${test ? " (Test Pilot)" : ""} · Week ${data.currentWeek}${data.pausedAt ? " · PAUSED" : ""}`,
    `Today: ${todayStats.sent} sent · ${todayStats.opened} opened · ${plural(todayStats.replies, "reply")} · ${plural(todayStats.bounced, "bounce")}`,
    needs.length ? `Needs you:\n${needs.join("\n")}` : NOTHING_NEEDED,
    ...(bounceLines.length ? [`Bounces, handled:\n${bounceLines.join("\n")}`] : []),
    `Started today: ${startedToday.length} new investor${startedToday.length === 1 ? "" : "s"}${byTier ? ` (${byTier})` : ""}.`,
    `Inbox: ${inbox}.`,
    `So far: ${allTime.sent} sent · ${percent(allTime.sent ? allTime.delivered / allTime.sent : null)} delivered · ${percent(allTime.openRate)} opened · ${plural(allTime.replies, "reply")} · ${plural(allTime.meetings, "meeting")}. ${started} of ${data.activeTotal} investors started${lastFirst && remaining > 0 ? `; first emails done by ${weekLabel(lastFirst.end, lastFirst.end)}` : ""}.`,
    data.pausedAt
      ? "Tomorrow: paused, nothing goes out."
      : `Tomorrow (${weekLabel(tomorrow, tomorrow)}): up to ${tomorrowCap} emails: ${tomorrowCap - tomorrowRoom} follow-ups and ${tomorrowNew} new investor${tomorrowNew === 1 ? "" : "s"}, ${data.settings.from}–${data.settings.to} Eastern.`,
    `Analytics: ${PORTAL_URL}/admin/clients/${data.clientId}/analytics`,
  ];
  const todayCap = paceCap(data.settings, data.paceStart, today, data.holds);
  // What the day was set to deliver: its scheduled emails (a bounced one included), less the places a
  // same-day Swap took over (the Swap fills the bounce's place, it doesn't add one).
  const bouncedIds = new Set(bouncedToday.map((m) => m.id));
  const swapsAddedToday = data.messages.filter(
    (m) => m.replaces_message_id && bouncedIds.has(m.replaces_message_id) && m.pushed_at && firstDayOf(m, data.settings) === today,
  ).length;
  // Follow-ups Instantly stopped can't go out: they're named under "Needs you", not counted as missing.
  const planned = isWeekendDay(today)
    ? 0
    : Math.max(0, todayCap - newInvestorRoom(data.messages, today, data.settings, todayCap, data.followups, data.sendStartDay) - swapsAddedToday - stopped.length);
  // Swaps for today's bounces not added yet, while they can still go out today.
  const pendingSwaps =
    SAME_DAY_SWAP_OVER_CAP && sameDaySwapOpen(Date.now(), data.settings)
      ? data.messages.filter((m) => m.slot === "active" && !m.pushed_at && m.replaces_message_id && bouncedIds.has(m.replaces_message_id) && m.send_check !== "fail").length
      : 0;
  const unhandled = bouncedToday.filter((m) => !m.bounce || m.bounce.note === CLAIM_NOTE).length;
  return { text: lines.join("\n\n"), sent: todayStats.sent, pending: pending.length, bounces: bouncedToday.length, planned, bounced: todayStats.bounced, unhandled, pendingSwaps, stopped: stopped.length, needs: needs.length };
}

async function inboxOf(row: { inbox_email?: unknown }) {
  if (!row.inbox_email) return { text: "not connected", ok: false };
  if (!isInstantlyConfigured()) return { text: String(row.inbox_email), ok: true };
  const account = await getAccount(String(row.inbox_email));
  if (!account.ok) return { text: `${row.inbox_email}, couldn't check (${account.error})`, ok: false };
  const status = typeof account.value.status === "number" ? account.value.status : null;
  return { text: `${row.inbox_email}, ${inboxStatusText(status).toLowerCase()}`, ok: inboxHealthy(status) };
}

/** Whether the client's day looks finished now (not yet emailed today), without checking the inbox. */
export async function dayLooksFinished(supabase: ServiceClient, clientId: string) {
  const { data: row } = await supabase.from("outreach_campaigns").select("day_summary_on").eq("client_id", clientId).maybeSingle();
  const loaded = await loadCampaignData(supabase, clientId);
  if (!loaded.ok || !loaded.value || isWeekendDay(loaded.value.today) || row?.day_summary_on === loaded.value.today) return false;
  const s = summarize(loaded.value, "", false, "");
  return dayFinished({ planned: s.planned, sent: s.sent, bounced: s.bounced, pendingSwaps: s.pendingSwaps });
}

/**
 * Rupert's "Day done" email for one client: once a day, when the day's sending is finished (from the
 * webhook, after a short wait so a last bounce is in), or at the end of the window (the 5pm run) for a
 * day that didn't finish. `force`: send whatever the state (the 5pm run). Claimed on
 * outreach_campaigns.day_summary_on, so it goes once. `softLaunch` (the webhook's kick and the 5pm
 * run only, never Rupert's "send now"): once the day's sending is really over (a finished day's Day
 * done email went now, or the 5pm run after the window closed), the Soft Launch emails due after that
 * day follow (soft-launch-server.ts: Rupert's day-5 check and day-9 gate, the client's summary), each
 * claimed so it goes once. Nothing there can stop or fail the Day done email: errors are logged.
 */
export async function sendClientDaySummary(
  supabase: ServiceClient,
  clientId: string,
  options: { force?: boolean; resend?: boolean; softLaunch?: boolean } = {},
): Promise<{ sent: boolean; reason?: string }> {
  const result = await sendDaySummaryOnly(supabase, clientId, options);
  // A Day done email sent without `force` went because the day finished; with `force` (the 5pm run) the window has closed.
  const dayOver = result.sent || (options.force === true && result.reason === "already sent today");
  if (options.softLaunch && !options.resend && dayOver) {
    try {
      const soft = await afterDayDone(supabase, clientId);
      if (soft.errors.length) console.error(`Soft Launch emails for ${clientId}: ${soft.errors.join("; ")}`);
    } catch (err) {
      console.error(`Soft Launch emails for ${clientId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return result;
}

async function sendDaySummaryOnly(
  supabase: ServiceClient,
  clientId: string,
  options: { force?: boolean; resend?: boolean },
): Promise<{ sent: boolean; reason?: string }> {
  const { data: row } = await supabase
    .from("outreach_campaigns")
    .select("client_id, inbox_email, day_summary_on, live_at")
    .eq("client_id", clientId)
    .maybeSingle();
  if (!row?.live_at) return { sent: false, reason: "not live" };
  const loaded = await loadCampaignData(supabase, clientId);
  if (!loaded.ok) return { sent: false, reason: loaded.error };
  if (!loaded.value) return { sent: false, reason: "not live" };
  const data = loaded.value;
  if (!options.force && isWeekendDay(data.today)) return { sent: false, reason: "weekend" };
  if (row.day_summary_on === data.today && !options.resend) return { sent: false, reason: "already sent today" };
  const { data: client } = await supabase.from("clients").select("company_name, is_test_pilot").eq("id", clientId).maybeSingle();
  const inbox = await inboxOf(row);
  const summary = summarize(data, String(client?.company_name ?? "Client"), Boolean(client?.is_test_pilot), inbox.text);
  if (!options.force && !dayFinished({ planned: summary.planned, sent: summary.sent, bounced: summary.bounced, pendingSwaps: summary.pendingSwaps })) return { sent: false, reason: "not finished" };

  // The claim: one email per client per day (Rupert's "send now" button resends).
  let claim = supabase.from("outreach_campaigns").update({ day_summary_on: data.today }).eq("client_id", clientId);
  if (!options.resend) claim = claim.or(`day_summary_on.is.null,day_summary_on.neq.${data.today}`);
  const { data: claimed } = await claim.select("client_id");
  if (!claimed?.length) return { sent: false, reason: "already sent today" };

  const verdict = dayVerdict({
    planned: summary.planned,
    sent: summary.sent,
    bounced: summary.bounced,
    unhandledBounces: summary.unhandled,
    pendingReplies: summary.pending,
    inboxOk: inbox.ok,
    paused: Boolean(data.pausedAt),
    stopped: summary.stopped,
  });
  const company = String(client?.company_name ?? "Client");
  const stoppedText = summary.stopped ? ` · ${summary.stopped} stopped by Instantly` : "";
  const subject = `Day done · ${company} · ${summary.sent} of ${summary.planned} sent${stoppedText} · ${verdict.allWell ? "All well" : "Needs a look"}`;
  // "Needs you: nothing." under a "Needs a look" verdict reads as a contradiction: point back to the verdict.
  const text = !verdict.allWell && summary.needs === 0 ? summary.text.replace(NOTHING_NEEDED, "Needs you: the line above.") : summary.text;
  const body = [`${verdict.label}.`, text].join("\n\n");
  const email = await sendAdminEmail(subject, body);
  if (!email.ok) await supabase.from("outreach_campaigns").update({ day_summary_on: row.day_summary_on ?? null }).eq("client_id", clientId);
  return { sent: email.ok, reason: email.ok ? undefined : "email failed" };
}

/**
 * The end-of-window run (weekdays, 5pm Eastern): every live client that hasn't had its "Day done"
 * email today gets it now, one email per client, whether or not the day finished (a short day says
 * so). Skipped on weekends unless `force`.
 */
export async function sendDailySummary(
  supabase: ServiceClient,
  { force = false }: { force?: boolean } = {},
): Promise<{ sent: boolean; clients: number; reason?: string; errors: string[] }> {
  const todayEastern = localDate(Date.now(), "America/New_York");
  if (!force && isWeekendDay(todayEastern)) return { sent: false, clients: 0, reason: "weekend", errors: [] };
  const { data: rows, error } = await supabase.from("outreach_campaigns").select("client_id").not("live_at", "is", null);
  if (error) return { sent: false, clients: 0, reason: error.message, errors: [error.message] };
  if (!rows || rows.length === 0) return { sent: false, clients: 0, reason: "nothing live", errors: [] };
  const errors: string[] = [];
  let sent = 0;
  for (const row of rows) {
    const id = String(row.client_id);
    const result = await sendClientDaySummary(supabase, id, { force: true, softLaunch: true }).catch((err) => ({ sent: false, reason: err instanceof Error ? err.message : String(err) }));
    if (result.sent) sent += 1;
    else if (result.reason && result.reason !== "already sent today" && result.reason !== "not live") errors.push(`${id}: ${result.reason}`);
  }
  if (errors.length) await sendAdminEmail("Rupert daily: some day summaries failed", errors.join("\n")).catch(() => undefined);
  return { sent: sent > 0, clients: sent, errors };
}
