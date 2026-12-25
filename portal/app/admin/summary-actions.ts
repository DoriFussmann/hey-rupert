"use server";

import { waitUntil } from "@vercel/functions";
import { revalidatePath } from "next/cache";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { createServiceClient } from "@/lib/supabase/admin";
import { partnerDedicated, readBoxes, type PartnerDedicatedFund, type RosterFirm } from "@/lib/match/dedicated";
import { loadDedicated } from "@/lib/match/dedicated-server";
import { publishPushedSummaries } from "@/lib/match/portal-list-server";
import { FINALIZED_WITH_PLAN, hasPlanStep } from "@/lib/match/summary/partner";
import { prepareCarry } from "@/lib/fdb/carry-server";
import { SUMMARY_MIGRATION, currentFinalization, finalizeMatching, pushAllToClient, reopenMatching, type Finalization } from "@/lib/match/summary/server";

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

async function access(clientId: unknown) {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return { ok: false as const, error: "You do not have permission to do that." };
  if (!isServiceRoleConfigured()) return { ok: false as const, error: "Service role key is not configured." };
  if (typeof clientId !== "string" || !/^[0-9a-f-]{36}$/i.test(clientId)) return { ok: false as const, error: "Unknown client." };
  return { ok: true as const, supabase: createServiceClient(), email: user.email ?? null, clientId };
}

const fail = (err: unknown, fallback: string) => ({ ok: false as const, error: err instanceof Error ? err.message : fallback });

async function state(supabase: ReturnType<typeof createServiceClient>, clientId: string): Promise<Result<{ finalization: Finalization | null }>> {
  const fin = await currentFinalization(supabase, clientId);
  return fin.ok ? { ok: true, finalization: fin.value } : fin;
}

/** Whether the matching is finalized, with its summaries. Read only. */
export async function loadFinalization(clientId: string): Promise<Result<{ finalization: Finalization | null }>> {
  const a = await access(clientId);
  if (!a.ok) return a;
  try {
    const loaded = await state(a.supabase, a.clientId);
    // Before the tables exist nothing can be finalized: show the steps; Finalize reports the missing SQL.
    if (!loaded.ok && loaded.error === SUMMARY_MIGRATION) return { ok: true, finalization: null };
    return loaded;
  } catch (err) {
    return fail(err, "The summary did not load.");
  }
}

export async function finalizeTheMatching(clientId: string): Promise<Result<{ finalization: Finalization | null }>> {
  const a = await access(clientId);
  if (!a.ok) return a;
  try {
    const done = await finalizeMatching(a.supabase, a.clientId, a.email);
    if (!done.ok) return done;
    // What this matching found is filed for the Funds Database (its From Matching tab), after the reply.
    // It is only filed: looking up missing fields and sending stay with a person there.
    waitUntil(prepareCarry(a.supabase, a.clientId, a.email).catch(() => null));
    return await state(a.supabase, a.clientId);
  } catch (err) {
    return fail(err, "The matching was not finalized.");
  }
}

export async function reopenTheMatching(clientId: string): Promise<Result<{ finalization: Finalization | null }>> {
  const a = await access(clientId);
  if (!a.ok) return a;
  try {
    const done = await reopenMatching(a.supabase, a.clientId, a.email);
    if (!done.ok) return done;
    return await state(a.supabase, a.clientId);
  } catch (err) {
    return fail(err, "The matching was not reopened.");
  }
}

/**
 * Push to Client: both summaries go to the client's admin page (not the portal).
 * A Matching Only company has no step to send them from: they go on its portal, with no email.
 */
export async function pushSummariesToClient(clientId: string): Promise<Result<{ finalization: Finalization | null }>> {
  const a = await access(clientId);
  if (!a.ok) return a;
  try {
    const { data: client, error } = await a.supabase.from("clients").select("*").eq("id", a.clientId).maybeSingle();
    if (error) return { ok: false, error: error.message };
    const matchOnly = client?.is_match_only === true;
    const boxes = matchOnly ? readBoxes(client) : [];
    let dedicated: PartnerDedicatedFund[] | null = null;
    let roster: RosterFirm[] = [];
    if (matchOnly) {
      // Refused before anything is marked as pushed.
      const fin = await currentFinalization(a.supabase, a.clientId);
      if (!fin.ok) return fin;
      if (fin.value && hasPlanStep(fin.value.matching)) return { ok: false, error: FINALIZED_WITH_PLAN };
      const loaded = await loadDedicated(a.supabase, a.clientId, boxes);
      if (!loaded.ok) return loaded;
      dedicated = partnerDedicated(loaded.value.funds);
      roster = loaded.value.roster;
    }
    const done = await pushAllToClient(a.supabase, a.clientId, a.email);
    if (!done.ok) return done;
    if (matchOnly) {
      const published = await publishPushedSummaries(a.supabase, a.clientId, { boxes, roster, dedicated });
      if (!published.ok) return published;
      revalidatePath("/portal", "layout");
    }
    revalidatePath(`/admin/clients/${a.clientId}`);
    return await state(a.supabase, a.clientId);
  } catch (err) {
    return fail(err, "The summary was not pushed.");
  }
}
