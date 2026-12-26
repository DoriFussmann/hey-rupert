"use server";

import { revalidatePath } from "next/cache";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { BUTTON_BUDGET_MS, runLinkedinLookup, type LookupRun } from "@/lib/linkedin/lookup-server";
import { createServiceClient } from "@/lib/supabase/admin";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "Run lookup now": one run of the nightly LinkedIn lookup, for this client only. Admin only; sends nothing. */
export async function runLinkedinLookupNow(clientId: string): Promise<{ ok: true; run: LookupRun } | { ok: false; error: string }> {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return { ok: false, error: "You do not have permission to do that." };
  if (!isServiceRoleConfigured()) return { ok: false, error: "Service role key is not configured." };
  if (!UUID.test(String(clientId))) return { ok: false, error: "Unknown client." };
  try {
    const run = await runLinkedinLookup(createServiceClient(), { clientId, budgetMs: BUTTON_BUDGET_MS });
    if (!run.clients && !run.errors.length) return { ok: false, error: "This client is not on Signal+." };
    if (run.errors.length && !run.checked) return { ok: false, error: run.errors[0] };
    revalidatePath(`/admin/clients/${clientId}`);
    return { ok: true, run };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Something went wrong." };
  }
}
