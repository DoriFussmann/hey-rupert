import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createVerify, type KeyObject } from "node:crypto";
import { MEET_SCOPE, type FetchRow } from "./meet.ts";
import { MEET_API, TOKEN_URL, createMeetClient, meetConfig, type MeetConfig } from "./meet-google.ts";
import { checkOneCall, runMeetFetch, type MeetCall, type MeetStore } from "./meet-fetch.ts";

// A made-up key, account and meetings. No real Google call is made: fetch is mocked.
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const HOST = "team@heyrupert.com";
const ENV = { GOOGLE_MEET_SA_EMAIL: "fetcher@example-project.iam.gserviceaccount.com", GOOGLE_MEET_SA_PRIVATE_KEY: PEM.replace(/\n/g, "\\n"), GOOGLE_MEET_IMPERSONATE: HOST };

function config(): MeetConfig {
  const c = meetConfig(ENV);
  assert.ok(c.ok);
  return c.config;
}

const NOW = Date.parse("2026-12-17T18:00:00Z");

type Google = {
  tokenStatus?: number;
  /** meeting code → records (each with transcripts, entries pages, participants). */
  meetings: Record<
    string,
    {
      name: string;
      startTime: string;
      endTime?: string;
      transcripts: { name: string; state: string; startTime?: string; pages: { participant: string; text: string; startTime: string }[][] }[];
      participants: { name: string; signedinUser?: { displayName: string }; anonymousUser?: { displayName: string } }[];
    }[]
  >;
};

/** A fake Google: the token endpoint and the four Meet list calls, with paging. Records every request. */
function fakeGoogle(google: Google) {
  const log: { url: string; auth: string | null; body: string | null }[] = [];
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetchImpl = async (input: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    log.push({ url: input, auth: headers.get("authorization"), body: typeof init?.body === "string" ? init.body : null });
    if (input === TOKEN_URL) {
      if (google.tokenStatus && google.tokenStatus !== 200) return json(google.tokenStatus, { error: "unauthorized_client", error_description: "secret detail" });
      return json(200, { access_token: "fake-access-token", expires_in: 3599, token_type: "Bearer" });
    }
    if (headers.get("authorization") !== "Bearer fake-access-token") return json(401, { error: { status: "UNAUTHENTICATED" } });
    const url = new URL(input);
    assert.ok(input.startsWith(`${MEET_API}/`));
    const path = url.pathname.replace(/^\/v2\//, "");
    const page = Number(url.searchParams.get("pageToken") || 0);
    const all = Object.values(google.meetings).flat();
    if (path === "conferenceRecords") {
      const code = /space\.meeting_code = "([a-z-]+)"/.exec(url.searchParams.get("filter") ?? "")?.[1] ?? "";
      return json(200, { conferenceRecords: (google.meetings[code] ?? []).map(({ name, startTime, endTime }) => ({ name, startTime, endTime })) });
    }
    let m = /^(conferenceRecords\/[^/]+)\/transcripts$/.exec(path);
    if (m) return json(200, { transcripts: all.find((r) => r.name === m![1])!.transcripts.map(({ name, state, startTime }) => ({ name, state, startTime })) });
    m = /^(conferenceRecords\/[^/]+)\/participants$/.exec(path);
    if (m) return json(200, { participants: all.find((r) => r.name === m![1])!.participants });
    m = /^(conferenceRecords\/[^/]+\/transcripts\/[^/]+)\/entries$/.exec(path);
    if (m) {
      const t = all.flatMap((r) => r.transcripts).find((x) => x.name === m![1])!;
      return json(200, { transcriptEntries: t.pages[page] ?? [], ...(page + 1 < t.pages.length ? { nextPageToken: String(page + 1) } : {}) });
    }
    return json(404, { error: { status: "NOT_FOUND" } });
  };
  return { fetchImpl, log };
}

function memoryStore(calls: MeetCall[], opts: { pasted?: string[]; noTable?: boolean } = {}) {
  const transcripts = new Map<string, { id: string; source: string; body: string; externalDocId: string | null }>();
  for (const id of opts.pasted ?? []) transcripts.set(id, { id: `pasted-${id}`, source: "paste", body: "pasted text", externalDocId: null });
  const rows = new Map<string, FetchRow>();
  const store: MeetStore = {
    candidateCalls: async () => calls,
    callsWithTranscript: async (ids) => new Set(ids.filter((id) => transcripts.has(id))),
    fetchRows: async (ids) => (opts.noTable ? null : new Map(ids.filter((id) => rows.has(id)).map((id) => [id, rows.get(id)!]))),
    saveFetchRow: async (id, row) => {
      if (opts.noTable) return false;
      rows.set(id, row);
      return true;
    },
    insertTranscript: async ({ call, body, externalDocId }) => {
      if (transcripts.has(call.id)) return { ok: false, reason: "exists" };
      if ([...transcripts.values()].some((t) => t.externalDocId === externalDocId)) return { ok: false, reason: "duplicate" };
      const id = `meet-${call.id}`;
      transcripts.set(call.id, { id, source: "google_meet", body, externalDocId });
      return { ok: true, id };
    },
  };
  return { store, transcripts, rows };
}

const call = (id: string, code: string, over: Partial<MeetCall> = {}): MeetCall => ({
  id,
  prospect_id: `p-${id}`,
  status: "ACCEPTED",
  start_time: "2026-12-17T16:00:00Z",
  end_time: "2026-12-17T16:30:00Z",
  video_url: `https://meet.google.com/${code}?authuser=0`,
  ...over,
});

const say = (participant: string, text: string, startTime: string) => ({ participant, text, startTime });
const many = (n: number, w: string) => Array.from({ length: n }, () => w).join(" ");

const GOOGLE: Google = {
  meetings: {
    // Ready, two speakers, entries over two pages.
    "aaa-aaaa-aaa": [
      {
        name: "conferenceRecords/rec-ready",
        startTime: "2026-12-17T16:01:00Z",
        endTime: "2026-12-17T16:31:00Z",
        transcripts: [
          {
            name: "conferenceRecords/rec-ready/transcripts/tr-1",
            state: "FILE_GENERATED",
            pages: [
              [say("conferenceRecords/rec-ready/participants/h", `Welcome. ${many(20, "host")}`, "2026-12-17T16:01:10Z"), say("conferenceRecords/rec-ready/participants/f", many(15, "founder"), "2026-12-17T16:02:00Z")],
              [say("conferenceRecords/rec-ready/participants/f", many(5, "again"), "2026-12-17T16:03:00Z"), say("conferenceRecords/rec-ready/participants/h", "Thanks, talk soon.", "2026-12-17T16:04:00Z")],
            ],
          },
        ],
        participants: [
          { name: "conferenceRecords/rec-ready/participants/h", signedinUser: { displayName: "Host Example" } },
          { name: "conferenceRecords/rec-ready/participants/f", anonymousUser: { displayName: "Founder Example" } },
        ],
      },
    ],
    // A conference with no transcript (transcription was off).
    "bbb-bbbb-bbb": [{ name: "conferenceRecords/rec-none", startTime: "2026-12-17T16:00:00Z", endTime: "2026-12-17T16:30:00Z", transcripts: [], participants: [] }],
    // Transcript still being written.
    "ccc-cccc-ccc": [
      {
        name: "conferenceRecords/rec-writing",
        startTime: "2026-12-17T16:00:00Z",
        endTime: "2026-12-17T16:30:00Z",
        transcripts: [{ name: "conferenceRecords/rec-writing/transcripts/tr-w", state: "ENDED", pages: [] }],
        participants: [],
      },
    ],
    // "ddd-dddd-ddd": no conference at all.
  },
};

test("meetConfig: off when any variable is missing; the key's literal \\n is read; one address only", () => {
  assert.deepEqual(meetConfig({}), { ok: false, missing: ["GOOGLE_MEET_SA_EMAIL", "GOOGLE_MEET_SA_PRIVATE_KEY", "GOOGLE_MEET_IMPERSONATE"], problem: null });
  assert.deepEqual(meetConfig({ ...ENV, GOOGLE_MEET_IMPERSONATE: " " }), { ok: false, missing: ["GOOGLE_MEET_IMPERSONATE"], problem: null });
  const bad = meetConfig({ ...ENV, GOOGLE_MEET_SA_PRIVATE_KEY: "not a key" });
  assert.ok(!bad.ok && bad.problem && !bad.problem.includes("not a key"));
  for (const subject of ["a@heyrupert.com,b@heyrupert.com", "a@heyrupert.com b@heyrupert.com", "nobody"]) {
    const c = meetConfig({ ...ENV, GOOGLE_MEET_IMPERSONATE: subject });
    assert.ok(!c.ok && /exactly one email address/.test(c.problem ?? ""), subject);
  }
  const ok = meetConfig(ENV);
  assert.ok(ok.ok && ok.config.subject === HOST);
});

/** Every token request's JWT: signature valid, subject the configured address, scope read-only. */
function assertTokenRequests(log: { url: string; body: string | null }[], key: KeyObject) {
  const tokens = log.filter((l) => l.url === TOKEN_URL);
  assert.ok(tokens.length > 0);
  for (const t of tokens) {
    const params = new URLSearchParams(t.body ?? "");
    assert.equal(params.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
    const [h, c, s] = (params.get("assertion") ?? "").split(".");
    assert.deepEqual(JSON.parse(Buffer.from(h, "base64url").toString()), { alg: "RS256", typ: "JWT" });
    const claims = JSON.parse(Buffer.from(c, "base64url").toString());
    assert.equal(claims.sub, HOST);
    assert.equal(claims.iss, ENV.GOOGLE_MEET_SA_EMAIL);
    assert.equal(claims.scope, MEET_SCOPE);
    assert.equal(claims.aud, TOKEN_URL);
    assert.equal(claims.exp - claims.iat, 3600);
    assert.ok(createVerify("RSA-SHA256").update(`${h}.${c}`).verify(key, Buffer.from(s, "base64url")));
  }
}

test("the run: ready transcript saved; no record, no transcript and not ready recorded; a pasted one never touched", async () => {
  const google = fakeGoogle(GOOGLE);
  const calls = [
    call("ready", "aaa-aaaa-aaa"),
    call("none", "bbb-bbbb-bbb"),
    call("writing", "ccc-cccc-ccc"),
    call("missing", "ddd-dddd-ddd"),
    call("pasted", "aaa-aaaa-aaa"),
    call("cancelled", "aaa-aaaa-aaa", { status: "CANCELLED" }),
    call("zoom", "x", { video_url: "https://zoom.us/j/1" }),
    call("soon", "aaa-aaaa-aaa", { start_time: "2026-12-17T17:30:00Z", end_time: "2026-12-17T17:55:00Z" }),
  ];
  const mem = memoryStore(calls, { pasted: ["pasted"] });
  const client = createMeetClient(config(), { fetch: google.fetchImpl, now: () => NOW });
  const summary = await runMeetFetch(client, mem.store, { limit: 10, budgetMs: 60_000, now: () => NOW });

  assert.equal(summary.error, null);
  assert.equal(summary.due, 4);
  assert.deepEqual(summary.saved, ["meet-ready"]);
  assert.deepEqual(Object.fromEntries(summary.results.map((r) => [r.callId, r.result])), { ready: "saved", none: "not_found", writing: "not_ready", missing: "not_found" });

  const saved = mem.transcripts.get("ready")!;
  assert.equal(saved.source, "google_meet");
  assert.equal(saved.externalDocId, "conferenceRecords/rec-ready/transcripts/tr-1");
  assert.equal(saved.body, [`Host Example: Welcome. ${many(20, "host")}`, `Founder Example: ${many(15, "founder")} ${many(5, "again")}`, "Host Example: Thanks, talk soon."].join("\n"));
  // The pasted transcript is still the paste.
  assert.equal(mem.transcripts.get("pasted")!.source, "paste");
  assert.ok(!google.log.some((l) => l.url.includes("pasted")));

  assert.equal(mem.rows.get("none")!.attempts, 1);
  assert.match(mem.rows.get("none")!.last_result!, /no transcript/);
  assert.equal(mem.rows.get("writing")!.attempts, 0);
  assert.match(mem.rows.get("writing")!.last_result!, /^Not ready/);
  assert.match(mem.rows.get("missing")!.last_result!, /No Google Meet conference/);
  assert.equal(mem.rows.has("ready"), false);

  // One token for the whole run; every request carries it; the subject is the configured address.
  assert.equal(google.log.filter((l) => l.url === TOKEN_URL).length, 1);
  assert.ok(google.log.filter((l) => l.url !== TOKEN_URL).every((l) => l.auth === "Bearer fake-access-token"));
  assertTokenRequests(google.log, publicKey);
  // Both pages of entries were read.
  assert.equal(google.log.filter((l) => l.url.includes("tr-1/entries")).length, 2);
  // Nothing in the run's result holds transcript text.
  assert.ok(!JSON.stringify(summary).includes("founder founder"));
});

test("a 401 from the token exchange stops the run, marks no call and leaks no detail", async () => {
  const google = fakeGoogle({ ...GOOGLE, tokenStatus: 401 });
  const mem = memoryStore([call("ready", "aaa-aaaa-aaa"), call("none", "bbb-bbbb-bbb")]);
  const summary = await runMeetFetch(createMeetClient(config(), { fetch: google.fetchImpl, now: () => NOW }), mem.store, { limit: 5, budgetMs: 60_000, now: () => NOW });
  assert.match(summary.error ?? "", /refused the service account token \(401 unauthorized_client\)/);
  assert.ok(!(summary.error ?? "").includes("secret detail"));
  assert.ok(!(summary.error ?? "").includes("PRIVATE KEY"));
  assert.equal(summary.tried, 0);
  assert.equal(mem.rows.size, 0);
  assert.equal(mem.transcripts.size, 0);
  assertTokenRequests(google.log, publicKey);
});

test("limit, give-up after repeated empty tries, and a missing attempts table", async () => {
  const google = fakeGoogle(GOOGLE);
  const mem = memoryStore([call("none", "bbb-bbbb-bbb"), call("missing", "ddd-dddd-ddd")]);
  const client = createMeetClient(config(), { fetch: google.fetchImpl, now: () => NOW });
  const once = await runMeetFetch(client, mem.store, { limit: 1, budgetMs: 60_000, now: () => NOW });
  assert.equal(once.tried, 1);
  for (let i = 0; i < 10; i += 1) await runMeetFetch(client, mem.store, { limit: 5, budgetMs: 60_000, now: () => NOW });
  assert.ok(mem.rows.get("none")!.gave_up_at);
  assert.equal(mem.rows.get("none")!.attempts, 8);
  const after = await runMeetFetch(client, mem.store, { limit: 5, budgetMs: 60_000, now: () => NOW });
  assert.equal(after.due, 0);

  const untracked = memoryStore([call("ready", "aaa-aaaa-aaa")], { noTable: true });
  const s = await runMeetFetch(client, untracked.store, { limit: 5, budgetMs: 60_000, now: () => NOW });
  assert.equal(s.tracking, false);
  assert.match(s.note ?? "", /call_transcript_fetches is missing/);
  assert.deepEqual(s.saved, ["meet-ready"]);
});

test("stops early near the time budget", async () => {
  let t = NOW;
  const google = fakeGoogle(GOOGLE);
  const mem = memoryStore([call("none", "bbb-bbbb-bbb"), call("missing", "ddd-dddd-ddd")]);
  const client = createMeetClient(config(), { fetch: async (u, i) => ((t += 30_000), google.fetchImpl(u, i)), now: () => t });
  const s = await runMeetFetch(client, mem.store, { limit: 5, budgetMs: 60_000, now: () => t });
  assert.equal(s.tried, 1);
  assert.equal(s.stoppedEarly, true);
});

test("Check Now: tries a call the run gave up on, and never replaces a pasted transcript", async () => {
  const google = fakeGoogle(GOOGLE);
  const mem = memoryStore([], { pasted: ["pasted"] });
  mem.rows.set("ready", { attempts: 8, last_attempt_at: null, last_result: "No conference.", gave_up_at: "2026-12-17T17:00:00Z" });
  const client = createMeetClient(config(), { fetch: google.fetchImpl, now: () => NOW });
  const r = await checkOneCall(client, mem.store, call("ready", "aaa-aaaa-aaa"), NOW);
  assert.deepEqual(r.outcome, { kind: "saved", transcriptId: "meet-ready" });
  const p = await checkOneCall(client, mem.store, call("pasted", "aaa-aaaa-aaa"), NOW);
  assert.equal(p.outcome, null);
  assert.equal(p.why, "has_transcript");
  // A gave-up call checked again and still empty starts the count over.
  mem.rows.set("none", { attempts: 8, last_attempt_at: null, last_result: "x", gave_up_at: "2026-12-17T17:00:00Z" });
  await checkOneCall(client, mem.store, call("none", "bbb-bbbb-bbb"), NOW);
  assert.deepEqual([mem.rows.get("none")!.attempts, mem.rows.get("none")!.gave_up_at], [1, null]);
  assertTokenRequests(google.log, publicKey);
});

test("the same Google transcript is never saved for two calls on one link", async () => {
  const google = fakeGoogle(GOOGLE);
  const mem = memoryStore([call("first", "aaa-aaaa-aaa"), call("second", "aaa-aaaa-aaa", { start_time: "2026-12-17T16:10:00Z", end_time: "2026-12-17T16:40:00Z" })]);
  const s = await runMeetFetch(createMeetClient(config(), { fetch: google.fetchImpl, now: () => NOW }), mem.store, { limit: 5, budgetMs: 60_000, now: () => NOW });
  assert.deepEqual(s.saved, ["meet-first"]);
  assert.ok(mem.rows.get("second")!.gave_up_at);
  assert.match(mem.rows.get("second")!.last_result!, /already saved for another call/);
});
