"use server";

import { revalidatePath } from "next/cache";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { BUTTON_BUDGET_MS, confirmLookup, rejectLookup, resetMisses, runLinkedinLookup, type LookupRun } from "@/lib/linkedin/lookup-server";
import { createServiceClient } from "@/lib/supabase/admin";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function requireAdmin(...ids: string[]) {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return { ok: false as const, error: "You do not have permission to do that." };
  if (!isServiceRoleConfigured()) return { ok: false as const, error: "Service role key is not configured." };
  if (!ids.every((id) => UUID.test(String(id)))) return { ok: false as const, error: "Unknown record." };
  return { ok: true as const, supabase: createServiceClient() };
}

/** "Not them", on a profile found or a link to review. */
export async function rejectLinkedinProfile(clientId: string, id: string, url: string, from: "found" | "needs_review"): Promise<{ ok: true } | { ok: false; error: string }> {
  const access = await requireAdmin(clientId, id);
  if (!access.ok) return access;
  if (from !== "found" && from !== "needs_review") return { ok: false, error: "Unknown record." };
  const result = await rejectLookup(access.supabase, clientId, id, String(url), from);
  if (!result.ok) return result;
  revalidatePath(`/admin/clients/${clientId}`);
  return { ok: true };
}

/** "That is them": a link to review becomes the contact's profile. */
export async function confirmLinkedinProfile(clientId: string, id: string, url: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const access = await requireAdmin(clientId, id);
  if (!access.ok) return access;
  const result = await confirmLookup(access.supabase, clientId, id, String(url));
  if (!result.ok) return result;
  revalidatePath(`/admin/clients/${clientId}`);
  return { ok: true };
}

/** "Look again": the contacts not found are looked up again in the next run. */
export async function lookAgain(clientId: string): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  const result = await resetMisses(access.supabase, clientId);
  if (!result.ok) return result;
  revalidatePath(`/admin/clients/${clientId}`);
  return { ok: true, count: result.value };
}

/** "Run lookup now": one run of the nightly LinkedIn lookup, for this client only. Admin only; sends nothing. */
export async function runLinkedinLookupNow(clientId: string): Promise<{ ok: true; run: LookupRun } | { ok: false; error: string }> {
  const access = await requireAdmin(clientId);
  if (!access.ok) return access;
  try {
    const run = await runLinkedinLookup(access.supabase, { clientId, budgetMs: BUTTON_BUDGET_MS });
    if (!run.clients && !run.errors.length) return { ok: false, error: "This client is not on Signal+." };
    if (run.errors.length && !run.checked) return { ok: false, error: run.errors[0] };
    revalidatePath(`/admin/clients/${clientId}`);
    return { ok: true, run };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Something went wrong." };
  }
}
