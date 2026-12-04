import "server-only";
import { PORTAL_URL } from "@/lib/portal-url";
import type { RunMode, StepId } from "@/lib/outreach/readiness";

/**
 * Starts a Weekly Readiness run in its own request (it can take minutes: the verify step runs the
 * Web & Hunter Check), without waiting for it: the same pattern as kickPresend. The page refreshes
 * to show the steps as they are saved. Best effort: if it doesn't start, the button can be pressed
 * again, and the Saturday run covers the week anyway.
 */
export async function kickReadiness(options: { mode: Exclude<RunMode, "preflight" | "all">; clientId?: string | null; step?: StepId | null; weekStart: string }): Promise<boolean> {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const params = new URLSearchParams({ mode: options.mode, week: options.weekStart });
  if (options.clientId) params.set("client", options.clientId);
  if (options.step) params.set("step", options.step);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    await fetch(`${PORTAL_URL}/api/cron/readiness?${params.toString()}`, {
      headers: { authorization: `Bearer ${secret}` },
      signal: controller.signal,
      cache: "no-store",
    });
  } catch {
    // Aborted after the request went out (the run keeps going there), or it didn't start.
  } finally {
    clearTimeout(timer);
  }
  return true;
}
