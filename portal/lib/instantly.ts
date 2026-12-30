import "server-only";
import { unlessDemoCampaign } from "@/lib/demo";

// Instantly API v2: the calls the outreach campaign needs. Instantly only
// delivers: every email is rendered in the portal and passed per lead as
// custom variables. Docs: https://developer.instantly.ai
//
// Not confirmed by the public docs, so the code is defensive about them:
// account status codes (only 1 is treated as healthy), the warmup endpoint,
// and the pause endpoint.
//
// Every function that takes a campaign id refuses the demo client's ("demo-…",
// lib/demo.ts) before any network call.

const BASE = "https://api.instantly.ai/api/v2";
const TIMEOUT_MS = 30_000;

export type InstantlyResult<T> = { ok: true; value: T } | { ok: false; error: string; status?: number };

export function isInstantlyConfigured() {
  return Boolean(process.env.INSTANTLY_API_KEY);
}

async function call<T>(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<InstantlyResult<T>> {
  const key = process.env.INSTANTLY_API_KEY;
  if (!key) return { ok: false, error: "Instantly is not configured (INSTANTLY_API_KEY)." };
  try {
    const response = await fetch(`${BASE}${path}`, {
      method,
      // No Content-Type without a body: a JSON content type with an empty body is refused (400) on DELETE.
      headers: body === undefined ? { Authorization: `Bearer ${key}` } : { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    const text = await response.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!response.ok) {
      const message =
        data && typeof data === "object" && "message" in data ? String((data as { message: unknown }).message) : String(text).slice(0, 300);
      const hint =
        response.status === 401 ? " Check INSTANTLY_API_KEY." : response.status === 402 ? " The Instantly workspace has no active paid plan." : response.status === 429 ? " Rate limited; try again shortly." : "";
      return { ok: false, error: `Instantly ${response.status}: ${message || response.statusText}.${hint}`, status: response.status };
    }
    return { ok: true, value: data as T };
  } catch (err) {
    return { ok: false, error: `Instantly could not be reached: ${err instanceof Error ? err.message : "network error"}.` };
  }
}

// ---------------------------------------------------------------------------
// Inbox connection (OAuth): the client signs in with Google or Microsoft; no
// password ever reaches the portal.

export type OAuthProvider = "google" | "microsoft";

export function oauthInit(provider: OAuthProvider) {
  return call<{ session_id: string; auth_url: string; expires_at: string }>("POST", `/oauth/${provider}/init`, {});
}

export type OAuthStatus =
  | { status: "pending" }
  | { status: "success"; email: string; name?: string; account_id?: string }
  | { status: "error"; error?: string; error_description?: string }
  | { status: "expired" };

export async function oauthStatus(sessionId: string): Promise<InstantlyResult<OAuthStatus>> {
  const result = await call<OAuthStatus>("GET", `/oauth/session/status/${encodeURIComponent(sessionId)}`);
  // A finished session is deleted after its first read; a later read is a 404.
  if (!result.ok && result.status === 404) return { ok: true, value: { status: "expired" } };
  return result;
}

export type InstantlyAccount = { email: string; status?: number; warmup_status?: number; setup_pending?: boolean; stat_warmup_score?: number | null; daily_limit?: number | null };

export function getAccount(email: string) {
  return call<InstantlyAccount>("GET", `/accounts/${encodeURIComponent(email)}`);
}

/**
 * Adds a Gmail or Google Workspace inbox with a Google app password (IMAP and
 * SMTP), for when Google's sign-in is blocked. The password is passed on and
 * never stored or logged by the portal.
 */
export function createGoogleAccountWithAppPassword(input: { email: string; firstName: string; lastName: string; password: string }) {
  return call<InstantlyAccount>("POST", "/accounts", {
    email: input.email,
    first_name: input.firstName,
    last_name: input.lastName,
    provider_code: 2,
    imap_username: input.email,
    imap_password: input.password,
    imap_host: "imap.gmail.com",
    imap_port: 993,
    smtp_username: input.email,
    smtp_password: input.password,
    smtp_host: "smtp.gmail.com",
    smtp_port: 587,
  });
}

export function enableWarmup(emails: string[]) {
  return call<unknown>("POST", "/accounts/warmup/enable", { emails });
}

/** Removes an account from the sending workspace: an inbox connected by mistake a moment ago. */
export function deleteAccount(email: string) {
  return call<unknown>("DELETE", `/accounts/${encodeURIComponent(email)}`);
}

export function disableWarmup(emails: string[]) {
  return call<unknown>("POST", "/accounts/warmup/disable", { emails });
}

// ---------------------------------------------------------------------------
// Campaigns and leads

export type CampaignBody = Record<string, unknown>;

export function createCampaign(body: CampaignBody) {
  return call<{ id: string; status?: number }>("POST", "/campaigns", body);
}

export function activateCampaign(id: string): Promise<InstantlyResult<unknown>> {
  return unlessDemoCampaign([id], () => call<unknown>("POST", `/campaigns/${encodeURIComponent(id)}/activate`, {}));
}

/** Changes a campaign's settings, e.g. its daily limit as the weekly cap rises. */
export function updateCampaign(id: string, body: Record<string, unknown>): Promise<InstantlyResult<unknown>> {
  return unlessDemoCampaign([id], () => call<unknown>("PATCH", `/campaigns/${encodeURIComponent(id)}`, body));
}

/** Changes a sending account's settings: its daily limit applies across every campaign. */
export function updateAccount(email: string, body: Record<string, unknown>) {
  return call<unknown>("PATCH", `/accounts/${encodeURIComponent(email)}`, body);
}

export function pauseCampaign(id: string): Promise<InstantlyResult<unknown>> {
  return unlessDemoCampaign([id], () => call<unknown>("POST", `/campaigns/${encodeURIComponent(id)}/pause`, {}));
}

export type LeadInput = {
  email: string;
  first_name?: string | null;
  last_name?: string | null;
  company_name?: string | null;
  job_title?: string | null;
  custom_variables?: Record<string, string | number | boolean | null>;
};

export type AddLeadsResponse = {
  leads_uploaded?: number;
  skipped_count?: number;
  in_blocklist?: number;
  invalid_email_count?: number;
  created_leads?: { index: number; id: string; email?: string }[];
};

/**
 * Up to 1,000 leads per request. `skipIfInCampaign` sends Instantly's `skip_if_in_campaign`, which skips an address
 * that is in ANY campaign of the workspace (found 2026-12-06: investors shared between clients were left out).
 * No caller sets it any more; the pushes read the campaign's own leads instead.
 */
export function addLeads(campaignId: string, leads: LeadInput[], options: { skipIfInCampaign?: boolean } = {}): Promise<InstantlyResult<AddLeadsResponse>> {
  return unlessDemoCampaign([campaignId], () => call<AddLeadsResponse>("POST", "/leads/add", { campaign_id: campaignId, leads, skip_if_in_campaign: Boolean(options.skipIfInCampaign) }));
}

/**
 * Removes one lead from Instantly (DELETE /leads/{id}, no body): a loaded lead that must never be sent
 * (its fund's domain refuses our senders). A 404 means it is already gone: treated as done.
 */
export async function deleteLead(id: string): Promise<InstantlyResult<{ deleted: boolean; alreadyGone: boolean }>> {
  const result = await call<unknown>("DELETE", `/leads/${encodeURIComponent(id)}`);
  if (result.ok) return { ok: true, value: { deleted: true, alreadyGone: false } };
  if (result.status === 404) return { ok: true, value: { deleted: false, alreadyGone: true } };
  return result;
}

export function createWebhook(body: { target_hook_url: string; event_type: string; campaign: string; name: string; headers: Record<string, string> }): Promise<InstantlyResult<{ id: string }>> {
  return unlessDemoCampaign([body.campaign], () => call<{ id: string }>("POST", "/webhooks", body));
}

// ---------------------------------------------------------------------------
// Read-only health data for the War Room (scopes: accounts and campaigns, as above)

export type WarmupAggregate = { sent?: number; received?: number; landed_inbox?: number; landed_spam?: number; health_score?: number; health_score_label?: string };

/** Warm-up results per inbox: how many warm-up emails landed in the inbox or in spam, and Instantly's health score. Empty for an inbox with warm-up off. */
export function getWarmupAnalytics(emails: string[]) {
  return call<{ aggregate_data?: Record<string, WarmupAggregate> }>("POST", "/accounts/warmup-analytics", { emails });
}

export type CampaignAnalytics = {
  campaign_id: string;
  campaign_name?: string;
  /** 0 draft, 1 active, 2 paused, 3 completed, 4 running subsequences, -99 account suspended, -1 accounts unhealthy, -2 bounce protect. */
  campaign_status: number;
  emails_sent_count?: number;
  bounced_count?: number;
  reply_count?: number;
};

/** Instantly's own status and totals for the given campaigns. */
export function getCampaignsAnalytics(ids: string[]): Promise<InstantlyResult<CampaignAnalytics[]>> {
  const query = ids.map((id) => `ids=${encodeURIComponent(id)}`).join("&");
  return unlessDemoCampaign(ids, () => call<CampaignAnalytics[]>("GET", `/campaigns/analytics?${query}&exclude_total_leads_count=true`));
}

// ---------------------------------------------------------------------------
// Read-only reads for Weekly Readiness (scopes: campaigns and leads read). Nothing here changes
// anything in Instantly. The answers are returned raw (unknown) and read defensively by
// lib/outreach/readiness.ts (readCampaign, readLeadsPage): a shape it doesn't expect is a
// "couldn't read" watch, never "all good".

/** One campaign with its sequences, schedule, daily limit and status: GET /campaigns/{id}. */
export function getCampaign(id: string): Promise<InstantlyResult<unknown>> {
  return unlessDemoCampaign([id], () => call<unknown>("GET", `/campaigns/${encodeURIComponent(id)}`));
}

/** One page of a campaign's leads (at most 100): POST /leads/list with { campaign, limit, starting_after }. */
export function listCampaignLeads(campaignId: string, startingAfter?: string | null): Promise<InstantlyResult<unknown>> {
  return unlessDemoCampaign([campaignId], () => call<unknown>("POST", "/leads/list", { campaign: campaignId, limit: 100, ...(startingAfter ? { starting_after: startingAfter } : {}) }));
}

/** One email from the Unibox (a reply's email_id from the webhook): who actually sent it. Read by emailSender (lib/outreach/live.ts). */
export function getEmail(id: string) {
  return call<unknown>("GET", `/emails/${encodeURIComponent(id)}`);
}
