"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { previewClientSummary, releaseAndGoLive, saveNote, undoGoLive, undoSummary } from "@/lib/outreach/soft-launch-server";
import { saveCalendar } from "@/lib/outreach/ops-calendar-server";
import type { CalEdit } from "@/lib/outreach/ops-calendar";
import { saveSendDays } from "@/lib/outreach/send-day-guard-server";
import { clearAttention, restoreAttention } from "@/lib/outreach/war-room-cleared-server";
import { demoRefusal } from "@/lib/demo-server";
import { createServiceClient } from "@/lib/supabase/admin";

type ActionResult = { ok: true } | { ok: false; error: string };

const LEVELS = new Set(["now", "watch", "soon"]);
const MAX = 500;
const text = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : "");

/** Clears "Needs attention" lines: they leave the list and the headline until their condition changes. */
export async function clearAttentionAction(items: { key: string; level: string; who: string; what: string }[]): Promise<ActionResult> {
  const { user } = await requireAdmin();
  if (!isServiceRoleConfigured()) return { ok: false, error: "The War Room needs the service role key." };
  const rows = (Array.isArray(items) ? items : [])
    .slice(0, MAX)
    .map((i) => ({ key: text(i?.key, 300), level: text(i?.level, 10), who: text(i?.who, 200), what: text(i?.what, 1000) }))
    .filter((i): i is { key: string; level: "now" | "watch" | "soon"; who: string; what: string } => Boolean(i.key) && LEVELS.has(i.level));
  const result = await clearAttention(createServiceClient(), rows, user?.id ?? null);
  if (!result.ok) return result;
  // So a copy of the page the browser kept (it keeps one for half a minute) doesn't show the old list.
  revalidatePath("/admin/war-room");
  return { ok: true };
}

/** Puts cleared lines back on the list. */
export async function restoreAttentionAction(keys: string[]): Promise<ActionResult> {
  await requireAdmin();
  if (!isServiceRoleConfigured()) return { ok: false, error: "The War Room needs the service role key." };
  const list = (Array.isArray(keys) ? keys : []).slice(0, MAX).map((k) => text(k, 300)).filter(Boolean);
  const result = await restoreAttention(createServiceClient(), list);
  if (!result.ok) return result;
  // So a copy of the page the browser kept (it keeps one for half a minute) doesn't show the old list.
  revalidatePath("/admin/war-room");
  return { ok: true };
}

// ---------------------------------------------------------------------------
// The Soft Launch gate (soft-launch-server.ts): one action, "Release summary + Go Live"; Go Live and the
// summary each keep their own undo while it still can be undone.

const isClientId = (id: unknown): id is string => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id);

async function softLaunchAccess(clientId: unknown) {
  const { user } = await requireAdmin();
  if (!isServiceRoleConfigured()) return { ok: false as const, error: "The War Room needs the service role key." };
  if (!isClientId(clientId)) return { ok: false as const, error: "Unknown client." };
  const supabase = createServiceClient();
  const demo = await demoRefusal(supabase, clientId);
  if (demo) return demo;
  return { ok: true as const, supabase, by: user?.email ?? null, clientId };
}

function done<T>(result: { ok: true; value: T } | { ok: false; error: string }) {
  revalidatePath("/admin/war-room/soft-launch");
  return result.ok ? { ok: true as const, value: result.value } : { ok: false as const, error: result.error };
}

/** Release summary + Go Live, with the note as typed: 30 a day from the later of day 11 and the next sending day not loaded yet, and the client's summary (sent now when day 10's sending is done). */
export async function releaseAndGoLiveAction(clientId: string, note: string, from: string | null, edit?: { subject: string; body: string } | null) {
  const access = await softLaunchAccess(clientId);
  if (!access.ok) return access;
  return done(await releaseAndGoLive(access.supabase, access.clientId, access.by, note, from, edit ?? undefined));
}

export async function undoGoLiveAction(clientId: string) {
  const access = await softLaunchAccess(clientId);
  if (!access.ok) return access;
  return done(await undoGoLive(access.supabase, access.clientId));
}

export async function undoSummaryAction(clientId: string) {
  const access = await softLaunchAccess(clientId);
  if (!access.ok) return access;
  return done(await undoSummary(access.supabase, access.clientId));
}

export async function saveSoftLaunchNoteAction(clientId: string, note: string) {
  const access = await softLaunchAccess(clientId);
  if (!access.ok) return access;
  return done(await saveNote(access.supabase, access.clientId, note));
}

/** The client's email as "Release summary + Go Live" would send it (Live variant, the note as typed), and the client's numbers; sends nothing. */
export async function previewSoftLaunchEmailAction(clientId: string, note: string) {
  const access = await softLaunchAccess(clientId);
  if (!access.ok) return access;
  const rendered = await previewClientSummary(access.supabase, access.clientId, note);
  if (!rendered.ok) return { ok: false as const, error: rendered.error };
  const { to, subject, body, variant, summary, from, final, edited } = rendered.value;
  return { ok: true as const, value: { to, subject, body, variant, summary, from, final, edited } };
}

/** Saves Rupert's note on a client's plan (a wave, a pause); empty clears it. */
export async function savePlanNoteAction(clientId: string, note: string): Promise<ActionResult> {
  await requireAdmin();
  if (!isServiceRoleConfigured()) return { ok: false, error: "The War Room needs the service role key." };
  const id = text(clientId, 64);
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, error: "Unknown client." };
  const value = text(note, 300).trim();
  const { error } = await createServiceClient().from("outreach_campaigns").update({ plan_note: value || null }).eq("client_id", id);
  if (error) return { ok: false, error: /plan_note/.test(error.message) ? "Run portal/supabase/plan_note.sql in Supabase first." : error.message };
  revalidatePath("/admin/war-room");
  return { ok: true };
}

/** Saves Rupert's "Worth Knowing" note, shown to the client on their Campaign Summary (one point per line); empty clears it. */
export async function saveSummaryNoteAction(clientId: string, note: string): Promise<ActionResult> {
  await requireAdmin();
  if (!isServiceRoleConfigured()) return { ok: false, error: "The War Room needs the service role key." };
  const id = text(clientId, 64);
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, error: "Unknown client." };
  const value = text(note, 1500).trim();
  const { error } = await createServiceClient().from("outreach_campaigns").update({ summary_note: value || null }).eq("client_id", id);
  if (error) return { ok: false, error: /summary_note/.test(error.message) ? "Run portal/supabase/campaign_summary.sql in Supabase first." : error.message };
  revalidatePath("/admin/war-room");
  revalidatePath("/portal/live-campaign");
  return { ok: true };
}

// ---------------------------------------------------------------------------
// This Week (the Send Day Guard): switch live clients' days off or back on.

/** Saves the This Week grid's changes; refused as a whole if any day can no longer be changed. */
export async function saveSendDaysAction(weekStart: string, edits: { clientId: string; day: string; sending: boolean }[]) {
  const { user } = await requireAdmin();
  if (!isServiceRoleConfigured()) return { ok: false as const, error: "The War Room needs the service role key." };
  if (typeof weekStart !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) return { ok: false as const, error: "Unknown week." };
  const list = (Array.isArray(edits) ? edits : [])
    .slice(0, MAX)
    .filter((e) => isClientId(e?.clientId) && typeof e?.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(e.day) && typeof e?.sending === "boolean")
    .map((e) => ({ clientId: e.clientId, day: e.day, sending: e.sending }));
  const result = await saveSendDays(createServiceClient(), { weekStart, edits: list, by: user?.email ?? null });
  revalidatePath("/admin/war-room/week");
  return result;
}

// ---------------------------------------------------------------------------
// Calendar: a day on or off and a day's own email cap, per client.

/**
 * Saves the Calendar's form. Each changeable day carries its state when the page was drawn (`was`:
 * client | day | on | cap) beside its checkbox and number, so only real changes are sent on; refused
 * as a whole if any of them can no longer be made. Answers by sending the page back with a note.
 */
export async function saveCalendarAction(form: FormData) {
  const { user } = await requireAdmin();
  const back = (note: string, ok: boolean) => {
    const q = new URLSearchParams();
    const m = text(form.get("m"), 7);
    const client = text(form.get("client"), 64);
    if (/^\d{4}-\d{2}$/.test(m)) q.set("m", m);
    if (isClientId(client)) q.set("client", client);
    q.set(ok ? "saved" : "error", note.slice(0, 600));
    redirect(`/admin/war-room/calendar?${q.toString()}`);
  };
  if (!isServiceRoleConfigured()) return back("The War Room needs the service role key.", false);
  const edits: CalEdit[] = [];
  const asides: string[] = [];
  for (const raw of form.getAll("was").slice(0, MAX * 4)) {
    const [clientId, day, on, cap, pace] = String(raw).split("|");
    if (!isClientId(clientId) || !/^\d{4}-\d{2}-\d{2}$/.test(day ?? "")) continue;
    const key = `${clientId}|${day}`;
    const sending = form.get(`on:${key}`) === "1";
    const typed = text(form.get(`cap:${key}`), 4).trim();
    const edit: CalEdit = { clientId, day };
    if (sending !== (on === "1")) edit.sending = sending;
    // The number: only when it was changed on the page (a stored number left alone is never rewritten).
    if (typed !== (cap ?? "")) {
      const number = typed === "" ? null : Number(typed);
      if (!sending) asides.push(`The number typed for ${day} wasn't saved: the day is off.`);
      else if (number !== null && Number(pace) > 0 && number >= Number(pace)) {
        // At or above the pace means "the pace": a day's number only ever lowers it.
        if ((cap ?? "") !== "") edit.cap = null;
        asides.push(`${number} for ${day} is not below the pace (${pace} that day), so the day stays at the pace: a day's number can only lower it.`);
      } else edit.cap = number !== null && Number.isNaN(number) ? -1 : number;
    }
    if (edit.sending !== undefined || edit.cap !== undefined) edits.push(edit);
  }
  const aside = asides.length ? ` ${asides.slice(0, 3).join(" ")}` : "";
  if (!edits.length) return back(asides.length ? asides.slice(0, 3).join(" ") : "Nothing changed.", false);
  const result = await saveCalendar(createServiceClient(), { edits, by: user?.email ?? null });
  revalidatePath("/admin/war-room/calendar");
  revalidatePath("/admin/war-room/week");
  revalidatePath("/admin/war-room");
  return back(result.ok ? `Saved: ${result.changes.join("; ")}.${result.note ? ` ${result.note}` : ""}${aside}` : result.error, result.ok);
}
