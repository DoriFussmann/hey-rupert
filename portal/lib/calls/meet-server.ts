import "server-only";
import { PORTAL_URL } from "@/lib/portal-url";
import { analyzeTranscript } from "@/lib/prospects/call-review-server";
import type { createServiceClient } from "@/lib/supabase/admin";
import { checkOneCall, runMeetFetch, type MeetCall, type MeetStore, type RunSummary } from "./meet-fetch";
import { createMeetClient, meetConfig } from "./meet-google";
import type { FetchOutcome, FetchRow } from "./meet";

// Google Meet transcripts, database side: the Supabase store for the fetch loop, the scheduled run
// (/api/cron/meet-transcripts), Check Now on the prospect page, and starting the call review on a
// fetched transcript. Off, with nothing failing, until the three GOOGLE_MEET_* variables are set.

type ServiceClient = ReturnType<typeof createServiceClient>;

export const MEET_FETCH_MIGRATION = "portal/supabase/call_transcript_fetches.sql";
/** Who a fetched transcript is "added by" and who started its review. */
export const MEET_ACTOR = "Google Meet (automatic)";

const missingTable = (error: { code?: string; message?: string } | null) =>
  Boolean(error && (error.code === "42P01" || error.code === "PGRST205" || /call_transcript_fetches.*(does not exist|schema cache)/i.test(error.message ?? "")));

const CALL_FIELDS = "id, prospect_id, status, start_time, end_time, video_url";

export function supabaseMeetStore(supabase: ServiceClient): MeetStore {
  return {
    async candidateCalls(sinceIso, untilIso) {
      const { data, error } = await supabase
        .from("prospect_calls")
        .select(CALL_FIELDS)
        .ilike("video_url", "%meet.google.com/%")
        .not("status", "in", "(CANCELLED,REJECTED,RESCHEDULED)")
        .gte("start_time", sinceIso)
        .lte("start_time", untilIso)
        .order("start_time", { ascending: true })
        .limit(300);
      if (error) throw new Error(`Could not read calls: ${error.message}`);
      return (data ?? []) as MeetCall[];
    },
    async callsWithTranscript(callIds) {
      if (!callIds.length) return new Set();
      const { data, error } = await supabase.from("call_transcripts").select("prospect_call_id").in("prospect_call_id", callIds);
      if (error) throw new Error(`Could not read call transcripts: ${error.message}`);
      return new Set(((data ?? []) as { prospect_call_id: string }[]).map((r) => r.prospect_call_id));
    },
    async fetchRows(callIds) {
      const map = new Map<string, FetchRow>();
      if (!callIds.length) {
        const { error } = await supabase.from("call_transcript_fetches").select("prospect_call_id").limit(1);
        return missingTable(error) ? null : map;
      }
      const { data, error } = await supabase
        .from("call_transcript_fetches")
        .select("prospect_call_id, attempts, last_attempt_at, last_result, gave_up_at")
        .in("prospect_call_id", callIds);
      if (error) {
        if (missingTable(error)) return null;
        throw new Error(`Could not read call_transcript_fetches: ${error.message}`);
      }
      for (const r of (data ?? []) as (FetchRow & { prospect_call_id: string })[]) {
        map.set(r.prospect_call_id, { attempts: r.attempts ?? 0, last_attempt_at: r.last_attempt_at, last_result: r.last_result, gave_up_at: r.gave_up_at });
      }
      return map;
    },
    async saveFetchRow(callId, row) {
      const { error } = await supabase.from("call_transcript_fetches").upsert({ prospect_call_id: callId, ...row }, { onConflict: "prospect_call_id" });
      if (error && !missingTable(error)) throw new Error(`Could not save call_transcript_fetches: ${error.message}`);
      return !error;
    },
    async insertTranscript({ call, body, externalDocId }) {
      const at = new Date().toISOString();
      // Insert only: the unique call id means a pasted transcript is never replaced.
      const { data, error } = await supabase
        .from("call_transcripts")
        .insert({ prospect_call_id: call.id, prospect_id: call.prospect_id, source: "google_meet", external_doc_id: externalDocId, body, added_by: MEET_ACTOR, created_at: at, updated_at: at })
        .select("id")
        .single<{ id: string }>();
      if (!error && data) return { ok: true, id: data.id };
      if (error?.code === "23505") {
        const { data: mine } = await supabase.from("call_transcripts").select("id").eq("prospect_call_id", call.id).maybeSingle();
        return { ok: false, reason: mine ? "exists" : "duplicate" };
      }
      return { ok: false, reason: "error", message: error?.message ?? "Could not save the transcript." };
    },
  };
}

/** Whether the fetch is set up, and if not which variables are missing (or what is wrong). Never reads out the key. */
export function meetConnection(): { connected: boolean; missing: string[]; problem: string | null } {
  const config = meetConfig();
  return config.ok ? { connected: true, missing: [], problem: null } : { connected: false, missing: config.missing, problem: config.problem };
}

/**
 * Starts the call review of a fetched transcript in its own request (it takes a minute or two),
 * without waiting for it. Best effort: the next scheduled run starts any that didn't.
 */
async function kickReview(transcriptId: string): Promise<void> {
  const secret = process.env.CRON_SECRET;
  if (!secret) return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    await fetch(`${PORTAL_URL}/api/cron/meet-transcripts?review=${encodeURIComponent(transcriptId)}`, {
      headers: { authorization: `Bearer ${secret}` },
      signal: controller.signal,
      cache: "no-store",
    });
  } catch {
    // Aborted after the request went out (the review keeps running there), or it didn't start.
  } finally {
    clearTimeout(timer);
  }
}

/** Fetched transcripts of the last two days whose review never started (a kick that didn't land). */
async function reviewsNotStarted(supabase: ServiceClient): Promise<string[]> {
  const since = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
  const { data } = await supabase
    .from("call_transcripts")
    .select("id")
    .eq("source", "google_meet")
    .eq("analysis_status", "none")
    .lt("created_at", new Date(Date.now() - 5 * 60 * 1000).toISOString())
    .gte("created_at", since)
    .limit(3);
  return ((data ?? []) as { id: string }[]).map((r) => r.id);
}

export type MeetRunResult = (RunSummary & { reviewsStarted: number }) | { connected: false; missing: string[]; problem: string | null; note: string };

/** The scheduled run. Off (nothing fails) when the GOOGLE_MEET_* variables aren't set. */
export async function fetchMeetTranscripts(supabase: ServiceClient, { limit = 5, budgetMs = 60_000 }: { limit?: number; budgetMs?: number } = {}): Promise<MeetRunResult> {
  const config = meetConfig();
  if (!config.ok) return { connected: false, missing: config.missing, problem: config.problem, note: "Google Meet not connected: nothing fetched." };
  const client = createMeetClient(config.config);
  const summary = await runMeetFetch(client, supabaseMeetStore(supabase), { limit, budgetMs });
  const toReview = Array.from(new Set([...summary.saved, ...(await reviewsNotStarted(supabase))]));
  for (const id of toReview) await kickReview(id);
  return { ...summary, reviewsStarted: toReview.length };
}

/** Runs the review of a fetched transcript (the kicked request). Only for Meet transcripts with no review yet; its own run guard holds. */
export async function reviewFetchedTranscript(supabase: ServiceClient, transcriptId: string): Promise<{ ok: boolean; error?: string; skipped?: string }> {
  const { data, error } = await supabase.from("call_transcripts").select("id, source, analysis_status").eq("id", transcriptId).maybeSingle<{ id: string; source: string; analysis_status: string }>();
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "Unknown transcript." };
  if (data.source !== "google_meet") return { ok: true, skipped: "not a Google Meet transcript" };
  if (data.analysis_status !== "none") return { ok: true, skipped: `review already ${data.analysis_status}` };
  const result = await analyzeTranscript(supabase, transcriptId, MEET_ACTOR);
  return result.ok ? { ok: true } : { ok: false, error: result.error };
}

export type CheckNowResult =
  | { ok: true; status: "saved"; transcriptId: string }
  | { ok: true; status: "has_transcript" | "not_ready" | "not_found" | "error" | "not_due"; message: string }
  | { ok: false; error: string };

const WHY: Record<string, string> = {
  cancelled: "This call was cancelled or moved.",
  no_link: "This call has no Google Meet link.",
  not_ended: "This call hasn't started yet.",
  has_transcript: "This call already has a transcript.",
  too_old: "More than 29 days after the call: Google has deleted the transcript.",
  no_time: "This call has no time.",
  gave_up: "Gave up earlier.",
};

/** Check Now for one call (admin action): the same look as the scheduled run, for this call only. */
export async function checkMeetCall(supabase: ServiceClient, callId: string): Promise<CheckNowResult> {
  const config = meetConfig();
  if (!config.ok) return { ok: false, error: config.problem ?? `Google Meet not connected. Set ${config.missing.join(", ")} in Vercel.` };
  const { data, error } = await supabase.from("prospect_calls").select(CALL_FIELDS).eq("id", callId).maybeSingle<MeetCall>();
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "Unknown call." };
  try {
    const { outcome, why } = await checkOneCall(createMeetClient(config.config), supabaseMeetStore(supabase), data, Date.now());
    if (!outcome) return { ok: true, status: "not_due", message: WHY[why ?? ""] ?? "Nothing to check." };
    return describe(outcome);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Google Meet refused the request." };
  }
}

function describe(outcome: FetchOutcome): CheckNowResult {
  switch (outcome.kind) {
    case "saved":
      return { ok: true, status: "saved", transcriptId: outcome.transcriptId };
    case "has_transcript":
      return { ok: true, status: "has_transcript", message: "This call already has a transcript." };
    case "not_ready":
      return { ok: true, status: "not_ready", message: `Not ready yet: ${outcome.reason}` };
    case "not_found":
      return { ok: true, status: "not_found", message: `Not found in Google Meet: ${outcome.reason}` };
    default:
      return { ok: true, status: "error", message: outcome.reason };
  }
}

/** The attempt rows of some calls, for the prospect page; null when the table is missing. */
export async function loadFetchRows(supabase: ServiceClient, callIds: string[]): Promise<Map<string, FetchRow> | null> {
  try {
    return await supabaseMeetStore(supabase).fetchRows(callIds);
  } catch {
    return null;
  }
}
