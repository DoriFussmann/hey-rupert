"use server";

import { revalidatePath } from "next/cache";
import { getAuthContext } from "@/lib/auth";
import { plainEmailHtml, withoutBoxMarks } from "@/lib/email-html";
import { sendClientEmail } from "@/lib/email-log";
import { WELCOME_EMAIL_KEY } from "@/lib/email-templates";
import { isServiceRoleConfigured } from "@/lib/env";
import { formatDate } from "@/lib/format";
import { getClientAccess } from "@/lib/password-setup";
import { createServiceClient } from "@/lib/supabase/admin";
import { issueViewerSetupLink, listClientViewers } from "@/lib/viewers";
import { personalize, teamDraftProblem, type TeamRecipient } from "@/lib/welcome-team";

/** A second send to the same address within this time is treated as the first one's repeat. */
const RESEND_GUARD_MS = 3 * 60 * 1000;

export type TeamSendLine = {
  email: string;
  role: "signer" | "viewer";
  /** "sent", or why this person got nothing. */
  outcome: "sent" | "failed" | "skipped";
  detail: string | null;
};

export type TeamSendResult =
  | { ok: true; lines: TeamSendLine[] }
  | { ok: false; error: string };

/**
 * Sends the welcome email to the signer and to every view-only colleague of
 * this client, each with their own name, set-password link and login, from
 * one draft. `already` lists the addresses this window has sent to, so a
 * second click only reaches whoever was missed.
 *
 * Addresses come from the client and viewer rows, never from the page.
 * Someone who has already set their password is skipped: their link is used.
 */
export async function sendTeamWelcome(
  clientId: string,
  subject: string,
  draft: string,
  already: string[] = [],
): Promise<TeamSendResult> {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return { ok: false, error: "You do not have permission to do that." };
  if (!isServiceRoleConfigured()) return { ok: false, error: "Service role key is not configured." };
  const supabase = createServiceClient();

  const subjectDraft = String(subject ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  const body = String(draft ?? "").trim().slice(0, 20000);
  const problem = teamDraftProblem(subjectDraft, body);
  if (problem) return { ok: false, error: problem };

  const { data: client, error } = await supabase
    .from("clients")
    .select("id, email, first_name, is_test_pilot")
    .eq("id", String(clientId))
    .maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!client) return { ok: false, error: "Client not found." };
  if (client.is_test_pilot) return { ok: false, error: "A test pilot client gets no emails." };
  const signerEmail = String(client.email ?? "").trim().toLowerCase();
  if (!signerEmail || /@example\.com$/i.test(signerEmail)) {
    return { ok: false, error: "This client has no email address to send to." };
  }

  const viewers = await listClientViewers(String(client.id));
  if (!viewers.ok) return viewers;

  const done = new Set(already.map((address) => String(address).trim().toLowerCase()));
  const lines: TeamSendLine[] = [];
  const recipients: (TeamRecipient & { viewerId?: string })[] = [];
  const signerFirstName = String(client.first_name ?? "").trim();

  const access = await getClientAccess(String(client.id));
  if (access.status === "unavailable") return { ok: false, error: access.error };
  if (done.has(signerEmail)) {
    // Sent a moment ago from this window.
  } else if (access.status === "pending") {
    recipients.push({
      role: "signer",
      firstName: signerFirstName,
      email: signerEmail,
      setupUrl: access.url,
      linkExpires: formatDate(access.expiresAt),
    });
  } else {
    lines.push({
      email: signerEmail,
      role: "signer",
      outcome: "skipped",
      detail:
        access.status === "set"
          ? "Already set their password."
          : access.status === "expired"
            ? "Their set-password link has expired. Create a new one from Welcome Email on the client page."
            : "They have no set-password link. Create one from Welcome Email on the client page.",
    });
  }

  for (const viewer of viewers.viewers) {
    const email = viewer.email.trim().toLowerCase();
    if (done.has(email)) continue;
    if (viewer.access.status === "set") {
      lines.push({ email, role: "viewer", outcome: "skipped", detail: "Already set their password." });
      continue;
    }
    let url: string;
    let expiresAt: string;
    if (viewer.access.status === "pending") {
      url = viewer.access.url;
      expiresAt = viewer.access.expiresAt;
    } else {
      const issued = await issueViewerSetupLink(supabase, viewer.id);
      if (!issued.ok) {
        lines.push({ email, role: "viewer", outcome: "failed", detail: issued.error });
        continue;
      }
      url = issued.url;
      expiresAt = issued.expiresAt;
    }
    recipients.push({
      role: "viewer",
      firstName: viewer.firstName,
      email,
      setupUrl: url,
      linkExpires: formatDate(expiresAt),
      viewerId: viewer.id,
    });
  }

  // Everyone with view access is named to the signer, whether or not they are emailed in this run.
  const team = {
    signerFirstName,
    viewerFirstNames: viewers.viewers.map((viewer) => viewer.firstName),
  };

  // A run that was cut off (a timeout) leaves the window not knowing who was reached: anyone this
  // client's history shows a welcome email for in the last few minutes is not written to again.
  const justSent = new Set<string>();
  const { data: recent } = await supabase
    .from("email_log")
    .select("recipients")
    .eq("client_id", String(client.id))
    .eq("template_key", WELCOME_EMAIL_KEY)
    .eq("status", "sent")
    .gte("created_at", new Date(Date.now() - RESEND_GUARD_MS).toISOString())
    .returns<{ recipients: string[] | null }[]>();
  for (const row of recent ?? []) for (const address of row.recipients ?? []) justSent.add(String(address).trim().toLowerCase());

  // One email per person: each carries that person's own one-time link.
  for (const person of recipients) {
    if (justSent.has(person.email)) {
      lines.push({ email: person.email, role: person.role, outcome: "sent", detail: null });
      continue;
    }
    const text = personalize(body, person, team);
    const cleanSubject = personalize(subjectDraft, person, team).replace(/\s+/g, " ").slice(0, 300);
    const sent = await sendClientEmail(supabase, {
      clientId: String(client.id),
      kind: "manual",
      templateKey: WELCOME_EMAIL_KEY,
      to: [person.email],
      subject: cleanSubject,
      text: withoutBoxMarks(text),
      html: plainEmailHtml(text),
    });
    lines.push({
      email: person.email,
      role: person.role,
      outcome: sent.ok ? "sent" : "failed",
      detail: sent.ok ? null : sent.reason,
    });
    if (sent.ok && person.viewerId) {
      await supabase
        .from("client_viewers")
        .update({ welcome_sent_at: new Date().toISOString() })
        .eq("id", person.viewerId);
    }
  }

  revalidatePath(`/admin/clients/${client.id}`);
  revalidatePath("/admin");
  return { ok: true, lines };
}
