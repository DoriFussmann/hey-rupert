"use server";

import { getAuthContext } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { isMonday, isStepId, lockMessage, type StepId } from "@/lib/outreach/readiness";
import { kickReadiness } from "@/lib/outreach/readiness-kick";
import { readinessRunInProgress } from "@/lib/outreach/readiness-server";
import { createServiceClient } from "@/lib/supabase/admin";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The Weekly Readiness buttons: Run check (recheck) and Re-do one step for one client. Starts the
 * run in its own request and returns at once; the page refreshes to show it. Refused while another
 * run holds the lock (started under 15 minutes ago, not finished).
 */
export async function startReadinessRun(input: { kind: "recheck" | "step"; weekStart: string; clientId?: string | null; step?: StepId | null }): Promise<{ ok: true } | { ok: false; error: string }> {
  const { user, role } = await getAuthContext();
  if (!user || role !== "admin") return { ok: false, error: "You do not have permission to do that." };
  if (!isServiceRoleConfigured()) return { ok: false, error: "Service role key is not configured." };
  if (!isMonday(String(input.weekStart))) return { ok: false, error: "Unknown week." };
  if (input.clientId && !UUID.test(String(input.clientId))) return { ok: false, error: "Unknown client." };
  if (input.kind === "step" && !isStepId(input.step)) return { ok: false, error: "Unknown step." };
  if (!["recheck", "step"].includes(input.kind)) return { ok: false, error: "Unknown run." };
  const busy = await readinessRunInProgress(createServiceClient());
  if (busy) return { ok: false, error: lockMessage(busy) };
  const started = await kickReadiness({
    mode: input.kind,
    weekStart: input.weekStart,
    clientId: input.clientId ?? null,
    step: input.kind === "step" ? (input.step as StepId) : null,
  });
  return started ? { ok: true } : { ok: false, error: "CRON_SECRET is not configured, so the run can't be started." };
}
