import "server-only";
import type { createServiceClient } from "@/lib/supabase/admin";
import { notifyAdmin, notifyClient } from "@/lib/notify";
import { inboxDown, shouldEmailClient } from "@/lib/outreach/inbox-health";
import { checkInbox } from "@/lib/outreach/live-server";

type ServiceClient = ReturnType<typeof createServiceClient>;

/** The client email that asks them to reconnect. Its key in the email history. */
const CLIENT_KEY = "client:inbox_disconnected";

/**
 * A sending inbox found disconnected: the client is emailed how to reconnect
 * it and Rupert is told, once per outage. Call it after any check that found
 * the inbox down. Returns whether the client was emailed now.
 */
export async function alertInboxDown(supabase: ServiceClient, clientId: string): Promise<{ emailed: boolean; reason?: string }> {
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
  await notifyAdmin(supabase, clientId, "inbox_disconnected", {
    email: true,
    details: [
      `Instantly reports ${row.inbox_email} as disconnected (error ${row.inbox_status}). ${row.live_at ? "The campaign is live: nothing is going out from it." : "Nothing can be sent from it, so leads can't be added and the campaign can't be activated."}`,
      emailed.ok
        ? "The client was emailed how to reconnect it on their Go Live page."
        : `The client was NOT emailed (${emailed.reason}). Tell them to reconnect it on their Go Live page.`,
    ].join("\n"),
  });
  return emailed.ok ? { emailed: true } : { emailed: false, reason: emailed.reason };
}

/**
 * The daily check (cron): asks Instantly about every connected inbox, and
 * alerts for each one found disconnected. Test Pilot clients are skipped.
 */
export async function runInboxCheck(supabase: ServiceClient) {
  const { data, error } = await supabase.from("outreach_campaigns").select("client_id, inbox_email").not("inbox_email", "is", null);
  if (error) return { checked: 0, down: [] as string[], emailed: [] as string[], errors: [error.message] };
  const down: string[] = [];
  const emailed: string[] = [];
  const errors: string[] = [];
  let checked = 0;
  for (const row of data ?? []) {
    const clientId = String(row.client_id);
    const { data: client } = await supabase.from("clients").select("is_test_pilot, archived_at").eq("id", clientId).maybeSingle();
    if (!client || client.is_test_pilot || client.archived_at) continue;
    const result = await checkInbox(supabase, clientId);
    if (!result.ok) {
      errors.push(`${row.inbox_email}: ${result.error}`);
      continue;
    }
    checked += 1;
    if (!inboxDown(result.value.status)) continue;
    down.push(String(row.inbox_email));
    const alerted = await alertInboxDown(supabase, clientId);
    if (alerted.emailed) emailed.push(String(row.inbox_email));
  }
  return { checked, down, emailed, errors };
}
