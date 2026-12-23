import "server-only";
import type { createServiceClient } from "@/lib/supabase/admin";
import { loadCampaignData } from "@/lib/outreach/analytics-server";
import { isApproved } from "@/lib/outreach/core";
import { loadOutreachMessages } from "@/lib/outreach/core-server";
import { EASTERN, breakDayText, capForWeek, localDate, paceCap } from "@/lib/outreach/live";
import { MONTHS_AHEAD, addMonths, clientCells, dayTotals, monthLabel, monthOf, monthSummary, monthWeeks, pickMonth, type CalClient, type DayCount, type DayTotal, type Month, type MonthSummary } from "@/lib/outreach/ops-calendar";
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
      const cells = clientCells({ days, holds, startDay, sent, forecast, pace: { capOf: (day) => paceCap(settings, data.paceStart, day, holds), full } });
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
