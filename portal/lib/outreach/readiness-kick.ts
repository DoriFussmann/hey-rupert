import "server-only";
import { PORTAL_URL } from "@/lib/portal-url";

/**
 * Starts one chunk of a Weekly Readiness lead stage (Email verification 8, or Replacements 20) in its own request, without
 * waiting for it (the kickPresend pattern): a chunk can take minutes. The page polls and starts the
 * next chunk while the stage is incomplete. False: CRON_SECRET isn't set.
 */
export async function kickReadinessStage(options: { weekStart: string; step: number }): Promise<boolean> {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const params = new URLSearchParams({ week: options.weekStart, step: String(options.step) });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    await fetch(`${PORTAL_URL}/api/cron/readiness?${params.toString()}`, {
      headers: { authorization: `Bearer ${secret}` },
      signal: controller.signal,
      cache: "no-store",
    });
  } catch {
    // Aborted after the request went out (the chunk keeps going there), or it didn't start.
  } finally {
    clearTimeout(timer);
  }
  return true;
}
