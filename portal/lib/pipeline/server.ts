import "server-only";
import type { createServiceClient } from "@/lib/supabase/admin";
import {
  LINK_SENT_FOLLOW_UP_DAYS,
  addDays,
  followUpChange,
  openFollowUp,
  type PersonRef,
  type PipelineItem,
} from "@/lib/pipeline/core";
import type { WelcomeLogRow } from "@/lib/pipeline/welcome";

// Pipeline entries (notes and follow-ups) in public.pipeline_items. Sends nothing.

type ServiceClient = ReturnType<typeof createServiceClient>;
type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

export const PIPELINE_MIGRATION =
  "Notes and follow-ups are not set up in the database yet. Run portal/supabase/pipeline_items.sql in the Supabase SQL editor.";

function tableError(message: string, code?: string) {
  // Only a missing table: a broken constraint on pipeline_items also names it, and is not a missing migration.
  if (code === "42P01" || code === "PGRST205" || /pipeline_items.*(does not exist|schema cache)/i.test(message)) return PIPELINE_MIGRATION;
  if (code === "23505") return "Someone else just saved a follow-up for this person. Reload the page and try again.";
  return message;
}

const COLUMNS = "id, prospect_id, client_id, kind, body, due_on, auto, done_at, created_by, created_at";

type Row = {
  id: string;
  prospect_id: string | null;
  client_id: string | null;
  kind: "note" | "follow_up";
  body: string | null;
  due_on: string | null;
  auto: string | null;
  done_at: string | null;
  created_by: string | null;
  created_at: string;
};

const toItem = (row: Row): PipelineItem => ({
  id: row.id,
  prospectId: row.prospect_id,
  clientId: row.client_id,
  kind: row.kind,
  body: row.body,
  dueOn: row.due_on,
  auto: row.auto,
  doneAt: row.done_at,
  createdBy: row.created_by,
  createdAt: row.created_at,
});

const ref = (person: PersonRef) => (person.clientId ? { client_id: person.clientId } : { prospect_id: person.prospectId });
const column = (person: PersonRef) => (person.clientId ? "client_id" : "prospect_id");
const idOf = (person: PersonRef) => (person.clientId ?? person.prospectId) as string;

/** Every entry, newest first. The table is small: a few lines per person in the pipeline. */
export async function loadPipelineItems(supabase: ServiceClient): Promise<Result<{ items: PipelineItem[] }>> {
  const { data, error } = await supabase.from("pipeline_items").select(COLUMNS).order("created_at", { ascending: false }).limit(5000);
  if (error) return { ok: false, error: tableError(error.message, error.code) };
  return { ok: true, items: ((data ?? []) as Row[]).map(toItem) };
}

export async function itemsOf(supabase: ServiceClient, person: PersonRef): Promise<Result<{ items: PipelineItem[] }>> {
  const { data, error } = await supabase.from("pipeline_items").select(COLUMNS).eq(column(person), idOf(person)).order("created_at", { ascending: false }).limit(500);
  if (error) return { ok: false, error: tableError(error.message, error.code) };
  return { ok: true, items: ((data ?? []) as Row[]).map(toItem) };
}

export type PipelineSave = { note: string; nextStep: string; dueOn: string };

/**
 * Saves the follow-up form: the note, when one was typed, and the follow-up
 * when its day or next step changed (the open one is closed first, so there is
 * never more than one).
 */
export async function savePipelineEntry(supabase: ServiceClient, person: PersonRef, save: PipelineSave, actor: string | null): Promise<Result<{ changed: boolean }>> {
  const current = await itemsOf(supabase, person);
  if (!current.ok) return current;
  const change = followUpChange(openFollowUp(current.items), { dueOn: save.dueOn, nextStep: save.nextStep });
  if (change.action === "error") return { ok: false, error: change.error };
  const note = save.note.trim().slice(0, 8000);
  const at = new Date().toISOString();

  if (note) {
    const { error } = await supabase.from("pipeline_items").insert({ ...ref(person), kind: "note", body: note, created_by: actor, created_at: at });
    if (error) return { ok: false, error: tableError(error.message, error.code) };
  }
  if (change.action === "close" || change.action === "replace") {
    const closed = await closeOpenFollowUps(supabase, person, at);
    if (!closed.ok) return closed;
  }
  if (change.action === "replace") {
    // A millisecond after the note, so the log reads note first, then the follow-up it led to.
    const created = new Date(Date.parse(at) + 1).toISOString();
    const { error } = await supabase
      .from("pipeline_items")
      .insert({ ...ref(person), kind: "follow_up", body: change.body, due_on: change.dueOn, created_by: actor, created_at: created });
    if (error) return { ok: false, error: tableError(error.message, error.code) };
  }
  return { ok: true, changed: Boolean(note) || change.action !== "keep" };
}

async function closeOpenFollowUps(supabase: ServiceClient, person: PersonRef, at: string): Promise<Result<object>> {
  const { error } = await supabase.from("pipeline_items").update({ done_at: at }).eq(column(person), idOf(person)).eq("kind", "follow_up").is("done_at", null);
  return error ? { ok: false, error: tableError(error.message, error.code) } : { ok: true };
}

/** Moves the open follow-up to a day counted from today; the next step is kept. Nothing happens when there is none. */
export async function snoozeFollowUp(supabase: ServiceClient, person: PersonRef, today: string, days: number): Promise<Result<object>> {
  const { error } = await supabase
    .from("pipeline_items")
    .update({ due_on: addDays(today, days) })
    .eq(column(person), idOf(person))
    .eq("kind", "follow_up")
    .is("done_at", null);
  return error ? { ok: false, error: tableError(error.message, error.code) } : { ok: true };
}

/**
 * The onboarding link went out: the prospect's notes and follow-up move to the
 * client, and the standard nudge is set unless a follow-up is already open
 * (a day agreed on the call wins). Never fails the caller: the client exists
 * either way, and a missing follow-up shows on the list as "No next step".
 */
export async function followUpAfterLinkSent(supabase: ServiceClient, clientId: string, today: string): Promise<void> {
  try {
    const { data: linked } = await supabase.from("prospects").select("id").eq("client_id", clientId);
    const prospectIds = ((linked ?? []) as { id: string }[]).map((row) => row.id);
    if (prospectIds.length) {
      const { error } = await supabase.from("pipeline_items").update({ client_id: clientId, prospect_id: null }).in("prospect_id", prospectIds);
      if (error) throw new Error(error.message);
    }
    const mine = await itemsOf(supabase, { clientId });
    if (!mine.ok) throw new Error(mine.error);
    if (openFollowUp(mine.items)) return;
    const { error } = await supabase
      .from("pipeline_items")
      .insert({ client_id: clientId, kind: "follow_up", due_on: addDays(today, LINK_SENT_FOLLOW_UP_DAYS), auto: "link_sent", created_by: "app" });
    if (error) throw new Error(error.message);
  } catch (error) {
    console.error(`Follow-up after the onboarding link not set: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * The welcome emails sent to these clients and their view-only colleagues,
 * with what Resend has reported about each. Never fails the page: on any
 * error (the tracking columns missing included) there is simply nothing to show.
 */
export async function loadWelcomeLog(supabase: ServiceClient, clientIds: string[]): Promise<WelcomeLogRow[]> {
  if (clientIds.length === 0) return [];
  try {
    const { data, error } = await supabase
      .from("email_log")
      .select("client_id, recipients, created_at, delivered_at, open_count, last_opened_at, click_count, first_clicked_at, bounced_at")
      .in("client_id", clientIds)
      .in("template_key", ["welcome", "viewer_welcome"])
      .eq("status", "sent")
      // Newest first: past the limit it is the oldest emails that are left out.
      .order("created_at", { ascending: false })
      .limit(1000)
      .returns<WelcomeLogRow[]>();
    if (error) return [];
    return data ?? [];
  } catch {
    return [];
  }
}
