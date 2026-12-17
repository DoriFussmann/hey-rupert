import "server-only";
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
        // The page's rule: only accepted calls get a transcript card.
        .eq("status", "ACCEPTED")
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
    async claimedDocIds(recordNames) {
      const names = recordNames.filter((n) => /^conferenceRecords\/[A-Za-z0-9_-]{1,200}(\/transcripts\/[A-Za-z0-9_-]{1,200})?$/.test(n));
      if (!names.length) return new Set();
      const { data, error } = await supabase
        .from("call_transcripts")
        .select("external_doc_id")
        .eq("source", "google_meet")
        .or(names.flatMap((n) => [`external_doc_id.eq.${n}`, `external_doc_id.like.${n}/*`]).join(","));
      if (error) throw new Error(`Could not read call transcripts: ${error.message}`);
      return new Set(((data ?? []) as { external_doc_id: string | null }[]).map((r) => r.external_doc_id).filter((d): d is string => Boolean(d)));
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

/** A fetched transcript's review is restarted by a later run at most this many times. */
export const MAX_REVIEW_STARTS = 3;

/**
 * Fetched transcripts of the last two days whose review never started (the run that saved them
 * ended before it), each restarted at most 3 times (counted in call_transcript_fetches.review_starts).
 * None without that table.
 */
async function reviewsNotStarted(supabase: ServiceClient): Promise<{ id: string; callId: string; starts: number }[]> {
  const since = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
  const { data } = await supabase
    .from("call_transcripts")
    .select("id, prospect_call_id")
    .eq("source", "google_meet")
    .eq("analysis_status", "none")
    .lt("created_at", new Date(Date.now() - 10 * 60 * 1000).toISOString())
    .gte("created_at", since)
    .limit(10);
  const rows = (data ?? []) as { id: string; prospect_call_id: string }[];
  if (!rows.length) return [];
  const { data: counts, error } = await supabase.from("call_transcript_fetches").select("prospect_call_id, review_starts").in("prospect_call_id", rows.map((r) => r.prospect_call_id));
  if (error) return [];
  const starts = new Map(((counts ?? []) as { prospect_call_id: string; review_starts: number | null }[]).map((c) => [c.prospect_call_id, c.review_starts ?? 0]));
  return rows
    .map((r) => ({ id: r.id, callId: r.prospect_call_id, starts: starts.get(r.prospect_call_id) ?? 0 }))
    .filter((r) => r.starts < MAX_REVIEW_STARTS)
    .slice(0, 3);
}

export type ReviewOutcome = { transcriptId: string; ok: boolean; error?: string };

/** Runs the review of fetched transcripts, side by side (each up to 240 s). Logs the outcome, never the text. */
async function runReviews(supabase: ServiceClient, ids: string[]): Promise<ReviewOutcome[]> {
  return Promise.all(
    ids.map(async (transcriptId) => {
      try {
        const result = await analyzeTranscript(supabase, transcriptId, MEET_ACTOR);
        if (!result.ok) console.error(`[meet-transcripts] review of ${transcriptId} failed: ${result.error.slice(0, 200)}`);
        return result.ok ? { transcriptId, ok: true } : { transcriptId, ok: false, error: result.error.slice(0, 200) };
      } catch (err) {
        const error = err instanceof Error ? err.message.slice(0, 200) : "The review failed.";
        console.error(`[meet-transcripts] review of ${transcriptId} failed: ${error}`);
        return { transcriptId, ok: false, error };
      }
    }),
  );
}

export type MeetRunResult =
  | (RunSummary & { reviews: ReviewOutcome[] })
  | { connected: false; missing: string[]; problem: string | null; note: string; errors: string[] };

/**
 * The scheduled run. Off (nothing fails) when the GOOGLE_MEET_* variables aren't set. No Google
 * request starts after `deadlineMs` from now; then the reviews of what was saved run in the same
 * invocation (awaited, so their outcome is logged with the run).
 */
export async function fetchMeetTranscripts(
  supabase: ServiceClient,
  { limit = 5, budgetMs = 60_000, deadlineMs = 240_000 }: { limit?: number; budgetMs?: number; deadlineMs?: number } = {},
): Promise<MeetRunResult> {
  const config = meetConfig();
  if (!config.ok) return { connected: false, missing: config.missing, problem: config.problem, note: "Google Meet not connected: nothing fetched.", errors: [] };
  const client = createMeetClient(config.config, { deadline: Date.now() + deadlineMs });
  const store = supabaseMeetStore(supabase);
  const summary = await runMeetFetch(client, store, { limit, budgetMs });
  const restart = summary.tracking ? await reviewsNotStarted(supabase) : [];
  for (const r of restart) {
    await supabase.from("call_transcript_fetches").upsert({ prospect_call_id: r.callId, review_starts: r.starts + 1 }, { onConflict: "prospect_call_id" });
  }
  const ids = Array.from(new Set([...summary.saved, ...restart.map((r) => r.id)]));
  const reviews = await runReviews(supabase, ids);
  for (const r of reviews) if (!r.ok) summary.errors.push(`Review failed: ${r.error ?? "unknown"}`);
  return { ...summary, reviews };
}

/** The latest scheduled run's Google refusal, if the latest run was refused (for the prospect page). */
export async function lastAccessFailure(supabase: ServiceClient): Promise<string | null> {
  const { data, error } = await supabase.from("cron_runs").select("started_at, detail").eq("job", "meet-transcripts").order("started_at", { ascending: false }).limit(1);
  if (error) return null;
  const detail = ((data ?? [])[0] as { detail?: { authFailedAt?: unknown; clipped?: unknown } } | undefined)?.detail;
  if (typeof detail?.authFailedAt === "string") return detail.authFailedAt;
  // A long result is stored clipped (lib/cron-log.ts).
  const clipped = typeof detail?.clipped === "string" ? /"authFailedAt":"([^"]{10,40})"/.exec(detail.clipped) : null;
  return clipped ? clipped[1] : null;
}

export type CheckNowResult =
  | { ok: true; status: "saved"; transcriptId: string }
  | { ok: true; status: "has_transcript" | "not_ready" | "not_found" | "error" | "not_due"; message: string }
  | { ok: false; error: string };

const WHY: Record<string, string> = {
  cancelled: "This call was cancelled or moved.",
  no_link: "This call has no Google Meet link.",
  not_ended: "This call hasn't started yet.",
  untracked_old: "Not tried.",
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
    const { outcome, why } = await checkOneCall(createMeetClient(config.config, { deadline: Date.now() + 120_000 }), supabaseMeetStore(supabase), data, Date.now());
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
