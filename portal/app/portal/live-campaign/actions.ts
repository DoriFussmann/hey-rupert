"use server";

import { revalidatePath } from "next/cache";
import { notifyAdmin } from "@/lib/notify";
import { stopCampaign } from "@/lib/outreach/live-server";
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
  if (!stopped.ok) return stopped;
  await notifyAdmin(access.supabase, access.user.id, "campaign_stopped", {
    email: true,
    details: `${stopDetails(stopped.value)}\n\nThe campaign is paused in Instantly: no first emails, no follow-ups, no new contacts. It stays stopped until you click Resume in the client's Go Live panel.`,
  });
  revalidatePath("/portal", "layout");
  revalidatePath("/admin", "layout");
  return { ok: true };
}
