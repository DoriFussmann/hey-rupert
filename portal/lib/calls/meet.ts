// Google Meet transcripts for sales calls: after a call ends, its Meet transcript is read from the
// host account and saved as the call's transcript (call_transcripts, source 'google_meet'), so the
// call review runs with no paste. Pure module, safe in the browser and in tests: the meeting code
// in a call's link, which conference record is the call, the transcript text in the "Name: text"
// shape the review's talk-ratio count reads (lib/prospects/call-review.ts speakerStats), which
// calls to try, and what the admin sees. The Google side is ./meet-google.ts, the loop
// ./meet-fetch.ts, the database side ./meet-server.ts.

import { TRANSCRIPT_MAX_CHARS, cleanTranscript } from "../prospects/call-review.ts";

// ---------------------------------------------------------------------------
// Settings

/** The only scope ever asked for: read-only access to the host's meetings. */
export const MEET_SCOPE = "https://www.googleapis.com/auth/meetings.space.readonly";

/** The environment variables that switch the fetch on. All three must be set. */
export const MEET_ENV = ["GOOGLE_MEET_SA_EMAIL", "GOOGLE_MEET_SA_PRIVATE_KEY", "GOOGLE_MEET_IMPERSONATE"] as const;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** A call is tried once it ended this long ago (Meet needs a few minutes to write the transcript). */
export const FETCH_AFTER_END_MS = 10 * MINUTE;
/** Google deletes transcript entries 30 days after the conference ends; stop a day before. */
export const FETCH_MAX_AGE_MS = 29 * DAY;
/** A call with no end time is taken to last this long. */
export const DEFAULT_CALL_MS = 60 * MINUTE;
/** Tries that found nothing (no conference, no transcript) before giving up. "Not ready yet" doesn't count. */
export const MAX_FAILED_ATTEMPTS = 8;
/** The conference that is the call started between 30 minutes before and 3 hours after the booked start. */
export const MATCH_BEFORE_MS = 30 * MINUTE;
export const MATCH_AFTER_MS = 3 * 60 * MINUTE;

// ---------------------------------------------------------------------------
// The meeting code

const MEET_CODE = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/;

/** The meeting code ("abc-defg-hij") of a Google Meet link, or null for anything else. */
export function parseMeetCode(videoUrl: string | null | undefined): string | null {
  if (typeof videoUrl !== "string" || !videoUrl.trim()) return null;
  let url: URL;
  try {
    url = new URL(videoUrl.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.hostname.toLowerCase() !== "meet.google.com" || url.username || url.password || url.port) return null;
  const code = url.pathname.replace(/^\/+|\/+$/g, "").toLowerCase();
  return MEET_CODE.test(code) ? code : null;
}

/** Whether a string is a meeting code this module produced (safe to put in a Meet API filter). */
export const isMeetCode = (code: string) => MEET_CODE.test(code);

// ---------------------------------------------------------------------------
// Google's shapes (only the fields read)

export type MeetConferenceRecord = { name: string; startTime?: string; endTime?: string };
export type MeetTranscriptState = "STATE_UNSPECIFIED" | "STARTED" | "ENDED" | "FILE_GENERATED";
export type MeetTranscript = { name: string; state?: MeetTranscriptState | string; startTime?: string; endTime?: string };
export type MeetEntry = { name?: string; participant?: string; text?: string; startTime?: string; endTime?: string };
export type MeetParticipant = {
  name: string;
  signedinUser?: { user?: string; displayName?: string };
  anonymousUser?: { displayName?: string };
  phoneUser?: { displayName?: string };
};

const ms = (iso: string | null | undefined) => {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(at) ? null : at;
};

/** The Meet API filter for the conferences of one meeting code around the call's start. */
export function conferenceFilter(code: string, callStartMs: number): string {
  if (!isMeetCode(code)) throw new Error("Not a meeting code.");
  const from = new Date(callStartMs - MATCH_BEFORE_MS).toISOString();
  const to = new Date(callStartMs + MATCH_AFTER_MS).toISOString();
  return `space.meeting_code = "${code}" AND start_time >= "${from}" AND start_time <= "${to}"`;
}

/**
 * Which conference record is the call, when a link was reused or the call ran twice: one that
 * started from 30 minutes before to 3 hours after the booked start; among those, one with a
 * transcript first, then the closest start. Null when none fits.
 */
export function pickConferenceRecord(
  records: (MeetConferenceRecord & { transcripts?: MeetTranscript[] })[],
  callStartMs: number,
): (MeetConferenceRecord & { transcripts?: MeetTranscript[] }) | null {
  const fits = records
    .map((record) => ({ record, start: ms(record.startTime) }))
    .filter((r): r is { record: (typeof records)[number]; start: number } => r.start != null && r.start >= callStartMs - MATCH_BEFORE_MS && r.start <= callStartMs + MATCH_AFTER_MS);
  fits.sort((a, b) => {
    const ta = a.record.transcripts?.length ? 0 : 1;
    const tb = b.record.transcripts?.length ? 0 : 1;
    if (ta !== tb) return ta - tb;
    return Math.abs(a.start - callStartMs) - Math.abs(b.start - callStartMs);
  });
  return fits[0]?.record ?? null;
}

// ---------------------------------------------------------------------------
// The transcript text

export const UNKNOWN_SPEAKER = "Unknown speaker";
export const PHONE_SPEAKER = "Phone caller";

// Words the review's speaker reading treats as headings, not names (call-review.ts NOT_A_SPEAKER).
const RESERVED = /^(note|notes|summary|transcript|attendees|agenda|action items?|next steps?|http|https|re|subject|date|time|meeting)$/i;

/**
 * A display name as a speaker label the review reads back as the same name: no colons or brackets,
 * at most 5 words and 60 characters, starting with a letter. Otherwise "Unknown speaker".
 */
export function speakerName(raw: string | null | undefined): string {
  const words = (raw ?? "")
    .replace(/[\u0000-\u001f\u007f:[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .slice(0, 5);
  let label = words.join(" ");
  if (label.length > 60) label = label.slice(0, 60).replace(/\s+\S*$/, "").trim() || label.slice(0, 60).trim();
  if (!label || !/^[A-Za-z\u00C0-\u1FFF\u2070-\uFFFF]/.test(label) || RESERVED.test(label) || /\d{1,2}:\d{2}/.test(label)) return UNKNOWN_SPEAKER;
  return label;
}

/** Participant resource name → speaker label. */
export function participantNames(participants: MeetParticipant[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const p of participants) {
    if (!p?.name) continue;
    const label = p.signedinUser
      ? speakerName(p.signedinUser.displayName)
      : p.anonymousUser
        ? speakerName(p.anonymousUser.displayName)
        : p.phoneUser
          ? PHONE_SPEAKER
          : UNKNOWN_SPEAKER;
    names.set(p.name, label);
  }
  return names;
}

export type TranscriptSession = { transcript: MeetTranscript; entries: MeetEntry[] };

export type BuiltTranscript =
  | { ok: true; body: string; externalDocId: string; speakers: string[] }
  | { ok: false; reason: string; permanent: boolean };

/**
 * The call's transcript as "Name: text" lines, one per turn: sessions in time order, entries in
 * time order, consecutive entries of one speaker merged, unknown participants as "Unknown speaker".
 * The stored id is the transcript's resource name, or the conference record's when several
 * sessions are joined (stable either way: every session must be FILE_GENERATED first).
 */
export function buildTranscript(recordName: string, sessions: TranscriptSession[], participants: MeetParticipant[]): BuiltTranscript {
  if (!sessions.length) return { ok: false, reason: "The meeting has no transcript (transcription was not on).", permanent: false };
  const names = participantNames(participants);
  const ordered = [...sessions].sort((a, b) => (ms(a.transcript.startTime) ?? 0) - (ms(b.transcript.startTime) ?? 0));
  const turns: { speaker: string; text: string }[] = [];
  for (const session of ordered) {
    const entries = session.entries
      .map((entry, i) => ({ entry, i, at: ms(entry.startTime) }))
      .sort((a, b) => (a.at ?? 0) - (b.at ?? 0) || a.i - b.i);
    for (const { entry } of entries) {
      const text = (entry.text ?? "").replace(/\s+/g, " ").trim();
      if (!text) continue;
      const speaker = (entry.participant && names.get(entry.participant)) || UNKNOWN_SPEAKER;
      const last = turns[turns.length - 1];
      if (last && last.speaker === speaker) last.text = `${last.text} ${text}`;
      else turns.push({ speaker, text });
    }
  }
  if (!turns.length) return { ok: false, reason: "The transcript is empty.", permanent: true };
  const body = turns.map((t) => `${t.speaker}: ${t.text}`).join("\n");
  if (body.length > TRANSCRIPT_MAX_CHARS) {
    return { ok: false, reason: `The transcript is ${body.length.toLocaleString("en-US")} characters, over the ${TRANSCRIPT_MAX_CHARS.toLocaleString("en-US")} limit. Paste the part you need.`, permanent: true };
  }
  const clean = cleanTranscript(body);
  if (!clean.ok) return { ok: false, reason: clean.error === "That is too short to be a call transcript." ? "The transcript is too short to be the call." : clean.error, permanent: true };
  const externalDocId = ordered.length === 1 ? ordered[0].transcript.name : recordName;
  return { ok: true, body: clean.body, externalDocId, speakers: Array.from(new Set(turns.map((t) => t.speaker))) };
}

/** Whether every transcript session is written out (FILE_GENERATED); otherwise Meet is still on it. */
export const transcriptsReady = (transcripts: MeetTranscript[]) => transcripts.length > 0 && transcripts.every((t) => t.state === "FILE_GENERATED");

// ---------------------------------------------------------------------------
// Which calls to try

export type FetchCall = { id: string; status: string; start_time: string | null; end_time: string | null; video_url: string | null };
export type FetchRow = { attempts: number; last_attempt_at: string | null; last_result: string | null; gave_up_at: string | null };

export type FetchDecision =
  | { due: true; code: string }
  | { due: false; why: "cancelled" | "no_link" | "not_ended" | "has_transcript" | "gave_up" | "too_old" | "no_time" };

const NOT_HELD = new Set(["CANCELLED", "REJECTED", "RESCHEDULED"]);

/** The call's end (booked end, or start + 1 hour), ms. */
export function callEndMs(call: Pick<FetchCall, "start_time" | "end_time">): number | null {
  const end = ms(call.end_time);
  if (end != null) return end;
  const start = ms(call.start_time);
  return start == null ? null : start + DEFAULT_CALL_MS;
}

/**
 * Whether to look for this call's transcript now: held (not cancelled, rejected or moved), a Meet
 * link, ended 10 minutes to 29 days ago, no transcript yet (a pasted one always wins), not given
 * up. `force` (Check Now) skips the 10-minute wait and the give-up, never the rest.
 */
export function fetchDecision(call: FetchCall, ctx: { hasTranscript: boolean; row: FetchRow | null; now: number; force?: boolean }): FetchDecision {
  if (NOT_HELD.has(String(call.status).toUpperCase())) return { due: false, why: "cancelled" };
  const code = parseMeetCode(call.video_url);
  if (!code) return { due: false, why: "no_link" };
  if (ctx.hasTranscript) return { due: false, why: "has_transcript" };
  const start = ms(call.start_time);
  const end = callEndMs(call);
  if (start == null || end == null) return { due: false, why: "no_time" };
  if (ctx.now - end > FETCH_MAX_AGE_MS) return { due: false, why: "too_old" };
  if (!ctx.force) {
    if (ctx.now - end < FETCH_AFTER_END_MS) return { due: false, why: "not_ended" };
    if (ctx.row?.gave_up_at) return { due: false, why: "gave_up" };
  } else if (ctx.now < start) {
    return { due: false, why: "not_ended" };
  }
  return { due: true, code };
}

export const TOO_OLD_REASON = "More than 29 days after the call: Google deletes Meet transcripts 30 days after a meeting.";

/** What one try found. `not_ready` doesn't count as a failed try; the others do (and `permanent` gives up at once). */
export type FetchOutcome =
  | { kind: "saved"; transcriptId: string }
  | { kind: "has_transcript" }
  | { kind: "not_ready"; reason: string }
  | { kind: "not_found"; reason: string; permanent?: boolean }
  | { kind: "error"; reason: string };

/** The attempt row after a try. Null: leave it as it is (saved, or a transcript was already there). */
export function nextFetchRow(row: FetchRow | null, outcome: FetchOutcome, at: string): FetchRow | null {
  if (outcome.kind === "saved" || outcome.kind === "has_transcript") return null;
  const attempts = (row?.attempts ?? 0) + (outcome.kind === "not_ready" ? 0 : 1);
  const giveUp = outcome.kind === "not_found" && (outcome.permanent || attempts >= MAX_FAILED_ATTEMPTS);
  const reason = outcome.reason.slice(0, 300);
  return {
    attempts,
    last_attempt_at: at,
    last_result: outcome.kind === "not_ready" ? `Not ready: ${reason}` : outcome.kind === "error" ? `Error: ${reason}` : reason,
    gave_up_at: giveUp ? at : (row?.gave_up_at ?? null),
  };
}

// ---------------------------------------------------------------------------
// What the admin sees on a call with no transcript

export type MeetStatusView =
  | { kind: "not_connected"; text: string }
  | { kind: "no_link"; text: string }
  | { kind: "waiting"; text: string }
  | { kind: "not_found"; text: string };

export function meetStatus(
  call: FetchCall,
  ctx: { connected: boolean; missing: string[]; problem?: string | null; row: FetchRow | null; now: number; checkedText: string | null; trackingOff?: boolean },
): MeetStatusView {
  if (!parseMeetCode(call.video_url)) return { kind: "no_link", text: "This call has no Google Meet link, so its transcript can't be fetched: paste it." };
  if (!ctx.connected) {
    const fix = ctx.problem ? ctx.problem : `Set ${ctx.missing.join(", ")} in Vercel to fetch transcripts automatically.`;
    return { kind: "not_connected", text: `Google Meet not connected. ${fix}` };
  }
  const end = callEndMs(call);
  if (ctx.row?.gave_up_at) return { kind: "not_found", text: `Not found in Google Meet: ${ctx.row.last_result ?? "nothing found"}` };
  if (end != null && ctx.now - end > FETCH_MAX_AGE_MS) return { kind: "not_found", text: `Not found in Google Meet: ${TOO_OLD_REASON}` };
  const checked = ctx.checkedText ? `checked ${ctx.checkedText}` : ctx.trackingOff ? "checks not tracked yet" : "not checked yet";
  const last = ctx.row?.last_result ? ` · ${ctx.row.last_result}` : "";
  return { kind: "waiting", text: `Waiting for the Google Meet transcript (${checked})${last}` };
}
