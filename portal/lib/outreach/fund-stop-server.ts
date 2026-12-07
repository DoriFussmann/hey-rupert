import "server-only";
import type { createServiceClient } from "@/lib/supabase/admin";
import { stopsFund, testAddressId } from "@/lib/outreach/live";

// Fund-level stop: once a fund has really replied, none of its other contacts is added to the
// campaign (dripQueue skips them). Contacts already in Instantly are stopped by Instantly itself
// (the campaign's stop_for_company). Sends nothing and calls nothing outside the database.

type ServiceClient = ReturnType<typeof createServiceClient>;

/**
 * Sets or clears the stop on every contact of the fund, from the fund's replies as they stand now:
 * stopped while any real reply (not automatic, an investor's, not withheld by Rupert as someone
 * else's mail, not a test run's + address) has a label that stops the fund, or no label yet. Called when a reply arrives, when it is labelled, and when Rupert changes its label or withholds it.
 */
export async function syncFundStop(supabase: ServiceClient, clientId: string, firmId: string): Promise<void> {
  if (!clientId || !firmId) return;
  const { data: replies, error } = await supabase
    .from("outreach_replies")
    .select("label, received_at, lead_email, visibility")
    .eq("client_id", clientId)
    .eq("firm_id", firmId)
    .eq("auto_reply", false)
    .eq("not_investor", false)
    .order("received_at");
  // Unknown is not a reason to release a fund: leave things as they are.
  if (error) return;
  const stopping = (replies ?? []).filter(
    (reply) => reply.visibility !== "withheld" && !testAddressId(String(reply.lead_email ?? "")) && stopsFund(reply.label ? String(reply.label) : null),
  );
  if (stopping.length > 0) {
    await supabase.from("outreach_messages").update({ fund_stopped_at: String(stopping[0].received_at) }).eq("client_id", clientId).eq("firm_id", firmId).is("fund_stopped_at", null);
  } else {
    await supabase.from("outreach_messages").update({ fund_stopped_at: null }).eq("client_id", clientId).eq("firm_id", firmId).not("fund_stopped_at", "is", null);
  }
}
