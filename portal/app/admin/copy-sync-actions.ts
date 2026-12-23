"use server";

// Email Copy ↔ Instantly: check, import (the baseline) and the confirmed push. Admin only.

import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { checkCopySync, importCopyFromInstantly, lastCopySync, pushCopyToInstantly, type ContactRefresh, type CopyPushOutcome, type CopySyncRecord } from "@/lib/outreach/copy-sync-server";
import type { CopySyncState, ImportedCopy } from "@/lib/outreach/copy-sync";
import { createServiceClient } from "@/lib/supabase/admin";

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

/** Reads Instantly now and compares it with the published copy. Changes nothing in Instantly. When identical, the waiting contacts are brought to that copy. */
export async function checkCopySyncAction(clientId: string): Promise<Result<{ state: CopySyncState; note: string | null; contacts: ContactRefresh | null }>> {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const checked = await checkCopySync(access.supabase, clientId, access.actor, { refresh: true });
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
