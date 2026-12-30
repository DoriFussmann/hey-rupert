import { requireAdmin } from "@/lib/auth";
import { getAdminClient, listClients } from "@/lib/data";
import { isServiceRoleConfigured } from "@/lib/env";
import { findSandboxId } from "@/lib/match/sandbox-server";
import { DEMO_LABEL } from "@/lib/demo";
import { MATCH_ONLY_LABEL } from "@/lib/match-only";
import { asMatchTab } from "@/lib/match/shared";
import { createServiceClient } from "@/lib/supabase/admin";
import { ClientPicker } from "@/app/admin/matching/client-picker";
import { ClientMatching } from "@/app/admin/matching/client-matching";
import { TestClientTools } from "@/app/admin/matching/test-client-tools";
import { MatchingSteps } from "@/app/admin/matching/matching-steps";

// Running the match and saving the run happen in server actions here.
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const UUID = /^[0-9a-f-]{36}$/i;


const TIER_KEY = /^(core|sphere|tier3|tier4)$/;

export default async function MatchingPage({
  searchParams,
}: {
  searchParams: { client?: string; tab?: string; run?: string; tier?: string };
}) {
  await requireAdmin();
  const clientId = typeof searchParams.client === "string" && UUID.test(searchParams.client) ? searchParams.client : null;
  const runId = typeof searchParams.run === "string" && UUID.test(searchParams.run) ? searchParams.run : null;
  const [clients, picked, sandbox] = await Promise.all([
    listClients(),
    clientId ? getAdminClient(clientId) : Promise.resolve(null),
    isServiceRoleConfigured() ? findSandboxId(createServiceClient()) : Promise.resolve(null),
  ]);
  const testClientId = sandbox?.ok ? sandbox.value : null;
  const real = clients
    .filter((client) => !client.archived_at)
    .map((client) => ({ id: client.id, name: client.company_name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const matchOnly = new Set(clients.filter((client) => client.is_match_only).map((client) => client.id));
  const demo = new Set(clients.filter((client) => client.is_demo).map((client) => client.id));
  const named = real.map((client) => (demo.has(client.id) ? { ...client, name: `${client.name} (${DEMO_LABEL})` } : matchOnly.has(client.id) ? { ...client, name: `${client.name} (${MATCH_ONLY_LABEL})` } : client));
  const options = testClientId ? [...named, { id: testClientId, name: "Test client (Test Pilot)" }] : named;

  return (
    <>
      <header className="mb-lg flex flex-wrap items-center justify-between gap-md">
        <h1 className="text-h1 font-light">Matching</h1>
        <ClientPicker clients={options} selectedId={picked?.id ?? null} />
      </header>
      {clientId && !picked ? (
        <p role="alert" className="mb-md text-body-sm text-error">
          That client was not found.
        </p>
      ) : null}
      {picked?.is_match_sandbox || !testClientId ? (
        <section className="mb-lg rounded-card border border-border bg-surface px-lg py-md">
          <TestClientTools testClientId={testClientId} clients={real} />
        </section>
      ) : null}
      {picked ? (
        <div className="mb-xl">
          <MatchingSteps key={picked.id} clientId={picked.id} clientName={picked.company_name} matchOnly={picked.is_match_only === true} />
        </div>
      ) : null}
      {picked ? (
        <details open={Boolean(searchParams.tab || runId || searchParams.tier)} className="group/older mt-xl border-t border-border pt-md">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-md text-secondary hover:text-heading [&::-webkit-details-marker]:hidden">
            <span>
              <span className="text-h4 text-heading">Older Tools</span>
              <span className="ml-sm text-body-sm text-muted">The four-tier match, campaign plan, Verify Emails and run history, unchanged until the new flow replaces them.</span>
            </span>
            <span className="text-muted transition-transform duration-hover group-open/older:rotate-180">▾</span>
          </summary>
          <div className="mt-md">
        <ClientMatching
          key={picked.id}
          client={picked}
          tab={asMatchTab(searchParams.tab)}
          runId={runId}
          verifyTier={typeof searchParams.tier === "string" && TIER_KEY.test(searchParams.tier) ? searchParams.tier : null}
        />
          </div>
        </details>
      ) : null}
    </>
  );
}
