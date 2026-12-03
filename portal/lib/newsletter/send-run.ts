// Sending an issue: the loop that claims each recipient, sends one email per
// person and writes back what happened; cancelling a schedule. The database
// client and the email sender are passed in, so tests run it with fakes and
// nothing is ever sent from a test. Relative imports only, no server code:
// send-server.ts calls it with the real Supabase client and lib/email.ts.
import { asSettings } from "./core.ts";
import { asEmail } from "./write.ts";
import {
  ISSUE_ID,
  MAX_RECIPIENTS,
  NOT_SENT_PREFIX,
  buildIssueEmail,
  scheduleProblems,
  sendProblems,
  type SendIssue,
  type SendSettings,
} from "./send.ts";

/** The few Supabase query-builder calls used here. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Db = { from(table: string): any };

type DbError = { message: string; code?: string } | null;

export type SendMessage = {
  to: string[];
  subject: string;
  text: string;
  html: string;
  headers: Record<string, string>;
  tracked: boolean;
  scheduledAt?: string;
  /** The sender's display name (Newsletter → Settings → From Name). */
  fromName?: string;
};
export type SendResult = { ok: true; id?: string } | { ok: false; reason: string };
export type Sender = (message: SendMessage) => Promise<SendResult>;
export type Canceller = (resendId: string) => Promise<SendResult>;

export const SEND_TABLES_MISSING =
  "The newsletter contact tables are missing. Run portal/supabase/newsletter_send.sql in the Supabase SQL editor, then reload.";

export function sendTableError(error: { message: string; code?: string }) {
  return (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    error.code === "42703" ||
    error.code === "PGRST204" ||
    /newsletter_(contacts|sends|feedback)|article_url|scheduled_for|sent_at/.test(error.message)
  );
}

export function sendErrorMessage(error: { message: string; code?: string }) {
  return sendTableError(error) ? SEND_TABLES_MISSING : error.message;
}

/**
 * A failure where Resend certainly did not take the email: it said no
 * (4xx), or email is not configured. Those rows can be claimed again by a
 * later click. Anything else (a timeout, a 5xx, a dropped connection) might
 * have gone out, so it stays failed for good rather than risk a second copy.
 */
const NOT_SENT = NOT_SENT_PREFIX;
const UNKNOWN = "May not have been sent: ";
export function failureNote(reason: string): string {
  const certain = /^Resend rejected the email \(4\d\d\)/.test(reason) || reason.startsWith("Email is not configured") || reason.startsWith("No recipient");
  return `${certain ? NOT_SENT : UNKNOWN}${reason}`.slice(0, 500);
}

export async function loadSendIssue(db: Db, issueId: string): Promise<{ ok: true; issue: SendIssue } | { ok: false; error: string }> {
  const { data, error } = await db.from("newsletter_issues").select("id, email, article_url, sent_at, scheduled_for").eq("id", issueId).maybeSingle();
  if (error) return { ok: false, error: sendErrorMessage(error) };
  if (!data) return { ok: false, error: "Issue not found." };
  return {
    ok: true,
    issue: {
      id: String(data.id),
      email: asEmail(data.email),
      article_url: typeof data.article_url === "string" ? data.article_url : null,
      sent_at: typeof data.sent_at === "string" ? data.sent_at : null,
      scheduled_for: typeof data.scheduled_for === "string" ? data.scheduled_for : null,
    },
  };
}

export async function loadSendSettings(db: Db): Promise<{ ok: true; settings: SendSettings } | { ok: false; error: string }> {
  const { data, error } = await db.from("newsletter_settings").select("key, value");
  if (error) return { ok: false, error: sendErrorMessage(error) };
  const raw: Record<string, unknown> = {};
  for (const row of (data ?? []) as { key: string; value: unknown }[]) raw[row.key] = row.value;
  const settings = asSettings(raw);
  return { ok: true, settings: { ending: settings.ending, from_name: settings.from_name, postal_address: settings.postal_address } };
}

export type RunOptions = {
  send: Sender;
  baseUrl: string;
  /** ISO time: schedule through Resend instead of sending now. */
  scheduledFor?: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Stop starting new emails after this long (the page allows 300 s). */
  budgetMs?: number;
  /** At least this long between two calls to Resend (its default limit is 2 a second). */
  gapMs?: number;
};

export type RunResult =
  | {
      ok: true;
      sent: number;
      scheduled: number;
      failed: number;
      /** Already sent, scheduled or failed for this issue before: left alone. */
      alreadyHandled: number;
      /** Chosen but not subscribed (unsubscribed, bounced, not confirmed, or gone). */
      notSubscribed: number;
      /** Not reached before the time limit. Click again to send to them. */
      remaining: number;
      /** The first few reasons for failures. */
      errors: string[];
      done: boolean;
    }
  | { ok: false; error: string };

export const SEND_BUDGET_MS = 240_000;
export const SEND_GAP_MS = 550;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Sends (or schedules) an issue to the chosen contacts. Only contacts that
 * are subscribed get it. For each one the newsletter_sends row is written
 * first, as the claim: a row already there (unique issue and contact) means
 * that person was handled before, so they are skipped. Then exactly one
 * email to that one address. A failure for one recipient never stops the rest.
 */
export async function runSendIssue(db: Db, issueId: string, contactIds: readonly string[], options: RunOptions): Promise<RunResult> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const budget = options.budgetMs ?? SEND_BUDGET_MS;
  const gap = options.gapMs ?? SEND_GAP_MS;
  const started = now();

  if (!ISSUE_ID.test(String(issueId))) return { ok: false, error: "Unknown issue." };
  const ids = Array.from(new Set((Array.isArray(contactIds) ? contactIds : []).map(String).filter((id) => ISSUE_ID.test(id))));
  if (ids.length > MAX_RECIPIENTS) return { ok: false, error: `Send to at most ${MAX_RECIPIENTS} recipients at a time. The limit is ${MAX_RECIPIENTS}.` };

  let scheduledFor: string | undefined;
  if (options.scheduledFor !== undefined) {
    const problems = scheduleProblems(options.scheduledFor, started);
    if (problems.length > 0) return { ok: false, error: problems.join(" ") };
    scheduledFor = new Date(Date.parse(options.scheduledFor)).toISOString();
  }

  const loaded = await loadSendIssue(db, issueId);
  if (!loaded.ok) return loaded;
  const settings = await loadSendSettings(db);
  if (!settings.ok) return settings;
  const issue = loaded.issue;
  const problems = sendProblems({ issue, settings: settings.settings, recipients: ids.length, baseUrl: options.baseUrl, now: started });
  if (problems.length > 0) return { ok: false, error: problems.join(" ") };

  const contactsRes = await db.from("newsletter_contacts").select("id, email, token, status").in("id", ids).eq("status", "subscribed");
  if (contactsRes.error) return { ok: false, error: sendErrorMessage(contactsRes.error) };
  const contacts = ((contactsRes.data ?? []) as { id: string; email: string; token: string; status: string }[])
    .filter((c) => c.status === "subscribed" && ids.includes(String(c.id)) && typeof c.token === "string" && c.token)
    .sort((a, b) => String(a.email).localeCompare(String(b.email)));

  const result = { sent: 0, scheduled: 0, failed: 0, alreadyHandled: 0, notSubscribed: ids.length - contacts.length, remaining: 0, errors: [] as string[] };
  const note = (reason: string) => {
    if (result.errors.length < 5) result.errors.push(reason);
  };
  let lastCall = -Infinity;

  for (let index = 0; index < contacts.length; index += 1) {
    if (now() - started > budget) {
      result.remaining = contacts.length - index;
      break;
    }
    const contact = contacts[index];
    const claim = await claimRecipient(db, issue.id, contact, scheduledFor);
    if (!claim.ok) return { ok: false, error: claim.error };
    if (!claim.id) {
      result.alreadyHandled += 1;
      continue;
    }

    let built;
    try {
      built = buildIssueEmail({ issue, settings: settings.settings, contact, baseUrl: options.baseUrl });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      await db.from("newsletter_sends").update({ status: "failed", error: `${NOT_SENT}${reason}`.slice(0, 500), updated_at: new Date(now()).toISOString() }).eq("id", claim.id);
      result.failed += 1;
      note(reason);
      continue;
    }

    const wait = lastCall + gap - now();
    if (wait > 0) await sleep(wait);
    lastCall = now();
    let sent: SendResult;
    try {
      sent = await options.send({
        to: [contact.email],
        subject: built.subject,
        text: built.text,
        html: built.html,
        headers: built.headers,
        tracked: true,
        ...(settings.settings.from_name.trim() ? { fromName: settings.settings.from_name.trim() } : {}),
        ...(scheduledFor ? { scheduledAt: scheduledFor } : {}),
      });
    } catch (err) {
      sent = { ok: false, reason: `Email could not be sent: ${err instanceof Error ? err.message : String(err)}` };
    }

    const patch = sent.ok
      ? { status: scheduledFor ? "scheduled" : "sent", resend_id: sent.id ?? null, error: null, updated_at: new Date(now()).toISOString() }
      : { status: "failed", error: failureNote(sent.reason), updated_at: new Date(now()).toISOString() };
    const written = await db.from("newsletter_sends").update(patch).eq("id", claim.id);
    // The email's fate is known even if this write fails; the row stays claimed, so it is never sent twice.
    if (written?.error) note(`Saved the result for ${contact.email} failed: ${written.error.message}`);
    if (sent.ok) {
      if (scheduledFor) result.scheduled += 1;
      else result.sent += 1;
    } else {
      result.failed += 1;
      note(`${contact.email}: ${sent.reason}`);
    }
  }

  const done = result.remaining === 0;
  if (done && (result.sent > 0 || result.scheduled > 0 || result.alreadyHandled > 0)) {
    const stamp = new Date(now()).toISOString();
    // A later send to people who had not had it keeps the first send's time.
    const updated = scheduledFor
      ? await db.from("newsletter_issues").update({ scheduled_for: scheduledFor, updated_at: stamp }).eq("id", issue.id)
      : issue.sent_at
        ? await db.from("newsletter_issues").update({ status: "sent", updated_at: stamp }).eq("id", issue.id)
        : await db.from("newsletter_issues").update({ sent_at: stamp, status: "sent", updated_at: stamp }).eq("id", issue.id).is("sent_at", null);
    if (updated?.error) note(`The issue could not be marked: ${updated.error.message}`);
  }
  return { ok: true, ...result, done };
}

/**
 * Writes the recipient's row before the email goes out. Returns its id, or
 * no id when this person was already handled for this issue. A row that
 * failed for certain (Resend said no) is taken again, in one conditional
 * update, so two clicks at once still claim it only once.
 */
async function claimRecipient(
  db: Db,
  issueId: string,
  contact: { id: string; email: string },
  scheduledFor: string | undefined,
): Promise<{ ok: true; id: string | null } | { ok: false; error: string }> {
  const row = { issue_id: issueId, contact_id: contact.id, email: contact.email, status: "queued", scheduled_for: scheduledFor ?? null };
  const inserted = (await db.from("newsletter_sends").insert(row).select("id").single()) as { data: { id: string } | null; error: DbError };
  if (!inserted.error && inserted.data) return { ok: true, id: String(inserted.data.id) };
  if (inserted.error && inserted.error.code !== "23505") return { ok: false, error: sendErrorMessage(inserted.error) };

  const retaken = (await db
    .from("newsletter_sends")
    .update({ status: "queued", error: null, resend_id: null, scheduled_for: scheduledFor ?? null, updated_at: new Date().toISOString() })
    .eq("issue_id", issueId)
    .eq("contact_id", contact.id)
    .eq("status", "failed")
    .like("error", `${NOT_SENT}%`)
    .select("id")) as { data: { id: string }[] | null; error: DbError };
  if (retaken.error) return { ok: false, error: sendErrorMessage(retaken.error) };
  const id = retaken.data?.[0]?.id;
  return { ok: true, id: id ? String(id) : null };
}

export type CancelResult =
  | {
      ok: true;
      cancelled: number;
      failed: number;
      remaining: number;
      /** Rows still being sent, or that may have gone out (a timeout): they may be with Resend and cannot be cancelled here. */
      uncertain: number;
      errors: string[];
    }
  | { ok: false; error: string };

/** The words for `uncertain` in a cancel result. */
export function uncertainNote(n: number) {
  return n > 0 ? `${n} ${n === 1 ? "email" : "emails"} may already be with Resend and could not be cancelled; check them in Resend.` : "";
}

/**
 * Cancels every scheduled email of an issue through Resend. A cancelled
 * email's row is deleted, which frees that recipient to be scheduled again.
 * One Resend refuses (usually: it already went out) stays as it was.
 */
export async function runCancelSchedule(
  db: Db,
  issueId: string,
  options: { cancel: Canceller; now?: () => number; sleep?: (ms: number) => Promise<void>; budgetMs?: number; gapMs?: number },
): Promise<CancelResult> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const budget = options.budgetMs ?? SEND_BUDGET_MS;
  const gap = options.gapMs ?? SEND_GAP_MS;
  const started = now();
  if (!ISSUE_ID.test(String(issueId))) return { ok: false, error: "Unknown issue." };

  const rowsRes = await db.from("newsletter_sends").select("id, email, resend_id, scheduled_for").eq("issue_id", issueId).eq("status", "scheduled");
  if (rowsRes.error) return { ok: false, error: sendErrorMessage(rowsRes.error) };
  const rows = (rowsRes.data ?? []) as { id: string; email: string; resend_id: string | null; scheduled_for: string | null }[];
  const unsureRes = await db.from("newsletter_sends").select("id, status, error").eq("issue_id", issueId).in("status", ["queued", "failed"]);
  if (unsureRes.error) return { ok: false, error: sendErrorMessage(unsureRes.error) };
  const uncertain = ((unsureRes.data ?? []) as { status: string; error: string | null }[]).filter((r) => r.status === "queued" || String(r.error ?? "").startsWith(UNKNOWN)).length;
  const result = { cancelled: 0, failed: 0, remaining: 0, uncertain, errors: [] as string[] };
  let lastCall = -Infinity;
  for (let index = 0; index < rows.length; index += 1) {
    if (now() - started > budget) {
      result.remaining = rows.length - index;
      break;
    }
    const row = rows[index];
    if (!row.resend_id) {
      result.failed += 1;
      if (result.errors.length < 5) result.errors.push(`${row.email}: Resend gave no id for it, so it cannot be cancelled here.`);
      continue;
    }
    const wait = lastCall + gap - now();
    if (wait > 0) await sleep(wait);
    lastCall = now();
    let cancelled: SendResult;
    try {
      cancelled = await options.cancel(row.resend_id);
    } catch (err) {
      cancelled = { ok: false, reason: err instanceof Error ? err.message : String(err) };
    }
    if (!cancelled.ok) {
      result.failed += 1;
      if (result.errors.length < 5) result.errors.push(`${row.email}: ${cancelled.reason}`);
      continue;
    }
    const removed = await db.from("newsletter_sends").delete().eq("id", row.id).eq("status", "scheduled");
    if (removed?.error && result.errors.length < 5) result.errors.push(`${row.email}: cancelled, but its row could not be removed: ${removed.error.message}`);
    result.cancelled += 1;
  }

  const left = await db.from("newsletter_sends").select("id").eq("issue_id", issueId).eq("status", "scheduled");
  if (!left.error && (left.data ?? []).length === 0) {
    await db.from("newsletter_issues").update({ scheduled_for: null, updated_at: new Date(now()).toISOString() }).eq("id", issueId);
  }
  return { ok: true, ...result };
}

/**
 * Cancels every scheduled email of one contact (they unsubscribed, bounced
 * or complained), so a scheduled issue does not reach them. A cancelled
 * row is removed; when Resend refuses, the row stays and the reason is
 * written on it. An issue left with no scheduled rows is no longer scheduled.
 */
export async function cancelContactSchedules(db: Db, contactId: string, cancel: Canceller): Promise<{ cancelled: number; failed: number }> {
  const out = { cancelled: 0, failed: 0 };
  const rowsRes = await db.from("newsletter_sends").select("id, issue_id, resend_id").eq("contact_id", contactId).eq("status", "scheduled");
  if (rowsRes.error) return out;
  const issues = new Set<string>();
  for (const row of (rowsRes.data ?? []) as { id: string; issue_id: string; resend_id: string | null }[]) {
    let result: SendResult;
    try {
      result = row.resend_id ? await cancel(row.resend_id) : { ok: false, reason: "Resend gave no id for it." };
    } catch (err) {
      result = { ok: false, reason: err instanceof Error ? err.message : String(err) };
    }
    if (result.ok) {
      await db.from("newsletter_sends").delete().eq("id", row.id).eq("status", "scheduled");
      issues.add(String(row.issue_id));
      out.cancelled += 1;
    } else {
      await db.from("newsletter_sends").update({ error: `Could not cancel after an unsubscribe or bounce: ${result.reason}`.slice(0, 500), updated_at: new Date().toISOString() }).eq("id", row.id);
      out.failed += 1;
    }
  }
  for (const issueId of Array.from(issues)) {
    const left = await db.from("newsletter_sends").select("id").eq("issue_id", issueId).eq("status", "scheduled");
    if (!left.error && (left.data ?? []).length === 0) await db.from("newsletter_issues").update({ scheduled_for: null, updated_at: new Date().toISOString() }).eq("id", issueId);
  }
  return out;
}

/** The settings key that records the day the Wednesday reminder went out. */
export const REMINDER_KEY = "reminder_sent_on";

/**
 * Claims today's reminder, so two runs at once (or a retry) send one email.
 * One conditional update: it changes the saved day only if it is not
 * already today. `release` gives the day back when the email then fails.
 */
export async function claimReminderDay(db: Db, day: string): Promise<{ claimed: boolean; error?: string }> {
  const created = await db.from("newsletter_settings").insert({ key: REMINDER_KEY, value: { text: "" } });
  if (created?.error && created.error.code !== "23505") return { claimed: false, error: sendErrorMessage(created.error) };
  const { data, error } = await db
    .from("newsletter_settings")
    .update({ value: { text: day }, updated_at: new Date().toISOString() })
    .eq("key", REMINDER_KEY)
    .neq("value->>text", day)
    .select("key");
  if (error) return { claimed: false, error: sendErrorMessage(error) };
  return { claimed: (data ?? []).length > 0 };
}

export async function releaseReminderDay(db: Db, day: string): Promise<void> {
  await db.from("newsletter_settings").update({ value: { text: "" }, updated_at: new Date().toISOString() }).eq("key", REMINDER_KEY).eq("value->>text", day);
}
