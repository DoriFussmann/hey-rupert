import "server-only";
import type { createServiceClient } from "@/lib/supabase/admin";
import { sendAdminEmail } from "@/lib/email";
import { sendClientEmail } from "@/lib/email-log";
import { loadEmailSettings } from "@/lib/email-settings";
import { INVESTOR_REPLIES_KEY, renderEmail } from "@/lib/email-templates";
import { clientAddress, firstNameOf, greetingFor, loadClientRow, PAUSED_REASON } from "@/lib/notify";
import { PORTAL_URL } from "@/lib/portal-url";
import { replyLabelText } from "@/lib/outreach/live";
import { digestStatus, digestValues, easternDay, type DigestStatus } from "@/lib/outreach/reply-notify";
import { selectAll } from "@/lib/match/db-server";

// The client's "new in your Investor Inbox" email (reply gate, part 3). It is triggered by Rupert's
// gate, never by a reply: only replies he passed to the Investor Inbox are in it. One a day at 5pm
// Eastern per client, held while any of that client's replies still waits for him, and sent the moment
// he passes the last one. "Pass and Notify Now" sends it at once. Switched off until Rupert turns it on
// (Forms → Emails, "New in Your Investor Inbox").

type ServiceClient = ReturnType<typeof createServiceClient>;
type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const str = (value: unknown, max = 2000) => (value == null ? "" : String(value)).slice(0, max);
const INBOX_PATH = "/portal/live-campaign?view=inbox";

type ReplyRow = {
  id: string;
  client_id: string;
  visibility: string;
  client_notified_at: string | null;
  sender_name: string | null;
  sender_email: string | null;
  person_name: string | null;
  lead_email: string | null;
  fund_name: string | null;
  label: string | null;
  received_at: string;
};

export type ClientDigest = {
  clientId: string;
  clientName: string;
  /** Replies waiting for Rupert. */
  pending: number;
  /** Investor Inbox replies the client hasn't been emailed about. */
  toSend: number;
  /** Other Replies not yet counted in an email. */
  otherNew: number;
  status: DigestStatus;
  lastSentAt: string | null;
};

async function loadRows(supabase: ServiceClient, clientId?: string): Promise<Result<ReplyRow[]>> {
  const rows = await selectAll<ReplyRow>((from, to) => {
    let query = supabase
      .from("outreach_replies")
      .select("id, client_id, visibility, client_notified_at, sender_name, sender_email, person_name, lead_email, fund_name, label, received_at")
      .or("visibility.eq.pending,and(visibility.in.(released,other),client_notified_at.is.null)")
      .order("received_at")
      .order("id")
      .range(from, to);
    if (clientId) query = query.eq("client_id", clientId);
    return query;
  });
  return rows.ok ? { ok: true, value: rows.rows } : { ok: false, error: rows.error };
}

export async function isDigestEnabled(supabase: ServiceClient) {
  const settings = await loadEmailSettings(supabase);
  return settings.templates[INVESTOR_REPLIES_KEY].enabled;
}

/** Every client with something waiting or something to tell: what Rupert sees on Replies. */
export async function digestOverview(supabase: ServiceClient): Promise<Result<{ enabled: boolean; clients: ClientDigest[] }>> {
  const [rows, enabled] = await Promise.all([loadRows(supabase), isDigestEnabled(supabase)]);
  if (!rows.ok) return rows;
  const byClient = new Map<string, ReplyRow[]>();
  for (const row of rows.value) byClient.set(row.client_id, [...(byClient.get(row.client_id) ?? []), row]);
  const ids = Array.from(byClient.keys());
  const names = new Map<string, string>();
  const lastSent = new Map<string, string>();
  if (ids.length) {
    const [{ data: clients }, { data: log }] = await Promise.all([
      supabase.from("clients").select("id, company_name").in("id", ids),
      supabase.from("email_log").select("client_id, created_at").eq("template_key", INVESTOR_REPLIES_KEY).eq("status", "sent").in("client_id", ids).order("created_at", { ascending: false }).limit(200),
    ]);
    for (const c of clients ?? []) names.set(String(c.id), str(c.company_name, 200));
    for (const row of log ?? []) if (!lastSent.has(String(row.client_id))) lastSent.set(String(row.client_id), String(row.created_at));
  }
  const clients = ids
    .map((clientId): ClientDigest => {
      const list = byClient.get(clientId) ?? [];
      const pending = list.filter((r) => r.visibility === "pending").length;
      const toSend = list.filter((r) => r.visibility === "released").length;
      const otherNew = list.filter((r) => r.visibility === "other").length;
      return { clientId, clientName: names.get(clientId) ?? "", pending, toSend, otherNew, status: digestStatus({ enabled, toSend, pending }), lastSentAt: lastSent.get(clientId) ?? null };
    })
    .filter((c) => c.pending > 0 || c.toSend > 0)
    .sort((a, b) => a.clientName.localeCompare(b.clientName));
  return { ok: true, value: { enabled, clients } };
}

type Rendered = { to: string; subject: string; body: string; paused: boolean };

/** The email for these replies (the Investor Inbox ones listed, the Other ones counted). */
async function renderFor(supabase: ServiceClient, clientId: string, rows: ReplyRow[]): Promise<Result<Rendered>> {
  const replies = rows.filter((r) => r.visibility === "released");
  const other = rows.filter((r) => r.visibility === "other");
  if (replies.length === 0) return { ok: false, error: "Nothing passed to this client's Investor Inbox since their last email." };
  const [row, settings] = await Promise.all([loadClientRow(supabase, clientId), loadEmailSettings(supabase)]);
  const to = clientAddress(row);
  if (!to) return { ok: false, error: "This client has no email address." };
  const lead = (r: ReplyRow) => str(r.lead_email, 320);
  const values = digestValues(
    replies.map((r) => ({
      investor: str(r.sender_name, 200) || (r.sender_email && r.sender_email !== lead(r) ? str(r.sender_email, 320) : str(r.person_name, 200) || lead(r)),
      fund: str(r.fund_name, 300),
      label: r.label ? replyLabelText(r.label) : "",
    })),
    other.length,
  );
  const rendered = renderEmail(settings.templates[INVESTOR_REPLIES_KEY], {
    greeting: greetingFor(row),
    first_name: firstNameOf(row),
    company: str(row.company_name, 200),
    portal_link: `${PORTAL_URL}${INBOX_PATH}`,
    signature: settings.signature,
    ...values,
  });
  return { ok: true, value: { to, subject: rendered.subject, body: rendered.body, paused: row.emails_paused === true } };
}

/** The email as it would go now, without sending it: what Rupert reads before switching it on. */
export async function renderDigest(supabase: ServiceClient, clientId: string): Promise<Result<Rendered>> {
  const rows = await loadRows(supabase, clientId);
  if (!rows.ok) return rows;
  return renderFor(supabase, clientId, rows.value.filter((r) => r.visibility !== "pending"));
}

/**
 * Sends a client's email now, if there is something to tell. `scheduled`: the 5pm run or the pass of
 * the last waiting reply (respects the switch, the hold and the client's paused emails). `manual`:
 * Send Now or Pass and Notify Now (respects the switch only; Rupert sends it himself).
 * The replies are claimed first and the email is written from the claimed ones only, so two runs at
 * the same moment never put a reply in two emails.
 */
export async function sendDigest(supabase: ServiceClient, clientId: string, mode: "scheduled" | "manual"): Promise<Result<{ sent: boolean; reason?: string }>> {
  if (!(await isDigestEnabled(supabase))) return { ok: true, value: { sent: false, reason: "The client email is switched off (Forms → Emails, New in Your Investor Inbox)." } };
  if (mode === "scheduled") {
    const [{ data: client }, { count }] = await Promise.all([
      supabase.from("clients").select("emails_paused").eq("id", clientId).maybeSingle(),
      supabase.from("outreach_replies").select("id", { count: "exact", head: true }).eq("client_id", clientId).eq("visibility", "pending"),
    ]);
    if (client?.emails_paused === true) return { ok: true, value: { sent: false, reason: PAUSED_REASON } };
    if ((count ?? 0) > 0) return { ok: true, value: { sent: false, reason: "Held: replies still wait for Rupert." } };
  }
  const now = new Date().toISOString();
  const { data: claimed, error } = await supabase
    .from("outreach_replies")
    .update({ client_notified_at: now })
    .eq("client_id", clientId)
    .in("visibility", ["released", "other"])
    .is("client_notified_at", null)
    .select("id, client_id, visibility, client_notified_at, sender_name, sender_email, person_name, lead_email, fund_name, label, received_at");
  if (error) return { ok: false, error: error.message };
  const rows = ((claimed ?? []) as ReplyRow[]).sort((a, b) => a.received_at.localeCompare(b.received_at));
  const release = () => (rows.length ? supabase.from("outreach_replies").update({ client_notified_at: null }).in("id", rows.map((r) => r.id)).eq("client_notified_at", now) : null);
  if (!rows.some((r) => r.visibility === "released")) {
    // Only Other Replies (or nothing): they wait to be counted in the next real email.
    await release();
    return { ok: true, value: { sent: false, reason: rows.length ? "Only Other Replies: nothing is sent for those alone." : "Nothing new to tell this client." } };
  }
  const rendered = await renderFor(supabase, clientId, rows);
  if (!rendered.ok) {
    await release();
    return { ok: true, value: { sent: false, reason: rendered.error } };
  }
  let sent: Awaited<ReturnType<typeof sendClientEmail>>;
  try {
    sent = await sendClientEmail(supabase, {
      clientId,
      kind: mode === "manual" ? "manual" : "automatic",
      templateKey: INVESTOR_REPLIES_KEY,
      to: [rendered.value.to],
      subject: rendered.value.subject,
      text: rendered.value.body,
    });
  } catch (err) {
    sent = { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
  if (!sent.ok) {
    // Not sent: give the replies back to the next run.
    await release();
    return { ok: false, error: sent.reason };
  }
  return { ok: true, value: { sent: true } };
}

/** The 5pm run: every client whose email is due. */
export async function sendDueDigests(supabase: ServiceClient) {
  const overview = await digestOverview(supabase);
  if (!overview.ok) return overview;
  if (!overview.value.enabled) return { ok: true as const, value: { off: true, sent: [] as string[], held: [] as string[] } };
  const sent: string[] = [];
  const held: string[] = [];
  const failed: string[] = [];
  for (const client of overview.value.clients) {
    if (client.toSend === 0) continue;
    if (client.pending > 0) {
      held.push(client.clientName);
      continue;
    }
    const result = await sendDigest(supabase, client.clientId, "scheduled");
    if (!result.ok) failed.push(`${client.clientName}: ${result.error}`);
    else if (result.value.sent) sent.push(client.clientName);
  }
  return { ok: true as const, value: { off: false, sent, held, failed } };
}

/**
 * After Rupert passes a reply: past 5pm Eastern, the client's held email goes once nothing waits, if
 * no scheduled one went today (one a day; Send Now and Pass and Notify Now don't count).
 */
export async function sendIfDueAfterPass(supabase: ServiceClient, clientId: string) {
  const enabled = await isDigestEnabled(supabase);
  if (!enabled) return;
  const rows = await loadRows(supabase, clientId);
  if (!rows.ok) return;
  const status = digestStatus({
    enabled,
    toSend: rows.value.filter((r) => r.visibility === "released").length,
    pending: rows.value.filter((r) => r.visibility === "pending").length,
  });
  if (status !== "due") return;
  // One a day: when today's 5pm email (or an earlier held one) already went, the rest wait for tomorrow's.
  const { data: last } = await supabase
    .from("email_log")
    .select("created_at")
    .eq("client_id", clientId)
    .eq("template_key", INVESTOR_REPLIES_KEY)
    .eq("kind", "automatic")
    .eq("status", "sent")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (last?.created_at && easternDay(String(last.created_at)) === easternDay(new Date())) return;
  await sendDigest(supabase, clientId, "scheduled");
}

/** Rupert's mid-afternoon reminder: replies still waiting for him, by client. Nothing waiting: no email. */
export async function sendPendingReminder(supabase: ServiceClient) {
  const overview = await digestOverview(supabase);
  if (!overview.ok) return overview;
  const waiting = overview.value.clients.filter((c) => c.pending > 0);
  if (waiting.length === 0) return { ok: true as const, value: { sent: false } };
  const total = waiting.reduce((sum, c) => sum + c.pending, 0);
  const lines = waiting.map((c) => `- ${c.clientName || "Unnamed client"}: ${c.pending} waiting${c.toSend ? `, ${c.toSend} already passed and held` : ""}`);
  await sendAdminEmail(
    `${total} ${total === 1 ? "reply" : "replies"} waiting · ${waiting.length} ${waiting.length === 1 ? "client" : "clients"}`,
    [
      `${total} investor ${total === 1 ? "reply waits" : "replies wait"} for you:`,
      ...lines,
      "",
      overview.value.enabled
        ? "Clients' emails go at 5pm Eastern, and each is held until that client's replies are all passed."
        : "Client emails are switched off: passing a reply puts it in the client's portal without emailing them.",
      `Review them: ${PORTAL_URL}/admin/replies`,
    ].join("\n"),
  );
  return { ok: true as const, value: { sent: true, total } };
}
