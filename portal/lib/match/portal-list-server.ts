import "server-only";
import {
  PUSHED_BOXES_KEY,
  PUSHED_ROSTER_KEY,
  dedicatedFunds,
  partnerDedicated,
  pushedRoster,
  withDedicated,
  type PartnerDedicatedFund,
  type RosterFirm,
} from "@/lib/match/dedicated";
import { loadDedicated } from "@/lib/match/dedicated-server";
import { FINALIZED_WITH_PLAN, hasPlanStep } from "@/lib/match/summary/partner";
import { asInvestorList, asInvestorListDraft, investorListForClient } from "@/lib/setup";
import { loadSetupStep, nowIso, setupTableError } from "@/lib/setup-server";
import type { createServiceClient } from "@/lib/supabase/admin";

type ServiceClient = ReturnType<typeof createServiceClient>;
type Result = { ok: true } | { ok: false; error: string };

/**
 * Matching Only: the summaries Push to Client just saved as the draft go on
 * the company's portal at once, with no email (summary/partner.ts builds them
 * from the roster alone). A real client's wait for Push to Client Portal & Send, which needs a
 * confirmed narrative these clients never have. "published": it is theirs to
 * read, and there is nothing to confirm. The Dedicated Funds are frozen with
 * them; the boxes they came from stay on the draft, which only Rupert reads.
 */
export async function publishPushedSummaries(
  supabase: ServiceClient,
  clientId: string,
  mandates: { boxes: string[]; roster: RosterFirm[]; dedicated: PartnerDedicatedFund[] | null },
): Promise<Result> {
  const loaded = await loadSetupStep(supabase, clientId, "investor_list");
  if (!loaded.ok) return loaded;
  const row = loaded.row;
  const draft = asInvestorListDraft(row?.draft);
  const summaries = draft.summaries;
  if (!row || !summaries) return { ok: false, error: "The matching was not pushed. Try again." };

  // Finalized before the match was the roster alone: it holds a campaign plan.
  if (hasPlanStep(summaries.matching)) {
    return { ok: false, error: FINALIZED_WITH_PLAN };
  }

  const at = nowIso();
  const version = row.version + 1;
  const { data, error } = await supabase
    .from("setup_steps")
    .update({
      status: "published",
      draft: { ...((row.draft ?? {}) as Record<string, unknown>), [PUSHED_BOXES_KEY]: mandates.boxes, [PUSHED_ROSTER_KEY]: mandates.roster },
      published: { ...investorListForClient(draft), ...(mandates.dedicated ? { dedicated: mandates.dedicated } : {}) },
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

/**
 * Replaces only the Dedicated Funds of the published match, from the boxes as
 * they are saved now; the rest of what the partner sees, its version and its
 * date stay. It never reads the matching itself, so a reopened one is fine.
 */
export async function updatePublishedDedicated(supabase: ServiceClient, clientId: string, boxes: string[]): Promise<Result> {
  const loaded = await loadSetupStep(supabase, clientId, "investor_list");
  if (!loaded.ok) return loaded;
  const row = loaded.row;
  const summaries = asInvestorList(row?.published).summaries;
  if (!row || row.version === 0 || !summaries) return { ok: false, error: "There is no published match to update. Push it from Matching first." };
  const mandates = await loadDedicated(supabase, clientId, boxes);
  if (!mandates.ok) return mandates;
  const group = partnerDedicated(dedicatedFunds(mandates.value.firms, boxes, pushedRoster(row.draft, summaries)));

  // Only onto the row that was read: a push in between wins.
  const { data, error } = await supabase
    .from("setup_steps")
    .update({
      draft: { ...((row.draft ?? {}) as Record<string, unknown>), [PUSHED_BOXES_KEY]: boxes },
      published: withDedicated(row.published, group),
      updated_at: nowIso(),
    })
    .eq("client_id", clientId)
    .eq("step", "investor_list")
    .eq("version", row.version)
    .eq("updated_at", row.updated_at)
    .select("client_id");
  if (error) return { ok: false, error: setupTableError(error.message, error.code) };
  if (!data || data.length === 0) return { ok: false, error: "The match changed meanwhile. Refresh and try again." };
  return { ok: true };
}
