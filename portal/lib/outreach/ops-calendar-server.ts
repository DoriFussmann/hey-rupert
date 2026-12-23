import "server-only";
import type { createServiceClient } from "@/lib/supabase/admin";
import { loadCampaignData } from "@/lib/outreach/analytics-server";
import { isApproved } from "@/lib/outreach/core";
import { loadOutreachMessages } from "@/lib/outreach/core-server";
import { EASTERN, asLiveSettings, breakDayText, capForWeek, dayReasonText, dayStatus, localDate, paceCap } from "@/lib/outreach/live";
import {
  MONTHS_AHEAD,
  addMonths,
  calChangeLines,
  checkCalendarEdits,
  clientCells,
  dayTotals,
  lastCalendarDay,
  monthLabel,
  monthOf,
  monthSummary,
  monthWeeks,
  pickMonth,
  type CalClient,
  type CalEdit,
  type DayCount,
  type DayTotal,
  type Month,
  type MonthSummary,
} from "@/lib/outreach/ops-calendar";
import { notifyAdmin } from "@/lib/notify";
import { sendAdminEmail } from "@/lib/email";
import { loadSendDays } from "@/lib/outreach/sending-days-server";
import { sendsOn } from "@/lib/outreach/send-day-guard";
import { targetSendDay } from "@/lib/outreach/presend";
import { forecastDays } from "@/lib/outreach/war-room";

// The operations calendar's data: every live client's month, read as the War Room reads a client
// (its messages and loadCampaignData, which builds the Send Day holds once). Reads only.

type ServiceClient = ReturnType<typeof createServiceClient>;
type Row = Record<string, unknown>;

export type OpsCalendar = {
  generatedAt: string;
  today: string;
  month: Month;
  label: string;
  /** Null: no earlier or later month to show. */
  prev: Month | null;
  next: Month | null;
  weeks: string[][];
  days: string[];
  clients: (CalClient & { summary: MonthSummary; note: string | null })[];
  totals: DayTotal[];
  summary: MonthSummary;
  errors: string[];
};

const diffDays = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);

export async function loadOpsCalendar(supabase: ServiceClient, asked: string | undefined, now: number = Date.now()): Promise<OpsCalendar> {
  const today = localDate(now, EASTERN);
  const [clientsRes, campaignsRes] = await Promise.all([
    supabase.from("clients").select("id, company_name, archived_at, is_test_pilot").is("archived_at", null),
    supabase.from("outreach_campaigns").select("client_id, live_at").not("live_at", "is", null),
  ]);
  const errors = [clientsRes.error?.message, campaignsRes.error?.message].filter((e): e is string => Boolean(e));
  const liveAt = new Map(((campaignsRes.data ?? []) as Row[]).map((r) => [String(r.client_id), String(r.live_at)]));
  const list = ((clientsRes.data ?? []) as Row[])
    .filter((c) => !c.is_test_pilot && liveAt.has(String(c.id)))
    .map((c) => ({ id: String(c.id), company: String(c.company_name ?? "Client") }))
    .sort((a, b) => a.company.localeCompare(b.company));
  // The first listed client's first month (not a Test Pilot's or an archived client's).
  const earliest = list.map((c) => liveAt.get(c.id) as string).sort()[0] ?? null;
  const month = pickMonth(asked, today, earliest ? localDate(earliest, EASTERN) : null);
  const weeks = monthWeeks(month);
  const days = weeks.flat();
  const lastDay = days[days.length - 1];

  const loaded = await Promise.all(
    list.map(async (c) => {
      try {
        const messages = await loadOutreachMessages(supabase, c.id);
        if (!messages.ok) return { c, error: messages.error };
        const data = await loadCampaignData(supabase, c.id, messages.value);
        if (!data.ok) return { c, error: data.error };
        if (!data.value) return { c, error: "live, but no Instantly campaign is linked" };
        return { c, messages: messages.value, data: data.value };
      } catch (err) {
        return { c, error: err instanceof Error ? err.message : String(err) };
      }
    }),
  );

  const clients: OpsCalendar["clients"] = [];
  for (const item of loaded) {
    if ("error" in item) {
      errors.push(`${item.c.company}: ${item.error}`);
      continue;
    }
    try {
      const { c, messages, data } = item;
      const { settings, holds } = data;
      const tz = settings.timezone;
      const sent = new Map<string, DayCount>();
      for (const e of data.events) {
        if (e.event_type !== "email_sent") continue;
        const day = localDate(e.at, tz);
        const count = sent.get(day) ?? { firsts: 0, followups: 0 };
        if ((e.step ?? 1) <= 1) count.firsts += 1;
        else count.followups += 1;
        sent.set(day, count);
      }
      // As the War Room counts them: approved investors not in Instantly yet (a failed check doesn't count).
      const queued = messages.filter((m) => m.slot === "active" && !m.pushed_at && isApproved(m) && m.send_check !== "fail" && !m.fund_stopped_at).length;
      const count = lastDay >= holds.today ? diffDays(holds.today, lastDay) + 1 : 0;
      const forecast = count > 0
        ? forecastDays({ today: holds.today, launchDay: data.launchDay, paceStart: data.paceStart, sendStartDay: data.sendStartDay, settings, followups: data.followups, contacts: messages, queued, nextPushDay: targetSendDay(now, tz), holds, count, followNew: true })
        : [];
      const startDay = data.sendStartDay && data.sendStartDay > data.paceStart ? data.sendStartDay : data.paceStart;
      const full = capForWeek(settings, settings.ramp.length + 1);
      // The pace alone (the day's own cap aside): what a day's own number can only go below, and what colours it.
      const paceOnly = { ...holds, caps: undefined };
      const cells = clientCells({ days, holds, startDay, sent, forecast, pace: { capOf: (day) => paceCap(settings, data.paceStart, day, paceOnly), full }, now });
      const note = holds.pausedUntil
        ? `On a break until ${breakDayText(holds.pausedUntil)}`
        : holds.pausedFrom
          ? "Paused, no return day ahead"
          : null;
      clients.push({ id: c.id, company: c.company, href: `/admin/clients/${c.id}/analytics`, cells, summary: monthSummary(month, cells, holds.today), note });
    } catch (err) {
      errors.push(`${item.c.company}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const totals = dayTotals(days, clients);
  const summary = clients.reduce<MonthSummary>((sum, c) => ({ sent: sum.sent + c.summary.sent, planned: sum.planned + c.summary.planned, sendingDays: 0 }), { sent: 0, planned: 0, sendingDays: 0 });
  summary.sendingDays = totals.filter((t) => monthOf(t.day) === month && t.sending > 0).length;
  const current = monthOf(today);
  const first = earliest ? monthOf(localDate(earliest, EASTERN)) : current;
  return {
    generatedAt: new Date(now).toISOString(),
    today,
    month,
    label: monthLabel(month),
    prev: month > first ? addMonths(month, -1) : null,
    next: month < addMonths(current, MONTHS_AHEAD) ? addMonths(month, 1) : null,
    weeks,
    days,
    clients,
    totals,
    summary,
    errors,
  };
}

// ---------------------------------------------------------------------------
// Saving from the Calendar.

export type CalendarSaveResult = { ok: true; changes: string[]; note?: string } | { ok: false; error: string };

/**
 * Save: checks every change against the rules as they stand now (ops-calendar.ts checkCalendarEdits;
 * any refused change refuses the Save), writes the rows to send_day_choices (the table every sending
 * job reads: the day choice, and the day's own cap), adds an admin notification per client and emails
 * the admin the list. The email and notifications are best effort: the change stands if they fail.
 * Nothing is sent to Instantly here: the Send Day Guard (10:00 UTC, after a day closes for changes at
 * 09:55) pauses an off day and sets a capped day's limit, and the evening push counts both.
 */
export async function saveCalendar(supabase: ServiceClient, input: { edits: CalEdit[]; by: string | null }, now: number = Date.now()): Promise<CalendarSaveResult> {
  const edits = input.edits.filter((e) => typeof e.clientId === "string" && typeof e.day === "string");
  if (!edits.length) return { ok: false, error: "Nothing changed." };
  const ids = Array.from(new Set(edits.map((e) => e.clientId)));
  const [clientsRes, campaignsRes] = await Promise.all([
    supabase.from("clients").select("id, company_name, archived_at, is_test_pilot").is("archived_at", null).in("id", ids),
    supabase.from("outreach_campaigns").select("*").not("live_at", "is", null).in("client_id", ids),
  ]);
  if (clientsRes.error || campaignsRes.error) return { ok: false, error: `Couldn't read the clients (${clientsRes.error?.message ?? campaignsRes.error?.message}), so nothing was saved. Try again.` };
  // The column must be there before a cap can be kept.
  const column = await supabase.from("send_day_choices").select("cap").limit(1);
  if (column.error) return { ok: false, error: "Apply supabase/send_day_caps.sql first: until then nothing can be saved here." };
  const campaigns = new Map(((campaignsRes.data ?? []) as Row[]).map((r) => [String(r.client_id), r]));
  const company = new Map<string, string>();
  const rules = new Map<string, Parameters<typeof checkCalendarEdits>[0]["clients"] extends Map<string, infer V> ? V : never>();
  for (const c of (clientsRes.data ?? []) as Row[]) {
    const id = String(c.id);
    const campaign = campaigns.get(id);
    if (c.is_test_pilot || !campaign) continue;
    const settings = asLiveSettings(campaign.settings);
    const holds = await loadSendDays(supabase, id, { ...campaign, settings }, now);
    if (!holds) continue;
    const startDay = campaign.send_start_day ? String(campaign.send_start_day) : null;
    company.set(id, String(c.company_name ?? "Client"));
    rules.set(id, {
      startDay,
      today: holds.today,
      on: (day) => sendsOn(day, holds.choices.get(day), startDay),
      own: (day) => holds.caps?.get(day) ?? null,
      held: (day) => {
        const status = dayStatus(day, holds, { startDay });
        if (status.reason === "break") return `${dayReasonText(status)}: resume the campaign to send before then.`;
        return holds.pausedFrom && !holds.pausedUntil ? "The campaign is paused: resume it first." : null;
      },
    });
  }
  const checked = checkCalendarEdits({ edits, now, lastDay: lastCalendarDay(localDate(now, EASTERN)), clients: rules });
  if (checked.refused.length) {
    const r = checked.refused[0];
    return { ok: false, error: `${company.get(r.clientId) ?? "A client"}, ${r.day}: ${r.reason} Nothing was saved.` };
  }
  if (!checked.save.length) return { ok: false, error: "Nothing changed: every day is already as set." };
  const at = new Date(now).toISOString();
  const { error } = await supabase
    .from("send_day_choices")
    .upsert(checked.save.map((c) => ({ client_id: c.clientId, day: c.day, sending: c.sending, cap: c.cap, set_by: input.by, set_at: at })), { onConflict: "client_id,day" });
  if (error) return { ok: false, error: `The days couldn't be saved (${error.message}). Nothing changed.` };

  const ordered = [...checked.save].sort((a, b) => (company.get(a.clientId) ?? "").localeCompare(company.get(b.clientId) ?? "") || a.day.localeCompare(b.day));
  const lines = ordered.flatMap((c) => calChangeLines(company.get(c.clientId) ?? "A client", c));
  const notes: string[] = [];
  try {
    await Promise.all(Array.from(new Set(ordered.map((c) => c.clientId))).map((id) => notifyAdmin(supabase, id, "send_days_changed", { email: false })));
  } catch (err) {
    notes.push(`Saved, but the notification couldn't be added (${err instanceof Error ? err.message : String(err)}).`);
  }
  const head = lines.slice(0, 2).join(", ");
  const sent = await sendAdminEmail(
    `Calendar changed: ${head}${lines.length > 2 ? ` and ${lines.length - 2} more` : ""}`,
    [
      "Changed on the War Room's Calendar:",
      "",
      ...lines.map((l) => `- ${l}`),
      "",
      "The Send Day Guard pauses each client's campaigns on its off days at 10:00 UTC and starts them again the next sending day. A day's own email cap is the most Instantly sends that day (never above the pace); what doesn't go waits for the following days.",
    ].join("\n"),
  );
  if (!sent.ok) notes.push(`Saved, but the email to the admin wasn't sent: ${sent.reason}`);
  return { ok: true, changes: lines, ...(notes.length ? { note: notes.join(" ") } : {}) };
}
