// The Google side of the Meet transcript fetch: a service account with domain-wide delegation,
// impersonating ONE configured user (GOOGLE_MEET_IMPERSONATE), scope meetings.space.readonly only.
// The token is an RS256 JWT signed with node's crypto (no Google SDK), exchanged at
// oauth2.googleapis.com, kept for its lifetime within one client (one run). The subject comes from
// the environment only: nothing here takes it from a request, the database or a transcript.
// Never logs or returns the key, the token or transcript text. Server code only (node:crypto);
// no "server-only" import so the tests can run it with a mocked fetch.

import { createPrivateKey, createSign, type KeyObject } from "node:crypto";
import {
  MEET_ENV,
  MEET_SCOPE,
  conferenceFilter,
  type MeetConferenceRecord,
  type MeetEntry,
  type MeetParticipant,
  type MeetTranscript,
} from "./meet.ts";

export const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const MEET_API = "https://meet.googleapis.com/v2";
const REQUEST_TIMEOUT_MS = 15_000;
/** Most pages read from one list (100 entries a page: 5,000 entries, far over a long call). */
const MAX_PAGES = 50;

export type MeetConfig = { serviceAccount: string; privateKey: KeyObject; subject: string };
export type MeetConfigResult = { ok: true; config: MeetConfig } | { ok: false; missing: string[]; problem: string | null };

const EMAIL = /^[^\s@,;<>"']+@[^\s@,;<>"']+\.[^\s@,;<>"']+$/;

/**
 * The fetch's settings from the environment. Off (ok false) when any is missing or unusable; the
 * reason never contains the key. The impersonated address must be exactly one email address.
 */
export function meetConfig(env: Record<string, string | undefined> = process.env): MeetConfigResult {
  const missing = MEET_ENV.filter((name) => !env[name]?.trim());
  if (missing.length) return { ok: false, missing: [...missing], problem: null };
  const serviceAccount = env.GOOGLE_MEET_SA_EMAIL!.trim();
  const subject = env.GOOGLE_MEET_IMPERSONATE!.trim().toLowerCase();
  if (!EMAIL.test(serviceAccount)) return { ok: false, missing: [], problem: "GOOGLE_MEET_SA_EMAIL is not an email address." };
  if (!EMAIL.test(subject)) return { ok: false, missing: [], problem: "GOOGLE_MEET_IMPERSONATE must be exactly one email address." };
  // Vercel keeps a pasted PEM's line breaks as the two characters "\n".
  const pem = env.GOOGLE_MEET_SA_PRIVATE_KEY!.replace(/\\n/g, "\n").trim();
  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey({ key: pem, format: "pem" });
    if (privateKey.asymmetricKeyType !== "rsa") throw new Error("not rsa");
  } catch {
    return { ok: false, missing: [], problem: "GOOGLE_MEET_SA_PRIVATE_KEY is not a readable RSA private key (PEM)." };
  }
  return { ok: true, config: { serviceAccount, privateKey, subject } };
}

/** A Meet setup or permission problem: the whole run stops, no call is marked. */
export class MeetAuthError extends Error {}
/** The run's deadline passed: no further Google request starts, in-flight ones are aborted. Nothing is marked. */
export class MeetDeadlineError extends Error {}
/** Any other failed request (status and Google's error code only, never the body text). */
export class MeetRequestError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const b64url = (data: Buffer | string) => Buffer.from(data).toString("base64url");

/** The signed JWT assertion for the token request. `sub` is always the configured address. */
export function signAssertion(config: MeetConfig, nowMs: number): string {
  const iat = Math.floor(nowMs / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const claims = { iss: config.serviceAccount, sub: config.subject, scope: MEET_SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 };
  const unsigned = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(config.privateKey);
  return `${unsigned}.${b64url(signature)}`;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** One request, aborted after 15 s or at the run's deadline, whichever comes first; none starts after the deadline. */
async function timedFetch(fetchImpl: FetchLike, url: string, init: RequestInit, clock: () => number, deadline: number): Promise<Response> {
  const left = deadline - clock();
  if (left <= 0) throw new MeetDeadlineError("The run's time is up.");
  const controller = new AbortController();
  const byDeadline = left < REQUEST_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), Math.min(REQUEST_TIMEOUT_MS, left));
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal, cache: "no-store" });
  } catch {
    if (controller.signal.aborted && byDeadline) throw new MeetDeadlineError("The run's time is up.");
    throw new MeetRequestError(controller.signal.aborted ? "Google did not answer in time." : "Could not reach Google.", 0);
  } finally {
    clearTimeout(timer);
  }
}

/** Google's error code from a failed answer ("PERMISSION_DENIED", "invalid_grant"), never its free text. */
async function errorCode(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    const e = body?.error;
    const code = typeof e === "string" ? e : e && typeof e === "object" && typeof (e as { status?: unknown }).status === "string" ? (e as { status: string }).status : "";
    return /^[A-Za-z_]{1,40}$/.test(code) ? code : "";
  } catch {
    return "";
  }
}

export type MeetClient = {
  listConferenceRecords(code: string, callStartMs: number): Promise<MeetConferenceRecord[]>;
  listTranscripts(recordName: string): Promise<MeetTranscript[]>;
  listEntries(transcriptName: string): Promise<MeetEntry[]>;
  listParticipants(recordName: string): Promise<MeetParticipant[]>;
};

const RECORD_NAME = /^conferenceRecords\/[A-Za-z0-9_-]{1,200}$/;
const TRANSCRIPT_NAME = /^conferenceRecords\/[A-Za-z0-9_-]{1,200}\/transcripts\/[A-Za-z0-9_-]{1,200}$/;

/**
 * A Meet API client for one run: the token is fetched once and kept until a minute before it
 * expires. `deadline` (ms): no request starts after it and one in flight is aborted at it.
 */
export function createMeetClient(config: MeetConfig, options: { fetch?: FetchLike; now?: () => number; deadline?: number } = {}): MeetClient {
  const fetchImpl: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
  const clock = options.now ?? Date.now;
  const deadline = options.deadline ?? Number.POSITIVE_INFINITY;
  let token: { value: string; until: number } | null = null;

  async function accessToken(): Promise<string> {
    if (token && clock() < token.until) return token.value;
    const body = new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: signAssertion(config, clock()) });
    const res = await timedFetch(fetchImpl, TOKEN_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: body.toString() }, clock, deadline);
    if (!res.ok) throw new MeetAuthError(`Google refused the service account token (${res.status}). Check the key and the domain-wide delegation for ${MEET_SCOPE}.`);
    const data = (await res.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown } | null;
    if (!data || typeof data.access_token !== "string" || !data.access_token) throw new MeetAuthError("Google's token answer had no access token.");
    const life = typeof data.expires_in === "number" && data.expires_in > 0 ? data.expires_in : 3600;
    token = { value: data.access_token, until: clock() + Math.max(0, life - 60) * 1000 };
    return token.value;
  }

  /**
   * `resource`: a list under one conference (its transcripts, entries, participants). A 403 there
   * is about that meeting only and is that call's error; a 401, or a 403 on the conference list
   * itself, is a setup problem that stops the run.
   */
  async function get<T>(path: string, params: Record<string, string>, resource: boolean): Promise<T> {
    const url = `${MEET_API}/${path}?${new URLSearchParams(params).toString()}`;
    const res = await timedFetch(fetchImpl, url, { headers: { authorization: `Bearer ${await accessToken()}` } }, clock, deadline);
    if (!res.ok) {
      const code = await errorCode(res);
      if (res.status === 401 || (res.status === 403 && !resource)) throw new MeetAuthError(`Google Meet refused the request (${res.status}). Check the domain-wide delegation and that the account can read its meetings.`);
      if (res.status === 403) throw new MeetRequestError("No access to this meeting's transcript (403).", 403);
      throw new MeetRequestError(`Google Meet answered ${res.status}${code ? ` ${code}` : ""}.`, res.status);
    }
    return (await res.json()) as T;
  }

  async function all<T>(path: string, key: string, params: Record<string, string>, resource = true): Promise<T[]> {
    const items: T[] = [];
    let pageToken = "";
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const data = await get<Record<string, unknown>>(path, pageToken ? { ...params, pageToken } : params, resource);
      const list = data?.[key];
      if (Array.isArray(list)) items.push(...(list as T[]));
      pageToken = typeof data?.nextPageToken === "string" ? data.nextPageToken : "";
      if (!pageToken) return items;
    }
    throw new MeetRequestError("Google Meet returned too many pages.", 0);
  }

  const record = (name: string) => {
    if (!RECORD_NAME.test(name)) throw new MeetRequestError("Unexpected conference record name.", 0);
    return name;
  };

  return {
    listConferenceRecords: (code, callStartMs) => all<MeetConferenceRecord>("conferenceRecords", "conferenceRecords", { filter: conferenceFilter(code, callStartMs), pageSize: "100" }, false),
    listTranscripts: (recordName) => all<MeetTranscript>(`${record(recordName)}/transcripts`, "transcripts", { pageSize: "100" }),
    listEntries: (transcriptName) => {
      if (!TRANSCRIPT_NAME.test(transcriptName)) throw new MeetRequestError("Unexpected transcript name.", 0);
      return all<MeetEntry>(`${transcriptName}/entries`, "transcriptEntries", { pageSize: "100" });
    },
    listParticipants: (recordName) => all<MeetParticipant>(`${record(recordName)}/participants`, "participants", { pageSize: "250" }),
  };
}
