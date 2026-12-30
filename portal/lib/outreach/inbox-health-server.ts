import "server-only";
import type { createServiceClient } from "@/lib/supabase/admin";
import { isDemoCampaignRow } from "@/lib/demo";
import { demoClients, demoRefusal } from "@/lib/demo-server";
import { sendAdminEmail } from "@/lib/email";
import { notifyAdmin, notifyClient } from "@/lib/notify";
import { inboxDown, inboxState, inboxSummary, shouldEmailClient, type InboxLine } from "@/lib/outreach/inbox-health";
import { checkInbox } from "@/lib/outreach/live-server";

type ServiceClient = ReturnType<typeof createServiceClient>;

/** The client email that asks them to reconnect. Its key in the email history. */
const CLIENT_KEY = "client:inbox_disconnected";

/**
 * A sending inbox found disconnected: the client is emailed how to reconnect
 * it and Rupert is told, once per outage. Call it after any check that found
 * the inbox down. Returns whether the client was emailed now.
 */
export async function alertInboxDown(
  supabase: ServiceClient,
  clientId: string,
  { adminEmail = true, notDemo = false }: { adminEmail?: boolean; /** The caller has already left the demo client out. */ notDemo?: boolean } = {},
): Promise<{ emailed: boolean; reason?: string }> {
  const refused = notDemo ? null : await demoRefusal(supabase, clientId);
  if (refused) return { emailed: false, reason: refused.error };
  const { data: row } = await supabase
    .from("outreach_campaigns")
    .select("inbox_email, inbox_status, inbox_connected_at, live_at")
    .eq("client_id", clientId)
    .maybeSingle<{ inbox_email: string | null; inbox_status: number | null; inbox_connected_at: string | null; live_at: string | null }>();
  if (!row?.inbox_email || !inboxDown(row.inbox_status)) return { emailed: false, reason: "not down" };

  const { data: last } = await supabase
    .from("email_log")
    .select("created_at")
    .eq("client_id", clientId)
    .eq("template_key", CLIENT_KEY)
    .eq("status", "sent")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle<{ created_at: string }>();
  if (!shouldEmailClient({ status: row.inbox_status, connectedAt: row.inbox_connected_at, lastEmailAt: last?.created_at ?? null })) {
    return { emailed: false, reason: "already told" };
  }

  const emailed = await notifyClient(supabase, clientId, "inbox_disconnected");
  // The daily check puts every outage in its one summary email (`adminEmail: false`); the list still gets the line.
  await notifyAdmin(supabase, clientId, "inbox_disconnected", {
    email: adminEmail,
    details: [
      `Instantly reports ${row.inbox_email} as disconnected (error ${row.inbox_status}). ${row.live_at ? "The campaign is live: nothing is going out from it." : "Nothing can be sent from it, so leads can't be added and the campaign can't be activated."}`,
      emailed.ok
        ? "The client was emailed how to reconnect it on their Go Live page."
        : `The client was NOT emailed (${emailed.reason}). Tell them to reconnect it on their Go Live page.`,
    ].join("\n"),
  });
  return emailed.ok ? { emailed: true } : { emailed: false, reason: emailed.reason };
}

/** Whether today's (UTC) summary already went: one admin email per day, however often the check runs. */
async function summaryWentToday(supabase: ServiceClient) {
  const dayStart = new Date();
  dayStart.setUTCHours(0, 0, 0, 0);
  const { count, error } = await supabase
    .from("cron_runs")
    .select("id", { count: "exact", head: true })
    .eq("job", "inbox-check")
    .gte("started_at", dayStart.toISOString())
    .contains("detail", { adminEmailed: true });
  return !error && (count ?? 0) > 0;
}

/**
 * The daily check (cron, 12:30 UTC): asks Instantly about every connected inbox, tells each client
 * whose inbox is disconnected how to reconnect it, and emails Rupert one summary: "all N inboxes
 * connected", or which are down. Test Pilot clients are skipped. The outage alert to the admin is
 * part of that summary, not a second email.
 */
export async function runInboxCheck(supabase: ServiceClient) {
  const { data, error } = await supabase.from("outreach_campaigns").select("client_id, inbox_email, instantly_campaign_id, instantly_campaign_ids, group_campaigns").not("inbox_email", "is", null);
  if (error) return { checked: 0, down: [] as string[], emailed: [] as string[], errors: [error.message], adminEmailed: false };
  const demo = await demoClients(supabase);
  const down: string[] = [];
  const emailed: string[] = [];
  const errors: string[] = demo.note ? [demo.note] : [];
  const lines: InboxLine[] = [];
  let checked = 0;
  for (const row of data ?? []) {
    const clientId = String(row.client_id);
    if (demo.ids.has(clientId) || isDemoCampaignRow(row)) continue;
    const inbox = String(row.inbox_email);
    const { data: client } = await supabase.from("clients").select("is_test_pilot, archived_at, company_name").eq("id", clientId).maybeSingle();
    if (!client || client.is_test_pilot || client.archived_at) continue;
    const name = String(client.company_name ?? "").trim();
    const result = await checkInbox(supabase, clientId, { notDemo: true });
    if (!result.ok) {
      errors.push(`${inbox}: ${result.error}`);
      lines.push({ client: name, inbox, state: "unchecked", detail: result.error.slice(0, 200) });
      continue;
    }
    checked += 1;
    const state = inboxState(result.value.status);
    if (state !== "down") {
      lines.push({ client: name, inbox, state, detail: state === "not_active" ? `status ${result.value.status ?? "unknown"}` : undefined });
      continue;
    }
    down.push(inbox);
    const alerted = await alertInboxDown(supabase, clientId, { adminEmail: false, notDemo: true });
    if (alerted.emailed) emailed.push(inbox);
    lines.push({ client: name, inbox, state, clientEmailed: alerted.emailed });
  }
  let adminEmailed = false;
  const summary = inboxSummary(lines);
  if (summary && !(await summaryWentToday(supabase))) {
    const sent = await sendAdminEmail(summary.subject, summary.body);
    adminEmailed = sent.ok;
    if (!sent.ok) errors.push(`Summary email not sent: ${sent.reason}`);
  }
  return { checked, down, emailed, errors, adminEmailed };
}
