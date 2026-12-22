import "server-only";
import {
  asInvestorListDraft,
  investorListForClient,
  type InvestorListPayload,
  type SetupStepState,
} from "@/lib/setup";
import { loadSetupStep, nowIso, setupTableError } from "@/lib/setup-server";
import type { createServiceClient } from "@/lib/supabase/admin";

type ServiceClient = ReturnType<typeof createServiceClient>;
type Result = { ok: true } | { ok: false; error: string };

/**
 * Publishes an investor list straight on the client's own portal, with no
 * email. For internal clients only: the Match Sandbox ("with_client", so the
 * client's review can be tried) and Matching Only clients ("published": it is
 * theirs to read, and there is nothing to confirm).
 */
export async function publishListOnPortal(
  supabase: ServiceClient,
  clientId: string,
  row: SetupStepState | null,
  list: InvestorListPayload,
  at: string,
  status: "with_client" | "published" = "with_client",
): Promise<Result> {
  const version = (row?.version ?? 0) + 1;
  const values = {
    client_id: clientId,
    step: "investor_list" as const,
    status,
    draft: list,
    published: list,
    version,
    published_at: at,
    response: null,
    history: [...(row?.history ?? []), { version, published_at: at, response: null }],
    turn_since: status === "with_client" ? at : null,
    completed_at: status === "published" ? at : null,
    client_viewed_at: null,
    updated_at: at,
  };

  if (row) {
    const { data, error } = await supabase
      .from("setup_steps")
      .update(values)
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
  const { error } = await supabase.from("setup_steps").insert(values);
  if (error) {
    return {
      ok: false,
      error:
        error.code === "23505"
          ? "This step changed meanwhile. Refresh and try again."
          : setupTableError(error.message, error.code),
    };
  }
  return { ok: true };
}

/**
 * Matching Only: the summaries Push to Client just saved as the draft go on
 * the company's portal at once. A real client's wait for Push to Client
 * Portal & Send, which needs a confirmed narrative these clients never have.
 */
export async function publishPushedSummaries(supabase: ServiceClient, clientId: string): Promise<Result> {
  const loaded = await loadSetupStep(supabase, clientId, "investor_list");
  if (!loaded.ok) return loaded;
  const draft = asInvestorListDraft(loaded.row?.draft);
  if (!draft.summaries) return { ok: false, error: "The matching was not pushed. Try again." };
  return publishListOnPortal(supabase, clientId, loaded.row, investorListForClient(draft), nowIso(), "published");
}
