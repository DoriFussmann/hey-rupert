import "server-only";
import { randomBytes } from "node:crypto";
import { adminAddresses, cancelScheduledEmail, sendEmail } from "@/lib/email";
import { plainEmailHtml } from "@/lib/email-html";
import { PORTAL_URL } from "@/lib/portal-url";
import type { createServiceClient } from "@/lib/supabase/admin";
import { NOT_LIVE_REFUSAL, TEST_NOT_LIVE_LINE, effectiveAddress, liveVerdict } from "./article-address.ts";
import { fetchPublic, pageH1, pageTitle } from "./fetch-page.ts";
import {
  SEND_TABLES_MISSING,
  loadSendIssue,
  loadSendSettings,
  runCancelSchedule,
  runSendIssue,
  sendErrorMessage,
  sendTableError,
  type CancelResult,
  type RunResult,
  type SendMessage,
} from "./send-run.ts";
import {
  addContactRun,
  applyContactEventRun,
  confirmRun,
  loadContactList,
  setContactStatusRun,
  subscribeRun,
  syncContactsRun,
  unsubscribeRun,
} from "./contacts-run.ts";
import {
  CONTACT_TAGS,
  TEST_TOKEN,
  asTags,
  buildIssueEmail,
  confirmUrl,
  isArticleUrl,
  issueStats,
  recipientRows,
  sendProblems,
  type ContactStatus,
  type ContactTag,
  type EventRow,
  type FeedbackRow,
  type IssueStats,
  type NewsletterContact,
  type SendRow,
  type SendState,
} from "./send.ts";
import { asArticle } from "./write.ts";

// The server side of the newsletter's Send step: contacts (sync from Clients
// and Prospects, add, edit), the test send, sending and scheduling an issue,
// the numbers for the issue page, and what the public links and the Resend
// webhook change. Every email is one message to one address.

type ServiceClient = ReturnType<typeof createServiceClient>;
type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

export { SEND_TABLES_MISSING };

/** A new contact's secret for its links: 32 random bytes as hex. */
export function newToken() {
  return randomBytes(32).toString("hex");
}

const nowIso = () => new Date().toISOString();

/** The real sender: lib/email.ts, one recipient per call. */
async function realSend(message: SendMessage) {
  return sendEmail({
    to: message.to,
    subject: message.subject,
    text: message.text,
    html: message.html,
    headers: message.headers,
    tracked: message.tracked,
    ...(message.fromName ? { fromName: message.fromName } : {}),
    ...(message.scheduledAt ? { scheduledAt: message.scheduledAt } : {}),
  });
}

// ---------------------------------------------------------------------------
// Contacts

const cancel = (id: string) => cancelScheduledEmail(id);

/** The contacts for the admin pages; unconfirmed sign-ups come last. `cut` says the list stopped at its limit. */
export async function loadContacts(supabase: ServiceClient): Promise<{ contacts: NewsletterContact[]; cut: boolean; error: string | null }> {
  try {
    return await loadContactList(supabase);
  } catch (err) {
    return { contacts: [], cut: false, error: err instanceof Error ? err.message : "Unable to load the contacts." };
  }
}

/** Brings the contact list up to date with Clients and Prospects. Never changes anyone's status. */
export async function syncContacts(supabase: ServiceClient): Promise<Result<{ added: number; updated: number }>> {
  return syncContactsRun(supabase, newToken);
}

export async function addContact(supabase: ServiceClient, raw: { email: string; name?: string; tags?: string[] }): Promise<Result> {
  return addContactRun(supabase, raw, newToken);
}

export async function updateContact(supabase: ServiceClient, id: string, raw: { name?: string; tags?: string[] }): Promise<Result> {
  const patch: Record<string, unknown> = { updated_at: nowIso() };
  if (raw.name !== undefined) patch.name = (typeof raw.name === "string" ? raw.name.trim() : "").slice(0, 100) || null;
  if (raw.tags !== undefined) {
    if (!Array.isArray(raw.tags) || raw.tags.some((tag) => !CONTACT_TAGS.includes(tag as ContactTag))) return { ok: false, error: "Unknown tag." };
    patch.tags = asTags(raw.tags);
  }
  const { data, error } = await supabase.from("newsletter_contacts").update(patch).eq("id", id).select("id");
  if (error) return { ok: false, error: sendErrorMessage(error) };
  if (!data || data.length === 0) return { ok: false, error: "That contact no longer exists." };
  return { ok: true };
}

/** Unsubscribes or resubscribes a contact from the admin (rules in `contactActions`). Unsubscribing cancels their scheduled emails. */
export async function setContactStatus(supabase: ServiceClient, id: string, status: ContactStatus, confirmed = false): Promise<Result> {
  return setContactStatusRun(supabase, id, status, confirmed, cancel);
}

// ---------------------------------------------------------------------------
// Sending

/**
 * Where the letter lives on the site and whether it is there yet. `url` is
 * null when there is no address to check. `unreachable`: the site could not
 * be read (timeout, DNS, 403, 429, 5xx...), which is not "not published";
 * sending is refused either way.
 */
export type LiveCheck = { url: string | null; source: "saved" | "derived" | null; live: boolean; reason: string; unreachable?: boolean };

/**
 * Reads the letter's address (the one saved by hand, else the one from its
 * slug) through the safe reader and says whether the page is there: it
 * answers at that same path on heyrupert.com, and its <title> or <h1> equals
 * the letter's title (rules in liveVerdict). Only ever requests a
 * heyrupert.com address.
 */
export async function checkArticleLive(supabase: ServiceClient, issueId: string): Promise<Result<LiveCheck>> {
  const { data, error } = await supabase.from("newsletter_issues").select("article, article_url").eq("id", issueId).maybeSingle();
  if (error) return { ok: false, error: sendErrorMessage(error) };
  if (!data) return { ok: false, error: "Issue not found." };
  const article = asArticle(data.article);
  const address = effectiveAddress(typeof data.article_url === "string" ? data.article_url : null, article?.slug);
  if (!address) return { ok: true, url: null, source: null, live: false, reason: "The draft has no slug yet, so the address is not known." };
  const base = { url: address.url, source: address.source };
  if (!isArticleUrl(address.url)) return { ok: true, ...base, live: false, reason: "The address must be on heyrupert.com." };
  const got = await fetchPublic(address.url);
  if (got.ok && !isArticleUrl(got.finalUrl)) return { ok: true, ...base, live: false, reason: "The address leads away from heyrupert.com." };
  const read = got.ok
    ? { ok: true as const, finalUrl: got.finalUrl, title: got.kind === "html" ? pageTitle(got.body) : "", h1: got.kind === "html" ? pageH1(got.body) : "" }
    : { ok: false as const, reason: got.reason, ...(got.status !== undefined ? { status: got.status } : {}) };
  const verdict = liveVerdict(address.url, article?.title ?? "", read);
  return { ok: true, ...base, live: verdict.live, reason: verdict.reason, ...(verdict.unreachable ? { unreachable: true } : {}) };
}

/** The issue to the admin addresses only, as "[Test] …", with links that answer "this was a test". Nothing is recorded. A letter that is not on the site yet says so in a line at the top. */
export async function sendTest(supabase: ServiceClient, issueId: string): Promise<Result<{ to: string[] }>> {
  const loaded = await loadSendIssue(supabase, issueId);
  if (!loaded.ok) return loaded;
  // The address comes from the slug when none was saved by hand (nothing is saved for a test).
  const check = await checkArticleLive(supabase, issueId);
  if (check.ok && check.url && !loaded.issue.article_url) loaded.issue.article_url = check.url;
  if (loaded.issue.email && !(check.ok && check.live)) {
    loaded.issue.email = { ...loaded.issue.email, body_md: `${TEST_NOT_LIVE_LINE}\n\n${loaded.issue.email.body_md}` };
  }
  const settings = await loadSendSettings(supabase);
  if (!settings.ok) return settings;
  const problems = sendProblems({ issue: loaded.issue, settings: settings.settings, recipients: 1, baseUrl: PORTAL_URL, test: true });
  if (problems.length > 0) return { ok: false, error: problems.join(" ") };
  const to = adminAddresses();
  if (to.length === 0) return { ok: false, error: "No admin address is configured (ADMIN_NOTIFY_EMAIL)." };
  const built = buildIssueEmail({ issue: loaded.issue, settings: settings.settings, contact: { token: TEST_TOKEN }, baseUrl: PORTAL_URL });
  const result = await sendEmail({ to, subject: `[Test] ${built.subject}`, text: built.text, html: built.html, headers: built.headers, tracked: true, ...(settings.settings.from_name.trim() ? { fromName: settings.settings.from_name.trim() } : {}) });
  return result.ok ? { ok: true, to } : { ok: false, error: result.reason };
}

export async function sendIssue(supabase: ServiceClient, issueId: string, contactIds: string[], options: { scheduledFor?: string } = {}): Promise<RunResult> {
  // One extra precondition, ahead of the send run: the letter must be on the site, or the link in the email would be broken.
  const check = await checkArticleLive(supabase, issueId);
  if (!check.ok) return check;
  if (check.unreachable) return { ok: false, error: check.reason };
  if (!check.live) return { ok: false, error: NOT_LIVE_REFUSAL };
  // Live at the address derived from the slug: save it, so the run (which reads the saved address) and the email use it.
  if (check.source === "derived" && check.url) {
    const saved = await saveArticleUrl(supabase, issueId, check.url);
    if (!saved.ok) return saved;
  }
  return runSendIssue(supabase, issueId, contactIds, { send: realSend, baseUrl: PORTAL_URL, ...(options.scheduledFor !== undefined ? { scheduledFor: options.scheduledFor } : {}) });
}

export async function cancelScheduled(supabase: ServiceClient, issueId: string): Promise<CancelResult> {
  return runCancelSchedule(supabase, issueId, { cancel: (id) => cancelScheduledEmail(id) });
}

export async function saveArticleUrl(supabase: ServiceClient, issueId: string, url: string | null): Promise<Result> {
  const { data, error } = await supabase.from("newsletter_issues").update({ article_url: url, updated_at: nowIso() }).eq("id", issueId).select("id");
  if (error) return { ok: false, error: sendErrorMessage(error) };
  if (!data || data.length === 0) return { ok: false, error: "Issue not found." };
  return { ok: true };
}

// ---------------------------------------------------------------------------
// The issue page

const EMPTY_STATS: IssueStats = { sent: 0, scheduled: 0, failed: 0, delivered: 0, opened: 0, clicked: 0, bounced: 0, complained: 0, useful: 0, not_useful: 0 };

async function inChunks<T>(ids: string[], load: (chunk: string[]) => Promise<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await load(ids.slice(i, i + 100));
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
  }
  return out;
}

/** Everything step 5 (Send) shows. Never throws: `error` says what is missing. */
export async function loadSendState(supabase: ServiceClient, issueId: string): Promise<SendState> {
  const empty: SendState = { article_url: null, sent_at: null, scheduled_for: null, contacts: [], pendingCount: 0, stats: EMPTY_STATS, recipients: [], testTo: adminAddresses(), error: null };
  try {
    const issue = await supabase.from("newsletter_issues").select("article_url, sent_at, scheduled_for").eq("id", issueId).maybeSingle();
    if (issue.error) return { ...empty, error: sendTableError(issue.error) ? SEND_TABLES_MISSING : issue.error.message };
    const [contacts, sendsRes, feedbackRes] = await Promise.all([
      loadContacts(supabase),
      supabase.from("newsletter_sends").select("id, contact_id, email, resend_id, status, scheduled_for, error").eq("issue_id", issueId),
      supabase.from("newsletter_feedback").select("contact_id, value").eq("issue_id", issueId),
    ]);
    const failed = sendsRes.error ?? feedbackRes.error;
    if (contacts.error || failed) return { ...empty, error: contacts.error ?? sendErrorMessage(failed!) };
    // Unconfirmed sign-ups cannot be chosen: they are left out of the step, so a flood of them cannot slow it down.
    const pendingCount = contacts.contacts.filter((c) => c.status === "pending").length;
    contacts.contacts = contacts.contacts.filter((c) => c.status !== "pending");
    const sends = (sendsRes.data ?? []) as SendRow[];
    const feedback = (feedbackRes.data ?? []) as FeedbackRow[];
    const ids = sends.map((row) => row.resend_id).filter((id): id is string => Boolean(id));
    const events = await inChunks<EventRow>(ids, async (chunk) => {
      const res = await supabase.from("email_events").select("resend_id, type, link").in("resend_id", chunk);
      return { data: (res.data ?? []) as EventRow[], error: res.error };
    });
    const now = Date.now();
    return {
      article_url: typeof issue.data?.article_url === "string" ? issue.data.article_url : null,
      sent_at: typeof issue.data?.sent_at === "string" ? issue.data.sent_at : null,
      scheduled_for: typeof issue.data?.scheduled_for === "string" ? issue.data.scheduled_for : null,
      contacts: contacts.contacts,
      pendingCount,
      stats: issueStats(sends, events, feedback, now),
      recipients: recipientRows(sends, events, feedback, now),
      testTo: adminAddresses(),
      error: null,
    };
  } catch (err) {
    return { ...empty, error: err instanceof Error ? err.message : "Unable to load the send details." };
  }
}

// ---------------------------------------------------------------------------
// The public links

/** Builds and sends the double opt-in email. Not tracked: it is an access link. */
async function sendConfirmation(email: string, token: string, fromName: string) {
  const link = confirmUrl(PORTAL_URL, token);
  const who = fromName.trim() || "Rupert";
  const body = [
    "Hi,",
    `Please confirm that you want the weekly newsletter from ${who} at Rupert. It comes once a week, on Friday, and every issue has an unsubscribe link.`,
    "Open the link and press Confirm:",
    `[Open the Confirmation Page] → ${link}`,
    "If you did not ask for this, ignore this email. You will not be added.",
  ].join("\n\n");
  return sendEmail({ to: [email], subject: "Confirm your subscription", text: body, html: plainEmailHtml(body), ...(fromName.trim() ? { fromName: fromName.trim() } : {}) });
}

/** A subscribe request from the site (rules and limits in `subscribeRun`). The caller answers the same way whatever happens. */
export async function handleSubscribe(supabase: ServiceClient, email: string, name: string | null) {
  const settings = await loadSendSettings(supabase);
  const fromName = settings.ok ? settings.settings.from_name : "";
  return subscribeRun(supabase, email, name, { sendConfirmation: (to, token) => sendConfirmation(to, token, fromName), newToken });
}

/** The confirm button: an unconfirmed contact becomes a subscriber. */
export async function handleConfirm(supabase: ServiceClient, token: string) {
  return confirmRun(supabase, token);
}

/** The unsubscribe button (or a mail app's one-click). Also cancels the contact's scheduled emails. Idempotent. */
export async function handleUnsubscribe(supabase: ServiceClient, token: string) {
  return unsubscribeRun(supabase, token, cancel);
}

/** Useful / Not useful, from someone the issue was sent to. A second answer replaces the first. */
export async function handleFeedback(supabase: ServiceClient, token: string, issueId: string, value: "useful" | "not_useful"): Promise<"saved" | "unknown"> {
  const { data: contact, error: contactError } = await supabase.from("newsletter_contacts").select("id").eq("token", token).maybeSingle();
  if (contactError) throw new Error("The contact could not be read.");
  if (!contact) return "unknown";
  const sent = await supabase.from("newsletter_sends").select("id").eq("issue_id", issueId).eq("contact_id", contact.id).maybeSingle();
  if (sent.error || !sent.data) return "unknown";
  const { error } = await supabase
    .from("newsletter_feedback")
    .upsert({ issue_id: issueId, contact_id: contact.id, value, created_at: nowIso() }, { onConflict: "issue_id,contact_id" });
  if (error) throw new Error("The answer could not be saved.");
  return "saved";
}

// ---------------------------------------------------------------------------
// Resend webhook

/** After the webhook stored an event: a bounce or complaint stops the contact's mail and cancels what is scheduled for them. Never throws. */
export async function applyNewsletterEvent(supabase: ServiceClient, resendId: string, type: string): Promise<void> {
  await applyContactEventRun(supabase, resendId, type, cancel);
}
