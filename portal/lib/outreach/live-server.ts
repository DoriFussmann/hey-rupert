import "server-only";
import { DEMO_REFUSAL, isDemoCampaignRow } from "@/lib/demo";
import { demoClients, demoRefusal } from "@/lib/demo-server";
import { withSharedReads } from "@/lib/shared-reads";
import { SAME_DAY_SWAP_BOUNCE_LIMIT } from "@/lib/outreach/bounce";
import { timingSafeEqual } from "crypto";
import type { createServiceClient } from "@/lib/supabase/admin";
import {
  activateCampaign,
  addLeads,
  listCampaignLeads,
  createCampaign,
  createWebhook,
  deleteAccount,
  disableWarmup,
  enableWarmup,
  getAccount,
  isInstantlyConfigured,
  createGoogleAccountWithAppPassword,
  oauthInit,
  oauthStatus,
  pauseCampaign,
  updateAccount,
  updateCampaign,
  type OAuthProvider,
} from "@/lib/instantly";
import { advanceStage } from "@/lib/kickoff";
import { ensureContactGroups, loadCampaignState, loadGroupCopy, rebuildAfterCopyConfirmed } from "@/lib/outreach/campaign-server";
import { groupCampaignName, groupEmails, groupLeadFor, groupSequenceSteps, matchesGroup } from "@/lib/outreach/group-campaign";
import { asSourceBucket, BUCKET_LABEL, footerSwitches, SOURCE_BUCKETS, type SourceBucket, type SourceCopy, type SourceGroupCopy } from "@/lib/outreach/source-copy";
import { offDayFor } from "@/lib/outreach/holidays";
import { loadDayChoices, loadSendDays } from "@/lib/outreach/sending-days-server";
import { appPasswordFailure, checkAppPasswordForm, type AppPasswordInput, sameInbox } from "@/lib/outreach/inbox-connect";
import {
  launchStage,
  resolveStuck,
  runActivate,
  runAddLeads,
  settingsBlocker,
  type LaunchRow,
  type LaunchStage,
  type PushOutcome,
} from "@/lib/outreach/launch";
import { emailsPerContact } from "@/lib/outreach/campaign";
import { asEmailCopy } from "@/lib/setup";
import { loadSetupStep, loadSetupSteps } from "@/lib/setup-server";
import { loadOutreachMessages } from "@/lib/outreach/core-server";
import type { OutreachMessageView } from "@/lib/outreach/core-server";
import { inboxBlockText, inboxDown } from "@/lib/outreach/inbox-health";
import { campaignRunning, checkStop, type StopReason, type StoppedBy } from "@/lib/outreach/stop";
import { firstSendText, firstSendWindow, launchProgressText, pushInstant, targetSendDay, upcomingDays, type UpcomingDay } from "@/lib/outreach/presend";
import { isApproved } from "@/lib/outreach/core";
import {
  asLiveSettings,
  campaignBody,
  goLiveGaps,
  inboxHealthy,
  inboxStatusText,
  dripQueue,
  FALLBACK_OPT_OUT_LINE,
  testAddress,
  addDays,
  capForWeek,
  dayCap,
  paceStartOf,
  paceWeekOf,
  softLaunchHint,
  localDate,
  MAX_DAILY_EMAILS,
  newInvestorRoom,
  roomCarry,
  nextWeekday,
  firstEmailDay,
  pushChunking,
  SAME_DAY_SWAP_OVER_CAP,
  sameDaySwapOpen,
  planPauseNote,
  sendingPlan,
  type LiveSettings,
  type SendDayHolds,
  type PlanWeek,
} from "@/lib/outreach/live";
import { PORTAL_URL } from "@/lib/portal-url";
import { agreedMonthlyFee } from "@/lib/package";
import { isStripeInvoiceLink, STRIPE_INVOICE_LINK_ERROR } from "@/lib/service-order";
import {
  DEFAULT_LAUNCH_CONFIRMATION,
  cleanPostalAddress,
  fillLaunchConfirmation,
  planMonthsOf,
  postalAddressProblem,
  withPostalAddress,
} from "@/lib/launch-confirmation";
import { LAUNCH_CONFIRMATION_SLUG, SERVICE_ORDER_SLUG } from "@/lib/form-fields";
import { type PaidInvoice } from "@/lib/stripe-webhook";
import { matchCampaignInvoice } from "@/lib/stripe-match";

type ServiceClient = ReturnType<typeof createServiceClient>;
type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export const OUTREACH_LIVE_MISSING =
  "The Go Live columns are missing. Run portal/supabase/outreach_live.sql and portal/supabase/launch_request.sql in the Supabase SQL editor, then try again.";

function tableError(message: string, code?: string) {
  return code === "42703" || code === "42P01" || /outreach_replies|outreach_events|inbox_email|instantly_campaign_id|pushed_at|launch_requested/.test(message) || message.toLowerCase().includes("schema cache")
    ? OUTREACH_LIVE_MISSING
    : message;
}

const WARMUP_MISSING = "The warm-up switch is not set up yet. Run portal/supabase/inbox_warmup.sql in the Supabase SQL editor.";

const LIVE_STAGES_FROM = ["setup"];

const TIER_NAMES: Record<number, string> = { 1: "Core", 2: "Sphere", 3: "Tier 3", 4: "Tier 4" };

export const CONSENT_TEXT = (inbox: string) =>
  `I authorize Rupert to send the investor emails I approved from ${inbox}, in my name, and to receive the replies so he can pass on the ones that matter.`;

// ---------------------------------------------------------------------------
// The live row

export type LiveRow = {
  settings: LiveSettings;
  inbox_email: string | null;
  inbox_account_id: string | null;
  inbox_connected_at: string | null;
  inbox_status: number | null;
  inbox_checked_at: string | null;
  oauth_session_id: string | null;
  oauth_expires_at: string | null;
  invoice_url: string | null;
  invoice_paid_at: string | null;
  instantly_campaign_id: string | null;
  instantly_webhook_id: string | null;
  /** One Instantly campaign per copy group (group-campaign.ts). */
  group_campaigns: GroupCampaigns;
  /** Every Instantly campaign of the client: the group campaigns, and a single one from before groups. */
  instantly_campaign_ids: string[];
  /** Campaigns stopped for good (Rupert started fresh): kept for replies and analytics, never started, paused or capped again. */
  retired_campaign_ids: string[];
  /** The campaigns' start date in Instantly, set by Activate: the first send day. */
  send_start_day: string | null;
  live_at: string | null;
  live_by: string | null;
  wave2_pushed_at: string | null;
  paused_at: string | null;
  test_campaign_id: string | null;
  test_sent_at: string | null;
  launch_requested_at: string | null;
  launch_requested_by: string | null;
  /** Go Live step 1 (Add leads, paused): claimed, then done. See lib/outreach/launch.ts. */
  leads_adding_at: string | null;
  leads_added_at: string | null;
  leads_added_count: number | null;
  leads_add_note: string | null;
  holiday_paused_at: string | null;
  /** The client chose inbox warm-up in Instantly. Off unless they switch it on. */
  warmup_enabled: boolean;
  /** Stop Campaign: who stopped it and why. Null while running, and for a pause from before this existed. */
  stopped_by: StoppedBy | null;
  stop_reason: string | null;
  stop_note: string | null;
};

const s = (value: unknown) => (value == null || value === "" ? null : String(value));

export type GroupCampaigns = Partial<Record<SourceBucket, { id: string; webhook_id: string | null }>>;

function asGroupCampaigns(value: unknown): GroupCampaigns {
  const out: GroupCampaigns = {};
  if (!value || typeof value !== "object") return out;
  for (const bucket of SOURCE_BUCKETS) {
    const entry = (value as Record<string, unknown>)[bucket] as Record<string, unknown> | undefined;
    if (entry && typeof entry.id === "string" && entry.id) out[bucket] = { id: entry.id, webhook_id: typeof entry.webhook_id === "string" ? entry.webhook_id : null };
  }
  return out;
}

/** Every Instantly campaign of a client: pause, resume, holiday, activate and the daily cap act on all of them. */
export function campaignIdsOf(row: { instantly_campaign_id?: unknown; instantly_campaign_ids?: unknown; group_campaigns?: unknown }) {
  const ids = [
    ...(Array.isArray(row.instantly_campaign_ids) ? row.instantly_campaign_ids.map(String) : []),
    ...Object.values(asGroupCampaigns(row.group_campaigns)).map((entry) => entry!.id),
    ...(row.instantly_campaign_id ? [String(row.instantly_campaign_id)] : []),
  ];
  return Array.from(new Set(ids.filter(Boolean)));
}

/** The campaigns Rupert still runs: every campaign but the retired ones. Activate, pause, the Send Day Guard and the cap act on these. */
export function activeCampaignIdsOf(row: { instantly_campaign_id?: unknown; instantly_campaign_ids?: unknown; group_campaigns?: unknown; retired_campaign_ids?: unknown }) {
  const retired = new Set(Array.isArray(row.retired_campaign_ids) ? row.retired_campaign_ids.map(String) : []);
  return campaignIdsOf(row).filter((id) => !retired.has(id));
}

/** Runs one Instantly call per campaign; the first failure is reported (the rest still run). */
async function forEachCampaign(ids: string[], call: (id: string) => Promise<{ ok: true } | { ok: false; error: string }>): Promise<{ ok: true } | { ok: false; error: string }> {
  let failed: string | null = null;
  for (const id of ids) {
    const result = await call(id);
    if (!result.ok && !failed) failed = `${result.error} (campaign ${id})`;
  }
  return failed ? { ok: false, error: failed } : { ok: true };
}

export async function loadLiveRow(supabase: ServiceClient, clientId: string): Promise<Result<LiveRow>> {
  const { data, error } = await supabase.from("outreach_campaigns").select("*").eq("client_id", clientId).maybeSingle();
  if (error) return { ok: false, error: tableError(error.message, error.code) };
  const row = (data ?? {}) as Record<string, unknown>;
  return {
    ok: true,
    value: {
      settings: asLiveSettings(row.settings),
      inbox_email: s(row.inbox_email),
      inbox_account_id: s(row.inbox_account_id),
      inbox_connected_at: s(row.inbox_connected_at),
      inbox_status: row.inbox_status == null ? null : Number(row.inbox_status),
      inbox_checked_at: s(row.inbox_checked_at),
      oauth_session_id: s(row.oauth_session_id),
      oauth_expires_at: s(row.oauth_expires_at),
      invoice_url: s(row.invoice_url),
      invoice_paid_at: s(row.invoice_paid_at),
      instantly_campaign_id: s(row.instantly_campaign_id),
      instantly_webhook_id: s(row.instantly_webhook_id),
      group_campaigns: asGroupCampaigns(row.group_campaigns),
      instantly_campaign_ids: Array.isArray(row.instantly_campaign_ids) ? row.instantly_campaign_ids.map(String).filter(Boolean) : [],
      retired_campaign_ids: Array.isArray(row.retired_campaign_ids) ? row.retired_campaign_ids.map(String).filter(Boolean) : [],
      send_start_day: s(row.send_start_day),
      live_at: s(row.live_at),
      live_by: s(row.live_by),
      wave2_pushed_at: s(row.wave2_pushed_at),
      paused_at: s(row.paused_at),
      test_campaign_id: s(row.test_campaign_id),
      test_sent_at: s(row.test_sent_at),
      launch_requested_at: s(row.launch_requested_at),
      launch_requested_by: s(row.launch_requested_by),
      leads_adding_at: s(row.leads_adding_at),
      leads_added_at: s(row.leads_added_at),
      leads_added_count: row.leads_added_count == null ? null : Number(row.leads_added_count),
      leads_add_note: s(row.leads_add_note),
      holiday_paused_at: s(row.holiday_paused_at),
      warmup_enabled: row.warmup_enabled === true,
      stopped_by: row.stopped_by === "client" || row.stopped_by === "admin" ? row.stopped_by : null,
      stop_reason: s(row.stop_reason),
      stop_note: s(row.stop_note),
    },
  };
}

function stopOf(row: LiveRow) {
  return row.paused_at && row.stopped_by ? { by: row.stopped_by, reason: row.stop_reason, note: row.stop_note } : null;
}

function launchRowOf(row: LiveRow): LaunchRow {
  return {
    live_at: row.live_at,
    leads_adding_at: row.leads_adding_at,
    leads_added_at: row.leads_added_at,
    leads_added_count: row.leads_added_count,
    leads_add_note: row.leads_add_note,
  };
}

async function saveLive(supabase: ServiceClient, clientId: string, patch: Record<string, unknown>): Promise<Result<null>> {
  const { error } = await supabase
    .from("outreach_campaigns")
    .upsert({ client_id: clientId, ...patch, updated_at: new Date().toISOString() }, { onConflict: "client_id" });
  return error ? { ok: false, error: tableError(error.message, error.code) } : { ok: true, value: null };
}

export type NextBatch = {
  /** The send day (YYYY-MM-DD) the batch is for. */
  day: string;
  week: number;
  /** At the Soft Launch pace (its first 10 sending days, or after them until Go Live is approved). Kept under its old name. */
  warmup: boolean;
  /** "Soft Launch · day 7 of 10", or null at full pace. */
  paceHint: string | null;
  /** Emails a day that week (first emails and follow-ups). */
  cap: number;
  /** New investors that fit that day: the batch size. */
  room: number;
  /** Of them, contacts that passed the check and are next in line. */
  ready: number;
  /** Contacts still in line that haven't been checked yet. */
  unchecked: number;
};

/** The next send day's batch, as the pre-send check and Add Leads see it. */
function nextBatchOf(messages: OutreachMessageView[], r: LiveRow, holds: SendDayHolds | null, now = Date.now()): NextBatch {
  const settings = r.settings;
  const tz = settings.timezone;
  const day = targetSendDay(now, tz);
  const week = paceWeekOf(r, settings, day, holds);
  const cap = dayCap(capForWeek(settings, week), day, holds);
  const room = newInvestorRoom(messages, day, settings, cap, emailsPerContact(messages) - 1, r.send_start_day, false, roomCarry(holds, day));
  const queue = dripQueue(messages, { delayDays: settings.wave2_delay_days, releasedEarly: Boolean(r.wave2_pushed_at), limit: 0, now: pushInstant(day) });
  const start = paceStartOf({ liveAt: r.live_at, sendStartDay: r.send_start_day, settings });
  return {
    day,
    week,
    warmup: week <= settings.ramp.length,
    paceHint: start ? softLaunchHint(settings, start, day, holds) : null,
    cap,
    room,
    ready: Math.min(room, queue.filter((m) => m.send_check === "pass").length),
    unchecked: queue.filter((m) => !m.send_check).length,
  };
}

export type LiveState = {
  instantlyReady: boolean;
  campaignReady: boolean;
  /** Why the campaign isn't ready, for Rupert. */
  campaignNote: string | null;
  inbox: { email: string; connectedAt: string | null; status: number | null; statusText: string; healthy: boolean; /** Disconnected in Instantly: the client has to reconnect it. */ down: boolean; checkedAt: string | null } | null;
  /** Inbox warm-up in Instantly: the client's choice, off by default. */
  warmup: boolean;
  invoice: { url: string | null; paidAt: string | null };
  settings: LiveSettings;
  live: {
    at: string;
    by: string | null;
    campaignId: string | null;
    wave2PushedAt: string | null;
    pausedAt: string | null;
    /** Paused for a US federal holiday; starts again on the next Business Day. */
    holidayPausedAt: string | null;
    /** Stop Campaign: who stopped it and why, while it is stopped. */
    stop: { by: StoppedBy; reason: string | null; note: string | null } | null;
  } | null;
  gaps: string[];
  /** The copy groups and their Instantly campaigns (null: not created yet). */
  groupCampaigns: { bucket: SourceBucket; label: string; id: string | null }[];
  counts: { funds: number; wave1: number; wave2: number; pushed: number; waiting: number };
  /** Pre-send email check, for contacts not yet in Instantly: passed, failed (moved out), not checked yet. */
  presend: { passed: number; failed: number; unchecked: number; lastAt: string | null };
  /** The next send day's batch: its size (Soft Launch or full pace) and how much of it passed the pre-send check. */
  nextBatch: NextBatch;
  /** Setup step 4: pushed to the client (with the invoice and an email), and confirmed when live. */
  step: { version: number; pushedAt: string | null; emailedAt: string | null; status: string } | null;
  testSentAt: string | null;
  consentText: string | null;
  /** Test Pilot client: every email goes to a + address of `testRecipient`, minutes apart. */
  testMode: boolean;
  /** A real client in a test run: every email goes to a + address of `testRecipient`, at the real pace. */
  redirected: boolean;
  testRecipient: string;
  /** Emails each contact gets: 3 for copy by fund type, 2 for copy by source. */
  emailsPerContact: number;
  /** Go Live in two steps: Add leads (paused), then Activate. */
  launch: {
    stage: LaunchStage;
    addingSince: string | null;
    addedAt: string | null;
    addedCount: number;
    note: string | null;
    campaignId: string | null;
  };
  /** The client approved the launch; Rupert clicks Go Live (within 24 hours). */
  requested: { at: string; by: string | null } | null;
  /** Week by week: projected before launch, with the current week once live. */
  plan: PlanWeek[];
  /** The line over the plan while the campaign is paused (live.ts planPauseNote). */
  planPause?: string | null;
  /** The Launch Confirmation the client confirmed when approving the launch. */
  confirmation: { at: string; version: number | null; text: string } | null;
  /** The client's postal address, for the foot of the first email. */
  postalAddress: string;
};

/** What the client confirmed and their postal address. Empty before launch_confirmation.sql has run. */
async function loadConfirmed(supabase: ServiceClient, clientId: string) {
  const [doc, client] = await Promise.all([
    supabase
      .from("signed_documents")
      .select("signed_content, signed_at, template_version")
      .eq("client_id", clientId)
      .eq("doc_type", LAUNCH_CONFIRMATION_SLUG)
      .is("archived_at", null)
      .maybeSingle(),
    supabase.from("clients").select("postal_address").eq("id", clientId).maybeSingle(),
  ]);
  return {
    confirmation:
      doc.data?.signed_at && doc.data.signed_content
        ? {
            at: String(doc.data.signed_at),
            version: doc.data.template_version != null ? Number(doc.data.template_version) : null,
            text: String(doc.data.signed_content),
          }
        : null,
    postalAddress: cleanPostalAddress(client.data?.postal_address != null ? String(client.data.postal_address) : ""),
  };
}

export async function loadLiveState(
  supabase: ServiceClient,
  clientId: string,
  /** `rebuilt`: the caller has just run `rebuildAfterCopyConfirmed` itself (the panel request, which must do it before its shared reads start). */
  options: { rebuilt?: boolean } = {},
): Promise<Result<LiveState>> {
  // A copy the client re-confirmed after the build: rebuild before reading, so neither side waits on the other.
  if (!options.rebuilt) await rebuildAfterCopyConfirmed(supabase, clientId);
  // These five write nothing, and three of them read the same rows: the campaign state reads every
  // contact and the setup steps, and so do the lines below and the group copy. Shared, each is read
  // once (two full contact loads per open of the Go Live panel before, megabytes each). The scope
  // starts after the rebuild above, so nothing here is from before it.
  const [row, campaign, messages, confirmed, groups] = await withSharedReads(() =>
    Promise.all([
      loadLiveRow(supabase, clientId),
      loadCampaignState(supabase, clientId),
      loadOutreachMessages(supabase, clientId),
      loadConfirmed(supabase, clientId),
      loadGroupCopy(supabase, clientId),
    ]),
  );
  if (!row.ok) return row;
  if (!campaign.ok) return campaign;
  if (!messages.ok) return messages;
  const r = row.value;
  const c = campaign.value;
  const campaignNote = !c.built
    ? "Build the campaign first."
    : c.stale
      ? c.stale
      : c.notApproved > 0
        ? `${c.notApproved} contact${c.notApproved === 1 ? " was" : "s were"} edited since approval. Approve them or move them to reserve.`
        : c.blockers[0] ?? null;
  const campaignReady = !campaignNote;
  const healthy = inboxHealthy(r.inbox_status);
  const pushed = messages.value.filter((m) => m.pushed_at).length;
  const testMode = await isTestPilot(supabase, clientId);
  const redirected = !testMode && r.settings.redirect_to_test_inbox;
  const perContact = emailsPerContact(messages.value);
  const waiting = messages.value.filter((m) => m.slot === "active" && !m.pushed_at && isApproved(m) && !m.fund_stopped_at).length;
  const all = (c.summary?.wave1 ?? 0) + (c.summary?.wave2 ?? 0) || messages.value.filter((m) => m.slot === "active" && isApproved(m)).length;
  const total = (testMode || redirected) && r.settings.contact_limit > 0 ? Math.min(all, r.settings.contact_limit) : all;
  const today = localDate(Date.now(), r.settings.timezone);
  const approvedActive = messages.value.filter((m) => m.slot === "active" && isApproved(m));
  const tiers = [1, 2, 3, 4].map((tier) => ({ label: TIER_NAMES[tier], count: approvedActive.filter((m) => m.tier === tier).length }));
  // Send Days (CEO, 2026-12-10): read once, for the plan and the next batch. Null before launch.
  const holds = await loadSendDays(supabase, clientId, r);
  const plan = sendingPlan({
    total,
    tiers,
    settings: r.settings,
    launchDay: paceStartOf({ liveAt: r.live_at, sendStartDay: r.send_start_day, settings: r.settings }) ?? nextWeekday(addDays(today, 1)),
    today: r.live_at ? today : null,
    followups: perContact - 1,
    holds,
  });
  const planPause = planPauseNote(holds);
  const stepRead = await loadSetupStep(supabase, clientId, "go_live");
  const stepRow = stepRead.ok ? stepRead.row : null;
  const step =
    stepRow && stepRow.version > 0
      ? {
          version: stepRow.version,
          pushedAt: stepRow.published_at,
          emailedAt: stepRow.history.find((entry) => entry.version === stepRow.version)?.emailed_at ?? null,
          status: stepRow.status,
        }
      : null;
  return {
    ok: true,
    value: {
      instantlyReady: isInstantlyConfigured() && Boolean(process.env.INSTANTLY_WEBHOOK_SECRET),
      campaignReady,
      campaignNote,
      inbox: r.inbox_email
        ? { email: r.inbox_email, connectedAt: r.inbox_connected_at, status: r.inbox_status, statusText: inboxStatusText(r.inbox_status), healthy, down: inboxDown(r.inbox_status), checkedAt: r.inbox_checked_at }
        : null,
      warmup: r.warmup_enabled,
      invoice: { url: r.invoice_url, paidAt: r.invoice_paid_at },
      settings: r.settings,
      live: r.live_at
        ? { at: r.live_at, by: r.live_by, campaignId: campaignIdsOf(r).join(", ") || null, wave2PushedAt: r.wave2_pushed_at, pausedAt: r.paused_at, holidayPausedAt: r.holiday_paused_at, stop: stopOf(r) }
        : null,
      gaps: goLiveGaps({
        campaignReady,
        inboxConnected: Boolean(r.inbox_email),
        inboxHealthy: healthy,
        invoicePaid: Boolean(r.invoice_paid_at),
        alreadyLive: Boolean(r.live_at),
      }),
      step,
      groupCampaigns: SOURCE_BUCKETS.filter((bucket) => {
        const group = groups.get(bucket);
        return Boolean(group && groupEmails(group).length > 0);
      }).map((bucket) => ({ bucket, label: BUCKET_LABEL[bucket], id: r.group_campaigns[bucket]?.id ?? null })),
      counts: {
        funds: c.summary?.funds ?? 0,
        wave1: c.summary?.wave1 ?? 0,
        wave2: c.summary?.wave2 ?? 0,
        pushed,
        waiting,
      },
      presend: {
        passed: messages.value.filter((m) => m.slot === "active" && !m.pushed_at && m.send_check === "pass").length,
        failed: messages.value.filter((m) => !m.pushed_at && m.send_check === "fail").length,
        unchecked: messages.value.filter((m) => m.slot === "active" && !m.pushed_at && !m.send_check && isApproved(m)).length,
        lastAt: messages.value.reduce<string | null>((at, m) => (m.send_check_at && (!at || m.send_check_at > at) ? m.send_check_at : at), null),
      },
      nextBatch: nextBatchOf(messages.value, r, holds),
      testSentAt: r.test_sent_at,
      consentText: r.inbox_email ? CONSENT_TEXT(r.inbox_email) : null,
      testMode,
      redirected,
      testRecipient: testMode || redirected ? testRecipientOf(r.settings) : "",
      emailsPerContact: perContact,
      launch: {
        stage: launchStage(launchRowOf(r)),
        addingSince: r.leads_adding_at,
        addedAt: r.leads_added_at,
        addedCount: r.leads_added_count ?? 0,
        note: r.leads_add_note,
        campaignId: campaignIdsOf(r).join(", ") || null,
      },
      requested: r.launch_requested_at ? { at: r.launch_requested_at, by: r.launch_requested_by } : null,
      plan,
      planPause,
      confirmation: confirmed.confirmation,
      postalAddress: confirmed.postalAddress,
    },
  };
}

// ---------------------------------------------------------------------------
// The client's inbox

export async function startInboxConnect(supabase: ServiceClient, clientId: string, provider: OAuthProvider): Promise<Result<{ authUrl: string }>> {
  const demo = await demoRefusal(supabase, clientId);
  if (demo) return demo;
  if (!isInstantlyConfigured()) return { ok: false, error: "Sending isn't set up yet. Rupert has been told." };
  const row = await loadLiveRow(supabase, clientId);
  if (!row.ok) return row;
  // A disconnected inbox is reconnected by signing in again, live or not.
  const reconnecting = await clearBrokenInbox(supabase, clientId, row.value.inbox_email);
  if (row.value.live_at && !reconnecting) return { ok: false, error: "Your campaign is live. Ask Rupert before changing the inbox." };
  const init = await oauthInit(provider);
  if (!init.ok) return init;
  const saved = await saveLive(supabase, clientId, { oauth_session_id: init.value.session_id, oauth_expires_at: init.value.expires_at });
  if (!saved.ok) return saved;
  return { ok: true, value: { authUrl: init.value.auth_url } };
}

/** Checks the client's inbox with Instantly and saves its status. `notDemo`: the caller has already left the demo client out. */
export async function checkInbox(supabase: ServiceClient, clientId: string, options: { notDemo?: boolean } = {}): Promise<Result<{ status: number | null }>> {
  const demo = options.notDemo ? null : await demoRefusal(supabase, clientId);
  if (demo) return demo;
  const row = await loadLiveRow(supabase, clientId);
  if (!row.ok) return row;
  if (!row.value.inbox_email) return { ok: false, error: "No inbox is connected." };
  const account = await getAccount(row.value.inbox_email);
  // Gone from Instantly counts as disconnected: it can't send, and reconnecting fixes it.
  if (!account.ok && account.status !== 404) return account;
  const status = account.ok ? (typeof account.value.status === "number" ? account.value.status : null) : -1;
  const saved = await saveLive(supabase, clientId, { inbox_status: status, inbox_checked_at: new Date().toISOString() });
  return saved.ok ? { ok: true, value: { status } } : saved;
}

/**
 * Asks Instantly now whether the client's inbox can send. Anything but Active
 * stops Add leads and Activate: a campaign must never be built on, or started
 * from, an inbox that can't send.
 */
async function requireActiveInbox(supabase: ServiceClient, clientId: string, email: string | null): Promise<Result<null>> {
  if (!email) return { ok: false, error: "No inbox connected." };
  const checked = await checkInbox(supabase, clientId);
  if (!checked.ok) return { ok: false, error: `The sending inbox couldn't be checked in Instantly: ${checked.error}` };
  return checked.value.status === 1 ? { ok: true, value: null } : { ok: false, error: inboxBlockText(email, checked.value.status) };
}

/**
 * The client's own inbox is disconnected and they are signing in again.
 * Instantly refuses to connect an address it already has, so the broken
 * account is taken out first; the sign-in then adds it back, working.
 * Only ever for an inbox Instantly itself reports as broken right now.
 */
async function clearBrokenInbox(supabase: ServiceClient, clientId: string, email: string | null): Promise<boolean> {
  if (!email) return false;
  const checked = await checkInbox(supabase, clientId);
  if (!checked.ok || !inboxDown(checked.value.status)) return false;
  const removed = await deleteAccount(email);
  if (!removed.ok && removed.status !== 404) console.error(`Broken inbox ${email} for ${clientId} not removed from Instantly: ${removed.error}`);
  return true;
}

/** After a (re)connect: every campaign of the client sends from this inbox, with the client's warm-up choice. */
async function attachInbox(row: LiveRow, email: string) {
  for (const id of activeCampaignIdsOf(row)) {
    const set = await updateCampaign(id, { email_list: [email] });
    if (!set.ok) console.error(`Campaign ${id} not set to send from ${email}: ${set.error}`);
  }
  await applyWarmup(email, row.warmup_enabled);
}

/** Another client's connected inbox: never to be removed from Instantly on this client's behalf. */
async function isAnotherClientsInbox(supabase: ServiceClient, clientId: string, email: string) {
  const { data } = await supabase.from("outreach_campaigns").select("client_id").ilike("inbox_email", email.trim()).neq("client_id", clientId).limit(1);
  return (data ?? []).length > 0;
}

export async function pollInboxConnect(
  supabase: ServiceClient,
  clientId: string,
  /** The inbox the client said they want to send from. Another account signed in: refused. */
  wantedInbox?: string,
): Promise<Result<{ state: "pending" | "connected" | "failed"; message?: string; justConnected?: boolean }>> {
  const demo = await demoRefusal(supabase, clientId);
  if (demo) return demo;
  const row = await loadLiveRow(supabase, clientId);
  if (!row.ok) return row;
  const session = row.value.oauth_session_id;
  if (!session) return row.value.inbox_email ? { ok: true, value: { state: "connected" } } : { ok: true, value: { state: "failed", message: "Start again." } };
  const status = await oauthStatus(session);
  if (!status.ok) return status;
  const value = status.value;
  if (value.status === "pending") return { ok: true, value: { state: "pending" } };
  if (value.status === "success") {
    // A live campaign keeps its inbox: reconnecting means the same address.
    const wanted = row.value.live_at && row.value.inbox_email ? row.value.inbox_email : wantedInbox;
    if (!sameInbox(wanted, value.email)) {
      // They signed in to another account than the one asked for. It was added to the
      // sending workspace by this sign-in a moment ago: take it out again, so nothing sends
      // from it and the right account can be connected (or this one, if they change the field).
      // Never an address that is another client's connected inbox.
      if (await isAnotherClientsInbox(supabase, clientId, value.email)) {
        console.error(`Sign-in for ${clientId} returned ${value.email}, another client's inbox: left alone.`);
      } else {
        const removed = await deleteAccount(value.email);
        if (!removed.ok) console.error(`Wrong inbox ${value.email} for ${clientId} not removed from Instantly: ${removed.error}`);
      }
      await saveLive(supabase, clientId, { oauth_session_id: null, oauth_expires_at: null });
      const want = String(wanted).trim();
      return {
        ok: true,
        value: {
          state: "failed",
          message: row.value.live_at
            ? `You signed in as ${value.email}, but your campaign sends from ${want}. Nothing was connected. Sign in again with ${want}.`
            : `You signed in as ${value.email}, but the inbox to send from is ${want}. Nothing was connected. Sign in again with ${want}, or change the inbox above to ${value.email} and connect again.`,
        },
      };
    }
    const saved = await saveLive(supabase, clientId, {
      inbox_email: value.email,
      inbox_account_id: value.account_id ?? null,
      inbox_connected_at: new Date().toISOString(),
      oauth_session_id: null,
      oauth_expires_at: null,
    });
    if (!saved.ok) return saved;
    await attachInbox(row.value, value.email);
    await checkInbox(supabase, clientId);
    // Only this call saw the sign-in complete: later polls answer "connected" without the flag.
    return { ok: true, value: { state: "connected", justConnected: true } };
  }
  await saveLive(supabase, clientId, { oauth_session_id: null, oauth_expires_at: null });
  if (value.status === "error" && value.error === "account_exists") {
    return { ok: true, value: { state: "failed", message: "This inbox is already connected to Rupert's sending account. Tell Rupert and he'll link it." } };
  }
  return {
    ok: true,
    value: { state: "failed", message: value.status === "expired" ? "The sign-in timed out. Try again." : "The sign-in didn't complete. Try again." },
  };
}

/**
 * Connects the client's Gmail or Google Workspace inbox with a Google app
 * password, when Google blocked the sign-in. The password goes straight to
 * the sending platform; it is never saved or logged here.
 */
export async function connectInboxWithAppPassword(supabase: ServiceClient, clientId: string, input: AppPasswordInput): Promise<Result<{ email: string }>> {
  const demo = await demoRefusal(supabase, clientId);
  if (demo) return demo;
  if (!isInstantlyConfigured()) return { ok: false, error: "Sending isn't set up yet. Rupert has been told." };
  const form = checkAppPasswordForm(input);
  if (!form.ok) return form;
  const row = await loadLiveRow(supabase, clientId);
  if (!row.ok) return row;
  if (row.value.live_at && row.value.inbox_email && !sameInbox(row.value.inbox_email, form.email)) {
    return { ok: false, error: `Your campaign sends from ${row.value.inbox_email}. Reconnect that inbox, or ask Rupert before changing it.` };
  }
  // A disconnected inbox is reconnected by connecting it again, live or not.
  const reconnecting = await clearBrokenInbox(supabase, clientId, row.value.inbox_email);
  if (row.value.live_at && !reconnecting) return { ok: false, error: "Your campaign is live. Ask Rupert before changing the inbox." };
  const created = await createGoogleAccountWithAppPassword(form);
  if (!created.ok) {
    console.error(`Inbox connect by app password failed for ${clientId} (${form.email}): ${created.status ?? ""} ${created.error}`);
    return { ok: false, error: appPasswordFailure(created.status, created.error) };
  }
  const saved = await saveLive(supabase, clientId, {
    inbox_email: form.email,
    inbox_connected_at: new Date().toISOString(),
    oauth_session_id: null,
    oauth_expires_at: null,
  });
  if (!saved.ok) return saved;
  await attachInbox(row.value, form.email);
  await checkInbox(supabase, clientId);
  return { ok: true, value: { email: form.email } };
}

/**
 * Sets the inbox's warm-up in Instantly to the client's choice. Off is sent
 * too, so a new inbox never warms up unless the client asked for it.
 */
async function applyWarmup(email: string, on: boolean) {
  const result = on ? await enableWarmup([email]) : await disableWarmup([email]);
  if (!result.ok) console.error(`Inbox warm-up not ${on ? "enabled" : "disabled"} for ${email}: ${result.error}`);
  return result;
}

/**
 * The client (or Rupert) switches inbox warm-up on or off. With an inbox
 * connected, Instantly is changed first and the choice is saved only if that
 * worked, so the portal never shows a state Instantly isn't in. Before an
 * inbox is connected the choice is saved and applied when it connects.
 */
export async function setInboxWarmup(supabase: ServiceClient, clientId: string, on: boolean): Promise<Result<{ warmup: boolean }>> {
  const demo = await demoRefusal(supabase, clientId);
  if (demo) return demo;
  const row = await loadLiveRow(supabase, clientId);
  if (!row.ok) return row;
  const email = row.value.inbox_email;
  if (email) {
    if (!isInstantlyConfigured()) return { ok: false, error: "Sending isn't set up yet. Rupert has been told." };
    const applied = await applyWarmup(email, on);
    if (!applied.ok) return { ok: false, error: `Warm-up couldn't be switched ${on ? "on" : "off"} right now. Try again in a minute.` };
  }
  const saved = await saveLive(supabase, clientId, { warmup_enabled: on });
  if (!saved.ok) return { ok: false, error: /warmup_enabled/.test(saved.error) || saved.error === OUTREACH_LIVE_MISSING ? WARMUP_MISSING : saved.error };
  return { ok: true, value: { warmup: on } };
}

/** Rupert links an inbox that is already in the Instantly workspace. */
export async function linkExistingInbox(supabase: ServiceClient, clientId: string, email: string): Promise<Result<null>> {
  const demo = await demoRefusal(supabase, clientId);
  if (demo) return demo;
  const clean = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return { ok: false, error: "Enter the inbox's email address." };
  const row = await loadLiveRow(supabase, clientId);
  if (!row.ok) return row;
  if (row.value.live_at) return { ok: false, error: "The campaign is live; the inbox can't change now." };
  const account = await getAccount(clean);
  if (!account.ok) return { ok: false, error: account.status === 404 ? "Instantly has no account with that email." : account.error };
  return saveLive(supabase, clientId, {
    inbox_email: clean,
    inbox_connected_at: new Date().toISOString(),
    inbox_status: typeof account.value.status === "number" ? account.value.status : null,
    inbox_checked_at: new Date().toISOString(),
  });
}

// ---------------------------------------------------------------------------
// The first monthly invoice (Service Order 3.4: paying it confirms the launch)

export async function setInvoiceUrl(supabase: ServiceClient, clientId: string, url: string): Promise<Result<null>> {
  const clean = url.trim();
  if (clean && !isStripeInvoiceLink(clean)) return { ok: false, error: STRIPE_INVOICE_LINK_ERROR };
  return saveLive(supabase, clientId, { invoice_url: clean || null });
}

export async function markInvoicePaid(supabase: ServiceClient, clientId: string, paid: boolean, actor: string | null): Promise<Result<null>> {
  return saveLive(supabase, clientId, { invoice_paid_at: paid ? new Date().toISOString() : null, invoice_marked_by: paid ? actor : null });
}

/**
 * Rupert's Go Live emails: where the client stands on their three steps
 * (inbox, invoice, approval). Empty when the campaign can't be read.
 */
export async function launchProgressDetails(supabase: ServiceClient, clientId: string) {
  const row = await loadLiveRow(supabase, clientId);
  if (!row.ok) return "";
  return launchProgressText({
    inbox: row.value.inbox_email,
    invoicePaid: Boolean(row.value.invoice_paid_at),
    approved: Boolean(row.value.launch_requested_at),
  });
}

/** Rupert's "is live" email: when the first emails go out, and how many contacts are in the first batch. */
export async function wentLiveDetails(supabase: ServiceClient, clientId: string, now: number = Date.now()) {
  const row = await loadLiveRow(supabase, clientId);
  if (!row.ok) return "";
  const count = row.value.leads_added_count;
  return [
    `The first emails go out ${firstSendText(row.value.settings, now)}.`,
    count ? `${count} contact${count === 1 ? "" : "s"} in the first batch. The next batches are added each Business Day.` : "",
    "The client was emailed that they're live.",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Stripe invoice.paid: marks a client's first monthly invoice paid when the link matches.
 * `clientId` is set when a campaign's invoice matched.
 */
export async function recordCampaignInvoicePayment(
  supabase: ServiceClient,
  invoice: PaidInvoice,
): Promise<{ outcome: "recorded" | "already_paid" | "unmatched" | "error"; clientId: string | null }> {
  const none = (outcome: "unmatched" | "error") => ({ outcome, clientId: null });
  if (invoice.kind === "setup_fee") return none("unmatched");
  const { data, error } = await supabase.from("outreach_campaigns").select("client_id, invoice_url, invoice_paid_at");
  if (error) return none("error");
  // The demo client's invoice is made up: no real payment is ever matched to it.
  // Its flag unread: matched as before, a real payment is never held up (demoClients logs it).
  const { ids: demo } = await demoClients(supabase);
  const rows = ((data ?? []) as { client_id: string; invoice_url: string | null; invoice_paid_at: string | null }[]).filter((row) => !demo.has(row.client_id));
  const ids = rows.filter((row) => row.invoice_url).map((row) => row.client_id);
  const emails = new Map<string, string | null>();
  if (ids.length > 0) {
    const clients = await supabase.from("clients").select("id, email").in("id", ids);
    if (clients.error) return none("error");
    for (const c of clients.data ?? []) emails.set(String(c.id), c.email ? String(c.email) : null);
  }
  const match = matchCampaignInvoice(
    rows.map((row) => ({ ...row, email: emails.get(row.client_id) ?? null })),
    invoice,
  );
  if (!match) return none("unmatched");
  const clientId = String(match.client_id);
  if (match.invoice_paid_at) return { outcome: "already_paid", clientId };
  const saved = await saveLive(supabase, clientId, { invoice_paid_at: new Date().toISOString(), invoice_marked_by: "stripe" });
  return { outcome: saved.ok ? "recorded" : "error", clientId };
}

export async function saveLiveSettings(supabase: ServiceClient, clientId: string, value: unknown): Promise<Result<LiveSettings>> {
  const row = await loadLiveRow(supabase, clientId);
  if (!row.ok) return row;
  const blocked = settingsBlocker(launchRowOf(row.value));
  if (blocked) return { ok: false, error: blocked };
  // The Go Live approval is never set from this form: it keeps whatever is stored (soft-launch-server.ts writes it).
  const settings = { ...asLiveSettings(value), full_pace_from: row.value.settings.full_pace_from };
  const saved = await saveLive(supabase, clientId, { settings });
  return saved.ok ? { ok: true, value: settings } : saved;
}

// ---------------------------------------------------------------------------
// Pushing to Instantly

/** The opt-out line and the postal address themselves, whatever the copy's footer switches say. */
export async function footerTexts(supabase: ServiceClient, clientId: string): Promise<[string, string]> {
  return Promise.all([optOutLine(supabase, clientId), postalAddressOf(supabase, clientId)]);
}

/**
 * What goes under every campaign email: the opt-out line and the client's postal address. Copy by
 * source can switch either off (its `footer`): that piece is then empty and nothing is added.
 */
export async function footerPieces(supabase: ServiceClient, clientId: string): Promise<[string, string]> {
  const [optOut, postalAddress, grouped] = await Promise.all([optOutLine(supabase, clientId), postalAddressOf(supabase, clientId), loadSetupSteps(supabase, [clientId])]);
  const copy = asEmailCopy((grouped.get(clientId) ?? []).find((item) => item.step === "email_copy")?.published);
  const on = footerSwitches(copy.copy_version === 3 ? copy.by_source : null);
  return [on.optOut ? optOut : "", on.address ? postalAddress : ""];
}

async function optOutLine(supabase: ServiceClient, clientId: string) {
  const grouped = await loadSetupSteps(supabase, [clientId]);
  const row = (grouped.get(clientId) ?? []).find((item) => item.step === "email_copy");
  const copy = asEmailCopy(row?.published);
  // Every campaign email carries an opt-out line (Service Order 7.5).
  return (copy.copy_version === 3 ? copy.by_source?.opt_out_line?.trim() : copy.typed?.opt_out_line?.trim()) || FALLBACK_OPT_OUT_LINE;
}

/** The client's postal address, for the foot of the first email. */
async function postalAddressOf(supabase: ServiceClient, clientId: string) {
  const { data } = await supabase.from("clients").select("postal_address").eq("id", clientId).maybeSingle();
  return cleanPostalAddress(data?.postal_address != null ? String(data.postal_address) : "");
}


/** Test Pilot clients run in test mode: their emails only ever reach Rupert's own inbox. */
export async function isTestPilot(supabase: ServiceClient, clientId: string) {
  const { data } = await supabase.from("clients").select("is_test_pilot").eq("id", clientId).maybeSingle();
  return Boolean(data?.is_test_pilot);
}

/** The inbox test emails go to: the setting, else the first admin notification address. */
export function testRecipientOf(settings: LiveSettings) {
  if (settings.test_recipient) return settings.test_recipient;
  const first = (process.env.ADMIN_NOTIFY_EMAIL ?? "").split(",")[0]?.trim().toLowerCase() ?? "";
  return /^[^\s@+]+@[^\s@]+\.[^\s@]+$/.test(first) ? first : "";
}

/**
 * Adds the next batch of contacts to the live campaign, in a proportional mix
 * of tiers (dripQueue). `limit` 0 adds everyone eligible. In test mode every
 * address is replaced with a + address of the test inbox.
 */
async function pushBatch(supabase: ServiceClient, clientId: string, options: { start: boolean; holds?: SendDayHolds | null; notDemo?: boolean }): Promise<Result<number>> {
  const outcome = await pushBatchDetailed(supabase, clientId, options);
  return outcome.ok ? { ok: true, value: outcome.pushed } : { ok: false, error: outcome.error };
}

/**
 * The group's Instantly campaign, created the first time a contact of that group is added: the
 * group's real sequence, the client's inbox, this week's cap, a webhook to Rupert. `start`: the
 * client is live and running, so a new group campaign starts at once (before Go Live they all wait
 * for Activate).
 */
async function ensureGroupCampaign(
  supabase: ServiceClient,
  clientId: string,
  bucket: SourceBucket,
  ctx: { row: LiveRow; group: SourceGroupCopy; optOut: string; postalAddress: string; testMode: boolean; redirected: boolean; start: boolean; steps: number; holds: SendDayHolds | null },
): Promise<Result<string>> {
  const existing = ctx.row.group_campaigns[bucket];
  if (existing) return { ok: true, value: existing.id };
  if (!ctx.row.inbox_email) return { ok: false, error: "No inbox connected." };
  const settings = ctx.row.settings;
  const tz = settings.timezone;
  const week = paceWeekOf(ctx.row, settings, localDate(Date.now(), tz), ctx.holds);
  const name = groupCampaignName(await companyName(supabase, clientId), bucket, ctx.testMode || ctx.redirected);
  const created = await createCampaign(
    campaignBody(name, ctx.row.inbox_email, { ...settings, daily_limit: dayCap(capForWeek(settings, week), localDate(Date.now(), tz), ctx.holds) }, {
      testMode: ctx.testMode,
      redirected: ctx.redirected,
      steps: ctx.steps,
      sequence: (delays, delayUnit) => groupSequenceSteps(ctx.group, { optOutLine: ctx.optOut, postalAddress: ctx.postalAddress, delays, delayUnit }),
    }),
  );
  if (!created.ok) return created;
  const id = created.value.id;
  const hook = await createWebhook({
    target_hook_url: `${PORTAL_URL}/api/instantly/webhook`,
    event_type: "all_events",
    campaign: id,
    name: `Hey Rupert ${clientId.slice(0, 8)} ${bucket}`,
    headers: { Authorization: `Bearer ${process.env.INSTANTLY_WEBHOOK_SECRET}` },
  });
  const groups: GroupCampaigns = { ...ctx.row.group_campaigns, [bucket]: { id, webhook_id: hook.ok ? hook.value.id : null } };
  const ids = Array.from(new Set([...ctx.row.instantly_campaign_ids, id]));
  const saved = await saveLive(supabase, clientId, {
    group_campaigns: groups,
    instantly_campaign_ids: ids,
    // The client's first campaign also marks that it has one (code from before groups reads it).
    ...(ctx.row.instantly_campaign_id ? {} : { instantly_campaign_id: id }),
  });
  if (!saved.ok) return { ok: false, error: `Campaign ${id} was created in Instantly but not recorded: ${saved.error}` };
  ctx.row.group_campaigns = groups;
  ctx.row.instantly_campaign_ids = ids;
  if (!ctx.row.instantly_campaign_id) ctx.row.instantly_campaign_id = id;
  if (!hook.ok) console.error(`Webhook not created for ${name}: ${hook.error}`);
  if (ctx.start) {
    const started = await activateCampaign(id);
    if (!started.ok) return { ok: false, error: `Campaign ${name} was created but not started: ${started.error}` };
  }
  return { ok: true, value: id };
}

/**
 * pushBatch, saying whether any request reached Instantly when it fails. Each contact goes to its
 * group's campaign. A contact with no group, or whose emails aren't exactly the group's text with
 * their details (changed on their own), is held back and named in the note.
 */
async function pushBatchDetailed(
  supabase: ServiceClient,
  clientId: string,
  options: {
    start: boolean;
    freeBouncedFirsts?: boolean;
    only?: (m: OutreachMessageView) => boolean;
    skipIfInCampaign?: boolean;
    /**
     * The weekly push (Weekly Readiness step 17): only these contacts, up to `limit` instead of the
     * next day's room, and the i-th contact added gets planned_send_day = days[i]. Absent: today's push.
     */
    explicit?: { ids: ReadonlySet<string>; limit: number; days: readonly string[] };
    /** The caller has already left the demo client out (a job over every client): not asked again. */
    notDemo?: boolean;
    /** The client's Send Day holds when the caller has just read them (the evening push, the same-day Swap). */
    holds?: SendDayHolds | null;
  },
): Promise<PushOutcome & { held?: string[] }> {
  const fail = (error: string, pushed = 0, touched = false): PushOutcome => ({ ok: false, error, pushed, touched });
  const demo = options.notDemo ? null : await demoRefusal(supabase, clientId);
  if (demo) return fail(demo.error);
  const backfilled = await ensureContactGroups(supabase, clientId);
  if (!backfilled.ok) return fail(backfilled.error);
  const [row, messages, testMode, groups] = await Promise.all([
    loadLiveRow(supabase, clientId),
    loadOutreachMessages(supabase, clientId),
    isTestPilot(supabase, clientId),
    loadGroupCopy(supabase, clientId),
  ]);
  if (!row.ok) return fail(row.error);
  if (!messages.ok) return fail(messages.error);
  const settings = row.value.settings;
  // Today's room under this week's email cap (the ramp, then full pace; never
  // above 30): follow-ups due today and first emails already added come first.
  // The day these contacts' first emails go out: today in the sending window, the next weekday
  // after it closes (the evening push).
  const today = firstEmailDay(new Date().toISOString(), settings);
  const holds = options.holds !== undefined ? options.holds : await loadSendDays(supabase, clientId, row.value);
  const week = paceWeekOf(row.value, settings, today, holds);
  const followups = emailsPerContact(messages.value) - 1;
  // Leads loaded for a day that was then turned off still wait in Instantly: they take places on this day first.
  const room = newInvestorRoom(messages.value, today, settings, dayCap(capForWeek(settings, week), today, holds), followups, row.value.send_start_day, options.freeBouncedFirsts, roomCarry(holds, today));
  // A test run's contact limit (test runs only): never more than that many contacts in Instantly.
  const redirect = testMode || settings.redirect_to_test_inbox;
  const pushedSoFar = messages.value.filter((m) => m.pushed_at).length;
  const want = options.explicit ? options.explicit.limit : room;
  const limit = redirect && settings.contact_limit > 0 ? Math.min(want, settings.contact_limit - pushedSoFar) : want;
  if (limit <= 0) return { ok: true, pushed: 0 };
  const recipient = redirect ? testRecipientOf(settings) : "";
  if (redirect && !recipient) return fail("Test mode needs a test inbox: set it in the Go Live panel.");
  // Only contacts that passed the pre-send check go out (presend-server.ts);
  // the rest wait for it. Test Pilot clients skip the check.
  const queue = dripQueue(messages.value, {
    delayDays: settings.wave2_delay_days,
    releasedEarly: Boolean(row.value.wave2_pushed_at),
    limit: 0,
  });
  const held: string[] = [];
  const routed: { message: OutreachMessageView; bucket: SourceBucket }[] = [];
  for (const m of (testMode ? queue : queue.filter((x) => x.send_check === "pass")).filter((x) => (!options.only || options.only(x)) && (!options.explicit || options.explicit.ids.has(x.id)))) {
    if (routed.length >= limit) break;
    const bucket = asSourceBucket(m.bucket);
    const group = bucket ? groups.get(bucket) : undefined;
    if (!bucket || !group) {
      held.push(`${m.person.name} (${m.fund_name}): no copy group`);
      continue;
    }
    if (!matchesGroup(m, group, bucket)) {
      held.push(`${m.person.name} (${m.fund_name}): their emails differ from the ${bucket} copy`);
      continue;
    }
    routed.push({ message: m, bucket });
  }
  if (routed.length === 0) return held.length ? fail(`Nothing added. Held back: ${held.slice(0, 5).join("; ")}.`) : { ok: true, pushed: 0 };
  // The weekly push's planned day per contact, in the order they were picked.
  const plannedDay = new Map(options.explicit ? routed.map((r, i) => [r.message.id, options.explicit!.days[i] ?? options.explicit!.days[options.explicit!.days.length - 1] ?? null] as const) : []);
  const [optOut, postalAddress] = await footerPieces(supabase, clientId);
  const ctx = {
    row: row.value,
    optOut,
    postalAddress,
    testMode,
    redirected: Boolean(settings.redirect_to_test_inbox),
    start: options.start,
    steps: followups + 1,
    holds,
  };
  // Every copy group gets its campaign now, even one with no contact in this batch, so all of
  // the client's emails can be read in Instantly from the first push on.
  for (const bucket of SOURCE_BUCKETS) {
    const group = groups.get(bucket);
    if (!group || groupEmails(group).length === 0 || ctx.row.group_campaigns[bucket]) continue;
    const made = await ensureGroupCampaign(supabase, clientId, bucket, { ...ctx, group });
    if (!made.ok) return fail(made.error);
  }
  let pushed = 0;
  for (const bucket of SOURCE_BUCKETS) {
    const leads = routed.filter((r) => r.bucket === bucket).map((r) => r.message);
    if (leads.length === 0) continue;
    const campaign = await ensureGroupCampaign(supabase, clientId, bucket, { ...ctx, group: groups.get(bucket)! });
    if (!campaign.ok) return fail(`${campaign.error}${pushed ? ` ${pushed} contacts were added before this.` : ""}`, pushed, pushed > 0);
    // The weekly push goes in small chunks, each recorded as it is accepted. A retry after a timeout
    // never adds anyone twice because the campaign's own leads are read first and an address already
    // in THIS campaign is recorded, not sent again (pushChunking says why Instantly's flag isn't used).
    const weekly = Boolean(options.explicit);
    // The weekly push and the same-day Swap push both guard against a double add this way.
    const guarded = weekly || Boolean(options.skipIfInCampaign);
    const chunking = pushChunking({ weekly, skipIfInCampaign: options.skipIfInCampaign });
    let inCampaign = new Map<string, string | null>();
    if (guarded) {
      const read = await campaignLeadEmails(campaign.value);
      if (!read.ok) return fail(`Couldn't read this campaign's leads in Instantly (${read.error}), so nothing was added to it.${pushed ? ` ${pushed} contacts were added before this.` : ""}`, pushed, pushed > 0);
      inCampaign = read.value;
    }
    for (let i = 0; i < leads.length; i += chunking.size) {
      const all = leads.slice(i, i + chunking.size).map((m) => ({ m, lead: groupLeadFor(m, bucket, redirect ? testAddress(recipient, m) : undefined) }));
      const key = (x: { lead: { email: string } }) => x.lead.email.trim().toLowerCase();
      const already = guarded ? all.filter((x) => inCampaign.has(key(x))) : [];
      const chunk = guarded ? all.filter((x) => !inCampaign.has(key(x))) : all;
      const now = new Date().toISOString();
      for (const x of already) {
        const { error } = await supabase
          .from("outreach_messages")
          .update({ pushed_at: now, instantly_lead_id: inCampaign.get(key(x)) ?? null, ...(plannedDay.get(x.m.id) ? { planned_send_day: plannedDay.get(x.m.id) } : {}) })
          .eq("id", x.m.id);
        if (error) return fail(tableError(error.message, error.code), pushed, true);
        pushed += 1;
      }
      if (chunk.length === 0) continue;
      const added = await addLeads(campaign.value, chunk.map((x) => x.lead), { skipIfInCampaign: chunking.skipIfInCampaign });
      // A failed request may still have added some leads in Instantly: from here on, "touched".
      if (!added.ok) return fail(`${added.error} ${pushed} contacts were added before this.`, pushed, true);
      const ids = new Map((added.value.created_leads ?? []).map((lead) => [lead.index, lead.id]));
      let accepted = 0;
      for (let index = 0; index < chunk.length; index += 1) {
        // Guarded pushes: a lead Instantly didn't create is NOT recorded as pushed; it is reported and stays in the queue.
        if (guarded && !ids.has(index)) {
          held.push(`${chunk[index].m.person.name} (${chunk[index].m.fund_name}): Instantly did not add this address`);
          continue;
        }
        const { error } = await supabase
          .from("outreach_messages")
          .update({ pushed_at: now, instantly_lead_id: ids.get(index) ?? null, ...(plannedDay.get(chunk[index].m.id) ? { planned_send_day: plannedDay.get(chunk[index].m.id) } : {}) })
          .eq("id", chunk[index].m.id);
        if (error) return fail(tableError(error.message, error.code), pushed + accepted, true);
        accepted += 1;
      }
      pushed += accepted;
    }
  }
  if (held.length) console.error(`Push for ${clientId}: held back ${held.length}: ${held.join("; ")}`);
  return { ok: true, pushed, held };
}

/** Every address in one Instantly campaign, with its lead id: the weekly push's guard against adding anyone twice. */
async function campaignLeadEmails(campaignId: string): Promise<Result<Map<string, string | null>>> {
  const out = new Map<string, string | null>();
  let cursor: string | null = null;
  for (let page = 0; page < 100; page += 1) {
    const res = await listCampaignLeads(campaignId, cursor);
    if (!res.ok) return { ok: false, error: res.error };
    const body = res.value as { items?: unknown; next_starting_after?: unknown } | null;
    if (!body || !Array.isArray(body.items)) return { ok: false, error: "Instantly's leads list wasn't in the expected shape" };
    for (const item of body.items as { email?: unknown; id?: unknown }[]) {
      if (typeof item?.email === "string" && item.email.trim()) out.set(item.email.trim().toLowerCase(), typeof item.id === "string" ? item.id : null);
    }
    const next = typeof body.next_starting_after === "string" && body.next_starting_after ? body.next_starting_after : null;
    if (!next || body.items.length === 0) return { ok: true, value: out };
    cursor = next;
  }
  return { ok: false, error: "more than 10,000 leads in the campaign; not all were read" };
}

/**
 * Creates the Instantly campaign of every copy group that doesn't have one yet, with the group's
 * real text and no leads, so the emails can be read in Instantly before anyone is added. A campaign
 * that already exists is left as it is: its text is written only by the confirmed Push to Instantly
 * (copy-sync-server.ts pushCopyToInstantly; CEO, 2026-12-22). A new campaign starts only if the
 * client is live and running (an empty running campaign sends nothing); otherwise it waits, like
 * the others, for Activate or Resume.
 */
export async function ensureAllGroupCampaigns(supabase: ServiceClient, clientId: string): Promise<Result<{ created: string[]; updated: string[] }>> {
  const demo = await demoRefusal(supabase, clientId);
  if (demo) return demo;
  if (!isInstantlyConfigured() || !process.env.INSTANTLY_WEBHOOK_SECRET) {
    return { ok: false, error: "Sending isn't set up yet (INSTANTLY_API_KEY, INSTANTLY_WEBHOOK_SECRET)." };
  }
  const [row, messages, testMode, groups] = await Promise.all([
    loadLiveRow(supabase, clientId),
    loadOutreachMessages(supabase, clientId),
    isTestPilot(supabase, clientId),
    loadGroupCopy(supabase, clientId),
  ]);
  if (!row.ok) return row;
  if (!messages.ok) return messages;
  if (!row.value.inbox_email) return { ok: false, error: "Connect the client's inbox first: each campaign sends from it." };
  const withCopy = SOURCE_BUCKETS.filter((bucket) => {
    const group = groups.get(bucket);
    return Boolean(group && groupEmails(group).length > 0);
  });
  const missing = withCopy.filter((bucket) => !row.value.group_campaigns[bucket]);
  if (missing.length === 0) return { ok: true, value: { created: [], updated: [] } };
  if (Object.keys(row.value.group_campaigns).length === 0) {
    const reachable = await checkWebhookReachable();
    if (!reachable.ok) return reachable;
  }
  const [optOut, postalAddress] = await footerPieces(supabase, clientId);
  const ctx = {
    row: row.value,
    optOut,
    postalAddress,
    testMode,
    redirected: Boolean(row.value.settings.redirect_to_test_inbox),
    start: Boolean(row.value.live_at) && !row.value.paused_at && !row.value.holiday_paused_at,
    steps: emailsPerContact(messages.value),
    holds: await loadSendDays(supabase, clientId, row.value),
  };
  const created: string[] = [];
  for (const bucket of missing) {
    const made = await ensureGroupCampaign(supabase, clientId, bucket, { ...ctx, group: groups.get(bucket)! });
    if (!made.ok) return { ok: false, error: `${made.error}${created.length ? ` (created: ${created.join(", ")})` : ""}` };
    created.push(BUCKET_LABEL[bucket]);
  }
  return { ok: true, value: { created, updated: [] } };
}

/**
 * Writes each copy group's sequence (the published copy, exactly as expectedGroupSequences gives
 * it) over the steps of its existing Instantly campaign. The ONLY place a campaign's text is
 * changed after it was created, and only called by the confirmed Push to Instantly
 * (copy-sync-server.ts). Stops at the first campaign Instantly refuses and says which were written.
 */
export async function writeGroupSequences(supabase: ServiceClient, clientId: string): Promise<Result<{ updated: SourceBucket[] }>> {
  const demo = await demoRefusal(supabase, clientId);
  if (demo) return demo;
  if (!isInstantlyConfigured()) return { ok: false, error: "Sending isn't set up yet (INSTANTLY_API_KEY)." };
  const [row, messages, testMode, groups] = await Promise.all([
    loadLiveRow(supabase, clientId),
    loadOutreachMessages(supabase, clientId),
    isTestPilot(supabase, clientId),
    loadGroupCopy(supabase, clientId),
  ]);
  if (!row.ok) return row;
  if (!messages.ok) return messages;
  const [optOut, postalAddress] = await footerPieces(supabase, clientId);
  const updated: SourceBucket[] = [];
  for (const bucket of SOURCE_BUCKETS) {
    const group = groups.get(bucket);
    const campaign = row.value.group_campaigns[bucket];
    if (!group || groupEmails(group).length === 0 || !campaign) continue;
    // The same sequence a new campaign gets (campaignBody), written over the campaign's steps.
    const body = campaignBody("", row.value.inbox_email ?? "", row.value.settings, {
      testMode,
      redirected: Boolean(row.value.settings.redirect_to_test_inbox),
      steps: emailsPerContact(messages.value),
      sequence: (delays, delayUnit) => groupSequenceSteps(group, { optOutLine: optOut, postalAddress, delays, delayUnit }),
    });
    const result = await updateCampaign(campaign.id, { sequences: body.sequences });
    if (!result.ok) {
      const done = updated.length ? ` Already written: ${updated.map((b) => BUCKET_LABEL[b]).join(", ")}.` : "";
      return { ok: false, error: `${BUCKET_LABEL[bucket]}: Instantly did not take the text: ${result.error}${done}` };
    }
    updated.push(bucket);
  }
  return { ok: true, value: { updated } };
}

/**
 * Read-only, for Weekly Readiness: each copy group's sequence exactly as Rupert writes it to its
 * Instantly campaign (the same campaignBody and groupSequenceSteps as writeGroupSequences,
 * footer included), with the campaign it belongs to. Changes nothing, here or in Instantly.
 */
export async function expectedGroupSequences(
  supabase: ServiceClient,
  clientId: string,
  /** Copy to build from in place of the published one (the editor's, for a comparison). Never used to write. */
  override?: SourceCopy,
): Promise<Result<{ bucket: SourceBucket; label: string; campaignId: string | null; steps: { subject: string; body: string }[]; footer: { optOutLine: string; postalAddress: string } }[]>> {
  const [row, messages, testMode, groups] = await Promise.all([
    loadLiveRow(supabase, clientId),
    loadOutreachMessages(supabase, clientId),
    isTestPilot(supabase, clientId),
    override ? Promise.resolve(new Map(override.groups.map((group) => [group.bucket, group] as const))) : loadGroupCopy(supabase, clientId),
  ]);
  if (!row.ok) return row;
  if (!messages.ok) return messages;
  let [optOut, postalAddress] = await footerPieces(supabase, clientId);
  if (override) {
    // The same rule as footerPieces, from the given copy's own line and switches.
    const on = footerSwitches(override);
    optOut = on.optOut ? override.opt_out_line.trim() || FALLBACK_OPT_OUT_LINE : "";
    postalAddress = on.address ? await postalAddressOf(supabase, clientId) : "";
  }
  const out: { bucket: SourceBucket; label: string; campaignId: string | null; steps: { subject: string; body: string }[]; footer: { optOutLine: string; postalAddress: string } }[] = [];
  for (const bucket of SOURCE_BUCKETS) {
    const group = groups.get(bucket);
    if (!group || groupEmails(group).length === 0) continue;
    const body = campaignBody("", row.value.inbox_email ?? "", row.value.settings, {
      testMode,
      redirected: Boolean(row.value.settings.redirect_to_test_inbox),
      steps: emailsPerContact(messages.value),
      sequence: (delays, delayUnit) => groupSequenceSteps(group, { optOutLine: optOut, postalAddress, delays, delayUnit }),
    });
    const steps = (body.sequences[0]?.steps ?? []) as { variants?: { subject?: string; body?: string }[] }[];
    out.push({
      bucket,
      label: BUCKET_LABEL[bucket],
      campaignId: row.value.group_campaigns[bucket]?.id ?? null,
      steps: steps.map((s) => ({ subject: s.variants?.[0]?.subject ?? "", body: s.variants?.[0]?.body ?? "" })),
      // The footer pieces groupSequenceSteps appends (opt-out line; postal address under email 1), so the Copy step can name a missing one.
      footer: { optOutLine: optOut, postalAddress },
    });
  }
  return { ok: true, value: out };
}

async function companyName(supabase: ServiceClient, clientId: string) {
  const { data } = await supabase.from("clients").select("company_name").eq("id", clientId).maybeSingle();
  return String(data?.company_name ?? "Client").trim() || "Client";
}

/**
 * Instantly reports every send, open and reply to `${PORTAL_URL}/api/instantly/webhook`.
 * Reachable means the portal answered there: an unsigned request is refused
 * with 401. A 404 or 405 means the request landed somewhere else (the
 * marketing site), and no reply would ever reach the portal.
 */
export async function checkWebhookReachable(): Promise<Result<null>> {
  const url = `${PORTAL_URL}/api/instantly/webhook`;
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
      // Instantly doesn't follow redirects, so a redirect is a failure here too.
      redirect: "manual",
    });
    if (response.status === 401 || response.status === 503) return { ok: true, value: null };
    if (response.status >= 300 && response.status < 400) {
      return {
        ok: false,
        error: `Reply tracking is not reachable: ${url} redirects to ${response.headers.get("location") ?? "another address"}, and Instantly doesn't follow redirects. Set NEXT_PUBLIC_PORTAL_URL in Vercel to the final address.`,
      };
    }
    return {
      ok: false,
      error: `Reply tracking is not reachable: ${url} answered ${response.status}. Instantly could not report sends or replies. Check that this address reaches the portal (site/vercel.json forwards /api/* to it), then try again.`,
    };
  } catch (err) {
    return { ok: false, error: `Reply tracking could not be checked (${url}): ${err instanceof Error ? err.message : "network error"}.` };
  }
}

// ---------------------------------------------------------------------------
// Launch Confirmation: the agreement the client confirms when approving launch

export type LaunchConfirmation = {
  /** The text for this client, with the postal address still to fill in (withPostalAddress). */
  text: string;
  /** The Launch Confirmation version in use; null when it has no versions yet. */
  version: number | null;
  /** The address on file, to start the field with. */
  postalAddress: string;
  /** What the client confirmed, once they have. */
  confirmed: { at: string; version: number | null; text: string } | null;
};

const longDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "long", day: "numeric" });

/** The Launch Confirmation as this client would confirm it now, and their confirmation if they have. */
export async function loadLaunchConfirmation(
  supabase: ServiceClient,
  clientId: string,
  state: Pick<LiveState, "counts" | "inbox" | "plan" | "confirmation" | "settings" | "emailsPerContact">,
): Promise<Result<LaunchConfirmation>> {
  const [templates, client, order] = await Promise.all([
    supabase.from("form_templates").select("slug, content, active_version").in("slug", [LAUNCH_CONFIRMATION_SLUG, SERVICE_ORDER_SLUG]),
    // Every column: package may not be in the database yet.
    supabase.from("clients").select("*").eq("id", clientId).maybeSingle(),
    supabase
      .from("service_order_sends")
      .select("content, signed_content, signed_at, template_version")
      .eq("client_id", clientId)
      .is("archived_at", null)
      .maybeSingle(),
  ]);
  if (templates.error) return { ok: false, error: templates.error.message };
  if (client.error) return { ok: false, error: client.error.message };
  if (!client.data) return { ok: false, error: "Client not found." };
  if (order.error) return { ok: false, error: tableError(order.error.message, order.error.code) };

  const bySlug = new Map((templates.data ?? []).map((row) => [String(row.slug), row]));
  const template = bySlug.get(LAUNCH_CONFIRMATION_SLUG);
  const activeOrder = bySlug.get(SERVICE_ORDER_SLUG)?.active_version;
  const signedVersion = order.data?.template_version != null ? Number(order.data.template_version) : null;
  // A client whose signed Service Order is an earlier version moves to the one in use.
  const earlier =
    order.data?.signed_at && activeOrder != null && signedVersion != null && signedVersion < Number(activeOrder)
      ? { currentVersion: Number(activeOrder), signedOn: longDate(String(order.data.signed_at)) }
      : null;
  const contacts = state.counts.wave1 + state.counts.wave2;
  const text = fillLaunchConfirmation(String(template?.content ?? "").trim() || DEFAULT_LAUNCH_CONFIRMATION, {
    company: String(client.data.company_name ?? ""),
    funds: state.counts.funds,
    contacts,
    inbox: state.inbox?.email ?? "",
    monthlyFee: agreedMonthlyFee({
      signed: order.data?.signed_content,
      issued: order.data?.content ?? client.data.service_order_content,
      client: client.data,
    }),
    // The whole approved list, not a test run's contact limit.
    planMonths: planMonthsOf(
      sendingPlan({
        total: contacts,
        settings: state.settings,
        launchDay: nextWeekday(addDays(localDate(Date.now(), state.settings.timezone), 1)),
        today: null,
        followups: state.emailsPerContact - 1,
      }).length,
    ),
    earlierServiceOrder: earlier,
  });
  return {
    ok: true,
    value: {
      text,
      version: template?.active_version != null ? Number(template.active_version) : null,
      postalAddress: cleanPostalAddress(client.data.postal_address != null ? String(client.data.postal_address) : ""),
      confirmed: state.confirmation,
    },
  };
}

/**
 * The client approves the launch: they confirm the Launch Confirmation (kept
 * exactly as they saw it, with its version), their postal address is saved
 * for the campaign emails, their consent is recorded, Rupert is told, and he
 * clicks Go Live (within 24 hours). Nothing is sent yet.
 */
export async function requestLaunch(
  supabase: ServiceClient,
  clientId: string,
  actor: string | null,
  consent: boolean,
  input: { postalAddress: string; ip?: string | null; userAgent?: string | null },
): Promise<Result<{ already: boolean }>> {
  if (!consent) return { ok: false, error: "Tick the box to confirm and approve the launch." };
  const state = await loadLiveState(supabase, clientId);
  if (!state.ok) return state;
  if (state.value.live) return { ok: false, error: "Your campaign is already live." };
  if (state.value.requested) return { ok: true, value: { already: true } };
  if (state.value.gaps.length > 0) return { ok: false, error: state.value.gaps.join(" ") };
  const problem = postalAddressProblem(input.postalAddress);
  if (problem) return { ok: false, error: problem };
  const postalAddress = cleanPostalAddress(input.postalAddress);
  const row = await loadLiveRow(supabase, clientId);
  if (!row.ok) return row;
  const confirmation = await loadLaunchConfirmation(supabase, clientId, state.value);
  if (!confirmation.ok) return confirmation;

  const { error: addressError } = await supabase.from("clients").update({ postal_address: postalAddress }).eq("id", clientId);
  if (addressError) return { ok: false, error: launchConfirmationError(addressError.message, addressError.code) };

  const at = new Date().toISOString();
  const text = withPostalAddress(confirmation.value.text, postalAddress);
  // An earlier confirmation (a launch that was reset) is kept, archived.
  const archived = await supabase
    .from("signed_documents")
    .update({ archived_at: at })
    .eq("client_id", clientId)
    .eq("doc_type", LAUNCH_CONFIRMATION_SLUG)
    .is("archived_at", null);
  if (archived.error) return { ok: false, error: launchConfirmationError(archived.error.message, archived.error.code) };
  const { error: insertError } = await supabase.from("signed_documents").insert({
    client_id: clientId,
    doc_type: LAUNCH_CONFIRMATION_SLUG,
    content: text,
    sent_at: at,
    signed_at: at,
    signer_email: actor,
    signed_content: text,
    signed_ip: input.ip ?? null,
    signed_user_agent: input.userAgent ?? null,
    template_version: confirmation.value.version,
    customized: false,
  });
  if (insertError) return { ok: false, error: launchConfirmationError(insertError.message, insertError.code) };

  const saved = await saveLive(supabase, clientId, {
    launch_requested_at: at,
    launch_requested_by: actor,
    consent_text: CONSENT_TEXT(row.value.inbox_email ?? ""),
  });
  return saved.ok ? { ok: true, value: { already: false } } : saved;
}

function launchConfirmationError(message: string, code?: string) {
  return code === "42703" || code === "23514" || /postal_address|signed_documents_doc_type_check|template_version/.test(message)
    ? "The Launch Confirmation isn't set up in the database yet. Run portal/supabase/launch_confirmation.sql in Supabase."
    : message;
}

/**
 * Go Live step 1, after the client approved the launch (Test Pilot clients
 * need no approval): creates the Instantly campaign (paused: a new campaign
 * doesn't send until it is activated), its webhook and the inbox cap, and
 * adds the first batch, so Rupert can check every lead in Instantly before
 * anything is sent. Never adds a second first batch: see runAddLeads.
 */
export async function addLeadsPaused(
  supabase: ServiceClient,
  clientId: string,
): Promise<Result<{ added: number; already: boolean; note: string | null; campaignId: string | null }>> {
  const demo = await demoRefusal(supabase, clientId);
  if (demo) return demo;
  if (!isInstantlyConfigured() || !process.env.INSTANTLY_WEBHOOK_SECRET) {
    return { ok: false, error: "Sending isn't set up yet (INSTANTLY_API_KEY, INSTANTLY_WEBHOOK_SECRET)." };
  }
  const row = await loadLiveRow(supabase, clientId);
  if (!row.ok) return row;
  const launch = launchRowOf(row.value);
  // Already claimed, added or live: no checks needed, runAddLeads answers without touching Instantly.
  if (launchStage(launch) === "ready") {
    const inbox = await requireActiveInbox(supabase, clientId, row.value.inbox_email);
    if (!inbox.ok) return inbox;
    const state = await loadLiveState(supabase, clientId);
    if (!state.ok) return state;
    if (state.value.gaps.length > 0) return { ok: false, error: state.value.gaps.join(" ") };
    if ((state.value.testMode || state.value.redirected) && !state.value.testRecipient) {
      return { ok: false, error: "Test mode needs a test inbox: set it in the Go Live panel." };
    }
    if (!state.value.testMode && !row.value.launch_requested_at) return { ok: false, error: "The client hasn't approved the launch yet." };
    if (!state.value.testMode) {
      const messages = await loadOutreachMessages(supabase, clientId);
      if (!messages.ok) return messages;
      const passed = messages.value.filter((m) => m.slot === "active" && !m.pushed_at && m.send_check === "pass").length;
      if (passed === 0) return { ok: false, error: "No contact has passed the pre-send email check yet. Click \"Check next batch\" first." };
    }
  }

  let campaignId = row.value.instantly_campaign_id;
  const result = await runAddLeads(launch, {
    now: () => new Date().toISOString(),
    async claim(now) {
      const { data, error } = await supabase
        .from("outreach_campaigns")
        .update({ leads_adding_at: now, updated_at: now })
        .eq("client_id", clientId)
        .is("leads_adding_at", null)
        .is("leads_added_at", null)
        .is("live_at", null)
        .select("client_id");
      if (error) throw new Error(tableError(error.message, error.code));
      return (data ?? []).length === 1;
    },
    async reload() {
      const fresh = await loadLiveRow(supabase, clientId);
      if (!fresh.ok) throw new Error(fresh.error);
      return launchRowOf(fresh.value);
    },
    async release() {
      const saved = await saveLive(supabase, clientId, { leads_adding_at: null });
      if (!saved.ok) console.error(`Go Live: claim not released for ${clientId}: ${saved.error}`);
    },
    async markAdded(now, count, note) {
      const saved = await saveLive(supabase, clientId, { leads_added_at: now, leads_added_count: count, leads_add_note: note });
      if (!saved.ok) throw new Error(`Leads were added but not recorded: ${saved.error}. Don't click again; tell Rupert's developer.`);
    },
    async setup() {
      const fresh = await loadLiveRow(supabase, clientId);
      if (!fresh.ok) return fresh;
      const inbox = fresh.value.inbox_email!;
      if (Object.keys(fresh.value.group_campaigns).length === 0) {
        const reachable = await checkWebhookReachable();
        if (!reachable.ok) return reachable;
      }
      // The group campaigns (one per copy group) are created as their first contacts are added (push).
      // The inbox's own daily limit is this week's cap: it holds across the group campaigns together.
      const capped = await updateAccount(inbox, { daily_limit: Math.min(MAX_DAILY_EMAILS, capForWeek(fresh.value.settings, 1)) });
      if (!capped.ok) console.error(`Instantly account daily limit not set for ${inbox}: ${capped.error}`);
      return { ok: true };
    },
    async push() {
      const outcome = await pushBatchDetailed(supabase, clientId, { start: false });
      const fresh = await loadLiveRow(supabase, clientId);
      if (fresh.ok) campaignId = campaignIdsOf(fresh.value).join(", ") || null;
      return outcome;
    },
  }).catch((err: unknown) => ({ ok: false as const, error: err instanceof Error ? err.message : "Adding leads failed." }));
  if (!result.ok) return result;
  return { ok: true, value: { added: result.added, already: result.already, note: result.note, campaignId: campaignId ?? null } };
}

/** Go Live step 2: starts the paused campaign. Adds no leads. */
export async function activateLaunch(supabase: ServiceClient, clientId: string, actor: string | null): Promise<Result<{ already: boolean }>> {
  const demo = await demoRefusal(supabase, clientId);
  if (demo) return demo;
  const row = await loadLiveRow(supabase, clientId);
  if (!row.ok) return row;
  const ids = activeCampaignIdsOf(row.value);
  const testMode = await isTestPilot(supabase, clientId);
  if (!row.value.live_at) {
    const inbox = await requireActiveInbox(supabase, clientId, row.value.inbox_email);
    if (!inbox.ok) return inbox;
  }
  const result = await runActivate(launchRowOf(row.value), {
    now: () => new Date().toISOString(),
    async activate() {
      if (ids.length === 0) return { ok: false, error: "No Instantly campaign." };
      // Activate never sends at once: each campaign's start date in Instantly is the first send
      // day (today only before the window opens). Set before starting; if it can't be set, nothing starts.
      // Test Pilot campaigns run on their fast test schedule and start at once.
      if (!testMode && !row.value.settings.redirect_to_test_inbox) {
        const settings = row.value.settings;
        const startDay = firstSendWindow(Date.now(), settings).day;
        const schedule = campaignBody("", row.value.inbox_email ?? "", settings).campaign_schedule;
        const dated = await forEachCampaign(ids, (id) => updateCampaign(id, { campaign_schedule: { ...schedule, start_date: startDay } }));
        if (!dated.ok) return { ok: false, error: `Nothing was started: the start date (${startDay}) couldn't be set in Instantly. ${dated.error}` };
        const saved = await saveLive(supabase, clientId, { send_start_day: startDay });
        if (!saved.ok) return { ok: false, error: `Nothing was started: ${saved.error}` };
      }
      const started = await forEachCampaign(ids, (id) => activateCampaign(id));
      return started.ok ? { ok: true } : started;
    },
    async markLive(now) {
      const saved = await saveLive(supabase, clientId, {
        live_at: now,
        live_by: actor,
        ...(row.value.launch_requested_at ? {} : { consent_text: CONSENT_TEXT(row.value.inbox_email ?? "") }),
      });
      if (!saved.ok) throw new Error(`The campaign started in Instantly but wasn't recorded as live: ${saved.error}.`);
      await advanceStage(supabase, clientId, LIVE_STAGES_FROM, "live");
      // The client's go-live date, shown on their Live card. Kept if already set.
      await supabase.from("clients").update({ live_at: now }).eq("id", clientId).is("live_at", null);
    },
  }).catch((err: unknown) => ({ ok: false as const, error: err instanceof Error ? err.message : "Activate failed." }));
  if (!result.ok) return result;
  return { ok: true, value: { already: result.already } };
}

/**
 * A stuck Add leads (its server stopped after claiming): Rupert looked at the
 * campaign in Instantly. "added": leads are there, keep them as the first
 * batch. "empty": no leads there, Add leads can run again.
 */
export async function resolveStuckLaunch(supabase: ServiceClient, clientId: string, choice: "added" | "empty"): Promise<Result<null>> {
  const [row, messages] = await Promise.all([loadLiveRow(supabase, clientId), loadOutreachMessages(supabase, clientId)]);
  if (!row.ok) return row;
  if (!messages.ok) return messages;
  const pushedHere = messages.value.filter((m) => m.pushed_at).length;
  const checked = resolveStuck(launchRowOf(row.value), choice, pushedHere);
  if (!checked.ok) return checked;
  return choice === "added"
    ? saveLive(supabase, clientId, {
        leads_added_at: new Date().toISOString(),
        leads_added_count: pushedHere,
        leads_add_note: `Resolved by Rupert: the leads were in Instantly (${pushedHere} recorded here).`,
      })
    : saveLive(supabase, clientId, { leads_adding_at: null });
}

/** Both steps at once, for Test Pilot clients (fast test mode). */
export async function goLive(supabase: ServiceClient, clientId: string, actor: string | null): Promise<Result<{ wave1: number }>> {
  const added = await addLeadsPaused(supabase, clientId);
  if (!added.ok) return added;
  const started = await activateLaunch(supabase, clientId, actor);
  if (!started.ok) return started;
  return { ok: true, value: { wave1: added.value.added } };
}

/**
 * Lets every fund's other contacts start now, without waiting the delay after
 * their fund's first contact, and adds the next batch.
 */
export async function startWave2(supabase: ServiceClient, clientId: string): Promise<Result<number>> {
  const demo = await demoRefusal(supabase, clientId);
  if (demo) return demo;
  const row = await loadLiveRow(supabase, clientId);
  if (!row.ok) return row;
  if (!row.value.live_at || campaignIdsOf(row.value).length === 0) return { ok: false, error: "The campaign isn't live." };
  if (!row.value.wave2_pushed_at) {
    const saved = await saveLive(supabase, clientId, { wave2_pushed_at: new Date().toISOString() });
    if (!saved.ok) return saved;
  }
  return pushBatch(supabase, clientId, { start: !row.value.paused_at });
}

/**
 * After a bounce, once the Swap is checked: adds it today when the sending window allows (see
 * sameDaySwapOpen) and the day has room. With SAME_DAY_SWAP_OVER_CAP, the bounced first emails
 * leave their places free and Instantly's limits go up by that many for today. Otherwise the Swap
 * waits, first in line, for the evening push.
 */
export async function pushSwapToday(supabase: ServiceClient, clientId: string): Promise<Result<{ pushed: number; reason: string }>> {
  const demo = await demoRefusal(supabase, clientId);
  if (demo) return demo;
  const row = await loadLiveRow(supabase, clientId);
  if (!row.ok) return row;
  if (!row.value.live_at || activeCampaignIdsOf(row.value).length === 0) return { ok: true, value: { pushed: 0, reason: "not live" } };
  if (row.value.paused_at || row.value.holiday_paused_at) return { ok: true, value: { pushed: 0, reason: "paused" } };
  const settings = row.value.settings;
  const today = localDate(Date.now(), settings.timezone);
  // A federal holiday, or a day Weekly Readiness turned off for this client (offDayFor; no choice: exactly the holiday rule).
  const choices = await loadDayChoices(supabase, [today], [clientId]);
  if (offDayFor(today, choices.get(clientId)?.get(today)) || !sameDaySwapOpen(Date.now(), settings)) {
    return { ok: true, value: { pushed: 0, reason: "outside today's window: first in the next morning's batch" } };
  }
  const all = await loadOutreachMessages(supabase, clientId);
  if (!all.ok) return all;
  // Many bounces today: no more same-day Swaps (protects the inbox); they go first in the next morning's batch.
  const bouncesToday = all.value.filter(
    (m) => (m.bounced_at && localDate(m.bounced_at, settings.timezone) === today) || (m.bounce?.at && localDate(m.bounce.at, settings.timezone) === today && !m.bounced_at),
  ).length;
  if (bouncesToday > SAME_DAY_SWAP_BOUNCE_LIMIT) {
    return { ok: true, value: { pushed: 0, reason: `${bouncesToday} bounces today: first in the next morning's batch` } };
  }
  let holds: SendDayHolds | null | undefined;
  if (SAME_DAY_SWAP_OVER_CAP) {
    const messages = all;
    // Every email that bounced today leaves its place free (the room below frees the same ones): a
    // first email or a follow-up, and one whose contact went back in line with a new address.
    const tz = settings.timezone;
    const freed = messages.value.filter(
      (m) =>
        (m.pushed_at && m.bounced_at && localDate(m.bounced_at, tz) === today) ||
        (!m.pushed_at && m.bounce?.action === "new_address" && m.bounce.at && localDate(m.bounce.at, tz) === today),
    ).length;
    if (freed > 0) {
      holds = await loadSendDays(supabase, clientId, row.value);
      const week = paceWeekOf(row.value, settings, today, holds);
      const limit = Math.min(MAX_DAILY_EMAILS + freed, dayCap(capForWeek(settings, week), today, holds) + freed);
      await forEachCampaign(activeCampaignIdsOf(row.value), (id) => updateCampaign(id, { daily_limit: limit }));
      if (row.value.inbox_email) await updateAccount(String(row.value.inbox_email), { daily_limit: limit });
    }
  }
  // Only Swapped-in contacts go now; the rest of the queue waits for the evening push.
  const outcome = await pushBatchDetailed(supabase, clientId, {
    start: true,
    freeBouncedFirsts: SAME_DAY_SWAP_OVER_CAP,
    only: (m) => Boolean(m.replaces_message_id),
    skipIfInCampaign: true,
    ...(holds !== undefined ? { holds } : {}),
  });
  if (!outcome.ok) return { ok: false, error: outcome.error };
  return { ok: true, value: { pushed: outcome.pushed, reason: outcome.pushed ? "added today" : "no room today: first in the next morning's batch" } };
}

/** Adds the next batch now, without waiting for tomorrow's (and any newly approved contacts). */
export async function pushNewlyApproved(supabase: ServiceClient, clientId: string): Promise<Result<number>> {
  const demo = await demoRefusal(supabase, clientId);
  if (demo) return demo;
  const row = await loadLiveRow(supabase, clientId);
  if (!row.ok) return row;
  if (!row.value.live_at || campaignIdsOf(row.value).length === 0) return { ok: false, error: "The campaign isn't live." };
  return pushBatch(supabase, clientId, { start: !row.value.paused_at });
}

/** Each evening (after the pre-send check): adds the next send day's mixed batch to every live, unpaused campaign. */
export async function runDueWaves(supabase: ServiceClient) {
  const { data, error } = await supabase
    .from("outreach_campaigns")
    .select("client_id, live_at, send_start_day, settings, paused_at, holiday_paused_at, instantly_campaign_id, instantly_campaign_ids, group_campaigns, retired_campaign_ids, inbox_email")
    .not("live_at", "is", null);
  if (error) return { started: 0, added: 0, errors: [tableError(error.message, error.code)] };
  // Test Pilots are pushed here (their own test inbox); the demo client never is.
  const demo = await demoClients(supabase);
  let started = 0;
  let added = 0;
  const errors: string[] = demo.note ? [demo.note] : [];
  for (const row of data ?? []) {
    if (demo.ids.has(String(row.client_id)) || isDemoCampaignRow(row) || row.paused_at || activeCampaignIdsOf(row).length === 0) continue;
    const settings = asLiveSettings(row.settings);
    // The evening push: these contacts first go out on the next weekday. Each day's room counts
    // what is already added for it, so a run on a weekend evening adds nothing twice. No new
    // contacts for a federal holiday (the campaign is paused that day).
    const day = firstEmailDay(new Date().toISOString(), settings);
    const realClient = !(await isTestPilot(supabase, String(row.client_id)));
    // A federal holiday, or a day Weekly Readiness turned off for this client; a holiday it turned on sends.
    if (realClient && offDayFor(day, (await loadDayChoices(supabase, [day], [String(row.client_id)])).get(String(row.client_id))?.get(day))) continue;
    // That day's email cap in Instantly: the Soft Launch pace for the first 10 Send Days and until Go
    // Live is approved, then full pace (never more than 30). Today's window has closed: it counts as a
    // Send Day only if it sent; `day` counts unless the client held it.
    const holds = await loadSendDays(supabase, String(row.client_id), { ...row, settings });
    const week = paceWeekOf(row, settings, day, holds);
    // Each group campaign, and the inbox itself (which holds the total across them), at this week's cap,
    // or the day's own lower cap when the Calendar set one (dayCap).
    const cap = dayCap(capForWeek(settings, week), day, holds);
    if (holds?.capsUnread) errors.push(`${row.client_id}: the Calendar's caps couldn't be read: ${day} is set at the pace (${cap}). If the day has its own number, check Instantly's limit.`);
    const limited = await forEachCampaign(activeCampaignIdsOf(row), (id) => updateCampaign(id, { daily_limit: cap }));
    if (!limited.ok) errors.push(`${row.client_id}: daily limit not updated: ${limited.error}`);
    if (row.inbox_email) {
      const capped = await updateAccount(String(row.inbox_email), { daily_limit: Math.min(MAX_DAILY_EMAILS, cap) });
      if (!capped.ok) errors.push(`${row.client_id}: inbox daily limit not updated: ${capped.error}`);
    }
    const result = await pushBatch(supabase, String(row.client_id), { start: true, holds, notDemo: true });
    if (!result.ok) errors.push(`${row.client_id}: ${result.error}`);
    else if (result.value > 0) {
      started += 1;
      added += result.value;
    }
  }
  return { started, added, errors };
}

/**
 * Weekly Readiness step 17: adds this client's week (`ids`, picked and planned by readiness-server.ts)
 * through the same push as every other (pushBatchDetailed), with each contact's planned day. Only
 * contacts that passed the check and aren't in Instantly yet go; nothing is added twice.
 */
export async function pushWeek(supabase: ServiceClient, clientId: string, input: { ids: ReadonlySet<string>; limit: number; days: readonly string[]; start: boolean; notDemo?: boolean }) {
  return pushBatchDetailed(supabase, clientId, { start: input.start, notDemo: input.notDemo, explicit: { ids: input.ids, limit: input.limit, days: input.days } });
}

/**
 * The Send Day Guard (was "the holiday guard"), daily at 10:00 UTC, before the sending window: on a
 * day a live client doesn't send (in the campaign's timezone) its running campaigns are paused in
 * Instantly, so nothing is sent that day: a US federal holiday (Service Order 1.5 and 4.2), or a day
 * turned off in Weekly Readiness step 3 or on the War Room's This Week tab (loadDayChoices merges
 * both; a holiday turned on sends). The next run on a sending day starts it again. A campaign Rupert
 * paused himself is left alone. `holiday_paused_at` keeps its name: it marks the guard's pause.
 */
export async function runHolidayGuard(supabase: ServiceClient, now = Date.now()) {
  const { data, error } = await supabase
    .from("outreach_campaigns")
    .select("client_id, live_at, send_start_day, settings, paused_at, holiday_paused_at, instantly_campaign_id, instantly_campaign_ids, group_campaigns, retired_campaign_ids, inbox_email")
    .not("live_at", "is", null);
  if (error) return { paused: [] as string[], resumed: [] as string[], capped: [] as string[], errors: [tableError(error.message, error.code)] };
  const demo = await demoClients(supabase);
  const paused: string[] = [];
  const resumed: string[] = [];
  const capped: string[] = [];
  const errors: string[] = demo.note ? [demo.note] : [];
  for (const row of data ?? []) {
    const ids = activeCampaignIdsOf(row);
    const clientId = String(row.client_id);
    if (demo.ids.has(clientId) || isDemoCampaignRow(row) || ids.length === 0 || (await isTestPilot(supabase, clientId))) continue;
    const settings = asLiveSettings(row.settings);
    // A federal holiday pauses the client's campaigns for the day; so does a day turned off for this
    // client (Weekly Readiness step 3 or This Week), and a holiday turned on doesn't (offDayFor; no choice: the holiday rule).
    const today = localDate(now, settings.timezone);
    const holiday = offDayFor(today, (await loadDayChoices(supabase, [today], [clientId])).get(clientId)?.get(today));
    if (holiday && !row.paused_at && !row.holiday_paused_at) {
      const result = await forEachCampaign(ids, (id) => pauseCampaign(id));
      if (!result.ok) {
        errors.push(`${clientId}: Send Day Guard: not paused for ${holiday}: ${result.error}`);
        continue;
      }
      const saved = await saveLive(supabase, clientId, { holiday_paused_at: new Date(now).toISOString() });
      if (!saved.ok) errors.push(`${clientId}: Send Day Guard: paused for ${holiday} but not recorded: ${saved.error}`);
      paused.push(clientId);
    } else if (!holiday && row.holiday_paused_at) {
      if (!row.paused_at) {
        const result = await forEachCampaign(ids, (id) => activateCampaign(id));
        if (!result.ok) {
          errors.push(`${clientId}: Send Day Guard: not restarted after the day off: ${result.error}`);
          continue;
        }
        resumed.push(clientId);
      }
      const saved = await saveLive(supabase, clientId, { holiday_paused_at: null });
      if (!saved.ok) errors.push(`${clientId}: Send Day Guard: day-off pause not cleared: ${saved.error}`);
    }
    // A day the Calendar touched for this client (a cap set, changed or cleared after last evening's
    // push set Instantly's limit): today's limit is set again, to the pace or the day's own lower cap.
    if (!holiday && !row.paused_at) {
      try {
        const { data: touched, error: readError } = await supabase.from("send_day_choices").select("day").eq("client_id", clientId).eq("day", today).limit(1);
        if (!readError && touched?.length) {
          const holds = await loadSendDays(supabase, clientId, { ...row, settings });
          if (holds?.capsUnread) {
            // Never "no cap" for an answer: the limit stays as the evening push left it.
            errors.push(`${clientId}: Send Day Guard: the day's own cap couldn't be read, so today's limit in Instantly was left as it is. Check it.`);
          } else {
            const cap = dayCap(capForWeek(settings, paceWeekOf(row, settings, today, holds)), today, holds);
            const limited = await forEachCampaign(ids, (id) => updateCampaign(id, { daily_limit: cap }));
            if (!limited.ok) errors.push(`${clientId}: Send Day Guard: today's cap of ${cap} not set: ${limited.error}`);
            // The inbox holds the total across the campaigns: set whatever the campaigns answered.
            if (row.inbox_email) {
              const inbox = await updateAccount(String(row.inbox_email), { daily_limit: Math.min(MAX_DAILY_EMAILS, cap) });
              if (!inbox.ok) errors.push(`${clientId}: Send Day Guard: the inbox's cap of ${cap} not set: ${inbox.error}`);
            }
            if (limited.ok) capped.push(clientId);
          }
        }
      } catch (err) {
        errors.push(`${clientId}: Send Day Guard: today's cap not set: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  return { paused, resumed, capped, errors };
}

/**
 * Before a paused campaign is started again: today's limit in Instantly, when the Calendar's caps
 * bear on it. The evening push and the Send Day Guard skip a paused client, so a day's own cap for
 * today was never sent to Instantly, and a cap from a day during the pause may still be there.
 * Only then: with no cap on today or since the pause began, the limit is left as it is (as before).
 * A cap for today that can't be set refuses the restart (it would send past the cap). Anything else
 * that goes wrong here never stands in the way of a restart.
 */
async function limitOnResume(supabase: ServiceClient, clientId: string, row: LiveRow, ids: string[]): Promise<Result<null>> {
  try {
    const settings = row.settings;
    const today = localDate(Date.now(), settings.timezone);
    const loaded = await loadSendDays(supabase, clientId, row);
    if (!loaded) return { ok: true, value: null };
    if (loaded.capsUnread) return { ok: true, value: null };
    const since = loaded.pausedFrom ?? today;
    const bears = Array.from(loaded.caps?.keys() ?? []).some((day) => day >= since && day <= today);
    if (!bears) return { ok: true, value: null };
    // Today as it will be once restarted: a sending day, not a held one.
    const holds = { ...loaded, heldToday: null, pausedUntil: null };
    const cap = dayCap(capForWeek(settings, paceWeekOf(row, settings, today, holds)), today, holds);
    const limited = await forEachCampaign(ids, (id) => updateCampaign(id, { daily_limit: cap }));
    const inbox = row.inbox_email ? await updateAccount(String(row.inbox_email), { daily_limit: Math.min(MAX_DAILY_EMAILS, cap) }) : { ok: true as const };
    if ((!limited.ok || !inbox.ok) && loaded.caps?.has(today)) {
      return { ok: false, error: `Not restarted: today's cap of ${cap} couldn't be set in Instantly (${!limited.ok ? limited.error : !inbox.ok ? inbox.error : ""}). Try again.` };
    }
    return { ok: true, value: null };
  } catch {
    return { ok: true, value: null };
  }
}

export async function setPaused(supabase: ServiceClient, clientId: string, paused: boolean): Promise<Result<null>> {
  const row = await loadLiveRow(supabase, clientId);
  if (!row.ok) return row;
  // By the campaign's own ids: pausing never waits on, or fails over, another read.
  if (isDemoCampaignRow(row.value)) return { ok: false, error: DEMO_REFUSAL };
  const ids = activeCampaignIdsOf(row.value);
  if (!row.value.live_at || ids.length === 0) return { ok: false, error: "The campaign isn't live." };
  if (!paused) {
    const limited = await limitOnResume(supabase, clientId, row.value, ids);
    if (!limited.ok) return limited;
  }
  const result = await forEachCampaign(ids, (id) => (paused ? pauseCampaign(id) : activateCampaign(id)));
  if (!result.ok) return result;
  const at = paused ? new Date().toISOString() : null;
  // A restart clears who stopped it and why. Before campaign_stop.sql has run those columns don't exist.
  const saved = paused ? { ok: false as const } : await saveLive(supabase, clientId, { paused_at: at, stopped_by: null, stop_reason: null, stop_note: null });
  return saved.ok ? saved : saveLive(supabase, clientId, { paused_at: at });
}

/**
 * Stop Campaign (the red button): pauses the campaign in Instantly now, so no
 * first email or follow-up goes out and no new contacts are added, and records
 * who stopped it and why. Only while it is running. Only Rupert restarts it.
 */
export async function stopCampaign(
  supabase: ServiceClient,
  clientId: string,
  by: StoppedBy,
  input: { reason: unknown; note: unknown },
): Promise<Result<{ reason: StopReason; note: string; at: string }>> {
  const checked = checkStop(input, by);
  if (!checked.ok) return checked;
  const row = await loadLiveRow(supabase, clientId);
  if (!row.ok) return row;
  // By the campaign's own ids: stopping never waits on, or fails over, another read.
  if (isDemoCampaignRow(row.value)) return { ok: false, error: DEMO_REFUSAL };
  const ids = activeCampaignIdsOf(row.value);
  if (!campaignRunning({ liveAt: row.value.live_at, pausedAt: row.value.paused_at }) || ids.length === 0) {
    return { ok: false, error: row.value.paused_at ? "The campaign is already stopped." : "The campaign isn't live." };
  }
  const paused = await forEachCampaign(ids, (id) => pauseCampaign(id));
  if (!paused.ok) return { ok: false, error: `The campaign couldn't be stopped: ${paused.error}` };
  const at = new Date().toISOString();
  const saved = await saveLive(supabase, clientId, { paused_at: at, stopped_by: by, stop_reason: checked.reason, stop_note: checked.note || null });
  if (!saved.ok) {
    // It is stopped in Instantly: record at least that, so nothing here restarts or adds to it.
    const fallback = await saveLive(supabase, clientId, { paused_at: at });
    if (!fallback.ok) return { ok: false, error: `The campaign is stopped in Instantly, but that wasn't recorded here: ${fallback.error}` };
  }
  return { ok: true, value: { reason: checked.reason, note: checked.note, at } };
}

/** The client's Live Campaign page: is the campaign running, and if it was stopped, by whom and why. */
export async function loadStopState(
  supabase: ServiceClient,
  clientId: string,
): Promise<Result<{ running: boolean; stoppedAt: string | null; stop: { by: StoppedBy; reason: string | null; note: string | null } | null; /** The sending inbox, when it is disconnected. */ inboxDown: string | null }>> {
  const row = await loadLiveRow(supabase, clientId);
  if (!row.ok) return row;
  return {
    ok: true,
    value: {
      running: campaignRunning({ liveAt: row.value.live_at, pausedAt: row.value.paused_at }),
      stoppedAt: row.value.live_at ? row.value.paused_at : null,
      stop: stopOf(row.value),
      inboxDown: row.value.inbox_email && inboxDown(row.value.inbox_status) ? row.value.inbox_email : null,
    },
  };
}

/**
 * Sends one contact's three emails to Rupert from the client's inbox, two
 * minutes apart, to check formatting and threading before Go Live.
 */
export async function sendTest(supabase: ServiceClient, clientId: string, to: string): Promise<Result<{ fund: string }>> {
  const demo = await demoRefusal(supabase, clientId);
  if (demo) return demo;
  if (!isInstantlyConfigured()) return { ok: false, error: "Instantly is not configured (INSTANTLY_API_KEY)." };
  const row = await loadLiveRow(supabase, clientId);
  if (!row.ok) return row;
  if (!row.value.inbox_email) return { ok: false, error: "Connect the client's inbox first." };
  const messages = await loadOutreachMessages(supabase, clientId);
  if (!messages.ok) return messages;
  const sample = messages.value.find((m) => m.slot === "active" && m.tier === 1 && isApproved(m)) ?? messages.value.find((m) => m.slot === "active" && isApproved(m));
  if (!sample) return { ok: false, error: "Build the campaign first: the test sends one approved contact's emails." };
  // As the real thing: the sample's group campaign, its real sequence, the sample's details as variables.
  await ensureContactGroups(supabase, clientId);
  const fresh = await loadOutreachMessages(supabase, clientId);
  const groups = await loadGroupCopy(supabase, clientId);
  const pick = fresh.ok ? fresh.value.find((m) => m.id === sample.id) ?? sample : sample;
  const bucket = asSourceBucket(pick.bucket);
  const group = bucket ? groups.get(bucket) : undefined;
  if (!bucket || !group) return { ok: false, error: "The test needs the copy groups: rebuild the campaign first." };
  const [optOut, postalAddress] = await footerPieces(supabase, clientId);
  const name = `${groupCampaignName(await companyName(supabase, clientId), bucket, true)} · ${new Date().toISOString().slice(0, 16)}`;
  const created = await createCampaign(
    campaignBody(name, row.value.inbox_email, row.value.settings, {
      test: true,
      steps: emailsPerContact(messages.value),
      sequence: (delays, delayUnit) => groupSequenceSteps(group, { optOutLine: optOut, postalAddress, delays, delayUnit }),
    }),
  );
  if (!created.ok) return created;
  const added = await addLeads(created.value.id, [groupLeadFor(pick, bucket, to)]);
  if (!added.ok) return added;
  const activated = await activateCampaign(created.value.id);
  if (!activated.ok) return activated;
  const saved = await saveLive(supabase, clientId, { test_campaign_id: created.value.id, test_sent_at: new Date().toISOString() });
  return saved.ok ? { ok: true, value: { fund: sample.fund_name } } : saved;
}

/** Constant-time check of the webhook's Authorization header. */
export function webhookAuthorized(header: string | null) {
  const secret = process.env.INSTANTLY_WEBHOOK_SECRET;
  if (!secret || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The client's Live page: the next five sending days, estimated from the campaign as it stands. */
export async function loadUpcoming(
  supabase: ServiceClient,
  clientId: string,
  /** The client's contact rows when the caller has just read them (one read for a whole page). */
  preloaded?: OutreachMessageView[],
): Promise<Result<{ days: UpcomingDay[]; paused: boolean; /** Paused for a break, due back this day. */ backDay: string | null; timezone: string; left: number } | null>> {
  const [row, messages] = await Promise.all([
    loadLiveRow(supabase, clientId),
    preloaded ? Promise.resolve({ ok: true as const, value: preloaded }) : loadOutreachMessages(supabase, clientId),
  ]);
  if (!row.ok) return row;
  if (!messages.ok) return messages;
  const r = row.value;
  if (!r.live_at) return { ok: true, value: null };
  const tz = r.settings.timezone;
  const today = localDate(Date.now(), tz);
  // Days Weekly Readiness turned off (or a holiday it turned on) for this client, in the next three weeks.
  const ahead = Array.from({ length: 21 }, (_, i) => addDays(today, i));
  const [dayChoices, holds] = await Promise.all([loadDayChoices(supabase, ahead, [clientId]), loadSendDays(supabase, clientId, r)]);
  const choices = dayChoices.get(clientId);
  const days = upcomingDays(messages.value, {
    settings: r.settings,
    today,
    liveDay: localDate(r.live_at, tz),
    paceStart: paceStartOf({ liveAt: r.live_at, sendStartDay: r.send_start_day, settings: r.settings }),
    wave2Released: Boolean(r.wave2_pushed_at),
    followupsPerContact: emailsPerContact(messages.value) - 1,
    ...(choices?.size ? { sendingOn: (day: string) => choices.get(day) } : {}),
    holds,
  });
  const left = messages.value.filter((m) => m.slot === "active" && !m.pushed_at && isApproved(m) && !m.fund_stopped_at).length;
  return { ok: true, value: { days, paused: Boolean(r.paused_at), backDay: holds?.pausedUntil ?? null, timezone: tz, left } };
}
