import "server-only";
import type { createServiceClient } from "@/lib/supabase/admin";
import { asFlow, honouredChoices } from "@/lib/outreach/readiness-flow";
import { addDays, localDate, paceStartOf, sendDayHolds, type LiveSettings, type SendDayHolds } from "@/lib/outreach/live";
import { SOURCE_BUCKETS } from "@/lib/outreach/source-copy";
import { mergeDayChoices, type ChoiceMap } from "@/lib/outreach/send-day-guard";
import { returnDate } from "@/lib/outreach/evening-email";

// The clients' day choices, as the live jobs read them: a weekday turned off, or a holiday turned
// on, for one client. Two sources, merged (send-day-guard.ts mergeDayChoices; This Week wins):
//   - Weekly Readiness step 3 (readiness_day_overrides): a row counts only while its week has step 3
//     confirmed and its client isn't held out (readiness-flow.ts honouredChoices), so a row left
//     behind by a failed clean-up never pauses anyone.
//   - War Room → This Week (send_day_choices): counts as soon as it is saved.
// Any read error means "no choices" from that source, so the jobs behave exactly as before.
//
// And each client's Send Day holds (live.ts SendDayHolds, CEO 2026-12-10): its day choices, whether
// its campaign is paused now, and the days it actually sent, read once per client per request and
// passed to every pace function.

type ServiceClient = ReturnType<typeof createServiceClient>;
type OverrideRow = { client_id: unknown; day: unknown; week_start: unknown; sending: unknown };

async function honour(supabase: ServiceClient, data: OverrideRow[]): Promise<Map<string, Map<string, boolean>>> {
  const rows = data.map((r) => ({
    clientId: String(r.client_id),
    day: String(r.day).slice(0, 10),
    weekStart: String(r.week_start).slice(0, 10),
    sending: r.sending === true,
  }));
  const weekStarts = Array.from(new Set(rows.map((r) => r.weekStart)));
  const { data: weeks, error: weekError } = await supabase.from("readiness_weeks").select("week_start, confirmed, held").in("week_start", weekStarts);
  if (weekError) return new Map();
  const state = new Map(
    ((weeks ?? []) as { week_start: unknown; confirmed: unknown; held: unknown }[]).map((w) => {
      const flow = asFlow({ confirmed: w.confirmed, held: w.held });
      return [String(w.week_start).slice(0, 10), { step3Confirmed: Boolean(flow.confirmed["3"]), held: flow.held }] as const;
    }),
  );
  return honouredChoices(rows, state);
}

type ChoiceRow = { client_id: unknown; day: unknown; sending: unknown };

/** War Room → This Week's choices (send_day_choices): honoured as soon as saved. A read error (or no table yet): none. */
async function thisWeekRows(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<ChoiceMap> {
  try {
    const { data, error } = await query;
    if (error || !Array.isArray(data)) return new Map();
    const out: ChoiceMap = new Map();
    for (const r of data as ChoiceRow[]) {
      const client = String(r.client_id);
      if (!out.has(client)) out.set(client, new Map());
      out.get(client)!.set(String(r.day).slice(0, 10), r.sending === true);
    }
    return out;
  } catch {
    return new Map();
  }
}

/** Weekly Readiness step 3's honoured choices only (no This Week): client id → day → sending. */
export async function loadStepThreeChoices(supabase: ServiceClient, days: string[], clientIds?: string[]): Promise<ChoiceMap> {
  if (days.length === 0) return new Map();
  try {
    let query = supabase.from("readiness_day_overrides").select("client_id, day, week_start, sending").in("day", days);
    if (clientIds?.length) query = query.in("client_id", clientIds);
    const { data, error } = await query;
    if (error || !data?.length) return new Map();
    return await honour(supabase, data as OverrideRow[]);
  } catch {
    return new Map();
  }
}

/** This Week's choices only: client id → day → sending. */
export async function loadThisWeekChoices(supabase: ServiceClient, days: string[], clientIds?: string[]): Promise<ChoiceMap> {
  if (days.length === 0) return new Map();
  let query = supabase.from("send_day_choices").select("client_id, day, sending").in("day", days);
  if (clientIds?.length) query = query.in("client_id", clientIds);
  return thisWeekRows(query);
}

/**
 * client id → day → sending, as every live job honours them: step 3's honoured choices with This
 * Week's on top (send-day-guard.ts mergeDayChoices). Only the given days (and clients, when given).
 */
export async function loadDayChoices(supabase: ServiceClient, days: string[], clientIds?: string[]): Promise<Map<string, Map<string, boolean>>> {
  if (days.length === 0) return new Map();
  const [stepThree, thisWeek] = await Promise.all([loadStepThreeChoices(supabase, days, clientIds), loadThisWeekChoices(supabase, days, clientIds)]);
  return mergeDayChoices(stepThree, thisWeek);
}

/** One client's honoured choices (step 3 and This Week, merged) from `from` to `to` (inclusive). A read error: none from that source. */
export async function loadDayChoicesBetween(supabase: ServiceClient, clientId: string, from: string, to: string): Promise<Map<string, boolean>> {
  const stepThree = (async (): Promise<ChoiceMap> => {
    try {
      const { data, error } = await supabase.from("readiness_day_overrides").select("client_id, day, week_start, sending").eq("client_id", clientId).gte("day", from).lte("day", to);
      if (error || !data?.length) return new Map();
      return await honour(supabase, data as OverrideRow[]);
    } catch {
      return new Map();
    }
  })();
  const thisWeek = thisWeekRows(supabase.from("send_day_choices").select("client_id, day, sending").eq("client_id", clientId).gte("day", from).lte("day", to));
  const [a, b] = await Promise.all([stepThree, thisWeek]);
  return mergeDayChoices(a, b).get(clientId) ?? new Map();
}

/**
 * One client's own email caps by day (send_day_choices.cap, set in the War Room's Calendar) from
 * `from` to `to`. A separate read from the choices on purpose: a read error here (or the column not
 * applied yet) loses no day choice. Null: the caps couldn't be read (the holds say so: capsUnread).
 */
export async function loadDayCapsBetween(supabase: ServiceClient, clientId: string, from: string, to: string): Promise<Map<string, number> | null> {
  const out = new Map<string, number>();
  try {
    const { data, error } = await supabase.from("send_day_choices").select("day, cap").eq("client_id", clientId).gte("day", from).lte("day", to).not("cap", "is", null);
    if (error || !Array.isArray(data)) return null;
    for (const r of data as { day: unknown; cap: unknown }[]) {
      const cap = Number(r.cap);
      if (Number.isInteger(cap) && cap >= 1) out.set(String(r.day).slice(0, 10), cap);
    }
  } catch {
    return null;
  }
  return out;
}

/** How far ahead the day choices and caps are read: the War Room's Calendar sets them up to two months ahead (ops-calendar.ts MONTHS_AHEAD). */
export const CHOICES_AHEAD_DAYS = 100;

/** The campaign row fields the holds need (any of the campaign-id fields and holiday_paused_at may be missing: then they are read). */
export type SendDayRow = {
  live_at?: unknown;
  send_start_day?: unknown;
  settings: LiveSettings;
  paused_at?: unknown;
  /** The notes a paused campaign's return day is read from ("Back Jan 4"). Missing while paused: they are read. */
  stop_note?: unknown;
  plan_note?: unknown;
  holiday_paused_at?: unknown;
  instantly_campaign_id?: unknown;
  instantly_campaign_ids?: unknown;
  group_campaigns?: unknown;
};

/** Every Instantly campaign of the row (live-server.ts campaignIdsOf, without importing it: that module imports this one). */
function campaignIds(row: { instantly_campaign_id?: unknown; instantly_campaign_ids?: unknown; group_campaigns?: unknown }) {
  const groups = row.group_campaigns && typeof row.group_campaigns === "object" ? (row.group_campaigns as Record<string, { id?: unknown } | undefined>) : {};
  const ids = [
    ...(Array.isArray(row.instantly_campaign_ids) ? row.instantly_campaign_ids.map(String) : []),
    ...SOURCE_BUCKETS.map((bucket) => groups[bucket]?.id).filter((id): id is string => typeof id === "string" && Boolean(id)),
    ...(row.instantly_campaign_id ? [String(row.instantly_campaign_id)] : []),
  ];
  return Array.from(new Set(ids.filter(Boolean)));
}

/**
 * The day a paused campaign is due back, as the evening email reads it: the first exact date in the
 * War Room plan note, then the stop note ("Back Jan 4, 2027"). Null: not paused, no date, or only a month.
 */
export function backDayOf(row: { paused_at?: unknown; stop_note?: unknown; plan_note?: unknown }, timezone: string): string | null {
  if (!row.paused_at) return null;
  const note = (v: unknown) => (typeof v === "string" ? v : null);
  const back = returnDate([note(row.plan_note), note(row.stop_note)], localDate(String(row.paused_at), timezone));
  return back?.exact ? back.day : null;
}

/** One page of sends is plenty: 1,000 emails is 33 Send Days at full pace, well past the Soft Launch and its grace. */
const SENT_PAGE = 1000;

/**
 * A client's Send Day holds, read once: its day choices from the first sending day to five weeks
 * ahead, and the times of its `email_sent` events (its own campaigns only, never a test send) since
 * then. Null: not live (no first sending day): the calendar rule applies, as before launch. A failed
 * read of the sends gives holds with no past Send Day (live.ts isSendDay): the Soft Launch is never
 * ended early, nor the pace raised, by a read error.
 */
export async function loadSendDays(supabase: ServiceClient, clientId: string, row: SendDayRow, now = Date.now()): Promise<SendDayHolds | null> {
  const settings = row.settings;
  const start = paceStartOf({ liveAt: row.live_at ? String(row.live_at) : null, sendStartDay: row.send_start_day ? String(row.send_start_day) : null, settings });
  if (!start) return null;
  let full: SendDayRow = row;
  const notesMissing = Boolean(row.paused_at) && !("stop_note" in row && "plan_note" in row);
  if (!("group_campaigns" in row) || !("holiday_paused_at" in row) || notesMissing) {
    const { data, error } = await supabase
      .from("outreach_campaigns")
      .select("holiday_paused_at, instantly_campaign_id, instantly_campaign_ids, group_campaigns, stop_note, plan_note")
      .eq("client_id", clientId)
      .maybeSingle();
    if (error) return sendDayHolds({ now, settings, pausedAt: row.paused_at ? String(row.paused_at) : null, sentAt: null });
    full = { ...row, ...(data ?? {}) };
  }
  const today = localDate(now, settings.timezone);
  const ids = campaignIds(full);
  const [choices, caps, sent] = await Promise.all([
    loadDayChoicesBetween(supabase, clientId, start, addDays(today, CHOICES_AHEAD_DAYS)),
    // From the first sending day: a past capped day keeps its cap (what it was held to, and what still waits from it).
    loadDayCapsBetween(supabase, clientId, start, addDays(today, CHOICES_AHEAD_DAYS)),
    ids.length === 0
      ? Promise.resolve({ at: [] as string[], complete: true })
      : (async () => {
          try {
            const { data, error } = await supabase
              .from("outreach_events")
              .select("received_at")
              .eq("client_id", clientId)
              .eq("event_type", "email_sent")
              .in("instantly_campaign_id", ids)
              // A day's margin for the time zone: localDate decides the day.
              .gte("received_at", `${addDays(start, -1)}T00:00:00Z`)
              .order("received_at", { ascending: true })
              .limit(SENT_PAGE);
            if (error) return null;
            const at = ((data ?? []) as { received_at: unknown }[]).map((r) => String(r.received_at));
            return { at, complete: at.length < SENT_PAGE };
          } catch {
            return null;
          }
        })(),
  ]);
  return sendDayHolds({
    now,
    settings,
    pausedAt: full.paused_at ? String(full.paused_at) : null,
    backDay: backDayOf(full, settings.timezone),
    holidayPausedAt: full.holiday_paused_at ? String(full.holiday_paused_at) : null,
    choices,
    caps,
    capsUnread: caps === null,
    sentAt: sent ? sent.at : null,
    complete: sent ? sent.complete : true,
  });
}
