"use server";

import { revalidatePath } from "next/cache";
import { clientFailure } from "@/lib/demo";
import { notifyAdmin } from "@/lib/notify";
import { stopCampaign } from "@/lib/outreach/live-server";
import { CLIENT_REPLY_STATUSES, type ClientReplyStatus } from "@/lib/outreach/live";
import { setClientReplyStatus } from "@/lib/outreach/replies-server";
import { stopDetails } from "@/lib/outreach/stop";
import { requirePortalService } from "@/lib/portal-access";

/**
 * The client presses Stop Campaign: the campaign is paused in Instantly at
 * once and Rupert is told, in the app and by email, with the reason. Only
 * Rupert restarts it.
 */
export async function stopCampaignAction(input: { reason: string; note: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  const access = await requirePortalService();
  if (!access.ok) return access;
  const stopped = await stopCampaign(access.supabase, access.user.id, "client", { reason: input?.reason, note: input?.note });
  if (!stopped.ok) return clientFailure(stopped);
  await notifyAdmin(access.supabase, access.user.id, "campaign_stopped", {
    email: true,
    details: `${stopDetails(stopped.value)}\n\nThe campaign is paused in Instantly: no first emails, no follow-ups, no new contacts. It stays stopped until you click Resume in the client's Go Live panel.`,
  });
  revalidatePath("/portal", "layout");
  revalidatePath("/admin", "layout");
  return { ok: true };
}

/** The client sets where a fund stands (Investor Inbox or Campaign Summary): To Reply through Term Sheet, or Passed. */
export async function setReplyStatusAction(replyId: string, status: ClientReplyStatus): Promise<{ ok: true } | { ok: false; error: string }> {
  const access = await requirePortalService();
  if (!access.ok) return access;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(replyId))) return { ok: false, error: "Reply not found." };
  if (!CLIENT_REPLY_STATUSES.some((item) => item.value === status)) return { ok: false, error: "Unknown status." };
  const saved = await setClientReplyStatus(access.supabase, access.user.id, replyId, status);
  if (!saved.ok) return saved;
  revalidatePath("/portal/live-campaign");
  revalidatePath("/admin/war-room", "layout");
  return { ok: true };
}
