"use server";

import { revalidatePath } from "next/cache";
import { removeClientViewer } from "@/app/admin/viewer-actions";
import { getAuthContext } from "@/lib/auth";
import { isClaudeConfigured } from "@/lib/anthropic";
import { plainEmailHtml, withoutBoxMarks } from "@/lib/email-html";
import { sendClientEmail } from "@/lib/email-log";
import { loadEmailSettings } from "@/lib/email-settings";
import { VIEWER_WELCOME_KEY } from "@/lib/email-templates";
import { isServiceRoleConfigured } from "@/lib/env";
import { readMandates } from "@/lib/fdb/mandates";
import { DEDICATED_MIGRATION_MISSING, isBoxesColumnError, readBoxes } from "@/lib/match/dedicated";
import { updatePublishedDedicated } from "@/lib/match/portal-list-server";
import { formatDate } from "@/lib/format";
import { shareEmail, shareEmailProblem } from "@/lib/match-only";
import { buildProfileFromFiles, loadMatchOnlyClient, type BuiltFrom } from "@/lib/match-only-server";
import { PORTAL_HOST } from "@/lib/portal-url";
import { createServiceClient } from "@/lib/supabase/admin";
import { createViewerLogin, getViewer, issueViewerSetupLink, listClientViewers, type ClientViewer } from "@/lib/viewers";
import { dropViewerRows, loginKind } from "@/lib/viewer-logins";
import { TEAM_MAX, cleanTeam, type TeamPersonInput } from "@/lib/welcome-team";

// The Matching Only client page (lib/match-only.ts).

async function openClient(clientId: string) {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") {
    return { ok: false as const, error: "You do not have permission to do that." };
  }
  if (!isServiceRoleConfigured()) {
    return { ok: false as const, error: "Service role key is not configured." };
  }
  if (!/^[0-9a-f-]{36}$/i.test(String(clientId ?? ""))) return { ok: false as const, error: "Unknown client." };
  const supabase = createServiceClient();
  const loaded = await loadMatchOnlyClient(supabase, clientId);
  if (!loaded.ok) return loaded;
  return { ok: true as const, supabase, client: loaded.client, actor: user.email ?? null };
}

/** Build Profile: AI reads the files and the website and saves the company profile. */
export async function buildMatchOnlyProfile(
  clientId: string,
): Promise<{ ok: true; from: BuiltFrom } | { ok: false; error: string }> {
  const access = await openClient(clientId);
  if (!access.ok) return access;
  if (!isClaudeConfigured()) return { ok: false, error: "ANTHROPIC_API_KEY is not configured." };
  try {
    const built = await buildProfileFromFiles(access.supabase, access.client, access.actor);
    if (!built.ok) return built;
    revalidatePath(`/admin/clients/${clientId}`);
    revalidatePath(`/admin/clients/${clientId}/profile`);
    revalidatePath("/admin/matching");
    revalidatePath("/portal", "layout");
    return built;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "The profile could not be built." };
  }
}

/**
 * Saves the Mandate Match boxes, as the admin ticked them. Only the app's own
 * list is accepted. What is published doesn't change until
 * the next push, or Update Dedicated Funds on the Portal.
 */
export async function saveMandateBoxes(clientId: string, boxes: string[]): Promise<{ ok: true } | { ok: false; error: string }> {
  const access = await openClient(clientId);
  if (!access.ok) return access;
  const { labels, unknown } = readMandates(Array.isArray(boxes) ? boxes.map((item) => String(item ?? "")) : []);
  if (unknown.length > 0) return { ok: false, error: "One of the boxes is not on the list. Reload the page and try again." };
  const { error } = await access.supabase.from("clients").update({ mandate_boxes: labels }).eq("id", clientId);
  if (error) return { ok: false, error: isBoxesColumnError(error.message) ? DEDICATED_MIGRATION_MISSING : error.message };
  revalidatePath(`/admin/clients/${clientId}`);
  return { ok: true };
}

/** Replaces the Dedicated Funds the partner sees, and nothing else of the published match. */
export async function updateDedicatedOnPortal(clientId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const access = await openClient(clientId);
  if (!access.ok) return access;
  try {
    const updated = await updatePublishedDedicated(access.supabase, clientId, readBoxes(access.client));
    if (!updated.ok) return updated;
    revalidatePath(`/admin/clients/${clientId}`);
    revalidatePath("/portal", "layout");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "The Dedicated Funds could not be updated." };
  }
}

/** Saves the company name and the admin notes. */
export async function saveMatchOnlyDetails(
  clientId: string,
  input: { company_name: string; admin_notes: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const access = await openClient(clientId);
  if (!access.ok) return access;
  const company = String(input?.company_name ?? "").trim().slice(0, 200);
  const notes = String(input?.admin_notes ?? "").trim().slice(0, 20000);
  if (!company) return { ok: false, error: "The company name is required." };
  const { error } = await access.supabase
    .from("clients")
    .update({ company_name: company, admin_notes: notes || null })
    .eq("id", clientId);
  if (error) return { ok: false, error: error.message };
  revalidatePath("/admin", "layout");
  revalidatePath("/portal", "layout");
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Share With Partner: a view-only login (lib/viewers.ts) on this company's
// portal. The placeholder login stays as it is. Nothing is emailed until
// Rupert clicks Send Email on the draft.

export type SharedLink = {
  viewerId: string;
  firstName: string;
  email: string;
  setupUrl: string;
  expiresAt: string;
  subject: string;
  body: string;
};

type ShareResult = { ok: true; shared: SharedLink } | { ok: false; error: string };
type OpenClient = Extract<Awaited<ReturnType<typeof openClient>>, { ok: true }>;

async function sharedLink(
  access: OpenClient,
  person: { viewerId: string; firstName: string; email: string; url: string; expiresAt: string },
): Promise<SharedLink> {
  const { signature } = await loadEmailSettings(access.supabase);
  const email = shareEmail({
    firstName: person.firstName,
    company: String(access.client.company_name ?? ""),
    email: person.email,
    setupUrl: person.url,
    linkExpires: formatDate(person.expiresAt),
    portalHost: PORTAL_HOST,
    signature,
  });
  return {
    viewerId: person.viewerId,
    firstName: person.firstName,
    email: person.email,
    setupUrl: person.url,
    expiresAt: person.expiresAt,
    ...email,
  };
}

/**
 * A person who is no longer a viewer (they became a client with their own
 * portal, or their login is gone): the leftover row goes, their login is not
 * touched. Returns what to tell Rupert, or null while they are a viewer.
 */
async function dropStaleViewer(access: OpenClient, viewer: ClientViewer): Promise<{ ok: true; note: string | null } | { ok: false; error: string }> {
  const checked = await loginKind(access.supabase, viewer.id);
  if (!checked.ok) return checked;
  if (checked.kind === "viewer") return { ok: true, note: null };
  const dropped = await dropViewerRows(access.supabase, viewer.id);
  if (!dropped.ok) return dropped;
  revalidatePath(`/admin/clients/${viewer.clientId}`);
  return {
    ok: true,
    note:
      checked.kind === "gone"
        ? `${viewer.email} no longer has a login, so they are off this list. Add them again to share the matching.`
        : `${viewer.email} now has their own Rupert portal, so they are off this list. Their login was not changed.`,
  };
}

/** Remove Access: the partner's login is deleted, unless it has become their own portal. */
export async function removeSharedAccess(clientId: string, viewerId: string): Promise<{ ok: true; note?: string } | { ok: false; error: string }> {
  const access = await openClient(clientId);
  if (!access.ok) return access;
  const opened = await openViewer(access, viewerId);
  if (!opened.ok) return opened;
  const stale = await dropStaleViewer(access, opened.viewer);
  if (!stale.ok) return stale;
  if (stale.note) return { ok: true, note: stale.note };
  return removeClientViewer(viewerId);
}

/** This company's viewer: the id comes from the page, so it is checked against the client. */
async function openViewer(access: OpenClient, viewerId: string) {
  const found = await getViewer(access.supabase, String(viewerId));
  if (!found.ok) return found;
  if (!found.viewer || found.viewer.clientId !== String(access.client.id)) {
    return { ok: false as const, error: "This person no longer has access." };
  }
  return { ok: true as const, viewer: found.viewer };
}

/** Gives a partner their own login on this company's portal and returns their set-password link. */
export async function shareMatching(clientId: string, person: TeamPersonInput): Promise<ShareResult> {
  const access = await openClient(clientId);
  if (!access.ok) return access;
  const cleaned = cleanTeam("", [person]);
  if (!cleaned.ok) return cleaned;
  const [entry] = cleaned.team;
  if (!entry) return { ok: false, error: "Add their first name, last name and email." };
  const viewers = await listClientViewers(clientId);
  if (!viewers.ok) return viewers;
  if (viewers.viewers.length >= TEAM_MAX) {
    return { ok: false, error: `This matching is shared with ${TEAM_MAX} people already. Remove one first.` };
  }
  const created = await createViewerLogin(access.supabase, clientId, {
    firstName: entry.first_name,
    lastName: entry.last_name,
    email: entry.email,
  });
  if (!created.ok) return created;
  revalidatePath(`/admin/clients/${clientId}`);
  return { ok: true, shared: await sharedLink(access, { ...created, firstName: entry.first_name, email: entry.email }) };
}

/** Their link with its email draft: the current link while it works, otherwise a new one. */
export async function getShareLink(clientId: string, viewerId: string): Promise<ShareResult> {
  const access = await openClient(clientId);
  if (!access.ok) return access;
  const opened = await openViewer(access, viewerId);
  if (!opened.ok) return opened;
  const { viewer } = opened;
  const stale = await dropStaleViewer(access, viewer);
  if (!stale.ok) return stale;
  if (stale.note) return { ok: false, error: stale.note };
  let link: { url: string; expiresAt: string };
  if (viewer.access.status === "pending") {
    link = viewer.access;
  } else {
    const issued = await issueViewerSetupLink(access.supabase, viewer.id);
    if (!issued.ok) return issued;
    link = issued;
    revalidatePath(`/admin/clients/${clientId}`);
  }
  return {
    ok: true,
    shared: await sharedLink(access, { viewerId: viewer.id, firstName: viewer.firstName, email: viewer.email, url: link.url, expiresAt: link.expiresAt }),
  };
}

/** Sends the draft as Rupert edited it, to the address on the viewer's record, and logs it in the email history. */
export async function sendShareEmail(
  clientId: string,
  viewerId: string,
  subject: string,
  body: string,
): Promise<{ ok: true; to: string } | { ok: false; error: string }> {
  const access = await openClient(clientId);
  if (!access.ok) return access;
  const opened = await openViewer(access, viewerId);
  if (!opened.ok) return opened;
  const { viewer } = opened;
  const stale = await dropStaleViewer(access, viewer);
  if (!stale.ok) return stale;
  if (stale.note) return { ok: false, error: stale.note };
  const cleanSubject = String(subject ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  const text = String(body ?? "").trim().slice(0, 20000);
  const problem = shareEmailProblem(cleanSubject, text, viewer.access.status === "pending" ? viewer.access.url : null);
  if (problem) return { ok: false, error: problem };

  const sent = await sendClientEmail(access.supabase, {
    clientId,
    kind: "manual",
    templateKey: VIEWER_WELCOME_KEY,
    to: [viewer.email],
    subject: cleanSubject,
    text: withoutBoxMarks(text),
    html: plainEmailHtml(text),
  });
  if (!sent.ok) return { ok: false, error: sent.reason };
  await access.supabase.from("client_viewers").update({ welcome_sent_at: new Date().toISOString() }).eq("id", viewer.id);
  revalidatePath(`/admin/clients/${clientId}`);
  return { ok: true, to: viewer.email };
}
