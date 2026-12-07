import "server-only";
import type { createServiceClient } from "@/lib/supabase/admin";
import { computeAnalytics, type AnalyticsRow } from "@/lib/outreach/analytics";
import { loadCampaignData, type CampaignData } from "@/lib/outreach/analytics-server";
import { hubFrom, totalRow, type HubRange } from "@/lib/outreach/war-room-analytics";

// The Analytics tab's data: every live client's campaign numbers for one period. Read-only.

type ServiceClient = ReturnType<typeof createServiceClient>;
type Row = Record<string, unknown>;

export type HubClient = { id: string; company: string; launchDay: string; row: AnalyticsRow; waiting: number };
export type HubAnalytics = { /** Every live client, loaded or not: the page's client links. */ live: { id: string; company: string }[]; clients: HubClient[]; total: AnalyticsRow; errors: string[] };

/** Live clients (not archived, not the test pilot), by name. */
export async function liveClients(supabase: ServiceClient, errors: string[] = []): Promise<{ id: string; company: string }[]> {
  const [clients, campaigns] = await Promise.all([
    supabase.from("clients").select("id, company_name, archived_at, is_test_pilot").is("archived_at", null),
    supabase.from("outreach_campaigns").select("client_id, live_at"),
  ]);
  for (const res of [clients, campaigns]) if (res.error) errors.push(res.error.message);
  const live = new Set(((campaigns.data ?? []) as Row[]).filter((c) => c.live_at).map((c) => String(c.client_id)));
  return ((clients.data ?? []) as Row[])
    .filter((c) => !c.is_test_pilot && live.has(String(c.id)))
    .map((c) => ({ id: String(c.id), company: String(c.company_name ?? "Client") }))
    .sort((a, b) => a.company.localeCompare(b.company));
}

function rowFor(data: CampaignData, range: HubRange, name: string): AnalyticsRow {
  const from = hubFrom(range, data.today);
  const totals = computeAnalytics({ messages: data.messages, events: data.events, replies: data.replies, timeZone: data.settings.timezone, period: { from, to: from ? data.today : null }, days: [] }).totals;
  return { ...totals, name };
}

export async function loadHubAnalytics(supabase: ServiceClient, range: HubRange): Promise<HubAnalytics> {
  const errors: string[] = [];
  const live = await liveClients(supabase, errors);
  const loaded = await Promise.all(
    live.map(async (c) => {
      const data = await loadCampaignData(supabase, c.id);
      if (!data.ok) {
        errors.push(`${c.company}: ${data.error}`);
        return null;
      }
      if (!data.value) return null;
      const client: HubClient = {
        id: c.id,
        company: c.company,
        launchDay: data.value.launchDay,
        row: rowFor(data.value, range, c.company),
        waiting: data.value.replies.filter((r) => r.visibility === "pending" && !r.auto).length,
      };
      return client;
    }),
  );
  const clients = loaded.filter((c): c is HubClient => c !== null);
  return { live, clients, total: totalRow(clients.map((c) => c.row)), errors };
}
