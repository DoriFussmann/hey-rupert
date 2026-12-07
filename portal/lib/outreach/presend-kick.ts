import "server-only";
import { PORTAL_URL } from "@/lib/portal-url";

/**
 * Starts the pre-send email check for one client in its own request (it takes minutes), without
 * waiting for it. Used when the client approves the launch, so the first batch is checked before
 * Rupert clicks Add Leads instead of waiting for the nightly run. `swap`: right after a bounce, the
 * check on the Swapped-in contact, then added today when the day allows. Best effort: the nightly
 * run and Check Next Batch still cover it if this doesn't start.
 */
export async function kickPresend(clientId: string, options: { swap?: boolean } = {}): Promise<void> {
  const secret = process.env.CRON_SECRET;
  if (!secret) return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    await fetch(`${PORTAL_URL}/api/cron/presend?client=${encodeURIComponent(clientId)}${options.swap ? "&swap=1" : ""}`, {
      headers: { authorization: `Bearer ${secret}` },
      signal: controller.signal,
      cache: "no-store",
    });
  } catch {
    // Aborted after the request went out (the check keeps running there), or it didn't start.
  } finally {
    clearTimeout(timer);
  }
}

/**
 * After a send or a bounce: checks, in its own request, whether the client's day has finished, and
 * if so emails Rupert its Day done summary (after a short wait, so a last bounce is in). Best effort:
 * the 5pm run sends any that didn't go.
 */
export async function kickDaySummary(clientId: string): Promise<void> {
  const secret = process.env.CRON_SECRET;
  if (!secret) return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    await fetch(`${PORTAL_URL}/api/cron/daily-summary?client=${encodeURIComponent(clientId)}`, {
      headers: { authorization: `Bearer ${secret}` },
      signal: controller.signal,
      cache: "no-store",
    });
  } catch {
    // Aborted after the request went out (it keeps running there), or it didn't start.
  } finally {
    clearTimeout(timer);
  }
}

/**
 * After a real investor reply is saved: labels it and drafts its brief (fund, contact, recommendation,
 * suggested answer) in its own request, since the research takes a minute or more. Best effort:
 * opening Replies in the admin drafts any that didn't start.
 */
export async function kickReplyBrief(replyId: string): Promise<void> {
  const secret = process.env.CRON_SECRET;
  if (!secret) return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    await fetch(`${PORTAL_URL}/api/cron/reply-brief?reply=${encodeURIComponent(replyId)}`, {
      headers: { authorization: `Bearer ${secret}` },
      signal: controller.signal,
      cache: "no-store",
    });
  } catch {
    // Aborted after the request went out (it keeps running there), or it didn't start.
  } finally {
    clearTimeout(timer);
  }
}
