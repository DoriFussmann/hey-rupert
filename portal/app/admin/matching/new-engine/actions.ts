"use server";

import { revalidatePath } from "next/cache";
import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { createServiceClient } from "@/lib/supabase/admin";
import {
  buildRun,
  confirmComparables,
  confirmDeals,
  loadRun,
  proposeComparables,
  researchDeals,
  saveProfile,
  setClientChoice,
  setEngine,
  startRun,
  type BuildSettings,
  type BuildSummary,
  type Engine,
  type ProposedDeal,
} from "@/lib/mx/server";
import type { RunProfile } from "@/lib/mx/profile";
import { syncTechEu } from "@/lib/mx/sources/techeu-server";
import type { ProposedComparable } from "@/lib/mx/research";

// The new matching engine's internal screens (admin only). Every step is
// confirmed by Rupert's team; confirming steps 2–3 writes their facts to the
// Funds Database through its flows, with this client as clientRef.

type Out = { ok: true; message: string } | { ok: false; error: string };

async function admin() {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return { ok: false as const, error: "You do not have permission to do that." };
  if (!isServiceRoleConfigured()) return { ok: false as const, error: "Service role key is not configured." };
  return { ok: true as const, supabase: createServiceClient(), actor: user.email ?? "admin" };
}

const PATH = "/admin/matching/new-engine";
const done = (message: string): Out => {
  revalidatePath(PATH);
  return { ok: true, message };
};

export async function setEngineAction(clientId: string, engine: Engine): Promise<Out> {
  const a = await admin();
  if (!a.ok) return a;
  if (engine === "new") return { ok: false, error: "Switching a client to the new engine waits for the backtest gate and the CEO's yes." };
  const r = await setEngine(a.supabase, clientId, engine, a.actor);
  return r.ok ? done(`Engine set to ${engine}.`) : r;
}

export async function startRunAction(clientId: string): Promise<Out> {
  const a = await admin();
  if (!a.ok) return a;
  const r = await startRun(a.supabase, clientId, a.actor);
  return r.ok ? done("Run started. Check the profile in Step 1.") : r;
}

export async function saveProfileAction(runId: string, json: string, confirm: boolean): Promise<Out> {
  const a = await admin();
  if (!a.ok) return a;
  let profile: RunProfile;
  try {
    profile = JSON.parse(json) as RunProfile;
  } catch {
    return { ok: false, error: "The profile is not valid JSON." };
  }
  const r = await saveProfile(a.supabase, runId, profile, a.actor, confirm);
  return r.ok ? done(confirm ? "Profile confirmed." : "Profile saved as a draft. Step 1 is not confirmed yet.") : r;
}

export async function proposeComparablesAction(runId: string): Promise<Out> {
  const a = await admin();
  if (!a.ok) return a;
  // A new proposal reopens Step 2; once Step 3's rounds are in the Funds Database the comparables are fixed for this run.
  const run = await loadRun(a.supabase, runId);
  if (!run.ok) return run;
  if (run.value.steps["3"]?.status === "confirmed") return { ok: false, error: "Step 3 is confirmed, so this run's comparables are fixed. Start over to search again." };
  const r = await proposeComparables(a.supabase, runId, a.actor);
  return r.ok ? done(`${r.value.length} comparables proposed. Review them, then confirm.`) : r;
}

export async function confirmComparablesAction(runId: string, json: string): Promise<Out> {
  const a = await admin();
  if (!a.ok) return a;
  let list: ProposedComparable[];
  try {
    list = JSON.parse(json) as ProposedComparable[];
  } catch {
    return { ok: false, error: "The comparables are not valid JSON." };
  }
  const r = await confirmComparables(a.supabase, runId, list, a.actor);
  return r.ok ? done(`Comparables confirmed: ${r.value.inDatabase} already in the database, ${r.value.new} new.`) : r;
}

export async function researchDealsAction(runId: string, limit: number): Promise<Out & { left?: number }> {
  const a = await admin();
  if (!a.ok) return a;
  const r = await researchDeals(a.supabase, runId, a.actor, { limit: limit > 0 ? limit : undefined });
  if (!r.ok) return r;
  revalidatePath(PATH);
  return {
    ok: true,
    left: r.value.left,
    message: `${r.value.researched} companies researched, ${r.value.left} left · ${r.value.proposed.length} rounds proposed · $${r.value.usd.toFixed(2)} so far.${r.value.failed.length ? ` Failed: ${r.value.failed.join("; ")}` : ""}`,
  };
}

export async function confirmDealsAction(runId: string, json: string): Promise<Out> {
  const a = await admin();
  if (!a.ok) return a;
  let deals: ProposedDeal[];
  try {
    deals = JSON.parse(json) as ProposedDeal[];
  } catch {
    return { ok: false, error: "The deals are not valid JSON." };
  }
  const r = await confirmDeals(a.supabase, runId, deals, a.actor);
  if (!r.ok) return r;
  const notes = r.value.notes.length ? ` Notes: ${r.value.notes.slice(0, 5).join("; ")}${r.value.notes.length > 5 ? ` (and ${r.value.notes.length - 5} more)` : ""}` : "";
  // Rounds were sent and none was added: the step stays open.
  if (r.value.batches === 0 && deals.length > 0) {
    revalidatePath(PATH);
    return { ok: false, error: `None of the ${deals.length} rounds could be added, so Step 3 is still open. Fix or untick them, then confirm again.${notes}` };
  }
  // Rounds were staged but the publish did not go through: the step stays open, and confirming again retries it.
  if (r.value.batches > 0 && !r.value.version) {
    revalidatePath(PATH);
    return { ok: false, error: `${r.value.batches} rounds were staged but not published, so Step 3 is still open. Press Confirm Rounds again to retry.${notes}` };
  }
  return done(r.value.batches ? `Rounds confirmed: ${r.value.batches} added to the Funds Database, published as v${r.value.version}.${notes}` : `Rounds confirmed: nothing new to add to the Funds Database.${notes}`);
}

const sizeText = (s: BuildSummary) => `${s.counts.onList} funds, ${s.size.all.sendingDays} sending days (about ${s.size.all.months} months)`;

async function readyToBuild(a: { supabase: ReturnType<typeof createServiceClient> }, runId: string): Promise<Out | null> {
  // The list is built from the confirmed comparables' rounds: before Step 3 it would be empty or partial.
  const run = await loadRun(a.supabase, runId);
  if (!run.ok) return run;
  for (const step of ["1", "2", "3"] as const) {
    if (run.value.steps[step]?.status !== "confirmed") return { ok: false, error: `Confirm Step ${step} first.` };
  }
  return null;
}

/** Builds and saves the list and the plan with the planner's settings (absent = the run's last settings). */
export async function buildAction(runId: string, settings?: Partial<BuildSettings>): Promise<Out> {
  const a = await admin();
  if (!a.ok) return a;
  const refused = await readyToBuild(a, runId);
  if (refused) return refused;
  const r = await buildRun(a.supabase, runId, a.actor, { settings });
  return r.ok ? done(`List built: ${sizeText(r.value.summary)}, ${r.value.counts.removedConflicts} removed for conflicts.`) : r;
}

/** Recalculate: the same build with other settings, saving nothing. Answers how many funds and how long the client would be live. */
export async function previewBuildAction(runId: string, settings: Partial<BuildSettings>): Promise<{ ok: true; summary: BuildSummary } | { ok: false; error: string }> {
  const a = await admin();
  if (!a.ok) return a;
  const refused = await readyToBuild(a, runId);
  if (refused && !refused.ok) return refused;
  const r = await buildRun(a.supabase, runId, a.actor, { save: false, settings });
  return r.ok ? { ok: true, summary: r.value.summary } : r;
}

export async function clientChoiceAction(runId: string, firmId: string, choice: "bring_back" | "undo_bring_back" | "remove" | "undo_remove"): Promise<Out> {
  const a = await admin();
  if (!a.ok) return a;
  const map = { bring_back: { broughtBack: true }, undo_bring_back: { broughtBack: false }, remove: { removed: true }, undo_remove: { removed: false } } as const;
  const r = await setClientChoice(a.supabase, runId, firmId, map[choice], a.actor);
  return r.ok ? done("Updated; list and plan rebuilt.") : r;
}

export async function syncTecheuAction(): Promise<Out & { done?: boolean; waitSeconds?: number }> {
  const a = await admin();
  if (!a.ok) return a;
  const r = await syncTechEu(a.supabase);
  if (!r.ok) return r;
  revalidatePath(PATH);
  const total = r.value.total.toLocaleString("en-US");
  if (r.value.done) return { ok: true, message: `Tech.eu: up to date, ${total} rounds in the copy.`, done: true };
  if (r.value.waitSeconds) return { ok: true, message: `Tech.eu: ${total} rounds so far. Waiting ${r.value.waitSeconds}s for Tech.eu's rate limit, then carrying on…`, waitSeconds: r.value.waitSeconds };
  return { ok: true, message: `Tech.eu: ${total} rounds so far, carrying on…` };
}
