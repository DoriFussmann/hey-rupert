import "server-only";
import type { createServiceClient } from "@/lib/supabase/admin";
import { getCampaign, isInstantlyConfigured } from "@/lib/instantly";
import { isApproved } from "@/lib/outreach/core";
import {
  bounceSwaps,
  checkDay,
  dailyVerdict,
  dayPlan,
  lastSendingDays,
  lessonsByClient,
  sentOn,
  stripVerdict,
  type BounceSwap,
  type DailyResult,
  type DayPlan,
  type StripDay,
  type Verdict,
} from "@/lib/outreach/daily-check";
import { offDayFor } from "@/lib/outreach/holidays";
import { EASTERN, addDays, dripQueue, localDate } from "@/lib/outreach/live";
import { activeCampaignIdsOf } from "@/lib/outreach/live-server";
import { readCampaign } from "@/lib/outreach/readiness";
import { loadDayChoices } from "@/lib/outreach/sending-days-server";
import { loadWarRoom, type WarRoomClientData } from "@/lib/outreach/war-room-server";

// The Daily Check's data (rules in daily-check.ts): the War Room's clients and cells, each client's
// day from what is stored (the weekly push's planned days, follow-ups, Rupert's send events, bounces
// and Swaps) and Instantly's daily limit (read-only). Saves one row per client and day in
// daily_checks (when the table exists), so Weekly Readiness can show last week's lessons. Writes
// nothing else and nothing to Instantly.

type ServiceClient = ReturnType<typeof createServiceClient>;

export type DailyRow = {
  id: string;
  company: string;
  href: string;
  plan: DayPlan;
  limit: number | null;
  sent: { sent: number; last: string | null };
  bounces: BounceSwap[];
  inbox: { state: string; value: string; detail: string };
  running: { state: string; value: string; detail: string };
  result: DailyResult;
  off: string | null;
  strip: StripDay[];
};

export type DailyCheck = {
  generatedAt: string;
  today: string;
  day: string;
  isToday: boolean;
  note: string | null;
  rows: DailyRow[];
  /** daily_checks couldn't be read or written (the table isn't there yet): no history. */
  historyNote: string | null;
  errors: string[];
};

/** The lowest daily limit across a client's running campaigns in Instantly; null when any can't be read. */
async function instantlyLimit(campaignIds: string[]): Promise<number | null> {
  if (!isInstantlyConfigured() || campaignIds.length === 0) return null;
  const limits = await Promise.all(
    campaignIds.map(async (id) => {
      const res = await getCampaign(id);
      return res.ok ? readCampaign(res.value)?.dailyLimit ?? null : null;
    }),
  );
  return limits.some((l) => l == null) ? null : Math.min(...(limits as number[]));
}

/** Saved verdicts by client and day (empty when the table isn't there). */
async function savedVerdicts(supabase: ServiceClient, days: string[]): Promise<{ map: Map<string, Verdict>; error: string | null }> {
  const { data, error } = await supabase.from("daily_checks").select("client_id, day, verdict").in("day", days);
  if (error) return { map: new Map(), error: error.message };
  return { map: new Map(((data ?? []) as { client_id: unknown; day: unknown; verdict: unknown }[]).map((r) => [`${r.client_id}|${String(r.day).slice(0, 10)}`, r.verdict as Verdict])), error: null };
}

const HISTORY_NOTE = "History isn't kept yet (apply supabase/daily_checks.sql): the strip's dots come from the numbers only, and Weekly Readiness can't show last week's lessons.";

export async function loadDailyCheck(supabase: ServiceClient, now: number = Date.now()): Promise<DailyCheck> {
  const keep = new Map<string, WarRoomClientData>();
  const room = await loadWarRoom(supabase, now, keep);
  const today = localDate(now, EASTERN);
  const { day, isToday, note } = checkDay(today);
  const ids = room.clients.map((c) => c.id);
  const stripDays = lastSendingDays(isToday ? day : addDays(day, -1), 5);
  const [choices, saved] = await Promise.all([loadDayChoices(supabase, [day], ids), savedVerdicts(supabase, stripDays)]);
  const errors = [...room.errors];

  const rows: DailyRow[] = [];
  for (const c of room.clients) {
    const raw = keep.get(c.id);
    if (!raw) continue;
    try {
      const { messages, data, campaign } = raw;
      const settings = data.settings;
      const contacts = messages.map((m) => ({
        ...m,
        person_name: m.person.name,
        fund_name: m.fund_name,
      }));
      const planFor = (d: string) => dayPlan({ contacts, day: d, settings, followups: data.followups, sendStartDay: data.sendStartDay, paceStart: data.paceStart });
      const plan = planFor(day);
      const off = data.sendStartDay && data.sendStartDay > day ? `Starts ${data.sendStartDay}` : offDayFor(day, choices.get(c.id)?.get(day)) ? "Off today (Weekly Readiness)" : null;
      const limit = off ? null : await instantlyLimit(activeCampaignIdsOf(campaign));
      // For a shortfall's cause: passed and not pushed; second contacts held by the delay.
      const waiting = messages.filter((m) => m.slot === "active" && !m.pushed_at && isApproved(m) && m.send_check !== "fail" && !m.fund_stopped_at);
      const available = dripQueue(messages, { delayDays: settings.wave2_delay_days, releasedEarly: Boolean(campaign.wave2_pushed_at), limit: 0, now }).filter((m) => m.send_check !== "fail");
      const ready = available.filter((m) => m.send_check === "pass").length;
      const heldSeconds = Math.max(0, waiting.length - available.length);
      const sent = isToday ? sentOn(data.events, day, settings.timezone) : { sent: 0, last: null };
      const bounces = isToday ? bounceSwaps(contacts, day, settings) : [];
      const result = dailyVerdict({
        off,
        isToday,
        plan,
        limit,
        sent,
        bounces,
        cells: { running: c.cells.running, inbox: c.cells.inbox, sending: isToday ? c.cells.sending : undefined },
        ready,
        heldSeconds,
      });
      const strip: StripDay[] = stripDays.map((d) => {
        const p = d === day ? plan : planFor(d);
        const s = sentOn(data.events, d, settings.timezone).sent;
        const mine = d === today ? result.verdict : saved.map.get(`${c.id}|${d}`) ?? null;
        return { day: d, planned: p.total, sent: s, verdict: stripVerdict({ planned: Math.min(p.total, p.cap || p.total), sent: s, saved: mine, inProgress: d === today }) };
      });
      rows.push({ id: c.id, company: c.company, href: c.href, plan, limit, sent, bounces, inbox: c.cells.inbox, running: c.cells.running, result, off, strip });
    } catch (err) {
      errors.push(`${c.company}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const order: Record<Verdict, number> = { problem: 0, watch: 1, ok: 2 };
  rows.sort((a, b) => order[a.result.verdict] - order[b.result.verdict] || a.company.localeCompare(b.company));

  // The day's row per client, saved on open and on Refresh (only for today: a weekend's look at Monday isn't Monday's check).
  let historyNote = saved.error ? HISTORY_NOTE : null;
  if (isToday && rows.length && !saved.error) {
    const checkedAt = new Date(now).toISOString();
    const { error } = await supabase.from("daily_checks").upsert(
      rows.map((r) => ({
        client_id: r.id,
        day,
        verdict: r.result.verdict,
        lessons: r.result.lessons,
        data: { label: r.result.label, fixNow: r.result.fixNow, findings: r.result.findings, plan: r.plan, limit: r.limit, sent: r.sent, bounces: r.bounces, off: r.off },
        checked_at: checkedAt,
      })),
      { onConflict: "client_id,day" },
    );
    if (error) historyNote = `${HISTORY_NOTE} (${error.message})`;
  }
  return { generatedAt: new Date(now).toISOString(), today, day, isToday, note, rows, historyNote, errors };
}

/**
 * Weekly Readiness, step 1: the lessons per client from the week before the one being prepared
 * (Monday to Friday before `weekStart`), each once. Empty when the table isn't there.
 */
export async function loadLastWeekLessons(supabase: ServiceClient, weekStart: string): Promise<{ clientId: string; lessons: string[] }[]> {
  const from = addDays(weekStart, -7);
  const to = addDays(weekStart, -3);
  try {
    const { data, error } = await supabase.from("daily_checks").select("client_id, day, lessons").gte("day", from).lte("day", to);
    if (error || !data) return [];
    const byClient = lessonsByClient((data as { client_id: unknown; day: unknown; lessons: unknown }[]).map((r) => ({ clientId: String(r.client_id), day: String(r.day).slice(0, 10), lessons: r.lessons })));
    return Array.from(byClient.entries()).map(([clientId, lessons]) => ({ clientId, lessons }));
  } catch {
    return [];
  }
}
