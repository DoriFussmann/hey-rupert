"use server";

import { alertInboxDown } from "@/lib/outreach/inbox-health-server";
import { inboxDown } from "@/lib/outreach/inbox-health";
import { revalidatePath } from "next/cache";
import { getAuthContext } from "@/lib/auth";
import { isClaudeConfigured } from "@/lib/anthropic";
import { isServiceRoleConfigured } from "@/lib/env";
import {
  goLive,
  addLeadsPaused,
  activateLaunch,
  resolveStuckLaunch,
  isTestPilot,
  pollInboxConnect,
  startInboxConnect,
  checkInbox,
  checkWebhookReachable,
  linkExistingInbox,
  loadLiveState,
  markInvoicePaid,
  pushNewlyApproved,
  ensureAllGroupCampaigns,
  saveLiveSettings,
  sendTest,
  setInvoiceUrl,
  setInboxWarmup,
  setPaused,
  startWave2,
  stopCampaign,
  wentLiveDetails,
  type LiveState,
} from "@/lib/outreach/live-server";
import { decideReply, loadAdminReply, type ReplyNoteField } from "@/lib/outreach/replies-server";
import { runPresendChecks } from "@/lib/outreach/presend-report-server";
import { notifyAdmin, notifyClient } from "@/lib/notify";
import { sendClientDaySummary } from "@/lib/outreach/daily-summary-server";
import { confirmGoLiveStep, pushGoLive, renderGoLiveEmail, type GoLiveEmail } from "@/lib/outreach/go-live-step-server";
import { briefReply, prepareReply } from "@/lib/outreach/reply-brief-server";
import { renderDigest, sendDigest, sendIfDueAfterPass } from "@/lib/outreach/reply-notify-server";
import { REPLY_VISIBILITIES, type ReplyVisibility } from "@/lib/outreach/live";
import { createServiceClient } from "@/lib/supabase/admin";

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function requireAdmin(id: string) {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return { ok: false as const, error: "You do not have permission to do that." };
  if (!isServiceRoleConfigured()) return { ok: false as const, error: "Service role key is not configured." };
  if (!UUID.test(String(id))) return { ok: false as const, error: "Unknown record." };
  return { ok: true as const, supabase: createServiceClient(), actor: user.email ?? null };
}

async function withState(clientId: string, supabase: ReturnType<typeof createServiceClient>, extra: Record<string, unknown> = {}): Promise<Result<{ state: LiveState } & Record<string, unknown>>> {
  const loaded = await loadLiveState(supabase, clientId);
  if (!loaded.ok) return loaded;
  revalidatePath("/portal/setup/go-live");
  return { ok: true, state: loaded.value, ...extra };
}

// The panel's load when it opens. No revalidatePath, unlike the actions that change something: with
// it, every open of the admin client page also re-rendered that whole page inside this call (seconds).
export async function loadLiveAction(clientId: string): Promise<Result<{ state: LiveState } & Record<string, unknown>>> {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const loaded = await loadLiveState(access.supabase, clientId);
  return loaded.ok ? { ok: true, state: loaded.value } : loaded;
}

export async function saveLiveSettingsAction(clientId: string, settings: unknown) {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const saved = await saveLiveSettings(access.supabase, clientId, settings);
  if (!saved.ok) return saved;
  return withState(clientId, access.supabase);
}

export async function checkInboxAction(clientId: string) {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const checked = await checkInbox(access.supabase, clientId);
  if (!checked.ok) return checked;
  // Found disconnected: the client is emailed how to reconnect (once per outage).
  const down = inboxDown(checked.value.status);
  const alerted = down ? await alertInboxDown(access.supabase, clientId) : null;
  // The notification bell and the client list show it at once.
  revalidatePath("/admin", "layout");
  const inboxNote = !down
    ? checked.value.status === 1
      ? "Active in Instantly: it can send."
      : checked.value.status === 2
        ? "Paused in Instantly. Resume it there."
        : "Instantly gave no clear status for this inbox. Look at it in Instantly."
    : alerted?.emailed
      ? "Disconnected in Instantly. The client was just emailed how to reconnect it, and you have a notification and an email."
      : alerted?.reason === "already told"
        ? "Still disconnected in Instantly. The client was already emailed how to reconnect it; they are not emailed twice for one outage."
        : `Disconnected in Instantly. The client was NOT emailed (${alerted?.reason ?? "unknown reason"}): tell them to reconnect it on their Go Live page.`;
  return withState(clientId, access.supabase, { inboxNote, failed: down });
}

/** Rupert switches the client's inbox warm-up in Instantly on or off. */
export async function setWarmupAction(clientId: string, on: boolean) {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const set = await setInboxWarmup(access.supabase, clientId, Boolean(on));
  if (!set.ok) return set;
  return withState(clientId, access.supabase);
}

export async function linkInboxAction(clientId: string, email: string) {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const linked = await linkExistingInbox(access.supabase, clientId, String(email ?? ""));
  if (!linked.ok) return linked;
  return withState(clientId, access.supabase);
}

export async function setInvoiceAction(clientId: string, url: string) {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const saved = await setInvoiceUrl(access.supabase, clientId, String(url ?? ""));
  if (!saved.ok) return saved;
  return withState(clientId, access.supabase);
}

export async function markInvoiceAction(clientId: string, paid: boolean) {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const saved = await markInvoicePaid(access.supabase, clientId, Boolean(paid), access.actor);
  if (!saved.ok) return saved;
  return withState(clientId, access.supabase);
}

export async function sendTestAction(clientId: string) {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  if (!access.actor) return { ok: false as const, error: "Your login has no email to send the test to." };
  const sent = await sendTest(access.supabase, clientId, access.actor);
  if (!sent.ok) return sent;
  return withState(clientId, access.supabase, { testFund: sent.value.fund, testTo: access.actor });
}

export async function startWave2Action(clientId: string) {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const started = await startWave2(access.supabase, clientId);
  if (!started.ok) return started;
  return withState(clientId, access.supabase, { pushed: started.value });
}

export async function pushApprovedAction(clientId: string) {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const pushed = await pushNewlyApproved(access.supabase, clientId);
  if (!pushed.ok) return pushed;
  return withState(clientId, access.supabase, { pushed: pushed.value });
}

/** Creates the Instantly campaign of every copy group that has none yet (no leads), and writes the current text into the others. */
export async function createGroupCampaignsAction(clientId: string) {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const made = await ensureAllGroupCampaigns(access.supabase, clientId);
  if (!made.ok) return made;
  return withState(clientId, access.supabase, { created: made.value.created, updated: made.value.updated });
}

/** Runs the pre-send email check for this client now (the nightly one, for its next send day), and emails the summary. */
export type BatchCheckSummary = {
  day: string;
  room: number;
  ready: number;
  byWeb: number;
  byHunter: number;
  reused: number;
  failed: { person: string; fund: string; reason: string; replacedBy: string | null; replacement: boolean }[];
  replacements: { person: string; fund: string }[];
  outOfTime: boolean;
  errors: string[];
  usd: number;
};

export async function checkNextBatchAction(clientId: string) {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const result = await runPresendChecks(access.supabase, { clientId, email: "always" });
  if (result.error && result.campaigns.length === 0) return { ok: false as const, error: result.error };
  const c = result.campaigns[0];
  if (!c) return { ok: false as const, error: "Nothing to check: build the campaign first. Test Pilot clients need no check." };
  const failed = c.outcomes.filter((o) => !o.pass).length;
  const note = `${c.ready} of ${c.room} ready for ${c.day}. Checked ${c.outcomes.length}${failed ? `, ${failed} didn't pass` : ""}${c.errors.length ? `, ${c.errors.length} errors (see the email)` : ""}. Summary emailed.`;
  const fresh = c.outcomes.filter((o) => o.how !== "reused");
  const summary: BatchCheckSummary = {
    day: c.day,
    room: c.room,
    ready: c.ready,
    byWeb: fresh.filter((o) => o.pass && o.how === "web").length,
    byHunter: fresh.filter((o) => o.pass && o.how === "hunter").length,
    reused: c.outcomes.filter((o) => o.how === "reused").length,
    failed: c.outcomes
      .filter((o) => !o.pass)
      .map((o) => ({ person: o.person, fund: o.fund, reason: o.reason, replacedBy: o.replacedBy ?? null, replacement: Boolean(o.replacement) })),
    replacements: c.outcomes.filter((o) => o.replacement && o.pass).map((o) => ({ person: o.person, fund: o.fund })),
    outOfTime: c.outOfTime,
    errors: Array.from(new Set(c.errors)).slice(0, 5),
    usd: c.cost.usd,
  };
  revalidatePath(`/admin/clients/${clientId}`);
  return withState(clientId, access.supabase, { note, summary, failed: c.errors.length > 0 && c.ready === 0 });
}

export async function setPausedAction(clientId: string, paused: boolean) {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const saved = await setPaused(access.supabase, clientId, Boolean(paused));
  if (!saved.ok) return saved;
  return withState(clientId, access.supabase);
}

/** Rupert presses Stop Campaign: paused in Instantly now, with his reason on record. */
export async function stopCampaignAdminAction(clientId: string, input: { reason: string; note: string }) {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const stopped = await stopCampaign(access.supabase, clientId, "admin", { reason: input?.reason, note: input?.note });
  if (!stopped.ok) return stopped;
  revalidatePath("/portal", "layout");
  return withState(clientId, access.supabase);
}

// Replies

/** Prepares one reply (who wrote it, label, brief) and returns it as the page shows it. `redraft` writes the brief again. */
export async function prepareReplyAction(replyId: string, options: { redraft?: boolean } = {}) {
  const access = await requireAdmin(replyId);
  if (!access.ok) return access;
  if (!isClaudeConfigured()) return { ok: false as const, error: "Claude is not configured (ANTHROPIC_API_KEY)." };
  const done = options.redraft ? await briefReply(access.supabase, replyId, { force: true }) : await prepareReply(access.supabase, replyId);
  const reply = await loadAdminReply(access.supabase, replyId);
  if (!reply.ok) return reply;
  return { ok: true as const, reply: reply.value, warning: done.ok ? null : done.error };
}

export async function decideReplyAction(
  replyId: string,
  decision: { visibility?: ReplyVisibility; reason?: string; label?: string; sender_name?: string; notes?: Partial<Record<ReplyNoteField, string>> },
) {
  const access = await requireAdmin(replyId);
  if (!access.ok) return access;
  const visibility = decision.visibility && REPLY_VISIBILITIES.includes(decision.visibility) ? decision.visibility : undefined;
  const saved = await decideReply(access.supabase, replyId, { ...decision, visibility }, access.actor);
  if (!saved.ok) return saved;
  // Past 5pm Eastern, the client's held email goes once their last waiting reply is passed.
  if (visibility && visibility !== "pending") {
    const { data: row } = await access.supabase.from("outreach_replies").select("client_id").eq("id", replyId).maybeSingle();
    if (row?.client_id) await sendIfDueAfterPass(access.supabase, String(row.client_id));
  }
  revalidatePath("/admin/war-room", "layout");
  revalidatePath("/portal/live-campaign");
  revalidatePath("/portal/inbox");
  revalidatePath("/portal/pipeline");
  revalidatePath("/portal/campaigns");
  return { ok: true as const };
}

// Test Pilot only: Rupert takes the client's steps (connect an inbox, Go Live).
// In test mode every email goes to a + address of the test inbox.

async function requireTestPilot(clientId: string) {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  if (!(await isTestPilot(access.supabase, clientId))) {
    return { ok: false as const, error: "Only for Test Pilot clients. A real client connects their own inbox and clicks Go Live." };
  }
  return access;
}

export async function startTestInboxAction(clientId: string, provider: "google" | "microsoft") {
  const access = await requireTestPilot(clientId);
  if (!access.ok) return access;
  const started = await startInboxConnect(access.supabase, clientId, provider === "microsoft" ? "microsoft" : "google");
  return started.ok ? { ok: true as const, authUrl: started.value.authUrl } : started;
}

export async function pollTestInboxAction(clientId: string) {
  const access = await requireTestPilot(clientId);
  if (!access.ok) return access;
  const polled = await pollInboxConnect(access.supabase, clientId);
  return polled.ok ? { ok: true as const, ...polled.value } : polled;
}

export async function goLiveTestAction(clientId: string) {
  const access = await requireTestPilot(clientId);
  if (!access.ok) return access;
  const launched = await goLive(access.supabase, clientId, access.actor);
  if (!launched.ok) return launched;
  await confirmGoLiveStep(access.supabase, clientId, access.actor);
  revalidateClient(clientId);
  return withState(clientId, access.supabase, { added: launched.value.wave1 });
}

function revalidateClient(clientId: string) {
  revalidatePath("/portal", "layout");
  revalidatePath("/portal/setup", "layout");
  revalidatePath("/admin", "layout");
  revalidatePath(`/admin/clients/${clientId}`);
}

/**
 * Go Live step 1, after the client approved the launch: the Instantly
 * campaign is created paused and the first batch is added. Nothing is sent
 * and the client isn't told: check the leads in Instantly, then Activate.
 */
export async function addLeadsPausedAction(clientId: string) {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const added = await addLeadsPaused(access.supabase, clientId);
  if (!added.ok) {
    await alertInboxDown(access.supabase, clientId);
    revalidatePath(`/admin/clients/${clientId}`);
    return withState(clientId, access.supabase, { added: 0, already: false, note: added.error, failed: true });
  }
  revalidatePath(`/admin/clients/${clientId}`);
  return withState(clientId, access.supabase, { added: added.value.added, already: added.value.already, note: added.value.note, failed: false });
}

/** Go Live step 2: starts the paused campaign; the client is emailed that they're live. */
export async function activateNowAction(clientId: string) {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const started = await activateLaunch(access.supabase, clientId, access.actor);
  if (!started.ok) {
    await alertInboxDown(access.supabase, clientId);
    return started;
  }
  if (started.value.already) return withState(clientId, access.supabase, { emailError: null, already: true });
  await confirmGoLiveStep(access.supabase, clientId, access.actor);
  await notifyAdmin(access.supabase, clientId, "went_live", { email: true, details: await wentLiveDetails(access.supabase, clientId) });
  const emailed = await notifyClient(access.supabase, clientId, "campaign_live");
  revalidateClient(clientId);
  revalidatePath("/portal/live-campaign");
  return withState(clientId, access.supabase, { emailError: emailed.ok ? null : emailed.reason, already: false });
}

/** A stuck Add leads, after Rupert checked the campaign's leads in Instantly. */
export async function resolveStuckLaunchAction(clientId: string, choice: "added" | "empty") {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const resolved = await resolveStuckLaunch(access.supabase, clientId, choice === "empty" ? "empty" : "added");
  if (!resolved.ok) return resolved;
  revalidatePath(`/admin/clients/${clientId}`);
  return withState(clientId, access.supabase, {});
}

/** Emails Rupert this client's Day done summary now (it also goes out when the day finishes, or at 5pm Eastern). */
export async function sendSummaryNowAction(clientId: string) {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const result = await sendClientDaySummary(access.supabase, clientId, { force: true, resend: true });
  if (!result.sent) return { ok: false as const, error: `Not sent: ${result.reason ?? "unknown"}.` };
  return withState(clientId, access.supabase, { clients: 1 });
}

/** Checks that Instantly can reach the portal's webhook (reply tracking). */
export async function checkReplyTrackingAction(clientId: string) {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const checked = await checkWebhookReachable();
  if (!checked.ok) return checked;
  return withState(clientId, access.supabase);
}

// Setup step 4: Send launch package (email, with the first monthly invoice).

export async function draftGoLiveEmailAction(clientId: string, invoiceUrl: string) {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const rendered = await renderGoLiveEmail(access.supabase, clientId, String(invoiceUrl ?? ""));
  return rendered.ok ? { ok: true as const, ...rendered.value } : rendered;
}

export async function pushGoLiveAction(clientId: string, invoiceUrl: string, email: GoLiveEmail) {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const pushed = await pushGoLive(access.supabase, clientId, { invoiceUrl: String(invoiceUrl ?? ""), email });
  if (!pushed.ok) return pushed;
  revalidateClient(clientId);
  return withState(clientId, access.supabase, {
    version: pushed.value.version,
    emailError: pushed.value.clientEmail.ok ? null : pushed.value.clientEmail.reason,
  });
}

/** The client's "new in your Investor Inbox" email as it would go now, without sending it. */
export async function previewDigestAction(clientId: string) {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const rendered = await renderDigest(access.supabase, clientId);
  if (!rendered.ok) return { ok: false as const, error: rendered.error };
  return { ok: true as const, to: rendered.value.to, subject: rendered.value.subject, body: rendered.value.body };
}

/** Send Now: the client's email at once, whatever waits (the email must be switched on). */
export async function sendDigestNowAction(clientId: string) {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const sent = await sendDigest(access.supabase, clientId, "manual");
  if (!sent.ok) return sent;
  revalidatePath("/admin/war-room", "layout");
  return sent.value.sent ? { ok: true as const } : { ok: false as const, error: sent.value.reason ?? "Not sent." };
}

/** Pass and Notify Now: into the client's Investor Inbox, and the client is emailed at once. */
export async function passAndNotifyAction(replyId: string, decision: { notes?: Partial<Record<ReplyNoteField, string>>; sender_name?: string }) {
  const access = await requireAdmin(replyId);
  if (!access.ok) return access;
  const saved = await decideReply(access.supabase, replyId, { ...decision, visibility: "released", reason: "" }, access.actor);
  if (!saved.ok) return saved;
  const { data: row } = await access.supabase.from("outreach_replies").select("client_id").eq("id", replyId).maybeSingle();
  revalidatePath("/admin/war-room", "layout");
  revalidatePath("/portal/live-campaign");
  if (!row?.client_id) return { ok: false as const, passed: true, error: "Passed, but the client wasn't found: not emailed." };
  const sent = await sendDigest(access.supabase, String(row.client_id), "manual");
  if (!sent.ok) return { ok: false as const, passed: true, error: `Passed to the Investor Inbox, but the email failed: ${sent.error}` };
  if (!sent.value.sent) return { ok: false as const, passed: true, error: `Passed to the Investor Inbox. Not emailed: ${sent.value.reason}` };
  return { ok: true as const };
}
