// The Meet transcript fetch loop, with its database behind a small store interface so it can be
// tested with a mocked fetch and an in-memory store. Works through due calls oldest first, saves
// each transcript found (source 'google_meet'; a pasted transcript always wins and is never
// replaced) and records each try. A setup or permission problem stops the run without marking any
// call. Never logs transcript text. The Supabase store is in ./meet-server.ts.

import {
  FETCH_MAX_AGE_MS,
  TOO_OLD_REASON,
  buildTranscript,
  callEndMs,
  fetchDecision,
  nextFetchRow,
  pickConferenceRecord,
  transcriptsReady,
  type FetchCall,
  type FetchOutcome,
  type FetchRow,
  type MeetTranscript,
} from "./meet.ts";
import { MeetAuthError, MeetRequestError, type MeetClient } from "./meet-google.ts";

export type MeetCall = FetchCall & { prospect_id: string };

export type MeetStore = {
  /** Held calls with a Meet link whose start is within the window, oldest first. */
  candidateCalls(sinceIso: string, untilIso: string): Promise<MeetCall[]>;
  /** Call ids (of these) that already have a transcript row, of any source. */
  callsWithTranscript(callIds: string[]): Promise<Set<string>>;
  /** Attempt rows by call id; null when the table is missing (tracking off). */
  fetchRows(callIds: string[]): Promise<Map<string, FetchRow> | null>;
  /** Writes an attempt row. False when the table is missing. */
  saveFetchRow(callId: string, row: FetchRow): Promise<boolean>;
  /**
   * Inserts the transcript, never replacing one: "exists" when the call already has a transcript
   * (a paste won the race), "duplicate" when that Google document is already stored for another call.
   */
  insertTranscript(input: { call: MeetCall; body: string; externalDocId: string }): Promise<{ ok: true; id: string } | { ok: false; reason: "exists" | "duplicate" | "error"; message?: string }>;
};

/** Looks for one call's transcript in Meet. Throws MeetAuthError on a setup or permission problem. */
export async function fetchOneCall(client: MeetClient, store: MeetStore, call: MeetCall, code: string): Promise<FetchOutcome> {
  const start = Date.parse(call.start_time ?? "");
  try {
    const records = await client.listConferenceRecords(code, start);
    if (!records.length) return { kind: "not_found", reason: "No Google Meet conference was held on this link around the call's time." };
    const withTranscripts: (typeof records[number] & { transcripts: MeetTranscript[] })[] = [];
    for (const record of records.slice(0, 5)) withTranscripts.push({ ...record, transcripts: await client.listTranscripts(record.name) });
    const record = pickConferenceRecord(withTranscripts, start);
    if (!record) return { kind: "not_found", reason: "No Google Meet conference was held on this link around the call's time." };
    const transcripts = (record.transcripts ?? []).filter((t) => t?.name);
    if (!record.endTime) return { kind: "not_ready", reason: "The meeting is still going." };
    if (!transcripts.length) return { kind: "not_found", reason: "The meeting had no transcript (transcription was not on)." };
    if (!transcriptsReady(transcripts)) return { kind: "not_ready", reason: "Google Meet is still writing the transcript." };
    const participants = await client.listParticipants(record.name);
    const sessions = [];
    for (const transcript of transcripts) sessions.push({ transcript, entries: await client.listEntries(transcript.name) });
    const built = buildTranscript(record.name, sessions, participants);
    if (!built.ok) return { kind: "not_found", reason: built.reason, permanent: built.permanent };
    const saved = await store.insertTranscript({ call, body: built.body, externalDocId: built.externalDocId });
    if (saved.ok) return { kind: "saved", transcriptId: saved.id };
    if (saved.reason === "exists") return { kind: "has_transcript" };
    if (saved.reason === "duplicate") return { kind: "not_found", reason: "That Google Meet transcript is already saved for another call on the same link.", permanent: true };
    return { kind: "error", reason: saved.message ?? "Could not save the transcript." };
  } catch (error) {
    if (error instanceof MeetAuthError) throw error;
    if (error instanceof MeetRequestError) return { kind: "error", reason: error.message };
    return { kind: "error", reason: "Unexpected error reading Google Meet." };
  }
}

export type CallResult = { callId: string; result: FetchOutcome["kind"]; reason?: string; transcriptId?: string };
export type RunSummary = {
  connected: boolean;
  tracking: boolean;
  due: number;
  tried: number;
  saved: string[];
  results: CallResult[];
  gaveUpTooOld: number;
  stoppedEarly: boolean;
  error: string | null;
  note: string | null;
};

const resultOf = (callId: string, outcome: FetchOutcome): CallResult => ({
  callId,
  result: outcome.kind,
  ...("reason" in outcome ? { reason: outcome.reason } : {}),
  ...(outcome.kind === "saved" ? { transcriptId: outcome.transcriptId } : {}),
});

/**
 * One run: due calls oldest first, at most `limit`, stopping when `budgetMs` is nearly used up
 * (each call needs up to ~15 s more). Calls past 29 days get their give-up stored (no Google call).
 */
export async function runMeetFetch(
  client: MeetClient,
  store: MeetStore,
  options: { limit: number; budgetMs: number; now?: () => number },
): Promise<RunSummary> {
  const clock = options.now ?? Date.now;
  const started = clock();
  const summary: RunSummary = { connected: true, tracking: true, due: 0, tried: 0, saved: [], results: [], gaveUpTooOld: 0, stoppedEarly: false, error: null, note: null };
  const since = new Date(started - FETCH_MAX_AGE_MS - 2 * 24 * 60 * 60 * 1000).toISOString();
  const until = new Date(started).toISOString();
  const calls = await store.candidateCalls(since, until);
  const ids = calls.map((c) => c.id);
  const [have, rows] = await Promise.all([store.callsWithTranscript(ids), store.fetchRows(ids)]);
  if (!rows) {
    summary.tracking = false;
    summary.note = "call_transcript_fetches is missing: tries are not tracked (run portal/supabase/call_transcript_fetches.sql).";
  }
  const at = () => new Date(clock()).toISOString();

  const due: { call: MeetCall; code: string }[] = [];
  for (const call of calls) {
    const row = rows?.get(call.id) ?? null;
    const decision = fetchDecision(call, { hasTranscript: have.has(call.id), row, now: started });
    if (decision.due) due.push({ call, code: decision.code });
    else if (decision.why === "too_old" && rows && !row?.gave_up_at && !have.has(call.id)) {
      const end = callEndMs(call);
      if (end != null) {
        await store.saveFetchRow(call.id, { attempts: row?.attempts ?? 0, last_attempt_at: row?.last_attempt_at ?? null, last_result: TOO_OLD_REASON, gave_up_at: at() });
        summary.gaveUpTooOld += 1;
      }
    }
  }
  due.sort((a, b) => Date.parse(a.call.start_time ?? "") - Date.parse(b.call.start_time ?? ""));
  summary.due = due.length;

  for (const { call, code } of due) {
    if (summary.tried >= options.limit) break;
    if (clock() - started > options.budgetMs - 20_000) {
      summary.stoppedEarly = true;
      break;
    }
    let outcome: FetchOutcome;
    try {
      outcome = await fetchOneCall(client, store, call, code);
    } catch (error) {
      summary.error = error instanceof Error ? error.message : "Google Meet refused the request.";
      break;
    }
    summary.tried += 1;
    summary.results.push(resultOf(call.id, outcome));
    if (outcome.kind === "saved") summary.saved.push(outcome.transcriptId);
    const next = nextFetchRow(rows?.get(call.id) ?? null, outcome, at());
    if (next && rows) await store.saveFetchRow(call.id, next);
  }
  return summary;
}

/** Check Now for one call: the same look, skipping the 10-minute wait and an earlier give-up. */
export async function checkOneCall(
  client: MeetClient,
  store: MeetStore,
  call: MeetCall,
  now: number,
): Promise<{ outcome: FetchOutcome | null; why?: string; tracking: boolean }> {
  const [have, rows] = await Promise.all([store.callsWithTranscript([call.id]), store.fetchRows([call.id])]);
  const row = rows?.get(call.id) ?? null;
  const decision = fetchDecision(call, { hasTranscript: have.has(call.id), row, now, force: true });
  if (!decision.due) return { outcome: null, why: decision.why, tracking: Boolean(rows) };
  const outcome = await fetchOneCall(client, store, call, decision.code);
  // A Check Now that finds nothing again starts the count over rather than giving up for good.
  const base = row?.gave_up_at ? { ...row, attempts: 0, gave_up_at: null } : row;
  const next = nextFetchRow(base, outcome, new Date(now).toISOString());
  if (next && rows) await store.saveFetchRow(call.id, next);
  return { outcome, tracking: Boolean(rows) };
}
