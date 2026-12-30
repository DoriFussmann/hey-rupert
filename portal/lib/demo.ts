// The demo client: one client row with a fully seeded, fake live campaign,
// shown to prospects on sales calls. Nothing ever acts on it. Two layers:
// lib/instantly.ts refuses every campaign id that starts with "demo-" before
// any network call, and every job, sender and list leaves the client out
// (lib/demo-server.ts). It is always also a test pilot with its emails paused
// (supabase/demo_client.sql). Pure module (server, browser and tests).

export const DEMO_LABEL = "Demo";

/** Every campaign id of the demo client starts with this. No Instantly campaign does (theirs are UUIDs). */
export const DEMO_CAMPAIGN_PREFIX = "demo-";

/** What an admin reads after pressing something that would send or call out for the demo client. */
export const DEMO_REFUSAL = "This is the demo client: nothing is sent.";

export const DEMO_CAMPAIGN_REFUSAL = "Demo campaign: nothing is sent to Instantly.";

/** What the client-facing portal says instead: a client never reads about a demo client. */
export const CLIENT_FAILURE = "Something went wrong. Nothing was changed; try again.";

/** A failure as a client may read it: neutral when it speaks of the demo client, else as it is. */
export function clientFailure(failure: { ok: false; error: string }): { ok: false; error: string } {
  return /\bdemo (client|campaign)\b/i.test(failure.error) ? { ok: false, error: CLIENT_FAILURE } : failure;
}

export function isDemoCampaignId(id: unknown): boolean {
  return typeof id === "string" && id.trim().toLowerCase().startsWith(DEMO_CAMPAIGN_PREFIX);
}

/**
 * True for the demo client's campaign row, by the ids it holds: tells it apart
 * when the client's own flag can't be read.
 */
export function isDemoCampaignRow(row: { instantly_campaign_id?: unknown; instantly_campaign_ids?: unknown; group_campaigns?: unknown } | null | undefined): boolean {
  if (!row) return false;
  const groups = row.group_campaigns && typeof row.group_campaigns === "object" ? Object.values(row.group_campaigns as Record<string, unknown>) : [];
  const ids = [
    row.instantly_campaign_id,
    ...(Array.isArray(row.instantly_campaign_ids) ? row.instantly_campaign_ids : []),
    ...groups.map((group) => (group && typeof group === "object" ? (group as { id?: unknown }).id : group)),
  ];
  return ids.some(isDemoCampaignId);
}

export function isDemoClient(row: { is_demo?: unknown } | null | undefined): boolean {
  return row?.is_demo === true;
}

/** True when a database error says the column added by demo_client.sql isn't there yet. */
export function isDemoColumnError(message: string, code?: string) {
  return code === "42703" || code === "PGRST204" || /is_demo.*(does not exist|schema cache)|(does not exist|could not find).*is_demo/i.test(message);
}

/** Runs a call about these campaigns, unless one of them is a demo campaign: then nothing runs. */
export async function unlessDemoCampaign<T>(ids: readonly unknown[], run: () => Promise<T>): Promise<T | { ok: false; error: string }> {
  return ids.some(isDemoCampaignId) ? { ok: false, error: DEMO_CAMPAIGN_REFUSAL } : run();
}
