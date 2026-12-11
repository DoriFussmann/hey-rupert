"use server";

import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { EASTERN, localDate } from "@/lib/outreach/live";
import { allowedWeeks, isStepNo, REPLACE_STEP, VERIFY_STEP } from "@/lib/outreach/readiness-flow";
import { kickReadinessStage } from "@/lib/outreach/readiness-kick";
import { acceptShortfall, confirmGuidedStep, holdClient, nightlyGate, readinessRunInProgress, runGuidedStep, setDayChoice, startOver, syncLoaded, type ActionResult } from "@/lib/outreach/readiness-server";
import { createServiceClient } from "@/lib/supabase/admin";

// The guided Weekly Readiness page's buttons. Every check of order and state is on the server
// (readiness-server.ts), not only in the page.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function guard(weekStart: unknown) {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return { ok: false as const, error: "You do not have permission to do that." };
  if (!isServiceRoleConfigured()) return { ok: false as const, error: "Service role key is not configured." };
  // Only the weeks the page offers: this week (on a weekday), next week and the week after.
  if (!allowedWeeks(localDate(Date.now(), EASTERN)).choices.some((c) => c.weekStart === weekStart)) return { ok: false as const, error: "That week can't be worked on now." };
  return { ok: true as const, supabase: createServiceClient(), by: user.email ?? null };
}

/** Run or re-do a step. A lead stage starts its first chunk at once. */
export async function runStepAction(weekStart: string, n: number): Promise<ActionResult> {
  const g = await guard(weekStart);
  if (!g.ok) return g;
  if (!isStepNo(n)) return { ok: false, error: "Unknown step." };
  const res = await runGuidedStep(g.supabase, { weekStart: weekStart, n, by: g.by });
  if (!res.ok || (n !== VERIFY_STEP && n !== REPLACE_STEP)) return res;
  return (await kickReadinessStage({ weekStart, step: n })) ? res : { ok: false, error: "CRON_SECRET is not configured, so the check can't start." };
}

/**
 * The page asks for the next chunk while a lead stage is incomplete and nothing is running. During
 * the nightly check's window it is told when to try again (`retryAt`), and waits.
 */
export async function continueStageAction(weekStart: string, n: number): Promise<ActionResult | { ok: false; error: string; retryAt: number }> {
  const g = await guard(weekStart);
  if (!g.ok) return g;
  if (![VERIFY_STEP, 9, 10, REPLACE_STEP].includes(n)) return { ok: false, error: "Not Email verification or Replacements." };
  const night = await nightlyGate(g.supabase);
  if (night) return { ok: false, error: night.reason, retryAt: night.retryAt };
  if (await readinessRunInProgress(g.supabase)) return { ok: true };
  return (await kickReadinessStage({ weekStart, step: n === REPLACE_STEP ? REPLACE_STEP : VERIFY_STEP })) ? { ok: true } : { ok: false, error: "CRON_SECRET is not configured, so the check can't continue." };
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

/** Step 6: accept a client's lead shortfall for the week (with a reason), or undo it. */
export async function acceptShortfallAction(weekStart: string, clientId: string, accept: boolean, reason?: string): Promise<ActionResult> {
  const g = await guard(weekStart);
  if (!g.ok) return g;
  if (!UUID.test(String(clientId))) return { ok: false, error: "Unknown client." };
  return acceptShortfall(g.supabase, { weekStart, clientId, accept: Boolean(accept), reason: typeof reason === "string" ? reason : undefined, by: g.by });
}

/** Step 3: check or uncheck one client's day (stored; applies to sending only once step 3 is confirmed). */
export async function setDayChoiceAction(weekStart: string, clientId: string, day: string, sending: boolean): Promise<ActionResult> {
  const g = await guard(weekStart);
  if (!g.ok) return g;
  if (!UUID.test(String(clientId))) return { ok: false, error: "Unknown client." };
  return setDayChoice(g.supabase, { weekStart, clientId, day: String(day), sending: Boolean(sending) });
}

/** Step 1: start the week over (refused once any client's week is pushed). */
export async function startOverAction(weekStart: string): Promise<ActionResult> {
  const g = await guard(weekStart);
  if (!g.ok) return g;
  return startOver(g.supabase, { weekStart });
}

/** Step 5: put the contacts Rupert counts as pushed but Instantly doesn't have back in the queue (the ids the admin saw). */
export async function syncLoadedAction(weekStart: string, clientId: string, ids: string[]): Promise<ActionResult> {
  const g = await guard(weekStart);
  if (!g.ok) return g;
  if (!UUID.test(String(clientId))) return { ok: false, error: "Unknown client." };
  const list = Array.isArray(ids) ? ids.map(String).filter((id) => UUID.test(id)) : [];
  if (!list.length) return { ok: false, error: "No contacts to sync." };
  return syncLoaded(g.supabase, { weekStart, clientId, ids: list, by: g.by });
}
