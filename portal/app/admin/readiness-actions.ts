"use server";

import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { isMonday } from "@/lib/outreach/readiness";
import { isStepNo, stageOf } from "@/lib/outreach/readiness-flow";
import { kickReadinessStage } from "@/lib/outreach/readiness-kick";
import { confirmGuidedStep, holdClient, readinessRunInProgress, runGuidedStep, type ActionResult } from "@/lib/outreach/readiness-server";
import { createServiceClient } from "@/lib/supabase/admin";

// The guided Weekly Readiness page's buttons. Every check of order and state is on the server
// (readiness-server.ts), not only in the page.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function guard(weekStart: unknown) {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return { ok: false as const, error: "You do not have permission to do that." };
  if (!isServiceRoleConfigured()) return { ok: false as const, error: "Service role key is not configured." };
  if (!isMonday(String(weekStart))) return { ok: false as const, error: "Unknown week." };
  return { ok: true as const, supabase: createServiceClient(), by: user.email ?? null };
}

/** Run or re-do a step. A lead stage starts its first chunk at once. */
export async function runStepAction(weekStart: string, n: number): Promise<ActionResult> {
  const g = await guard(weekStart);
  if (!g.ok) return g;
  if (!isStepNo(n)) return { ok: false, error: "Unknown step." };
  const res = await runGuidedStep(g.supabase, { weekStart, n, by: g.by });
  if (!res.ok || !stageOf(n)) return res;
  return (await kickReadinessStage({ weekStart, step: n })) ? { ok: true } : { ok: false, error: "CRON_SECRET is not configured, so the check can't start." };
}

/** The page asks for the next chunk while a lead stage is incomplete and nothing is running. */
export async function continueStageAction(weekStart: string, n: number): Promise<ActionResult> {
  const g = await guard(weekStart);
  if (!g.ok) return g;
  if (!stageOf(n)) return { ok: false, error: "Not a lead stage." };
  if (await readinessRunInProgress(g.supabase)) return { ok: true };
  return (await kickReadinessStage({ weekStart, step: n })) ? { ok: true } : { ok: false, error: "CRON_SECRET is not configured, so the check can't continue." };
}

export async function confirmStepAction(weekStart: string, n: number): Promise<ActionResult> {
  const g = await guard(weekStart);
  if (!g.ok) return g;
  if (!isStepNo(n)) return { ok: false, error: "Unknown step." };
  return confirmGuidedStep(g.supabase, { weekStart, n, by: g.by });
}

export async function holdClientAction(weekStart: string, clientId: string, hold: boolean): Promise<ActionResult> {
  const g = await guard(weekStart);
  if (!g.ok) return g;
  if (!UUID.test(String(clientId))) return { ok: false, error: "Unknown client." };
  return holdClient(g.supabase, { weekStart, clientId, hold: Boolean(hold) });
}
