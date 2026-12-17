import { test } from "node:test";
import assert from "node:assert/strict";
import { speakerStats } from "../prospects/call-review.ts";
import {
  FETCH_MAX_AGE_MS,
  MAX_FAILED_ATTEMPTS,
  UNKNOWN_SPEAKER,
  buildTranscript,
  conferenceFilter,
  fetchDecision,
  meetStatus,
  nextFetchRow,
  parseMeetCode,
  pickConferenceRecord,
  speakerName,
  transcriptsReady,
  type FetchCall,
} from "./meet.ts";

// All data here is made up.

test("parseMeetCode reads meet.google.com links, with or without a query, and nothing else", () => {
  assert.equal(parseMeetCode("https://meet.google.com/abc-defg-hij"), "abc-defg-hij");
  assert.equal(parseMeetCode("https://meet.google.com/abc-defg-hij?authuser=0&hs=122"), "abc-defg-hij");
  assert.equal(parseMeetCode("https://meet.google.com/ABC-DEFG-HIJ/"), "abc-defg-hij");
  assert.equal(parseMeetCode("  http://meet.google.com/abc-defg-hij#x "), "abc-defg-hij");
  for (const bad of [
    null,
    "",
    "abc-defg-hij",
    "https://meet.google.com/",
    "https://meet.google.com/lookup/somename",
    "https://meet.google.com/abc-defg-hij/extra",
    "https://meet.google.com.evil.example/abc-defg-hij",
    "https://evil.example/meet.google.com/abc-defg-hij",
    "https://user@meet.google.com/abc-defg-hij",
    "https://zoom.us/j/123456789",
    "https://meet.google.com/abc-defg-hi1",
    "javascript:alert(1)",
  ]) {
    assert.equal(parseMeetCode(bad), null, String(bad));
  }
});

test("conferenceFilter asks for the code around the call's start and refuses anything that isn't a code", () => {
  const start = Date.parse("2026-12-01T17:00:00Z");
  assert.equal(conferenceFilter("abc-defg-hij", start), 'space.meeting_code = "abc-defg-hij" AND start_time >= "2026-12-01T16:30:00.000Z" AND start_time <= "2026-12-01T20:00:00.000Z"');
  assert.throws(() => conferenceFilter('abc" OR 1=1', start));
});

test("pickConferenceRecord: inside the window, a record with a transcript first, then the closest start", () => {
  const start = Date.parse("2026-12-01T17:00:00Z");
  const rec = (name: string, at: string, transcripts = 0) => ({ name, startTime: at, transcripts: Array.from({ length: transcripts }, (_, i) => ({ name: `${name}/transcripts/t${i}` })) });
  // A reused link: last week's meeting and tomorrow's are outside the window.
  assert.equal(pickConferenceRecord([rec("conferenceRecords/old", "2026-11-24T17:00:00Z", 1), rec("conferenceRecords/next", "2026-12-02T17:00:00Z", 1)], start), null);
  // The call ran twice: closest start wins when both or neither have transcripts.
  assert.equal(pickConferenceRecord([rec("conferenceRecords/a", "2026-12-01T17:40:00Z"), rec("conferenceRecords/b", "2026-12-01T17:02:00Z")], start)?.name, "conferenceRecords/b");
  // A record with a transcript beats a closer one without.
  assert.equal(pickConferenceRecord([rec("conferenceRecords/a", "2026-12-01T17:40:00Z", 1), rec("conferenceRecords/b", "2026-12-01T17:02:00Z")], start)?.name, "conferenceRecords/a");
  // Edges: 30 minutes early is in, 31 is out; 3 h late is in.
  assert.equal(pickConferenceRecord([rec("conferenceRecords/e", "2026-12-01T16:30:00Z")], start)?.name, "conferenceRecords/e");
  assert.equal(pickConferenceRecord([rec("conferenceRecords/e", "2026-12-01T16:29:00Z")], start), null);
  assert.equal(pickConferenceRecord([rec("conferenceRecords/l", "2026-12-01T20:00:00Z")], start)?.name, "conferenceRecords/l");
  assert.equal(pickConferenceRecord([{ name: "conferenceRecords/x" }], start), null);
});

test("speakerName keeps a name the review reads back, and falls back to Unknown speaker", () => {
  assert.equal(speakerName("Alex Example"), "Alex Example");
  assert.equal(speakerName("  Alex:  [Example] "), "Alex Example");
  assert.equal(speakerName("One Two Three Four Five Six"), "One Two Three Four Five");
  assert.equal(speakerName(""), UNKNOWN_SPEAKER);
  assert.equal(speakerName(null), UNKNOWN_SPEAKER);
  assert.equal(speakerName("+1 555-***-**12"), UNKNOWN_SPEAKER);
  assert.equal(speakerName("Notes"), UNKNOWN_SPEAKER);
  assert.equal(speakerName("Älva Exempel"), "Älva Exempel");
});

const words = (n: number, w = "word") => Array.from({ length: n }, () => w).join(" ");

test("buildTranscript: Name: text lines, merged turns, sessions in time order, unknown participants", () => {
  const participants = [
    { name: "conferenceRecords/r1/participants/p1", signedinUser: { user: "users/1", displayName: "Host Person" } },
    { name: "conferenceRecords/r1/participants/p2", anonymousUser: { displayName: "Guest: Founder" } },
    { name: "conferenceRecords/r1/participants/p3", phoneUser: { displayName: "+1 555-***-**12" } },
  ];
  const later = {
    transcript: { name: "conferenceRecords/r1/transcripts/t2", state: "FILE_GENERATED", startTime: "2026-12-01T17:20:00Z" },
    entries: [
      { participant: "conferenceRecords/r1/participants/p9", text: "who is this", startTime: "2026-12-01T17:21:00Z" },
      { participant: "conferenceRecords/r1/participants/p3", text: "calling in", startTime: "2026-12-01T17:22:00Z" },
    ],
  };
  const first = {
    transcript: { name: "conferenceRecords/r1/transcripts/t1", state: "FILE_GENERATED", startTime: "2026-12-01T17:00:00Z" },
    entries: [
      // Out of order on purpose; one multi-line entry.
      { participant: "conferenceRecords/r1/participants/p2", text: `Thanks for having me.\n${words(10, "founder")}`, startTime: "2026-12-01T17:01:00Z" },
      { participant: "conferenceRecords/r1/participants/p1", text: `Hi there. ${words(12, "host")}`, startTime: "2026-12-01T17:00:10Z" },
      { participant: "conferenceRecords/r1/participants/p1", text: "Let me explain.", startTime: "2026-12-01T17:00:40Z" },
      { participant: "conferenceRecords/r1/participants/p2", text: "   ", startTime: "2026-12-01T17:02:00Z" },
      { participant: "conferenceRecords/r1/participants/p2", text: words(8, "more"), startTime: "2026-12-01T17:03:00Z" },
    ],
  };
  const built = buildTranscript("conferenceRecords/r1", [later, first], participants);
  assert.ok(built.ok);
  assert.equal(
    built.body,
    [
      `Host Person: Hi there. ${words(12, "host")} Let me explain.`,
      `Guest Founder: Thanks for having me. ${words(10, "founder")} ${words(8, "more")}`,
      `${UNKNOWN_SPEAKER}: who is this`,
      "Phone caller: calling in",
    ].join("\n"),
  );
  // Several sessions joined: the conference record is the stored id.
  assert.equal(built.externalDocId, "conferenceRecords/r1");

  // The review's speaker reading sees exactly these speakers, with every word counted.
  const stats = speakerStats(built.body);
  assert.equal(stats.labeled, true);
  assert.deepEqual(stats.speakers.map((s) => s.label).sort(), ["Guest Founder", "Host Person", "Phone caller", UNKNOWN_SPEAKER].sort());
  assert.equal(stats.speakers.find((s) => s.label === "Host Person")?.words, 17);
  assert.equal(stats.speakers.reduce((n, s) => n + s.words, 0), stats.totalWords);

  // One session: the transcript's own name.
  const one = buildTranscript("conferenceRecords/r1", [first], participants);
  assert.ok(one.ok && one.externalDocId === "conferenceRecords/r1/transcripts/t1");
});

test("buildTranscript refuses empty, too short and too long transcripts", () => {
  const p = [{ name: "x/p1", signedinUser: { displayName: "A Person" } }];
  const session = (text: string) => ({ transcript: { name: "conferenceRecords/r/transcripts/t", state: "FILE_GENERATED" }, entries: [{ participant: "x/p1", text }] });
  assert.deepEqual(buildTranscript("conferenceRecords/r", [], p), { ok: false, reason: "The meeting has no transcript (transcription was not on).", permanent: false });
  const empty = buildTranscript("conferenceRecords/r", [session("  ")], p);
  assert.ok(!empty.ok && empty.permanent);
  const short = buildTranscript("conferenceRecords/r", [session("hello there")], p);
  assert.ok(!short.ok && /too short/.test(short.reason));
  const long = buildTranscript("conferenceRecords/r", [session(words(45_000, "long"))], p);
  assert.ok(!long.ok && long.permanent && /over the 200,000/.test(long.reason));
});

test("transcriptsReady needs every session FILE_GENERATED", () => {
  assert.equal(transcriptsReady([]), false);
  assert.equal(transcriptsReady([{ name: "a", state: "FILE_GENERATED" }, { name: "b", state: "ENDED" }]), false);
  assert.equal(transcriptsReady([{ name: "a", state: "STARTED" }]), false);
  assert.equal(transcriptsReady([{ name: "a", state: "FILE_GENERATED" }]), true);
});

const NOW = Date.parse("2026-12-17T18:00:00Z");
const call = (over: Partial<FetchCall> = {}): FetchCall => ({
  id: "c1",
  status: "ACCEPTED",
  start_time: "2026-12-17T16:00:00Z",
  end_time: "2026-12-17T16:30:00Z",
  video_url: "https://meet.google.com/abc-defg-hij",
  ...over,
});

test("fetchDecision: which calls to try", () => {
  const ctx = { hasTranscript: false, row: null, now: NOW };
  assert.deepEqual(fetchDecision(call(), ctx), { due: true, code: "abc-defg-hij" });
  for (const status of ["CANCELLED", "REJECTED", "RESCHEDULED"]) assert.deepEqual(fetchDecision(call({ status }), ctx), { due: false, why: "cancelled" });
  assert.deepEqual(fetchDecision(call({ video_url: "https://zoom.us/j/1" }), ctx), { due: false, why: "no_link" });
  assert.deepEqual(fetchDecision(call(), { ...ctx, hasTranscript: true }), { due: false, why: "has_transcript" });
  // Ended 5 minutes ago: wait; 10 minutes: go.
  assert.deepEqual(fetchDecision(call({ end_time: "2026-12-17T17:55:00Z" }), ctx), { due: false, why: "not_ended" });
  assert.equal(fetchDecision(call({ end_time: "2026-12-17T17:50:00Z" }), ctx).due, true);
  // No end time: start + 1 hour.
  assert.deepEqual(fetchDecision(call({ start_time: "2026-12-17T17:00:00Z", end_time: null }), ctx), { due: false, why: "not_ended" });
  assert.equal(fetchDecision(call({ start_time: "2026-12-17T16:50:00Z", end_time: null }), ctx).due, true);
  assert.deepEqual(fetchDecision(call({ start_time: null, end_time: null }), ctx), { due: false, why: "no_time" });
  // 29 days.
  const old = new Date(NOW - FETCH_MAX_AGE_MS - 60_000).toISOString();
  assert.deepEqual(fetchDecision(call({ start_time: old, end_time: old }), ctx), { due: false, why: "too_old" });
  const gaveUp = { attempts: 8, last_attempt_at: null, last_result: "x", gave_up_at: "2026-12-17T17:00:00Z" };
  assert.deepEqual(fetchDecision(call(), { ...ctx, row: gaveUp }), { due: false, why: "gave_up" });
  // Check Now skips the wait and the give-up, not the rest.
  assert.equal(fetchDecision(call({ end_time: "2026-12-17T17:58:00Z" }), { ...ctx, force: true }).due, true);
  assert.equal(fetchDecision(call(), { ...ctx, row: gaveUp, force: true }).due, true);
  assert.deepEqual(fetchDecision(call(), { ...ctx, hasTranscript: true, force: true }), { due: false, why: "has_transcript" });
  assert.deepEqual(fetchDecision(call({ start_time: "2026-12-17T19:00:00Z", end_time: "2026-12-17T19:30:00Z" }), { ...ctx, force: true }), { due: false, why: "not_ended" });
});

test("nextFetchRow: not ready isn't counted; give up after the limit or at once when permanent", () => {
  const at = "2026-12-17T18:00:00.000Z";
  assert.equal(nextFetchRow(null, { kind: "saved", transcriptId: "t" }, at), null);
  assert.equal(nextFetchRow(null, { kind: "has_transcript" }, at), null);
  assert.deepEqual(nextFetchRow(null, { kind: "not_ready", reason: "writing" }, at), { attempts: 0, last_attempt_at: at, last_result: "Not ready: writing", gave_up_at: null });
  const seven = { attempts: MAX_FAILED_ATTEMPTS - 1, last_attempt_at: null, last_result: null, gave_up_at: null };
  assert.deepEqual(nextFetchRow(seven, { kind: "not_found", reason: "none" }, at), { attempts: MAX_FAILED_ATTEMPTS, last_attempt_at: at, last_result: "none", gave_up_at: at });
  assert.equal(nextFetchRow(seven, { kind: "error", reason: "503" }, at)?.gave_up_at, null);
  assert.equal(nextFetchRow(null, { kind: "not_found", reason: "empty", permanent: true }, at)?.gave_up_at, at);
});

test("meetStatus: what the admin sees on a call with no transcript", () => {
  const base = { connected: true, missing: [], row: null, now: NOW, checkedText: null };
  assert.equal(meetStatus(call({ video_url: null }), base).kind, "no_link");
  const off = meetStatus(call(), { ...base, connected: false, missing: ["GOOGLE_MEET_SA_EMAIL", "GOOGLE_MEET_IMPERSONATE"] });
  assert.equal(off.kind, "not_connected");
  assert.match(off.text, /^Google Meet not connected\. Set GOOGLE_MEET_SA_EMAIL, GOOGLE_MEET_IMPERSONATE in Vercel/);
  assert.equal(meetStatus(call(), base).text, "Waiting for the Google Meet transcript (not checked yet)");
  assert.equal(
    meetStatus(call(), { ...base, row: { attempts: 0, last_attempt_at: "x", last_result: "Not ready: writing", gave_up_at: null }, checkedText: "Dec 17, 10:00 AM" }).text,
    "Waiting for the Google Meet transcript (checked Dec 17, 10:00 AM) · Not ready: writing",
  );
  assert.equal(meetStatus(call(), { ...base, row: { attempts: 8, last_attempt_at: "x", last_result: "No conference.", gave_up_at: "x" } }).text, "Not found in Google Meet: No conference.");
  const old = new Date(NOW - FETCH_MAX_AGE_MS - 60_000).toISOString();
  assert.equal(meetStatus(call({ start_time: old, end_time: old }), base).kind, "not_found");
});
