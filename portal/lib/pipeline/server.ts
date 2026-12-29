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
import { accessKey, type WelcomeAccess, type WelcomeLogRow } from "@/lib/pipeline/welcome";
import { currentEstimate, type Estimate, type ProspectFacts } from "@/lib/pipeline/estimate";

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
      await moveEstimates(supabase, clientId, prospectIds);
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
export async function loadWelcomeLog(supabase: ServiceClient, clientIds: string[], { strict = false } = {}): Promise<WelcomeLogRow[]> {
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
    if (error) {
      if (strict) throw new Error(error.message);
      return [];
    }
    return data ?? [];
  } catch (err) {
    // The evening email must say it couldn't look, not that everyone was seen.
    if (strict) throw err;
    return [];
  }
}

/**
 * Each person's login state, keyed by accessKey(client, email): password set (the set-password link
 * was used) and last sign-in (auth). Null when any of it can't be read: better unknown than "never".
 */
export async function loadWelcomeAccess(supabase: ServiceClient, clientIds: string[]): Promise<Map<string, WelcomeAccess> | null> {
  if (clientIds.length === 0) return new Map();
  try {
    const [clients, setups, viewers] = await Promise.all([
      supabase.from("clients").select("id, email").in("id", clientIds),
      supabase.from("client_password_setups").select("client_id, used_at, expires_at").in("client_id", clientIds),
      supabase.from("client_viewers").select("client_id, email, setup_used_at, setup_expires_at").in("client_id", clientIds),
    ]);
    if (clients.error || setups.error || viewers.error) return null;

    const signIns = new Map<string, string>();
    const perPage = 1000;
    for (let page = 1; page <= 10; page += 1) {
      const { data, error } = await supabase.auth.admin.listUsers({ page, perPage });
      if (error) return null;
      for (const user of data.users) {
        if (user.email && user.last_sign_in_at) signIns.set(user.email.trim().toLowerCase(), user.last_sign_in_at);
      }
      if (data.users.length < perPage) break;
    }

    const out = new Map<string, WelcomeAccess>();
    const add = (clientId: unknown, email: unknown, passwordSet: unknown, linkExpires: unknown) => {
      const address = String(email ?? "").trim().toLowerCase();
      if (!address) return;
      out.set(accessKey(String(clientId), address), {
        passwordSet: passwordSet ? String(passwordSet) : null,
        lastSignIn: signIns.get(address) ?? null,
        linkExpires: linkExpires ? String(linkExpires) : null,
      });
    };
    const setupOf = new Map((setups.data ?? []).map((row) => [String(row.client_id), row]));
    for (const client of clients.data ?? []) {
      const setup = setupOf.get(String(client.id));
      add(client.id, client.email, setup?.used_at, setup?.expires_at);
    }
    for (const viewer of viewers.data ?? []) add(viewer.client_id, viewer.email, viewer.setup_used_at, viewer.setup_expires_at);
    return out;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Conversion estimates (public.conversion_estimates). The pure side is ./estimate.ts.

export const ESTIMATE_MIGRATION =
  "Estimates are not set up in the database yet. Run portal/supabase/conversion_estimates.sql in the Supabase SQL editor.";

function estimateTableError(message: string, code?: string) {
  if (code === "42P01" || code === "PGRST205" || /conversion_estimates.*(does not exist|schema cache)/i.test(message)) return ESTIMATE_MIGRATION;
  return message;
}

const ESTIMATE_COLUMNS = "id, prospect_id, client_id, percent, created_by, created_at";

type EstimateRow = { id: string; prospect_id: string | null; client_id: string | null; percent: number; created_by: string | null; created_at: string };

const toEstimate = (row: EstimateRow): Estimate => ({
  id: row.id,
  prospectId: row.prospect_id,
  clientId: row.client_id,
  percent: row.percent,
  createdBy: row.created_by,
  createdAt: row.created_at,
});

/**
 * Every estimate, plus the facts of the prospects they were made on (so an
 * older or converted prospect still counts on the scorecard). Never throws:
 * before conversion_estimates.sql is run the error says which file to run.
 */
export async function loadEstimates(supabase: ServiceClient): Promise<Result<{ estimates: Estimate[]; prospects: ProspectFacts[] }>> {
  try {
    const { data, error } = await supabase.from("conversion_estimates").select(ESTIMATE_COLUMNS).order("created_at", { ascending: false }).limit(5000);
    if (error) return { ok: false, error: estimateTableError(error.message, error.code) };
    const estimates = ((data ?? []) as EstimateRow[]).map(toEstimate);
    const ids = Array.from(new Set(estimates.map((e) => e.prospectId).filter((id): id is string => Boolean(id))));
    if (!ids.length) return { ok: true, estimates, prospects: [] };
    // In batches: the ids travel in the request address, which has a length limit.
    const rows: unknown[] = [];
    for (let at = 0; at < ids.length; at += 150) {
      const { data: batch, error: prospectError } = await supabase
        .from("prospects")
        .select("id, name, email, status, archived_at, client_id, updated_at")
        .in("id", ids.slice(at, at + 150));
      if (prospectError) return { ok: false, error: prospectError.message };
      rows.push(...(batch ?? []));
    }
    const prospects = (rows as { id: string; name: string | null; email: string; status: string; archived_at: string | null; client_id: string | null; updated_at: string | null }[]).map((p) => ({
      id: p.id,
      name: p.name || p.email,
      status: p.status,
      archived: Boolean(p.archived_at),
      clientId: p.client_id,
      lastMovementAt: p.updated_at,
    }));
    return { ok: true, estimates, prospects };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** One person's estimates, newest first. A client's include those made while they were a prospect. */
async function estimatesOf(supabase: ServiceClient, person: PersonRef): Promise<Result<{ estimates: Estimate[] }>> {
  let filter = `prospect_id.eq.${person.prospectId}`;
  if (person.clientId) {
    const { data } = await supabase.from("prospects").select("id").eq("client_id", person.clientId);
    const ids = ((data ?? []) as { id: string }[]).map((row) => row.id);
    filter = ids.length ? `client_id.eq.${person.clientId},prospect_id.in.(${ids.join(",")})` : `client_id.eq.${person.clientId}`;
  }
  const { data, error } = await supabase.from("conversion_estimates").select(ESTIMATE_COLUMNS).or(filter).order("created_at", { ascending: false }).limit(500);
  if (error) return { ok: false, error: estimateTableError(error.message, error.code) };
  return { ok: true, estimates: ((data ?? []) as EstimateRow[]).map(toEstimate) };
}

/** Records a new estimate (a new row: the history is kept). The same number as the current one is not a new row. */
export async function saveConversionEstimate(supabase: ServiceClient, person: PersonRef, percent: number, actor: string | null): Promise<Result<{ changed: boolean }>> {
  const mine = await estimatesOf(supabase, person);
  if (!mine.ok) return mine;
  if (currentEstimate(mine.estimates)?.percent === percent) return { ok: true, changed: false };
  const { error } = await supabase.from("conversion_estimates").insert({ ...ref(person), percent, created_by: actor });
  if (error) return { ok: false, error: estimateTableError(error.message, error.code) };
  return { ok: true, changed: true };
}

/** The prospect's estimates follow them to the client. Never throws: a missing table or a failed move is logged only. */
async function moveEstimates(supabase: ServiceClient, clientId: string, prospectIds: string[]): Promise<void> {
  try {
    const { error } = await supabase.from("conversion_estimates").update({ client_id: clientId, prospect_id: null }).in("prospect_id", prospectIds);
    if (error && estimateTableError(error.message, error.code) !== ESTIMATE_MIGRATION) console.error(`Estimates not moved to the client: ${error.message}`);
  } catch (error) {
    console.error(`Estimates not moved to the client: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Clients row id → the prospect it was made from (prospects.client_id), for
 * the given clients rows. Best effort: on an error the map is empty and rows
 * lead to the client page.
 */
export async function loadLinkedProspects(supabase: ServiceClient, clientIds: string[]): Promise<Record<string, string>> {
  const linked: Record<string, string> = {};
  try {
    for (let at = 0; at < clientIds.length; at += 150) {
      const { data, error } = await supabase.from("prospects").select("id, client_id").in("client_id", clientIds.slice(at, at + 150)).order("created_at", { ascending: true });
      if (error) return {};
      for (const row of (data ?? []) as { id: string; client_id: string | null }[]) if (row.client_id && !linked[row.client_id]) linked[row.client_id] = row.id;
    }
  } catch {
    return {};
  }
  return linked;
}
