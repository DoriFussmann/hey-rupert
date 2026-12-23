"use server";

// Email Copy ↔ Instantly: check, import (the baseline) and the confirmed push. Admin only.

import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { checkCopySync, importCopyFromInstantly, lastCopySync, pushCopyToInstantly, type ContactRefresh, type CopyPushOutcome, type CopySyncRecord } from "@/lib/outreach/copy-sync-server";
import type { CopySyncState, ImportedCopy } from "@/lib/outreach/copy-sync";
import { createServiceClient } from "@/lib/supabase/admin";
import { asSourceCopy } from "@/lib/outreach/source-copy";
import { rebuildAfterCopyConfirmed } from "@/lib/outreach/campaign-server";
import { loadSetupStep } from "@/lib/setup-server";
import { revalidatePath } from "next/cache";

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function requireAdmin(id: string) {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return { ok: false as const, error: "You do not have permission to do that." };
  if (!isServiceRoleConfigured()) return { ok: false as const, error: "Service role key is not configured." };
  if (!UUID.test(String(id))) return { ok: false as const, error: "Unknown record." };
  return { ok: true as const, supabase: createServiceClient(), actor: user.email ?? null };
}

/** The last stored check or push, without asking Instantly. */
export async function lastCopySyncAction(clientId: string): Promise<Result<{ record: CopySyncRecord | null }>> {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  return { ok: true, record: await lastCopySync(access.supabase, clientId) };
}

/**
 * Reads Instantly now and compares it with the emails in the admin's editor (`editor`, exactly as
 * shown). Changes nothing in Instantly. When they are also the client's portal version, identical,
 * and confirmed, the waiting contacts are brought to it.
 */
export async function checkCopySyncAction(clientId: string, editor: unknown): Promise<Result<{ state: CopySyncState; note: string | null; contacts: ContactRefresh | null }>> {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const copy = asSourceCopy(editor);
  const checked = await checkCopySync(access.supabase, clientId, access.actor, { refresh: true, editor: copy.groups.length ? copy : undefined });
  return checked.ok ? { ok: true, ...checked.value } : checked;
}

/** Instantly's current emails, as copy for the editor. Saves nothing; changes nothing in Instantly. */
export async function importCopyFromInstantlyAction(clientId: string): Promise<Result<{ imported: ImportedCopy }>> {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const imported = await importCopyFromInstantly(access.supabase, clientId, access.actor);
  return imported.ok ? { ok: true, imported: imported.value } : imported;
}

/** The confirmed push: writes the published copy into the client's Instantly campaigns. `token` is the preview's. */
export async function pushCopyToInstantlyAction(clientId: string, token: string): Promise<Result<{ outcome: CopyPushOutcome }>> {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  if (typeof token !== "string" || !/^[0-9a-f]{32}$/.test(token)) return { ok: false, error: "Check against Instantly first." };
  const pushed = await pushCopyToInstantly(access.supabase, clientId, token, access.actor);
  return pushed.ok ? { ok: true, outcome: pushed.value } : pushed;
}

/**
 * The client agreed to this version with Rupert outside the portal (a call, an email): records the
 * published version as confirmed, saying who recorded it, without asking the client to confirm again
 * (CEO, 2026-12-22). Only a version still waiting for the client, and only the one the admin saw.
 */
export async function recordCopyAgreedAction(clientId: string, version: number): Promise<Result<{ version: number }>> {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const loaded = await loadSetupStep(access.supabase, clientId, "email_copy");
  if (!loaded.ok) return loaded;
  const row = loaded.row;
  if (!row || row.version !== version) return { ok: false, error: "The email copy changed meanwhile. Refresh and try again." };
  if (row.status !== "with_client") return { ok: false, error: row.status === "confirmed" ? "This version is already confirmed." : "The client asked for changes or a question is open: answer it first." };
  const at = new Date().toISOString();
  const response = { decision: "confirmed" as const, note: "Agreed with Rupert directly. No confirmation needed.", item_notes: {}, item_labels: {}, version, at, by: "rupert" as const };
  const { data, error } = await access.supabase
    .from("setup_steps")
    .update({
      status: "confirmed",
      response,
      history: row.history.map((entry) => (entry.version === version ? { ...entry, response } : entry)),
      turn_since: at,
      completed_at: at,
      updated_at: at,
    })
    .eq("client_id", clientId)
    .eq("step", "email_copy")
    .eq("status", "with_client")
    .eq("version", version)
    .select("client_id");
  if (error) return { ok: false, error: error.message };
  if (!data || data.length === 0) return { ok: false, error: "The email copy changed meanwhile. Refresh and try again." };
  // As when the client confirms: a campaign built and not live yet is rebuilt from the new version.
  await rebuildAfterCopyConfirmed(access.supabase, clientId);
  revalidatePath(`/admin/clients/${clientId}`);
  revalidatePath("/portal/setup/email-copy");
  return { ok: true, version };
}
