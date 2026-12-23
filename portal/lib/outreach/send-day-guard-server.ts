import "server-only";
import type { createServiceClient } from "@/lib/supabase/admin";
import { sendAdminEmail } from "@/lib/email";
import { notifyAdmin } from "@/lib/notify";
import { loadCampaignData } from "@/lib/outreach/analytics-server";
import { isApproved } from "@/lib/outreach/core";
import { loadOutreachMessages } from "@/lib/outreach/core-server";
import { EASTERN, addDays, asLiveSettings, dripQueue, localDate } from "@/lib/outreach/live";
import { targetSendDay } from "@/lib/outreach/presend";
import { dayLabel, weekPlan } from "@/lib/outreach/readiness";
import { dayTooLate, sendingOnFrom } from "@/lib/outreach/readiness-flow";
import {
  baseWeekStart,
  cellLock,
  changeEmail,
  changeLine,
  checkEdits,
  dayReason,
  mergeClientChoices,
  nextSendingDay,
  sendsOn,
  heldOn,
  weekdaysOf,
  type ChoiceSource,
  type SendDayEdit,
} from "@/lib/outreach/send-day-guard";
import { loadStepThreeChoices, loadThisWeekChoices } from "@/lib/outreach/sending-days-server";

// War Room → This Week (CEO 2026-12-11): every live client's Monday to Friday for this week or next,
// each day on or off, with the day's planned emails (Weekly Readiness's plan: weekPlan). Submit writes
// send_day_choices, which every live job honours at once (sending-days-server.ts loadDayChoices), and
// tells the admin (notification and email). Rules in send-day-guard.ts. Changes nothing in Instantly
// itself: the Send Day Guard pauses and starts the campaigns at 10:00 UTC, as for a holiday.

type ServiceClient = ReturnType<typeof createServiceClient>;
type Row = Record<string, unknown>;
const s = (v: unknown) => (v == null || v === "" ? null : String(v));

export type WeekCell = {
  day: string;
  /** What is saved now: the client sends that day. */
  sending: boolean;
  source: ChoiceSource;
  /** "Christmas Day", "Off (This Week)", "Before the start", …; null for an ordinary sending day. */
  reason: string | null;
  /** Null: can be changed now. Otherwise why not. */
  lock: string | null;
  /** The day's planned emails while it sends (Weekly Readiness's plan): new leads, follow-ups, the day's cap. */
  planned: { fresh: number; followups: number; total: number; cap: number } | null;
  /** First emails already loaded in Instantly for the day, and follow-ups due: what pausing the day moves on. */
  loaded: number;
  followupsDue: number;
  /** The evening push for the day has run (it loads the day's leads; an off day got none). */
  pushRan: boolean;
};

export type WeekRow = {
  id: string;
  company: string;
  href: string;
  startDay: string | null;
  /** The campaign is stopped (paused by Rupert or the client): nothing sends whatever the days say. */
  stopped: boolean;
  cells: WeekCell[];
  /** The client's first sending day after Friday (for "move to … and after"). */
  nextAfterWeek: string | null;
};

export type ThisWeek = {
  generatedAt: string;
  today: string;
  weekStart: string;
  which: "this" | "next";
  days: string[];
  rows: WeekRow[];
  /** send_day_choices can't be read (not applied yet): nothing can be saved. */
  tableNote: string | null;
  errors: string[];
};

const TABLE_NOTE = "Apply supabase/send_day_choices.sql first: until then nothing can be saved here.";

async function tableReady(supabase: ServiceClient): Promise<string | null> {
  try {
    const { error } = await supabase.from("send_day_choices").select("client_id").limit(1);
    return error ? `${TABLE_NOTE} (${error.message})` : null;
  } catch (err) {
    return `${TABLE_NOTE} (${err instanceof Error ? err.message : String(err)})`;
  }
}

/** The War Room's clients: not archived, not Test Pilot, live. With their campaign rows. */
async function liveClients(supabase: ServiceClient, only?: string[]) {
  const [clientsRes, campaignsRes] = await Promise.all([
    supabase.from("clients").select("id, company_name, archived_at, is_test_pilot").is("archived_at", null),
    supabase.from("outreach_campaigns").select("*").not("live_at", "is", null),
  ]);
  const errors = [clientsRes.error?.message, campaignsRes.error?.message].filter((e): e is string => Boolean(e));
  const campaigns = new Map(((campaignsRes.data ?? []) as Row[]).map((r) => [String(r.client_id), r]));
  const clients = ((clientsRes.data ?? []) as Row[])
    .filter((c) => !c.is_test_pilot && campaigns.has(String(c.id)) && (!only || only.includes(String(c.id))))
    .map((c) => ({ id: String(c.id), company: String(c.company_name ?? "Client"), campaign: campaigns.get(String(c.id))! }));
  return { clients, errors };
}

const record = (m: Map<string, boolean> | undefined) => (m && m.size ? Object.fromEntries(m) : undefined);

export function weekStartFor(which: "this" | "next", now: number) {
  const base = baseWeekStart(localDate(now, EASTERN));
  return which === "next" ? addDays(base, 7) : base;
}

export async function loadThisWeek(supabase: ServiceClient, which: "this" | "next", now: number = Date.now()): Promise<ThisWeek> {
  const today = localDate(now, EASTERN);
  const weekStart = weekStartFor(which, now);
  const days = weekdaysOf(weekStart);
  const { clients, errors } = await liveClients(supabase);
  const ids = clients.map((c) => c.id);
  const [stepThree, thisWeek, tableNote, loaded] = await Promise.all([
    loadStepThreeChoices(supabase, days, ids),
    loadThisWeekChoices(supabase, days, ids),
    tableReady(supabase),
    Promise.all(
      clients.map(async (c) => {
        const messages = await loadOutreachMessages(supabase, c.id);
        if (!messages.ok) return { c, error: messages.error };
        const data = await loadCampaignData(supabase, c.id, messages.value);
        if (!data.ok) return { c, error: data.error };
        if (!data.value) return { c, error: "live, but no Instantly campaign is linked" };
        return { c, messages: messages.value, data: data.value };
      }),
    ),
  ]);

  const rows: WeekRow[] = [];
  for (const item of loaded) {
    if ("error" in item) {
      errors.push(`${item.c.company}: ${item.error}`);
      continue;
    }
    try {
      const { c, messages: m, data: d } = item;
      const settings = d.settings;
      const startDay = d.sendStartDay;
      const mine3 = record(stepThree.get(c.id));
      const mineTW = record(thisWeek.get(c.id));
      const merged = mergeClientChoices(mine3, mineTW);
      const stopped = Boolean(c.campaign.paused_at);
      // The same numbers as Weekly Readiness (readiness-server.ts contextFor): waiting, and what the queue can give.
      const waiting = m.filter((x) => x.slot === "active" && !x.pushed_at && isApproved(x) && x.send_check !== "fail" && !x.fund_stopped_at).length;
      const available = dripQueue(m, { delayDays: settings.wave2_delay_days, releasedEarly: Boolean(c.campaign.wave2_pushed_at), limit: 0 }).filter((x) => x.send_check !== "fail").length;
      const base = {
        weekStart,
        launchDay: d.launchDay,
        paceStart: d.paceStart,
        sendStartDay: startDay,
        settings,
        followups: d.followups,
        contacts: m,
        nextPushDay: targetSendDay(now, settings.timezone),
        holds: d.holds,
      };
      const plan = weekPlan({ ...base, waiting, available, paused: stopped, sendingOn: sendingOnFrom(merged) });
      // Every weekday sending: what is loaded and due on a day that is off (what pausing it moves on).
      // (Today held by the guard for an off day counts as sending here too: the note says what the off day moves.)
      const every = weekPlan({ ...base, holds: d.holds.heldToday && !stopped ? { ...d.holds, heldToday: null } : d.holds, waiting: 0, sendingOn: () => true });
      const clientToday = localDate(now, settings.timezone);
      const offToday = !sendsOn(clientToday, merged?.[clientToday], startDay);
      const cells: WeekCell[] = days.map((day, i) => {
        const p = plan.days[i];
        const e = every.days[i];
        const source: ChoiceSource = mineTW?.[day] !== undefined ? "this-week" : mine3?.[day] !== undefined ? "readiness" : "default";
        const sending = sendsOn(day, merged?.[day], startDay);
        // A break (or a pause today) holds the day whatever the choice: say so, and the plan shows nothing for it.
        const held = sending ? heldOn(day, merged?.[day], startDay, d.holds) : null;
        return {
          day,
          sending,
          source,
          reason: held ?? dayReason({ day, sending, source, startDay }),
          lock: cellLock({ day, now, startDay, today: clientToday, offToday }),
          planned: sending && p.sending ? { fresh: p.loaded + p.fits, followups: p.followups, total: p.loaded + p.fits + p.followups, cap: p.cap } : null,
          loaded: e.loaded,
          followupsDue: e.followups,
          pushRan: dayTooLate(day, now, settings),
        };
      });
      const friday = days[4];
      const nextAfterWeek = nextSendingDay(friday, (day) => sendsOn(day, d.holds.choices.get(day), startDay) && !heldOn(day, d.holds.choices.get(day), startDay, d.holds));
      rows.push({ id: c.id, company: c.company, href: `/admin/clients/${c.id}/setup`, startDay, stopped, cells, nextAfterWeek });
    } catch (err) {
      errors.push(`${item.c.company}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  rows.sort((a, b) => a.company.localeCompare(b.company));
  return { generatedAt: new Date(now).toISOString(), today, weekStart, which, days, rows, tableNote, errors };
}

export type SaveResult = { ok: true; changes: string[]; note?: string } | { ok: false; error: string };

/**
 * Submit: checks every edit against the rules as they stand now (send-day-guard.ts checkEdits; any
 * refused edit refuses the Submit, so a stale page saves nothing), writes the changes to
 * send_day_choices, adds an admin notification per client and emails the admin the list. The email
 * and notifications are best effort: the change stands if they fail.
 */
export async function saveSendDays(supabase: ServiceClient, input: { weekStart: string; edits: SendDayEdit[]; by: string | null }, now: number = Date.now()): Promise<SaveResult> {
  const allowed = [weekStartFor("this", now), weekStartFor("next", now)];
  if (!allowed.includes(input.weekStart)) return { ok: false, error: "That week can't be changed here any more: reload the page." };
  const days = weekdaysOf(input.weekStart);
  const edits = input.edits.filter((e) => typeof e.clientId === "string" && typeof e.day === "string" && typeof e.sending === "boolean");
  if (!edits.length) return { ok: false, error: "Nothing changed." };
  const table = await tableReady(supabase);
  if (table) return { ok: false, error: table };
  const ids = Array.from(new Set(edits.map((e) => e.clientId)));
  const { clients, errors } = await liveClients(supabase, ids);
  if (errors.length) return { ok: false, error: `Couldn't read the clients (${errors.join("; ")}), so nothing was saved. Try again.` };
  const [stepThree, thisWeek] = await Promise.all([loadStepThreeChoices(supabase, days, ids), loadThisWeekChoices(supabase, days, ids)]);
  const byId = new Map(clients.map((c) => [c.id, c]));
  const rules = new Map(
    clients.map((c) => {
      const settings = asLiveSettings(c.campaign.settings);
      const startDay = s(c.campaign.send_start_day);
      const merged = mergeClientChoices(record(stepThree.get(c.id)), record(thisWeek.get(c.id)));
      const clientToday = localDate(now, settings.timezone);
      return [
        c.id,
        {
          startDay,
          today: clientToday,
          current: (day: string) => sendsOn(day, merged?.[day], startDay),
        },
      ] as const;
    }),
  );
  const checked = checkEdits({ edits, now, days, today: (id) => rules.get(id)?.today ?? localDate(now, EASTERN), clients: rules });
  if (checked.refused.length) {
    const r = checked.refused[0];
    return { ok: false, error: `${byId.get(r.clientId)?.company ?? "A client"}, ${dayLabel(r.day)}: ${r.reason} Nothing was saved; reload the page.` };
  }
  if (!checked.save.length) return { ok: false, error: "Nothing changed: every day is already as chosen." };
  const at = new Date(now).toISOString();
  const { error } = await supabase
    .from("send_day_choices")
    .upsert(checked.save.map((c) => ({ client_id: c.clientId, day: c.day, sending: c.sending, set_by: input.by, set_at: at })), { onConflict: "client_id,day" });
  if (error) return { ok: false, error: `The days couldn't be saved (${error.message}). Nothing changed.` };

  const ordered = [...checked.save].sort((a, b) => (byId.get(a.clientId)?.company ?? "").localeCompare(byId.get(b.clientId)?.company ?? "") || a.day.localeCompare(b.day));
  const lines = ordered.map((c) => changeLine(byId.get(c.clientId)?.company ?? "A client", c));
  const extra: string[] = [];
  // A week Weekly Readiness planned (step 4 on) but hasn't pushed yet was planned with the old days.
  try {
    const [{ data: week }, { data: pushed }] = await Promise.all([
      supabase.from("readiness_weeks").select("confirmed").eq("week_start", input.weekStart).maybeSingle(),
      supabase.from("readiness_pushes").select("client_id").eq("week_start", input.weekStart).gt("pushed_count", 0).limit(1),
    ]);
    const confirmed = (week?.confirmed ?? {}) as Record<string, unknown>;
    if (confirmed["4"] && !pushed?.length) extra.push(`Weekly Readiness for the week of ${dayLabel(input.weekStart)} was planned with the old days and isn't pushed yet: re-do it from step 4 so the push matches.`);
  } catch {
    // Only a hint: never fails the save.
  }
  const notes: string[] = [...extra];
  try {
    await Promise.all(Array.from(new Set(ordered.map((c) => c.clientId))).map((id) => notifyAdmin(supabase, id, "send_days_changed", { email: false })));
  } catch (err) {
    notes.push(`Saved, but the notification couldn't be added (${err instanceof Error ? err.message : String(err)}).`);
  }
  const mail = changeEmail(lines, extra);
  const sent = await sendAdminEmail(mail.subject, mail.text);
  if (!sent.ok) notes.push(`Saved, but the email to the admin wasn't sent: ${sent.reason}`);
  return { ok: true, changes: lines, ...(notes.length ? { note: notes.join(" ") } : {}) };
}
