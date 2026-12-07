"use server";

import { revalidatePath } from "next/cache";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { loadReplyClient, publishReplies, repliesToSend, saveReplyEdits, type ReplyEdit } from "@/lib/feedback-replies-server";
import { createServiceClient } from "@/lib/supabase/admin";
import { VIEWER_COMMENT_STEP_PATH, isViewerCommentStep } from "@/lib/viewer-comments";

// Replies to feedback: Rupert answers each point of the client's feedback (and
// each viewer comment) on the client page, then sends them all with "Respond".

export type { ReplyEdit };
export type ReplyActionResult = { ok: true; sent?: number; emailed?: boolean } | { ok: false; error: string };

async function requireAdminService() {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") {
    return { ok: false as const, error: "You do not have permission to do that." };
  }
  if (!isServiceRoleConfigured()) {
    return { ok: false as const, error: "Service role key is not configured." };
  }
  return { ok: true as const, supabase: createServiceClient() };
}

/** Saves the replies Rupert is working on. The client sees nothing yet. */
export async function saveFeedbackReplies(
  clientId: string,
  step: string,
  edits: ReplyEdit[],
): Promise<ReplyActionResult> {
  const admin = await requireAdminService();
  if (!admin.ok) return admin;
  if (!isViewerCommentStep(step)) return { ok: false, error: "Unknown step." };
  const client = await loadReplyClient(admin.supabase, clientId);
  if (!client.ok) return client;

  const saved = await saveReplyEdits(admin.supabase, clientId, step, client.firstName, Array.isArray(edits) ? edits : []);
  if (!saved.ok) return saved;
  revalidatePath(`/admin/clients/${clientId}`);
  return { ok: true };
}

/**
 * "Respond": saves any open edits, then sends every reply that is new or
 * changed. They appear in the portal under each point, and one email with all
 * of them goes to the client and the client's viewers.
 */
export async function sendFeedbackReplies(
  clientId: string,
  step: string,
  edits: ReplyEdit[],
): Promise<ReplyActionResult> {
  const admin = await requireAdminService();
  if (!admin.ok) return admin;
  const { supabase } = admin;
  if (!isViewerCommentStep(step)) return { ok: false, error: "Unknown step." };
  const client = await loadReplyClient(supabase, clientId);
  if (!client.ok) return client;

  const saved = await saveReplyEdits(supabase, clientId, step, client.firstName, Array.isArray(edits) ? edits : []);
  if (!saved.ok) return saved;

  const ready = await repliesToSend(clientId, step);
  if (!ready.ok) return ready;
  const sent = await publishReplies(supabase, clientId, step, client, ready.rows);
  if (!sent.ok) return sent;

  revalidatePath(`/admin/clients/${clientId}`);
  revalidatePath(VIEWER_COMMENT_STEP_PATH[step]);
  return { ok: true, sent: sent.sent, emailed: sent.emailed };
}
