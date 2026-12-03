import "server-only";
import { randomBytes } from "node:crypto";
import { adminAddresses, cancelScheduledEmail, sendEmail } from "@/lib/email";
import { plainEmailHtml } from "@/lib/email-html";
import { PORTAL_URL } from "@/lib/portal-url";
import type { createServiceClient } from "@/lib/supabase/admin";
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
  CONTACT_STATUSES,
  CONTACT_TAGS,
  TEST_TOKEN,
  asContact,
  asTags,
  buildIssueEmail,
  confirmUrl,
  emailKey,
  isLikelyEmail,
  issueStats,
  planContactSync,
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

export async function loadContacts(supabase: ServiceClient): Promise<{ contacts: NewsletterContact[]; error: string | null }> {
  try {
    const { data, error } = await supabase
      .from("newsletter_contacts")
      .select("id, email, name, tags, status, source, confirmed_at, unsubscribed_at, created_at")
      .order("email", { ascending: true })
      .limit(5000);
    if (error) return { contacts: [], error: sendErrorMessage(error) };
    return { contacts: (data ?? []).map(asContact), error: null };
  } catch (err) {
    return { contacts: [], error: err instanceof Error ? err.message : "Unable to load the contacts." };
  }
}

const text = (raw: unknown) => (typeof raw === "string" ? raw.trim() : "");

/** Brings the contact list up to date with Clients and Prospects. Never changes anyone's status. */
export async function syncContacts(supabase: ServiceClient): Promise<Result<{ added: number; updated: number }>> {
  const [clientsRes, prospectsRes, existingRes] = await Promise.all([
    supabase.from("clients").select("*"),
    supabase.from("prospects").select("email, name, client_id"),
    supabase.from("newsletter_contacts").select("id, email, tags, status"),
  ]);
  if (existingRes.error) return { ok: false, error: sendErrorMessage(existingRes.error) };
  if (clientsRes.error) return { ok: false, error: `Clients could not be read: ${clientsRes.error.message}` };
  if (prospectsRes.error) return { ok: false, error: `Prospects could not be read: ${prospectsRes.error.message}` };

  const clients = (clientsRes.data ?? []).map((row: Record<string, unknown>) => ({
    email: text(row.email) || text(row.founder_email),
    name: [text(row.first_name), text(row.last_name)].filter(Boolean).join(" ") || text(row.founder_name) || null,
    stage: typeof row.stage === "string" ? row.stage : null,
    archived: Boolean(row.archived_at),
    // The Match Sandbox and test pilots are internal, not people.
    internal: row.is_match_sandbox === true || row.is_test_pilot === true,
  }));
  const prospects = (prospectsRes.data ?? []).map((row: Record<string, unknown>) => ({
    email: text(row.email),
    name: text(row.name) || null,
    client_id: typeof row.client_id === "string" ? row.client_id : null,
  }));
  const existing = (existingRes.data ?? []).map((row: Record<string, unknown>) => ({
    id: String(row.id),
    email: String(row.email ?? ""),
    tags: Array.isArray(row.tags) ? row.tags.map(String) : [],
    status: String(row.status ?? ""),
  }));
  const plan = planContactSync({ clients, prospects, existing });

  let added = 0;
  for (const row of plan.inserts) {
    const { error } = await supabase.from("newsletter_contacts").insert({ ...row, status: "subscribed", source: "system", token: newToken() });
    // Added meanwhile (another tab, or the site): the next sync tags it.
    if (error && error.code !== "23505") return { ok: false, error: sendErrorMessage(error) };
    if (!error) added += 1;
  }
  let updated = 0;
  for (const row of plan.updates) {
    const { error } = await supabase.from("newsletter_contacts").update({ tags: row.tags, updated_at: nowIso() }).eq("id", row.id);
    if (error) return { ok: false, error: sendErrorMessage(error) };
    updated += 1;
  }
  return { ok: true, added, updated };
}

async function findByEmail(supabase: ServiceClient, email: string) {
  // Exact match, any case: the address's own % and _ are escaped for ilike.
  const pattern = emailKey(email).replace(/[\\%_]/g, (c) => `\\${c}`);
  return supabase.from("newsletter_contacts").select("id, email, name, tags, status, token, confirm_sent_at").ilike("email", pattern).limit(1).maybeSingle();
}

export async function addContact(supabase: ServiceClient, raw: { email: string; name?: string; tags?: string[] }): Promise<Result> {
  const email = text(raw.email);
  if (!isLikelyEmail(email)) return { ok: false, error: "Enter a valid email address." };
  const name = text(raw.name).slice(0, 100) || null;
  const existing = await findByEmail(supabase, email);
  if (existing.error) return { ok: false, error: sendErrorMessage(existing.error) };
  if (existing.data) return { ok: false, error: "That address is already in the list." };
  const { error } = await supabase.from("newsletter_contacts").insert({ email, name, tags: asTags(raw.tags ?? []), status: "subscribed", source: "manual", token: newToken() });
  if (error) return { ok: false, error: error.code === "23505" ? "That address is already in the list." : sendErrorMessage(error) };
  return { ok: true };
}

export async function updateContact(supabase: ServiceClient, id: string, raw: { name?: string; tags?: string[] }): Promise<Result> {
  const patch: Record<string, unknown> = { updated_at: nowIso() };
  if (raw.name !== undefined) patch.name = text(raw.name).slice(0, 100) || null;
  if (raw.tags !== undefined) {
    if (!Array.isArray(raw.tags) || raw.tags.some((tag) => !CONTACT_TAGS.includes(tag as ContactTag))) return { ok: false, error: "Unknown tag." };
    patch.tags = asTags(raw.tags);
  }
  const { data, error } = await supabase.from("newsletter_contacts").update(patch).eq("id", id).select("id");
  if (error) return { ok: false, error: sendErrorMessage(error) };
  if (!data || data.length === 0) return { ok: false, error: "That contact no longer exists." };
  return { ok: true };
}

/**
 * Unsubscribes or resubscribes a contact from the admin. Someone who
 * unsubscribed themselves (from an email link) is resubscribed only with
 * `confirmed`, i.e. they asked for it. A bounced address cannot be resubscribed here.
 */
export async function setContactStatus(supabase: ServiceClient, id: string, status: ContactStatus, confirmed = false): Promise<Result> {
  if (!CONTACT_STATUSES.includes(status) || (status !== "subscribed" && status !== "unsubscribed")) return { ok: false, error: "Unknown status." };
  const { data, error } = await supabase.from("newsletter_contacts").select("id, status, unsubscribed_at").eq("id", id).maybeSingle();
  if (error) return { ok: false, error: sendErrorMessage(error) };
  if (!data) return { ok: false, error: "That contact no longer exists." };
  if (status === "unsubscribed") {
    // unsubscribed_at stays empty: it is set only when the person unsubscribes themselves (a link, one-click, a spam complaint).
    const { error: updateError } = await supabase.from("newsletter_contacts").update({ status: "unsubscribed", unsubscribed_at: null, updated_at: nowIso() }).eq("id", id);
    return updateError ? { ok: false, error: sendErrorMessage(updateError) } : { ok: true };
  }
  if (data.status === "bounced") return { ok: false, error: "This address bounced. Fix the address by adding it again as a new contact." };
  if (data.status === "pending") return { ok: false, error: "This person has not confirmed yet. They are subscribed when they click the link in the confirmation email." };
  // Unsubscribed themselves (unsubscribed_at is set only then) needs the explicit confirm.
  if (data.status === "unsubscribed" && data.unsubscribed_at && !confirmed) {
    return { ok: false, error: "This person unsubscribed. Resubscribe them only if they asked you to." };
  }
  const { error: updateError } = await supabase.from("newsletter_contacts").update({ status: "subscribed", unsubscribed_at: null, updated_at: nowIso() }).eq("id", id);
  return updateError ? { ok: false, error: sendErrorMessage(updateError) } : { ok: true };
}

// ---------------------------------------------------------------------------
// Sending

/** The issue to the admin addresses only, as "[Test] …", with links that answer "this was a test". Nothing is recorded. */
export async function sendTest(supabase: ServiceClient, issueId: string): Promise<Result<{ to: string[] }>> {
  const loaded = await loadSendIssue(supabase, issueId);
  if (!loaded.ok) return loaded;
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

/** Everything step 4 shows. Never throws: `error` says what is missing. */
export async function loadSendState(supabase: ServiceClient, issueId: string): Promise<SendState> {
  const empty: SendState = { article_url: null, sent_at: null, scheduled_for: null, contacts: [], stats: EMPTY_STATS, recipients: [], testTo: adminAddresses(), error: null };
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
    const sends = (sendsRes.data ?? []) as SendRow[];
    const feedback = (feedbackRes.data ?? []) as FeedbackRow[];
    const ids = sends.map((row) => row.resend_id).filter((id): id is string => Boolean(id));
    const events = await inChunks<EventRow>(ids, async (chunk) => {
      const res = await supabase.from("email_events").select("resend_id, type").in("resend_id", chunk);
      return { data: (res.data ?? []) as EventRow[], error: res.error };
    });
    const now = Date.now();
    return {
      article_url: typeof issue.data?.article_url === "string" ? issue.data.article_url : null,
      sent_at: typeof issue.data?.sent_at === "string" ? issue.data.sent_at : null,
      scheduled_for: typeof issue.data?.scheduled_for === "string" ? issue.data.scheduled_for : null,
      contacts: contacts.contacts,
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

export const CONFIRM_RESEND_MS = 10 * 60_000;

/** Builds and sends the double opt-in email. Not tracked: it is an access link. */
async function sendConfirmation(email: string, token: string, fromName: string) {
  const link = confirmUrl(PORTAL_URL, token);
  const who = fromName.trim() || "Rupert";
  const body = [
    "Hi,",
    `Please confirm that you want the weekly newsletter from ${who} at Rupert. It comes once a week, on Friday, and every issue has an unsubscribe link.`,
    `[Confirm Subscription] → ${link}`,
    "If you did not ask for this, ignore this email. You will not be added.",
  ].join("\n\n");
  return sendEmail({ to: [email], subject: "Confirm your subscription", text: body, html: plainEmailHtml(body), ...(fromName.trim() ? { fromName: fromName.trim() } : {}) });
}

/**
 * A subscribe request from the site. Whatever happens, the caller answers
 * the same way, so nobody can learn whether an address is on the list.
 * New: pending, tagged subscriber, confirmation sent. Pending or unsubscribed
 * again: a confirmation, at most once per 10 minutes. Subscribed or bounced: nothing sent.
 */
export async function handleSubscribe(supabase: ServiceClient, email: string, name: string | null): Promise<void> {
  const settings = await loadSendSettings(supabase);
  const fromName = settings.ok ? settings.settings.from_name : "";
  let found = await findByEmail(supabase, email);
  if (found.error) throw new Error(found.error.message);
  if (!found.data) {
    const token = newToken();
    const { error } = await supabase
      .from("newsletter_contacts")
      .insert({ email, name, tags: ["subscriber"], status: "pending", source: "website", token, confirm_sent_at: nowIso() });
    if (!error) {
      const sent = await sendConfirmation(email, token, fromName);
      if (!sent.ok) console.error(`Newsletter confirmation not sent: ${sent.reason}`);
      return;
    }
    if (error.code !== "23505") throw new Error(error.message);
    found = await findByEmail(supabase, email);
    if (found.error || !found.data) return;
  }
  const contact = found.data as { id: string; status: string; tags: string[] | null; token: string };
  const tags = asTags([...(contact.tags ?? []), "subscriber"]);
  if (contact.status === "subscribed") {
    if (!(contact.tags ?? []).includes("subscriber")) await supabase.from("newsletter_contacts").update({ tags, updated_at: nowIso() }).eq("id", contact.id);
    return;
  }
  if (contact.status !== "pending" && contact.status !== "unsubscribed") return;
  // One conditional update claims the right to send, so two requests at once send one email.
  const cutoff = new Date(Date.now() - CONFIRM_RESEND_MS).toISOString();
  const claimed = await supabase
    .from("newsletter_contacts")
    .update({ status: "pending", tags, confirm_sent_at: nowIso(), updated_at: nowIso() })
    .eq("id", contact.id)
    .in("status", ["pending", "unsubscribed"])
    .or(`confirm_sent_at.is.null,confirm_sent_at.lt."${cutoff}"`)
    .select("id");
  if (claimed.error) throw new Error(claimed.error.message);
  if (!claimed.data || claimed.data.length === 0) return;
  const sent = await sendConfirmation(String((found.data as { email: string }).email), contact.token, fromName);
  if (!sent.ok) console.error(`Newsletter confirmation not sent: ${sent.reason}`);
}

type TokenContact = { id: string; status: string };

async function byToken(supabase: ServiceClient, token: string): Promise<TokenContact | null> {
  // Looked up by the unique index only; the token itself is never logged.
  const { data, error } = await supabase.from("newsletter_contacts").select("id, status").eq("token", token).maybeSingle();
  if (error) throw new Error(sendTableError(error) ? SEND_TABLES_MISSING : "The contact could not be read.");
  return data ? { id: String(data.id), status: String(data.status) } : null;
}

/** The confirm link: pending becomes subscribed. Already subscribed: the same answer. */
export async function handleConfirm(supabase: ServiceClient, token: string): Promise<"subscribed" | "unknown"> {
  const contact = await byToken(supabase, token);
  if (!contact) return "unknown";
  if (contact.status === "subscribed") return "subscribed";
  if (contact.status !== "pending") return "unknown";
  const { error } = await supabase
    .from("newsletter_contacts")
    .update({ status: "subscribed", confirmed_at: nowIso(), unsubscribed_at: null, updated_at: nowIso() })
    .eq("id", contact.id)
    .eq("status", "pending");
  if (error) throw new Error("The subscription could not be saved.");
  return "subscribed";
}

/** The unsubscribe button (or a mail app's one-click). Idempotent. */
export async function handleUnsubscribe(supabase: ServiceClient, token: string): Promise<"unsubscribed" | "unknown"> {
  const contact = await byToken(supabase, token);
  if (!contact) return "unknown";
  if (contact.status === "subscribed" || contact.status === "pending") {
    const { error } = await supabase
      .from("newsletter_contacts")
      .update({ status: "unsubscribed", unsubscribed_at: nowIso(), updated_at: nowIso() })
      .eq("id", contact.id)
      .in("status", ["subscribed", "pending"]);
    if (error) throw new Error("The change could not be saved.");
  }
  return "unsubscribed";
}

/** Useful / Not useful, from someone the issue was sent to. A second answer replaces the first. */
export async function handleFeedback(supabase: ServiceClient, token: string, issueId: string, value: "useful" | "not_useful"): Promise<"saved" | "unknown"> {
  const contact = await byToken(supabase, token);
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

/**
 * After the webhook stored an event: when the email was a newsletter send
 * and it bounced or was marked as spam, the contact gets no more issues
 * (bounced, or unsubscribed for a complaint). Never throws; a missing table
 * just means nothing to do.
 */
export async function applyNewsletterEvent(supabase: ServiceClient, resendId: string, type: string): Promise<void> {
  if (type !== "bounced" && type !== "complained") return;
  try {
    const { data, error } = await supabase.from("newsletter_sends").select("contact_id").eq("resend_id", resendId).limit(1).maybeSingle();
    if (error || !data?.contact_id) return;
    const patch =
      type === "bounced"
        ? { status: "bounced", updated_at: nowIso() }
        : { status: "unsubscribed", unsubscribed_at: nowIso(), updated_at: nowIso() };
    // A bounce does not overwrite an unsubscribe: both stop the mail, and the unsubscribe was the person's own choice.
    const query = supabase.from("newsletter_contacts").update(patch).eq("id", String(data.contact_id));
    const { error: updateError } = type === "bounced" ? await query.neq("status", "unsubscribed") : await query;
    if (updateError) console.error(`Newsletter contact not updated after a ${type} event: ${updateError.message}`);
  } catch (err) {
    console.error(`Newsletter event not applied: ${err instanceof Error ? err.message : String(err)}`);
  }
}
