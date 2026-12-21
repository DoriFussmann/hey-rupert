import "server-only";
import type { createServiceClient } from "@/lib/supabase/admin";
import { getCampaign, isInstantlyConfigured } from "@/lib/instantly";
import { isApproved } from "@/lib/outreach/core";
import {
  bounceSwaps,
  checkDay,
  dailyVerdict,
  daySplit,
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
import { EASTERN, addDays, clockIn, dripQueue, localDate } from "@/lib/outreach/live";
import { activeCampaignIdsOf } from "@/lib/outreach/live-server";
import { readCampaign } from "@/lib/outreach/readiness";
import { loadDayChoices } from "@/lib/outreach/sending-days-server";
import { loadBlockedDomains } from "@/lib/outreach/firm-block-server";
import { loadWarRoom, type WarRoomClient, type WarRoomClientData } from "@/lib/outreach/war-room-server";

// The Daily Check's data (rules in daily-check.ts): the War Room's clients and cells, each client's
// day from what is stored (the weekly push's planned days, follow-ups, Rupert's send events, bounces
// and Swaps) and Instantly's daily limit (read-only). Saves one row per client and day in
// daily_checks (when the table exists), so Weekly Readiness can show last week's lessons. Run by the
// evening email (daily-summary-server.ts); the page it was made for is gone. Writes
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
  /** The day's sends split, with that day's opens and bounces (zero when the day isn't today). */
  split: { firsts: number; followups: number; opened: number; bounced: number };
  /** The client's sending window ("09:00"–"17:00", its time zone) and whether it has closed for the day. */
  window: { from: string; to: string; closed: boolean };
  /** The next sending day after `day` (the War Room's week). */
  next: WarRoomClient["nextDay"];
  planNote: string | null;
  remaining: number;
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

/** How long one client's limit read may take before it counts as unread (the page has 60 s in all). */
const LIMIT_READ_MS = 8_000;

const withTimeout = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out")), ms))]);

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

/** Saved verdicts (and when they were saved) by client and day (empty when the table isn't there). */
async function savedVerdicts(supabase: ServiceClient, days: string[]): Promise<{ map: Map<string, { verdict: Verdict; checkedAt: string | null }>; error: string | null }> {
  const { data, error } = await supabase.from("daily_checks").select("client_id, day, verdict, checked_at").in("day", days);
  if (error) return { map: new Map(), error: error.message };
  const rows = (data ?? []) as { client_id: unknown; day: unknown; verdict: unknown; checked_at: unknown }[];
  return { map: new Map(rows.map((r) => [`${r.client_id}|${String(r.day).slice(0, 10)}`, { verdict: r.verdict as Verdict, checkedAt: r.checked_at ? String(r.checked_at) : null }])), error: null };
}

const mondayOf = (day: string) => addDays(day, -((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7));

/**
 * The weeks' stored plans for new leads per day: Weekly Readiness step 17's `plannedByDay`
 * (weekly_readiness.steps.s17.data.plannedByDay, written by the push since 2026-12-08), per client
 * and week. A client held out of a week, or a week pushed before that field, has no plan.
 */
async function weeklyPlans(supabase: ServiceClient, weeks: string[]): Promise<Map<string, Record<string, number>>> {
  const out = new Map<string, Record<string, number>>();
  const [{ data: rows }, { data: flows }] = await Promise.all([
    supabase.from("weekly_readiness").select("client_id, week_start, steps").in("week_start", weeks),
    supabase.from("readiness_weeks").select("week_start, held").in("week_start", weeks),
  ]);
  const held = new Map(((flows ?? []) as { week_start: unknown; held: unknown }[]).map((f) => [String(f.week_start).slice(0, 10), Array.isArray(f.held) ? (f.held as unknown[]).map(String) : []]));
  for (const r of (rows ?? []) as { client_id: unknown; week_start: unknown; steps: unknown }[]) {
    const week = String(r.week_start).slice(0, 10);
    if (held.get(week)?.includes(String(r.client_id))) continue;
    const s17 = (r.steps as Record<string, { data?: { plannedByDay?: unknown } } | undefined> | null)?.s17;
    const by = s17?.data?.plannedByDay;
    if (!by || typeof by !== "object") continue;
    const clean: Record<string, number> = {};
    for (const [d, n] of Object.entries(by as Record<string, unknown>)) if (typeof n === "number" && Number.isFinite(n)) clean[d] = n;
    out.set(`${r.client_id}|${week}`, clean);
  }
  return out;
}

/** Test Pilot clients (never saved, never in the lessons). */
async function testPilots(supabase: ServiceClient): Promise<Set<string>> {
  const { data } = await supabase.from("clients").select("id").eq("is_test_pilot", true);
  return new Set(((data ?? []) as { id: unknown }[]).map((r) => String(r.id)));
}

const HISTORY_NOTE = "History isn't kept yet (apply supabase/daily_checks.sql): the strip's dots come from the numbers only, and Weekly Readiness can't show last week's lessons.";

/**
 * The Daily Check for every live client (the evening email, since the page went on 2026-12-11).
 * `testPilots`: include Test Pilot clients (never saved). `keep`: filled with each client's loaded data.
 */
export async function loadDailyCheck(
  supabase: ServiceClient,
  now: number = Date.now(),
  /** `forceToday`: check today even on a federal holiday (some client sends on it; the rest are off by offDayFor). */
  options: { testPilots?: boolean; keep?: Map<string, WarRoomClientData>; forceToday?: boolean } = {},
): Promise<DailyCheck> {
  const keep = options.keep ?? new Map<string, WarRoomClientData>();
  const room = await loadWarRoom(supabase, now, keep, undefined, { testPilots: options.testPilots });
  const today = localDate(now, EASTERN);
  const { day, isToday, note } = options.forceToday ? { day: today, isToday: true, note: null } : checkDay(today);
  const ids = room.clients.map((c) => c.id);
  const stripDays = lastSendingDays(isToday ? day : addDays(day, -1), 5);
  const weeks = Array.from(new Set([day, ...stripDays].map(mondayOf)));
  // Every client's Instantly limit up front, at once, each given LIMIT_READ_MS (a slow Instantly reads as "unread", not a timeout of the page).
  const [choices, saved, plans, pilots, limitReads, firmBlock] = await Promise.all([
    loadDayChoices(supabase, [day], ids),
    savedVerdicts(supabase, stripDays),
    weeklyPlans(supabase, weeks),
    testPilots(supabase),
    Promise.allSettled(room.clients.map((c) => withTimeout(instantlyLimit(activeCampaignIdsOf(keep.get(c.id)?.campaign ?? {})), LIMIT_READ_MS))),
    // Domains refusing our senders: a bounce there closes the fund (no Swap can arrive). Empty when unreadable.
    isToday ? loadBlockedDomains(supabase) : Promise.resolve({ blocked: new Set<string>() }),
  ]);
  const blockedDomains = firmBlock.blocked;
  const limits = new Map(room.clients.map((c, i) => [c.id, limitReads[i].status === "fulfilled" ? (limitReads[i] as PromiseFulfilledResult<number | null>).value : null]));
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
        email: m.person.email,
      }));
      const planFor = (d: string) => dayPlan({ contacts, day: d, settings, followups: data.followups, sendStartDay: data.sendStartDay, paceStart: data.paceStart, holds: data.holds, weeklyPlan: plans.get(`${c.id}|${mondayOf(d)}`)?.[d] ?? null });
      const plan = planFor(day);
      // Paused before the day: nothing is meant to go, so no findings, no lesson and no row (a pause during the day keeps its check).
      const pausedBefore = Boolean(data.pausedAt) && localDate(data.pausedAt as string, settings.timezone) < day;
      const off = pausedBefore ? "Paused" : data.sendStartDay && data.sendStartDay > day ? `Starts ${data.sendStartDay}` : offDayFor(day, choices.get(c.id)?.get(day)) ? "Off today (day turned off)" : null;
      const limit = limits.get(c.id) ?? null;
      // For a shortfall's cause: passed and not pushed; second contacts held by the delay.
      const waiting = messages.filter((m) => m.slot === "active" && !m.pushed_at && isApproved(m) && m.send_check !== "fail" && !m.fund_stopped_at);
      const available = dripQueue(messages, { delayDays: settings.wave2_delay_days, releasedEarly: Boolean(campaign.wave2_pushed_at), limit: 0, now }).filter((m) => m.send_check !== "fail");
      const ready = available.filter((m) => m.send_check === "pass").length;
      const heldSeconds = Math.max(0, waiting.length - available.length);
      const sent = isToday ? sentOn(data.events, day, settings.timezone) : { sent: 0, last: null };
      const bounces = isToday ? bounceSwaps(contacts, day, settings, blockedDomains) : [];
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
        const stored = saved.map.get(`${c.id}|${d}`) ?? null;
        const mine = d === today ? result.verdict : stored?.verdict ?? null;
        return { day: d, planned: p.total, sent: s, checkedAt: stored?.checkedAt ?? null, verdict: stripVerdict({ planned: Math.min(p.total, p.cap || p.total), sent: s, saved: mine, inProgress: d === today }) };
      });
      const split = isToday ? daySplit(data.events, day, settings.timezone) : { firsts: 0, followups: 0, opened: 0, bounced: 0 };
      const window = { from: settings.from, to: settings.to, closed: isToday && clockIn(now, settings.timezone) >= settings.to };
      const next = c.nextDay;
      rows.push({ id: c.id, company: c.company, href: c.href, plan, limit, sent, bounces, inbox: c.cells.inbox, running: c.cells.running, result, off, strip, split, window, next, planNote: c.planNote, remaining: c.remaining });
    } catch (err) {
      errors.push(`${c.company}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const order: Record<Verdict, number> = { problem: 0, watch: 1, ok: 2 };
  rows.sort((a, b) => order[a.result.verdict] - order[b.result.verdict] || a.company.localeCompare(b.company));

  // The day's row per client, saved at each run (the evening email; only for today: a weekend's look at Monday isn't Monday's check).
  let historyNote = saved.error ? HISTORY_NOTE : null;
  // Not saved: a Test Pilot client, an off day, or a client Instantly couldn't be read for (no false history or lesson).
  const toSave = rows.filter((r) => !pilots.has(r.id) && !r.off && !r.result.unreadable);
  if (isToday && toSave.length && !saved.error) {
    const checkedAt = new Date(now).toISOString();
    const { error } = await supabase.from("daily_checks").upsert(
      toSave.map((r) => ({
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
    const pilots = await testPilots(supabase);
    const byClient = lessonsByClient((data as { client_id: unknown; day: unknown; lessons: unknown }[]).filter((r) => !pilots.has(String(r.client_id))).map((r) => ({ clientId: String(r.client_id), day: String(r.day).slice(0, 10), lessons: r.lessons })));
    return Array.from(byClient.entries()).map(([clientId, lessons]) => ({ clientId, lessons }));
  } catch {
    return [];
  }
}
