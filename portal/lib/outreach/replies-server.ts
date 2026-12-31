import "server-only";
import { demoClients, idList } from "@/lib/demo-server";
import { recordDeliveryEvent } from "@/lib/outreach/presend-server";
import { recoverBounce } from "@/lib/outreach/bounce-server";
import { needsRecovery } from "@/lib/outreach/bounce";
import { kickPresend, kickReplyBrief } from "@/lib/outreach/presend-kick";
import { syncFundStop } from "@/lib/outreach/fund-stop-server";
import { campaignIdsOf } from "@/lib/outreach/live-server";
import type { createServiceClient } from "@/lib/supabase/admin";
import { sendAdminEmail } from "@/lib/email";
import { getEmail, isInstantlyConfigured } from "@/lib/instantly";
import { selectAll } from "@/lib/match/db-server";
import { findOutreachMessageByEmail, loadOutreachMessages, type OutreachMessageView } from "@/lib/outreach/core-server";
import { asCoreEmails } from "@/lib/outreach/core";
import {
  testAddressId,
  asReplyLabel,
  asReplyVisibility,
  asClientReplyStatus,
  emailSender,
  emailsSentSoFar,
  isReactionEmail,
  isRupertAdminEmail,
  replyFromElsewhere,
  replyInAnotherInbox,
  clientTotals,
  deliveryPatch,
  sentSincePush,
  fundStage,
  replyLabelText,
  replyText,
  DISMISSED_REASON,
  type PipelineStage,
  type ReplyLabel,
  type ReplyVisibility,
  type ClientReplyStatus,
} from "@/lib/outreach/live";
import { PORTAL_URL } from "@/lib/portal-url";

type ServiceClient = ReturnType<typeof createServiceClient>;
type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const str = (value: unknown, max = 20000) => (value == null ? "" : String(value)).slice(0, max);

// ---------------------------------------------------------------------------
// Webhook events

/**
 * One Instantly webhook delivery: logged, applied to the contact's delivery
 * fields, and for replies saved for Rupert's triage. Test campaigns are only logged.
 */
export async function handleInstantlyEvent(supabase: ServiceClient, payload: Record<string, unknown>): Promise<"ok" | "ignored" | "error"> {
  const eventType = str(payload.event_type, 100);
  const campaignId = str(payload.campaign_id, 100);
  // Only a UUID goes into the filter below.
  if (!eventType || !/^[0-9a-f-]{36}$/i.test(campaignId)) return "ignored";

  const { data: owner } = await supabase
    .from("outreach_campaigns")
    .select("client_id, inbox_email, instantly_campaign_id, instantly_campaign_ids, group_campaigns, test_campaign_id")
    .or(`instantly_campaign_id.eq.${campaignId},test_campaign_id.eq.${campaignId},instantly_campaign_ids.cs.{${campaignId}}`)
    .limit(1)
    .maybeSingle();
  const clientId = owner?.client_id ? String(owner.client_id) : null;
  const leadEmail = str(payload.lead_email, 320).trim().toLowerCase();
  const step = Number(payload.step) || null;
  const at = str(payload.timestamp, 60) || new Date().toISOString();

  const logged = await supabase.from("outreach_events").insert({
    client_id: clientId,
    instantly_campaign_id: campaignId,
    event_type: eventType,
    lead_email: leadEmail || null,
    step,
    payload,
  });
  if (logged.error) return "error";
  // A real campaign of the client's (one of its group campaigns, or its single one from before groups); a test send is only logged.
  if (!clientId || !owner || !campaignIdsOf(owner).includes(campaignId)) return "ignored";

  // A reply counts only when it arrived in the client's own sending inbox. Mail in any other inbox of
  // the workspace (Rupert's own, where the admin emails name investors) is only logged (above).
  if ((eventType === "reply_received" || eventType === "auto_reply_received") && replyInAnotherInbox(str(owner.inbox_email, 320), str(payload.email_account, 320))) return "ok";

  // Test mode: the lead is a + address ending with the contact's id prefix.
  const aliasId = testAddressId(leadEmail);
  // A reply and a bounce read other contacts of the fund below; every other event (sent, opened,
  // completed: nearly all of them) touches only its own contact, so that row is read by itself.
  // Before, each event read every contact of the client (4-7 MB), all through the sending hours.
  const needsEveryContact = eventType === "reply_received" || eventType === "auto_reply_received" || eventType === "email_bounced";
  let message = !needsEveryContact && leadEmail && !aliasId ? await findOutreachMessageByEmail(supabase, clientId, leadEmail) : null;
  // The whole list, as before: for a reply or a bounce, a test address, and whenever the lookup found nothing.
  let everyContact: OutreachMessageView[] = [];
  if (!message) {
    const messages = await loadOutreachMessages(supabase, clientId);
    if (!messages.ok) return "error";
    everyContact = messages.value;
    message =
      everyContact.find((m) => m.person.email.trim().toLowerCase() === leadEmail) ??
      (aliasId ? everyContact.find((m) => m.id.replace(/-/g, "").startsWith(aliasId)) : undefined) ??
      null;
  }

  // An email in the investor's thread that the investor didn't send (Instantly files by thread, and the
  // webhook names only the lead): an emoji reaction, or a mail from another domain after the founder
  // forwarded the thread. It is not the investor replying: the contact isn't marked replied.
  const isReply = eventType === "reply_received";
  const emailId = str(payload.email_id, 200) || null;
  const body = isReply || eventType === "auto_reply_received" ? replyText(str(payload.reply_text), str(payload.reply_html)) : "";
  const reaction = isReply && isReactionEmail(body || str(payload.reply_text_snippet, 600));
  // Rupert's own admin email (they all link into /admin), filed in the thread because it names the
  // investor: only logged, whatever the sender lookup below would say. Checked on the raw mail, so a
  // failed lookup can't turn an alert into a reply that alerts (and drafts a brief) again.
  if ((isReply || eventType === "auto_reply_received") && isRupertAdminEmail(`${str(payload.reply_text)}\n${str(payload.reply_html)}\n${str(payload.reply_text_snippet, 2000)}`)) return "ok";
  let otherSender = "";
  let sender = { email: "", name: "" };
  if (isReply && !reaction && emailId && isInstantlyConfigured()) {
    // Best effort: when the lookup fails the reply is treated as the investor's, as before.
    const email = await getEmail(emailId);
    if (email.ok) sender = emailSender(email.value);
    if (replyFromElsewhere(leadEmail, sender.email)) otherSender = sender.email;
  }
  const stray = reaction || Boolean(otherSender);
  // A reaction is only logged (above). So is Rupert's own mail (an admin alert that Instantly filed
  // in an investor's thread): answering it with another alert loops.
  if (reaction || /@(?:[a-z0-9-]+\.)*heyrupert\.com$/.test(otherSender)) return "ok";

  // Proof from a real send, per address (never a test run's redirected address).
  if (message && !aliasId && !stray && message.person.email.trim().toLowerCase() === leadEmail) {
    // A bounce keeps Instantly's type ("hard"/"soft") and reason ("invalid_recipient", "policy_blocked"; often absent).
    const bounce = eventType === "email_bounced" ? { bounceType: str(payload.bounce_type, 40) || null, bounceReason: str(payload.bounce_reason, 300) || null } : {};
    await recordDeliveryEvent(supabase, { email: leadEmail, firmId: message.firm_id, eventType, at, ...bounce });
  }

  const patch = stray ? null : deliveryPatch(eventType, at, step);
  if (message && patch) {
    // First time only for opened/replied/bounced/meeting; sent keeps the latest step.
    const current = message as unknown as Record<string, unknown>;
    const update = Object.fromEntries(
      Object.entries(patch).filter(([key]) =>
        key === "first_sent_at"
          ? !sentSincePush({ pushed_at: message.pushed_at, first_sent_at: (current.first_sent_at as string | null) ?? null })
          : key === "sent_at" || key === "last_step" || !current[key],
      ),
    );
    if (Object.keys(update).length > 0) {
      const { error } = await supabase.from("outreach_messages").update(update).eq("id", message.id);
      if (error) return "error";
    }
  }

  // A bounce: handled right away in its own request (Hunter's lookup can outlast this webhook):
  // a new address, else the next contact at the fund is Swapped in, checked at once and added today
  // when the day allows. Without that request, handled here; the nightly run covers any it missed.
  if (eventType === "email_bounced" && message && !aliasId && needsRecovery({ ...message, bounced_at: message.bounced_at ?? at })) {
    if (process.env.CRON_SECRET) await kickPresend(clientId, { swap: true });
    else {
      await recoverBounce(supabase, clientId, message, everyContact, at).catch((err) =>
        console.error(`Bounce recovery failed for ${leadEmail}: ${err instanceof Error ? err.message : String(err)}`),
      );
    }
  }

  if (eventType === "reply_received" || eventType === "auto_reply_received") {
    const auto = eventType === "auto_reply_received";
    const now = new Date().toISOString();
    // Who wrote it: a colleague at the fund may answer for the contact we emailed. Their name comes
    // from Instantly, else from Rupert's own record of that person at the fund.
    const senderEmail = sender.email || leadEmail;
    const senderContact = everyContact.find((m) => m.person.email.trim().toLowerCase() === senderEmail && (!message || m.firm_id === message.firm_id));
    const senderName = sender.name || senderContact?.person.name || "";
    const { data: saved, error } = await supabase
      .from("outreach_replies")
      .insert({
        client_id: clientId,
        message_id: message?.id ?? null,
        firm_id: message?.firm_id ?? "",
        fund_name: message?.fund_name ?? "",
        person_name: message?.person.name ?? "",
        lead_email: leadEmail,
        sender_email: senderEmail,
        sender_name: senderName,
        not_investor: Boolean(otherSender),
        subject: str(payload.reply_subject, 500),
        body: body || str(payload.reply_text_snippet, 2000),
        auto_reply: auto,
        received_at: at,
        instantly_email_id: emailId,
        unibox_url: str(payload.unibox_url, 1000) || null,
        // An automatic reply needs no review: it is filed under the client's Other Replies as it arrives.
        ...(auto ? { label: "out_of_office", summary: "Automatic reply.", labelled_at: now, visibility: "other", decided_by: "auto", decided_at: now } : {}),
        ...(otherSender ? { summary: `Sent by ${otherSender}, not the investor.` } : {}),
      })
      .select("id")
      .maybeSingle();
    // A retried delivery hits the unique email id: already saved.
    if (error && error.code !== "23505") return "error";
    // The fund has answered: its other contacts are no longer added (released again if the label
    // turns out to be "wrong person / left"). Also on a retried delivery, in case the first one
    // stopped before this line. Never for a test run's + address.
    if (!auto && !otherSender && !aliasId && message?.firm_id) await syncFundStop(supabase, clientId, message.firm_id);
    // No alert for mail that isn't the investor's: it waits in Replies ("Sent by …, not the investor").
    // An alert per such mail looped on Dec 5 when the alert itself landed in a connected inbox.
    if (!error && !auto && !otherSender) {
      const { data: client } = await supabase.from("clients").select("company_name").eq("id", clientId).maybeSingle();
      const alert = replyAlert({
        clientName: str(client?.company_name, 200),
        fundName: message?.fund_name ?? "",
        senderName,
        senderEmail,
        contactName: message?.person.name ?? "",
        contactEmail: leadEmail,
        subject: str(payload.reply_subject, 500),
        body,
        sent: message ? emailsSentSoFar(message.emails, step ?? message.last_step) : [],
        sentAt: message?.sent_at ?? null,
        link: `${PORTAL_URL}/admin/replies${saved?.id ? `?reply=${saved.id}` : ""}`,
      });
      await sendAdminEmail(alert.subject, alert.text);
      // Label and brief in their own request (the research takes a minute or more).
      if (saved?.id) await kickReplyBrief(String(saved.id));
    }
  }
  return "ok";
}

/** Rupert's email for one investor reply: which client, which fund, who wrote it, the whole reply, what was sent. */
export function replyAlert(input: {
  clientName: string;
  fundName: string;
  senderName: string;
  senderEmail: string;
  contactName: string;
  contactEmail: string;
  subject: string;
  body: string;
  sent: { subject: string; body: string }[];
  sentAt: string | null;
  link: string;
}) {
  const who = input.senderName || input.senderEmail || input.contactName || input.contactEmail;
  const from = input.senderName && input.senderEmail ? `${input.senderName} <${input.senderEmail}>` : input.senderEmail || input.contactName;
  const other = input.senderEmail && input.contactEmail && input.senderEmail !== input.contactEmail;
  const sentLines = input.sent.flatMap((email, index) => [
    `--- Email ${index + 1}${index === 0 && input.sentAt ? ` (sent ${input.sentAt.slice(0, 10)})` : ""}${email.subject ? `: ${email.subject}` : ""}`,
    email.body.trim(),
    "",
  ]);
  return {
    subject: ["Reply", input.clientName, input.fundName || input.contactEmail, who].filter(Boolean).join(" · ").slice(0, 200),
    text: [
      `Client: ${input.clientName || "(unknown)"}`,
      `Fund: ${input.fundName || "(not matched to a fund)"}`,
      `From: ${from}${other ? `\nWe emailed: ${input.contactName ? `${input.contactName} <${input.contactEmail}>` : input.contactEmail}` : ""}`,
      input.subject ? `Subject: ${input.subject}` : "",
      "",
      "THEIR REPLY",
      input.body.trim().slice(0, 8000) || "(empty)",
      "",
      ...(sentLines.length ? ["WHAT WE SENT", ...sentLines] : []),
      `Review it and pass it to the client: ${input.link}`,
      "The label, the briefs and a drafted recommendation are ready there in a minute or two.",
    ]
      .filter((line, index, all) => line !== "" || all[index - 1] !== "")
      .join("\n"),
  };
}

// ---------------------------------------------------------------------------
// Rupert's triage

export type AdminReply = {
  id: string;
  client_id: string;
  client_name: string;
  fund_name: string;
  person_name: string;
  lead_email: string;
  /** Who wrote the reply; the same as the contact unless a colleague answered. */
  sender_email: string;
  sender_name: string;
  not_investor: boolean;
  subject: string;
  body: string;
  auto_reply: boolean;
  received_at: string;
  unibox_url: string | null;
  label: ReplyLabel | null;
  summary: string;
  visibility: ReplyVisibility;
  withheld_reason: string;
  decided_by: string | null;
  decided_at: string | null;
  fund_brief: string;
  contact_brief: string;
  recommendation: string;
  suggested_reply: string;
  briefed_at: string | null;
  brief_error: string | null;
  /** The emails the contact had received when they replied. */
  sent: { subject: string; body: string }[];
  sent_at: string | null;
  /** What the client did with it, once it is in their Investor Inbox. */
  client_status: ClientReplyStatus;
  client_status_at: string | null;
  client_read_at: string | null;
};

/** The texts Rupert edits before passing a reply on. */
export const REPLY_NOTE_FIELDS = ["fund_brief", "contact_brief", "recommendation", "suggested_reply"] as const;
export type ReplyNoteField = (typeof REPLY_NOTE_FIELDS)[number];

type SentRow = { emails: unknown; last_step: unknown; sent_at: unknown };

function asAdminReply(row: Record<string, unknown>, names: Map<string, string>, sentRows: Map<string, SentRow> = new Map()): AdminReply {
  const visibility = asReplyVisibility(row.visibility);
  const message = row.message_id ? sentRows.get(String(row.message_id)) : undefined;
  return {
    id: String(row.id),
    client_id: String(row.client_id),
    client_name: names.get(String(row.client_id)) ?? "",
    fund_name: str(row.fund_name, 300),
    person_name: str(row.person_name, 200),
    lead_email: str(row.lead_email, 320),
    sender_email: str(row.sender_email, 320) || str(row.lead_email, 320),
    sender_name: str(row.sender_name, 200),
    not_investor: Boolean(row.not_investor),
    fund_brief: str(row.fund_brief, 6000),
    contact_brief: str(row.contact_brief, 6000),
    recommendation: str(row.recommendation, 6000),
    suggested_reply: str(row.suggested_reply, 6000),
    briefed_at: row.briefed_at ? String(row.briefed_at) : null,
    brief_error: row.brief_error ? str(row.brief_error, 500) : null,
    sent: message ? emailsSentSoFar(asCoreEmails(message.emails), Number(message.last_step) || 1) : [],
    sent_at: message?.sent_at ? String(message.sent_at) : null,
    client_status: asClientReplyStatus(row.client_status),
    client_status_at: row.client_status_at ? String(row.client_status_at) : null,
    client_read_at: row.client_read_at ? String(row.client_read_at) : null,
    subject: str(row.subject, 500),
    body: str(row.body),
    auto_reply: Boolean(row.auto_reply),
    received_at: String(row.received_at),
    unibox_url: row.unibox_url ? String(row.unibox_url) : null,
    label: asReplyLabel(row.label),
    summary: str(row.summary, 1000),
    visibility,
    withheld_reason: str(row.withheld_reason, 500),
    decided_by: row.decided_by ? String(row.decided_by) : null,
    decided_at: row.decided_at ? String(row.decided_at) : null,
  };
}

export type ReplyFilter = "pending" | "passed" | "all";
export type ReplyQueue = {
  replies: AdminReply[];
  /** Every client that has a reply, with how many wait for Rupert: the filter and the per-client view. */
  clients: { id: string; name: string; pending: number; total: number }[];
};

/**
 * Rupert's queue. `pending`: waiting for him. `passed`: in a client's portal (Investor Inbox or Other
 * Replies). `all`: everything, withheld mail included. Optionally one client's, or one reply (the
 * link in the alert email). The demo client's replies are listed only when asked for by client or reply.
 */
export async function listAdminReplies(
  supabase: ServiceClient,
  options: { filter: ReplyFilter; clientId?: string | null; replyId?: string | null },
): Promise<Result<ReplyQueue>> {
  const { ids: demo } = await demoClients(supabase);
  let query = supabase.from("outreach_replies").select("*").order("received_at", { ascending: false }).limit(300);
  if (options.replyId) query = query.eq("id", options.replyId);
  else {
    if (options.filter === "pending") query = query.eq("visibility", "pending");
    if (options.filter === "passed") query = query.in("visibility", ["released", "other"]);
    if (options.clientId) query = query.eq("client_id", options.clientId);
    else if (demo.size) query = query.not("client_id", "in", idList(demo));
  }
  const [{ data, error }, counts] = await Promise.all([
    query,
    selectAll<Record<string, unknown>>((from, to) => supabase.from("outreach_replies").select("client_id, visibility").order("id").range(from, to)),
  ]);
  if (error) return { ok: false, error: /outreach_replies|sender_email|schema cache/.test(error.message) ? "Run portal/supabase/outreach_live.sql and reply_gate.sql in Supabase first." : error.message };

  const tally = new Map<string, { pending: number; total: number }>();
  for (const row of counts.ok ? counts.rows : []) {
    if (demo.has(String(row.client_id))) continue;
    const entry = tally.get(String(row.client_id)) ?? { pending: 0, total: 0 };
    entry.total += 1;
    if (row.visibility === "pending") entry.pending += 1;
    tally.set(String(row.client_id), entry);
  }
  const ids = Array.from(new Set([...(data ?? []).map((row) => String(row.client_id)), ...Array.from(tally.keys())]));
  const names = new Map<string, string>();
  if (ids.length) {
    const { data: clients } = await supabase.from("clients").select("id, company_name").in("id", ids);
    for (const c of clients ?? []) names.set(String(c.id), String(c.company_name ?? ""));
  }
  // What each contact had been sent: the emails Rupert built for them, up to the step they reached.
  const messageIds = Array.from(new Set((data ?? []).map((row) => (row.message_id ? String(row.message_id) : "")).filter(Boolean)));
  const sentRows = new Map<string, SentRow>();
  for (let i = 0; i < messageIds.length; i += 100) {
    const { data: rows } = await supabase.from("outreach_messages").select("id, emails, last_step, sent_at").in("id", messageIds.slice(i, i + 100));
    for (const row of rows ?? []) sentRows.set(String(row.id), row as SentRow);
  }
  return {
    ok: true,
    value: {
      replies: (data ?? []).map((row) => asAdminReply(row, names, sentRows)),
      clients: Array.from(tally.entries())
        .map(([id, entry]) => ({ id, name: names.get(id) ?? "", ...entry }))
        .sort((a, b) => b.pending - a.pending || a.name.localeCompare(b.name)),
    },
  };
}

/** How many replies wait for Rupert, across clients (not the demo client). 0 when they can't be read. */
export async function countPendingReplies(supabase: ServiceClient): Promise<number> {
  const { ids: demo } = await demoClients(supabase);
  const pending = supabase.from("outreach_replies").select("id", { count: "exact", head: true }).eq("visibility", "pending");
  const { count, error } = await (demo.size ? pending.not("client_id", "in", idList(demo)) : pending);
  return error ? 0 : (count ?? 0);
}

/** One reply as Rupert sees it (after a redraft). */
export async function loadAdminReply(supabase: ServiceClient, id: string): Promise<Result<AdminReply>> {
  const listed = await listAdminReplies(supabase, { filter: "all", replyId: id });
  if (!listed.ok) return listed;
  return listed.value.replies[0] ? { ok: true, value: listed.value.replies[0] } : { ok: false, error: "Reply not found." };
}

/**
 * Rupert passes a reply to the client (released: Investor Inbox; other: Other Replies), withholds it,
 * puts it back, changes its label, or edits who wrote it and the texts the client will read.
 * `dismiss`: not a reply at all (a newsletter the fund signed the sender up to): withheld, never counted
 * as the investor's, the contact no longer marked replied, the fund's other contacts free to go out.
 */
export async function decideReply(
  supabase: ServiceClient,
  id: string,
  decision: { visibility?: ReplyVisibility; reason?: string; label?: string; sender_name?: string; notes?: Partial<Record<ReplyNoteField, string>>; dismiss?: boolean },
  actor: string | null,
): Promise<Result<null>> {
  if (decision.dismiss) return dismissReply(supabase, id, actor);
  const patch: Record<string, unknown> = {};
  if (decision.label !== undefined) {
    const label = asReplyLabel(decision.label);
    if (!label) return { ok: false, error: "Unknown label." };
    patch.label = label;
  }
  if (decision.sender_name !== undefined) patch.sender_name = str(decision.sender_name, 200).trim();
  for (const field of REPLY_NOTE_FIELDS) {
    if (decision.notes?.[field] !== undefined) patch[field] = str(decision.notes[field], 6000).trim();
  }
  if (decision.visibility) {
    patch.visibility = decision.visibility;
    patch.withheld_reason = decision.visibility === "withheld" ? str(decision.reason, 500) : "";
    patch.decided_by = decision.visibility === "pending" ? null : actor;
    patch.decided_at = decision.visibility === "pending" ? null : new Date().toISOString();
    // Passing it to the client is Rupert saying it is an investor's reply, whatever address it came
    // from (a personal one, say): it counts as one from here on.
    if (decision.visibility === "released" || decision.visibility === "other") patch.not_investor = false;
  }
  if (Object.keys(patch).length === 0) return { ok: true, value: null };
  // Newly in the Investor Inbox: the client is told about it, even if it was counted before as an Other Reply.
  if (decision.visibility === "released") {
    await supabase.from("outreach_replies").update({ client_notified_at: null }).eq("id", id).neq("visibility", "released");
  }
  const { data: row, error } = await supabase.from("outreach_replies").update(patch).eq("id", id).select("client_id, firm_id, message_id, received_at, auto_reply").maybeSingle();
  if (error) return { ok: false, error: error.message };
  // A reply from another address wasn't written on the contact when it arrived: it is now that it counts.
  if (patch.not_investor === false && row?.message_id && !row.auto_reply) {
    const { error: marked } = await supabase.from("outreach_messages").update({ replied_at: row.received_at }).eq("id", row.message_id).is("replied_at", null);
    if (marked) console.error(`Reply ${id}: the contact couldn't be marked replied: ${marked.message}`);
  }
  // A changed label, or withholding the reply as someone else's mail, may stop the fund's other
  // contacts or let them go again.
  if ((patch.label || patch.visibility) && row?.firm_id) await syncFundStop(supabase, String(row.client_id), String(row.firm_id));
  return { ok: true, value: null };
}

async function dismissReply(supabase: ServiceClient, id: string, actor: string | null): Promise<Result<null>> {
  const { data: row, error } = await supabase
    .from("outreach_replies")
    .update({ visibility: "withheld", withheld_reason: DISMISSED_REASON, not_investor: true, decided_by: actor, decided_at: new Date().toISOString() })
    .eq("id", id)
    .select("client_id, firm_id, message_id, auto_reply")
    .maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!row) return { ok: false, error: "Reply not found." };
  // The contact didn't reply after all, unless another reply of theirs still counts. (Passing the
  // reply on later marks the contact replied again: see decideReply.)
  if (row.message_id && !row.auto_reply) {
    const { count, error: counted } = await supabase
      .from("outreach_replies")
      .select("id", { count: "exact", head: true })
      .eq("message_id", row.message_id)
      .eq("auto_reply", false)
      .eq("not_investor", false);
    if (!counted && !count) {
      const { error: cleared } = await supabase.from("outreach_messages").update({ replied_at: null }).eq("id", row.message_id);
      if (cleared) console.error(`Reply ${id}: the contact couldn't be unmarked as replied: ${cleared.message}`);
    }
  }
  if (row.firm_id) await syncFundStop(supabase, String(row.client_id), String(row.firm_id));
  return { ok: true, value: null };
}

/** Contacts that bounced or said they left, per client: candidates for a reserve. */
export async function bouncedContacts(supabase: ServiceClient) {
  const { ids: demo } = await demoClients(supabase);
  const bounced = supabase.from("outreach_messages").select("client_id, fund_name, firm_id, person, bounced_at").not("bounced_at", "is", null);
  const { data } = await (demo.size ? bounced.not("client_id", "in", idList(demo)) : bounced)
    .order("bounced_at", { ascending: false })
    .limit(100);
  return (data ?? []).map((row) => ({
    client_id: String(row.client_id),
    fund_name: String(row.fund_name),
    name: String((row.person as { name?: string } | null)?.name ?? ""),
    email: String((row.person as { email?: string } | null)?.email ?? ""),
    bounced_at: String(row.bounced_at),
  }));
}

// ---------------------------------------------------------------------------
// What the client sees

export type ClientReply = {
  id: string;
  firm_id: string;
  /** Rupert's label as stored ("interested", "pass"…); `label` is its text. */
  label_key: string | null;
  /** When the client last set its status; null: never. */
  status_at: string | null;
  /** Who wrote the reply. */
  investor: string;
  fund: string;
  email: string;
  /** The contact Rupert emailed, when someone else at the fund answered. */
  answered_for: string;
  subject: string;
  preview: string;
  body: string;
  received_at: string;
  unread: boolean;
  label: string;
  status: ClientReplyStatus;
  /** Rupert's texts for the client. Only on Investor Inbox replies. */
  recommendation: string;
  suggested_reply: string;
  fund_brief: string;
  contact_brief: string;
  /** The emails the investor had received when they replied. Only on Investor Inbox replies. */
  sent: { subject: string; body: string }[];
  sent_at: string | null;
};

export type ClientReplies = {
  /** The replies Rupert passed on with his recommendation. */
  inbox: ClientReply[];
  /** Every other reply: automatic replies, opt-outs, "left the fund". */
  other: ClientReply[];
};

/**
 * What the client sees: their Investor Inbox (released) and Other Replies (other). Never a reply
 * still waiting for Rupert, nor mail he withheld as not an investor's.
 */
export async function clientRepliesFor(supabase: ServiceClient, clientId: string): Promise<ClientReplies> {
  const rows = await selectAll<Record<string, unknown>>((from, to) =>
    supabase
      .from("outreach_replies")
      .select("*")
      .eq("client_id", clientId)
      .in("visibility", ["released", "other"])
      .order("received_at", { ascending: false })
      .range(from, to),
  );
  if (!rows.ok) return { inbox: [], other: [] };
  const messageIds = Array.from(new Set(rows.rows.filter((row) => row.visibility === "released" && row.message_id).map((row) => String(row.message_id))));
  const sentRows = new Map<string, SentRow>();
  for (let i = 0; i < messageIds.length; i += 100) {
    const { data } = await supabase.from("outreach_messages").select("id, emails, last_step, sent_at").eq("client_id", clientId).in("id", messageIds.slice(i, i + 100));
    for (const row of data ?? []) sentRows.set(String(row.id), row as SentRow);
  }
  const inbox: ClientReply[] = [];
  const other: ClientReply[] = [];
  for (const row of rows.rows) {
    const body = str(row.body);
    const released = row.visibility === "released";
    const lead = str(row.lead_email, 320);
    const senderEmail = str(row.sender_email, 320) || lead;
    const message = released && row.message_id ? sentRows.get(String(row.message_id)) : undefined;
    (released ? inbox : other).push({
      id: String(row.id),
      firm_id: str(row.firm_id, 200),
      label_key: row.label ? String(row.label) : null,
      status_at: row.client_status_at ? String(row.client_status_at) : null,
      // Who wrote it: a colleague may have answered for the contact Rupert emailed.
      investor: str(row.sender_name, 200) || (senderEmail !== lead ? senderEmail : str(row.person_name, 200) || lead),
      fund: str(row.fund_name, 300),
      email: senderEmail,
      answered_for: senderEmail !== lead ? str(row.person_name, 200) || lead : "",
      subject: str(row.subject, 500) || "(no subject)",
      preview: body.slice(0, 160),
      body,
      received_at: String(row.received_at),
      unread: !row.client_read_at,
      label: replyLabelText(row.label as string | null),
      status: asClientReplyStatus(row.client_status),
      // Rupert's texts and the sent emails go only with the replies he passed to the Investor Inbox.
      recommendation: released ? str(row.recommendation, 6000) : "",
      suggested_reply: released ? str(row.suggested_reply, 6000) : "",
      fund_brief: released ? str(row.fund_brief, 6000) : "",
      contact_brief: released ? str(row.contact_brief, 6000) : "",
      sent: message ? emailsSentSoFar(asCoreEmails(message.emails), Number(message.last_step) || 1) : [],
      sent_at: message?.sent_at ? String(message.sent_at) : null,
    });
  }
  return { inbox, other };
}

export async function markRepliesRead(supabase: ServiceClient, clientId: string, ids: string[]) {
  if (ids.length === 0) return;
  await supabase
    .from("outreach_replies")
    .update({ client_read_at: new Date().toISOString() })
    .eq("client_id", clientId)
    .in("visibility", ["released", "other"])
    .in("id", ids.slice(0, 200))
    .is("client_read_at", null);
}

/**
 * The client says what they did with a reply in their Investor Inbox. "Meeting booked" also marks
 * the contact's meeting (so the campaign's meetings count moves); changing it back to "to handle" or
 * "I replied" clears a meeting that this button set, never one Instantly reported. Closed keeps it.
 */
export async function setClientReplyStatus(supabase: ServiceClient, clientId: string, id: string, status: ClientReplyStatus): Promise<Result<null>> {
  const { data: reply, error } = await supabase
    .from("outreach_replies")
    .select("id, message_id, client_status, client_status_at")
    .eq("id", id)
    .eq("client_id", clientId)
    .eq("visibility", "released")
    .maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!reply) return { ok: false, error: "Reply not found." };
  if (reply.client_status === status) return { ok: true, value: null };
  const now = new Date().toISOString();
  const meetingOrLater = (s: unknown) => s === "meeting" || s === "due_diligence" || s === "term_sheet";
  const saved = await supabase
    .from("outreach_replies")
    // Moving within meeting-or-later keeps the time the meeting was marked, so a later undo still finds it.
    .update({ client_status: status, client_status_at: meetingOrLater(status) && meetingOrLater(reply.client_status) && reply.client_status_at ? reply.client_status_at : now, client_read_at: now })
    .eq("id", id)
    .eq("client_id", clientId)
    .eq("visibility", "released");
  if (saved.error) return { ok: false, error: saved.error.message };
  if (reply.message_id) {
    if (meetingOrLater(status)) {
      await supabase.from("outreach_messages").update({ meeting_at: now }).eq("id", reply.message_id).eq("client_id", clientId).is("meeting_at", null);
    } else if (status !== "closed" && meetingOrLater(reply.client_status) && reply.client_status_at) {
      // Back to "to handle" or "I replied": the meeting was marked by mistake. Closed keeps it: it happened.
      await supabase.from("outreach_messages").update({ meeting_at: null }).eq("id", reply.message_id).eq("client_id", clientId).eq("meeting_at", reply.client_status_at);
    }
  }
  return { ok: true, value: null };
}

/** `answer`: what the fund said, from its passed-on replies ("Pass", "Interested", "Pass, Interested"); empty without one. */
export type ClientFund = { firm_id: string; fund: string; contacts: string; tier: number; stage: PipelineStage; answer: string };

/** The client's funds by stage, and totals. Only released replies count. */
export async function clientLiveData(supabase: ServiceClient, clientId: string, preloaded?: OutreachMessageView[]) {
  const messages = preloaded ? { ok: true as const, value: preloaded } : await loadOutreachMessages(supabase, clientId);
  if (!messages.ok) return { funds: [] as ClientFund[], totals: clientTotals([], []) };
  const active = messages.value.filter((m) => m.slot === "active");
  const released = await supabase.from("outreach_replies").select("firm_id, label").eq("client_id", clientId).eq("visibility", "released");
  const releasedRows = (released.data ?? []).map((row) => ({ firm_id: String(row.firm_id), label: row.label ? String(row.label) : null }));
  const byFirm = new Map<string, typeof active>();
  for (const m of active) byFirm.set(m.firm_id, [...(byFirm.get(m.firm_id) ?? []), m]);
  const funds: ClientFund[] = [];
  byFirm.forEach((rows, firmId) => {
    const replies = releasedRows.filter((reply) => reply.firm_id === firmId);
    const stage = fundStage(rows, replies);
    if (!stage) return;
    const answer = Array.from(new Set(replies.map((reply) => replyLabelText(reply.label)))).join(", ");
    funds.push({
      firm_id: firmId,
      fund: rows[0].fund_name,
      // A count, never names: contact details stay with Rupert (Service Order 8.4).
      contacts: `${rows.length} investor${rows.length === 1 ? "" : "s"} contacted`,
      tier: rows[0].tier,
      stage,
      answer,
    });
  });
  return { funds, totals: clientTotals(active, releasedRows) };
}
