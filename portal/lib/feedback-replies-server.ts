import "server-only";
import { DEMO_REFUSAL, isDemoClient } from "@/lib/demo";
import { sendClientEmail } from "@/lib/email-log";
import { loadEmailSettings } from "@/lib/email-settings";
import {
  cleanReply,
  collectPoints,
  hasReply,
  isReplyStatus,
  isUnsent,
  replyEmail,
  type ReplyHandover,
  type ReplyStatus,
} from "@/lib/feedback-points";
import { FEEDBACK_REPLIES_TABLE, listReplyRows } from "@/lib/feedback-points-server";
import { PORTAL_URL } from "@/lib/portal-url";
import { loadSetupStep } from "@/lib/setup-server";
import { createServiceClient } from "@/lib/supabase/admin";
import { VIEWER_COMMENT_STEP_LABEL, VIEWER_COMMENT_STEP_PATH, type ViewerCommentStep } from "@/lib/viewer-comments";
import { listViewerComments } from "@/lib/viewer-comments-server";
import { MATCH_ONLY_NO_EMAIL } from "@/lib/match-only";
import { listClientViewers } from "@/lib/viewers";

// Replies to feedback, the server side: saving Rupert's working replies and
// sending them. Used by "Respond" (app/admin/feedback-reply-actions.ts) and by
// the replies that also hand the step over (respondAndHandOver in
// app/admin/setup-actions.ts). Not a server-action file: nothing here checks
// who is calling, the actions do.

export type ReplyEdit = { pointId: string; reply: string; status: string };

type Service = ReturnType<typeof createServiceClient>;

function tableError(message: string, code?: string) {
  return code === "42P01" || code === "PGRST205"
    ? "Feedback replies are not set up yet: run portal/supabase/feedback_replies.sql."
    : message;
}

export async function loadReplyClient(supabase: Service, clientId: string) {
  const { data, error } = await supabase
    .from("clients")
    // Every column: is_match_only may not be in the database yet.
    .select("*")
    .eq("id", clientId)
    .maybeSingle();
  if (error) return { ok: false as const, error: error.message };
  if (!data) return { ok: false as const, error: "Client not found." };
  const row = data as Record<string, unknown>;
  if (isDemoClient(row)) return { ok: false as const, error: DEMO_REFUSAL };
  if (row.is_match_only === true) return { ok: false as const, error: MATCH_ONLY_NO_EMAIL };
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  return {
    ok: true as const,
    firstName: text(row.first_name),
    email: text(row.email),
  };
}

/**
 * Saves Rupert's working replies. The points are read again on the server
 * (from the client's answer and the viewers' comments), so a reply can only
 * be attached to a point that exists, with the words as they were written.
 */
export async function saveReplyEdits(
  supabase: Service,
  clientId: string,
  step: ViewerCommentStep,
  clientName: string,
  edits: ReplyEdit[],
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (edits.length === 0) return { ok: true };
  const loaded = await loadSetupStep(supabase, clientId, step);
  if (!loaded.ok) return loaded;
  if (!loaded.row) return { ok: false, error: "This step has nothing to reply to yet." };
  const points = collectPoints({
    history: loaded.row.history,
    response: loaded.row.response,
    comments: await listViewerComments(clientId, step),
    clientName,
  });
  const byId = new Map(points.map((point, position) => [point.id, { ...point, position }]));

  const rows = [];
  for (const edit of edits) {
    const point = byId.get(String(edit?.pointId ?? ""));
    if (!point) {
      return { ok: false, error: "A point changed since you opened this. Refresh and try again." };
    }
    const cleaned = cleanReply(edit.reply);
    if (!cleaned.ok) return cleaned;
    const status: ReplyStatus = isReplyStatus(edit.status) ? edit.status : "open";
    rows.push({
      client_id: clientId,
      step,
      version: point.version,
      point_id: point.id,
      source: point.source,
      author: point.author,
      label: point.label,
      point: point.text,
      position: point.position,
      reply: cleaned.reply,
      status,
      updated_at: new Date().toISOString(),
    });
  }
  const { error } = await supabase
    .from(FEEDBACK_REPLIES_TABLE)
    .upsert(rows, { onConflict: "client_id,step,point_id" });
  if (error) return { ok: false, error: tableError(error.message, error.code) };
  return { ok: true };
}


type ReplyRows = Awaited<ReturnType<typeof listReplyRows>>;

/** The replies that are new or changed since they were last sent, or why there is nothing to send. */
export async function repliesToSend(
  clientId: string,
  step: ViewerCommentStep,
): Promise<{ ok: true; rows: ReplyRows } | { ok: false; error: string }> {
  const rows = (await listReplyRows(clientId, step)).filter((row) => isUnsent(row));
  if (rows.length === 0) return { ok: false, error: "There is nothing new to send." };
  const empty = rows.find((row) => !row.reply.trim() && row.status === "needs_input");
  if (empty) {
    return { ok: false, error: `Say what you need on "${empty.label}" before sending "Need your input".` };
  }
  return { ok: true, rows };
}

/**
 * Sends the replies: they show in the portal under each point, and one email
 * with all of them goes to the client and the client's viewers. `handover`
 * adds what happened to the step itself (a new version to confirm, or the
 * change applied and confirmed) to that same email.
 */
export async function publishReplies(
  supabase: Service,
  clientId: string,
  step: ViewerCommentStep,
  client: { firstName: string; email: string },
  rows: ReplyRows,
  handover: ReplyHandover | null = null,
): Promise<{ ok: true; sent: number; emailed: boolean } | { ok: false; error: string }> {
  const at = new Date().toISOString();
  for (const row of rows) {
    const { error } = await supabase
      .from(FEEDBACK_REPLIES_TABLE)
      .update({ published_reply: row.reply, published_status: row.status, published_at: at, updated_at: at })
      .eq("client_id", clientId)
      .eq("step", step)
      .eq("point_id", row.pointId);
    if (error) return { ok: false, error: tableError(error.message, error.code) };
  }

  // One email with every reply, to the client and the viewers they asked for.
  const viewers = await listClientViewers(clientId);
  const viewerEmails = viewers.ok
    ? viewers.viewers.filter((viewer) => viewer.welcomeSentAt).map((viewer) => viewer.email)
    : [];
  const to = Array.from(new Set([client.email, ...viewerEmails].filter(Boolean)));
  let emailed = false;
  if (to.length > 0) {
    const settings = await loadEmailSettings(supabase);
    const version = Math.max(...rows.map((row) => row.version));
    const message = replyEmail({
      firstName: client.firstName,
      stepLabel: VIEWER_COMMENT_STEP_LABEL[step],
      version,
      replies: rows
        .filter((row) => hasReply(row))
        .map((row) => ({
          author: row.author,
          source: row.source,
          label: row.label,
          point: row.point,
          reply: row.reply,
          status: row.status,
        })),
      portalUrl: `${PORTAL_URL}${VIEWER_COMMENT_STEP_PATH[step]}`,
      signature: settings.signature,
      handover,
    });
    const sent = await sendClientEmail(supabase, {
      clientId,
      kind: "manual",
      templateKey: "feedback_replies",
      to,
      subject: message.subject,
      text: message.body,
    });
    emailed = sent.ok;
  }

  return { ok: true, sent: rows.length, emailed };
}
