import "server-only";
import { partnerSummary } from "@/lib/match/summary/partner";
import { asInvestorListDraft, investorListForClient } from "@/lib/setup";
import { loadSetupStep, nowIso, setupTableError } from "@/lib/setup-server";
import type { createServiceClient } from "@/lib/supabase/admin";

type ServiceClient = ReturnType<typeof createServiceClient>;
type Result = { ok: true } | { ok: false; error: string };

/**
 * Matching Only: the summaries Push to Client just saved as the draft go on
 * the company's portal at once, in the partner's wording, with no email. A
 * real client's wait for Push to Client Portal & Send, which needs a
 * confirmed narrative these clients never have. "published": it is theirs to
 * read, and there is nothing to confirm. The draft keeps the full summaries.
 */
export async function publishPushedSummaries(supabase: ServiceClient, clientId: string): Promise<Result> {
  const loaded = await loadSetupStep(supabase, clientId, "investor_list");
  if (!loaded.ok) return loaded;
  const row = loaded.row;
  const draft = asInvestorListDraft(row?.draft);
  const summaries = draft.summaries;
  if (!row || !summaries) return { ok: false, error: "The matching was not pushed. Try again." };

  const at = nowIso();
  const version = row.version + 1;
  const { data, error } = await supabase
    .from("setup_steps")
    .update({
      status: "published",
      published: investorListForClient({
        ...draft,
        summaries: {
          matching: partnerSummary(summaries.matching),
          landscape: summaries.landscape ? partnerSummary(summaries.landscape) : null,
          peers: summaries.peers ? partnerSummary(summaries.peers) : null,
        },
      }),
      version,
      published_at: at,
      response: null,
      history: [...row.history, { version, published_at: at, response: null }],
      turn_since: null,
      completed_at: at,
      client_viewed_at: null,
      updated_at: at,
    })
    .eq("client_id", clientId)
    .eq("step", "investor_list")
    .eq("version", row.version)
    .select("client_id");
  if (error) return { ok: false, error: setupTableError(error.message, error.code) };
  if (!data || data.length === 0) {
    return { ok: false, error: "This step changed meanwhile. Refresh and try again." };
  }
  return { ok: true };
}
