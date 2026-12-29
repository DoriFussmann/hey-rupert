import { speedLog } from "@/lib/speed-log";
import { EmptyState } from "@/components/empty-state";
import { AddClientButton } from "@/app/admin/add-client-panel";
import { ClientTable } from "@/app/admin/client-table";
import { Pipeline, pipelineClients } from "@/app/admin/pipeline";
import { EstimateScorecard } from "@/app/admin/estimate-scorecard";
import { listClients } from "@/lib/data";
import { isServiceRoleConfigured } from "@/lib/env";
import { prospectChoices } from "@/lib/prospects/prefill";
import { listProspects, type ProspectListItem } from "@/lib/prospects/server";
import { loadNudgeOverview } from "@/lib/nudge-server";
import type { PipelineItem } from "@/lib/pipeline/core";
import { loadEstimates, loadLinkedProspects, loadPipelineItems, loadWelcomeAccess, loadWelcomeLog } from "@/lib/pipeline/server";
import type { Estimate, ProspectFacts } from "@/lib/pipeline/estimate";
import { welcomeLines } from "@/lib/pipeline/welcome";
import { createServiceClient } from "@/lib/supabase/admin";

async function loadProspects(): Promise<{ prospects: ProspectListItem[]; error?: string }> {
  if (!isServiceRoleConfigured()) return { prospects: [] };
  const result = await listProspects(createServiceClient());
  return result.ok ? { prospects: result.prospects } : { prospects: [], error: result.error };
}

/** Notes and follow-ups. Before pipeline_items.sql is run the page still loads, with the reason shown. */
async function loadItems(): Promise<{ items: PipelineItem[]; error?: string }> {
  if (!isServiceRoleConfigured()) return { items: [] };
  const result = await loadPipelineItems(createServiceClient());
  return result.ok ? { items: result.items } : { items: [], error: result.error };
}

/** Conversion estimates. Before conversion_estimates.sql is run the page still loads, with the reason shown. */
async function loadConversionEstimates(): Promise<{ estimates: Estimate[]; prospects: ProspectFacts[]; error?: string }> {
  if (!isServiceRoleConfigured()) return { estimates: [], prospects: [] };
  const result = await loadEstimates(createServiceClient());
  return result.ok ? { estimates: result.estimates, prospects: result.prospects } : { estimates: [], prospects: [], error: result.error };
}

/** Prospects waiting on the Statement of Work or the Service Order: they get a Nudge button. */
async function loadNudgeable(): Promise<string[]> {
  if (!isServiceRoleConfigured()) return [];
  const result = await loadNudgeOverview(createServiceClient());
  if (!result.ok) return [];
  return result.clients
    .filter((client) => client.clientTurns.some((turn) => turn.key === "sow" || turn.key === "service_order"))
    .map((client) => client.id);
}

/** Clients whose campaign Rupert has paused (or the client stopped). A holiday pause lifts by itself and isn't counted. */
async function loadPaused(): Promise<string[]> {
  if (!isServiceRoleConfigured()) return [];
  const { data, error } = await createServiceClient().from("outreach_campaigns").select("client_id").not("paused_at", "is", null);
  if (error) return [];
  return (data ?? []).map((row) => String(row.client_id));
}

export default async function AdminClientsPage() {
  const started = Date.now();
  const [clients, prospects, nudgeable, pipeline, estimates, paused] = await Promise.all([listClients(), loadProspects(), loadNudgeable(), loadItems(), loadConversionEstimates(), loadPaused()]);
  const inPipeline = pipelineClients(clients).map((client) => client.id);
  // After the clients: only the prospects at Agreements (a clients row, not signed and paid) are asked about.
  let welcome: ReturnType<typeof welcomeLines> = {};
  let linked: Record<string, string> = {};
  if (isServiceRoleConfigured()) {
    const supabase = createServiceClient();
    const [log, access, links] = await Promise.all([loadWelcomeLog(supabase, inPipeline), loadWelcomeAccess(supabase, inPipeline), loadLinkedProspects(supabase, inPipeline)]);
    welcome = welcomeLines(log, access);
    linked = links;
  }
  speedLog("admin/clients-list", started);
  const addClient = <AddClientButton choices={prospectChoices(prospects.prospects, Date.now())} />;

  return (
    <>
      <h1 className="sr-only">Clients</h1>
      <ClientTable clients={clients} nudgeable={nudgeable} paused={paused} actions={addClient}>
        <Pipeline
          prospects={prospects.prospects}
          clients={clients}
          items={pipeline.items}
          nudgeable={nudgeable}
          welcome={welcome}
          linked={linked}
          prospectError={prospects.error}
          itemsError={pipeline.error}
          estimates={estimates.estimates}
          estimateProspects={estimates.prospects}
          estimatesError={estimates.error}
        />
        <EstimateScorecard
          estimates={estimates.estimates}
          estimateProspects={estimates.prospects}
          prospects={prospects.prospects}
          clients={clients}
          items={pipeline.items}
          error={estimates.error}
        />
      </ClientTable>
      {clients.length === 0 ? (
        <>
          <div className="mt-lg flex justify-end">{addClient}</div>
          <EmptyState title="No Clients Yet" description="New clients will appear here once they are added." />
        </>
      ) : null}
    </>
  );
}
