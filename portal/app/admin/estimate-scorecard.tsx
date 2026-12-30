import { ChevronDown } from "@/components/chevron";
import { panelTitle } from "@/app/admin/panel-title";
import { ScorecardBody } from "@/app/admin/pipeline-estimate";
import type { PipelineItem } from "@/lib/pipeline/core";
import { MIN_SCORED, peopleWithEstimates, scorecard, type ClientFacts, type Estimate, type PersonActivity, type ProspectFacts } from "@/lib/pipeline/estimate";
import type { ProspectListItem } from "@/lib/prospects/server";
import type { Client } from "@/lib/types";

const clientName = (client: Client) =>
  [client.first_name, client.last_name].filter(Boolean).join(" ") || client.founder_name || client.company_name || client.email || "Client";

/**
 * How Good Are My Estimates: the admin's conversion estimates against what
 * happened. Folded, closed by default, under Prospects.
 */
export function EstimateScorecard({
  estimates,
  estimateProspects,
  prospects,
  clients,
  items = [],
  error,
}: {
  estimates: Estimate[];
  /** The prospects the estimates were made on, archived and converted ones included. */
  estimateProspects: ProspectFacts[];
  /** The pipeline's prospects (no client yet). */
  prospects: ProspectListItem[];
  clients: Client[];
  /** The pipeline's notes and follow-ups: movement, and next steps still ahead. */
  items?: PipelineItem[];
  error?: string;
}) {
  // Test pilots, match sandboxes and the demo client are not sales.
  const clientFacts: ClientFacts[] = clients
    .filter((client) => !client.is_test_pilot && !client.is_match_sandbox && !client.is_demo)
    .map((client) => ({
      id: client.id,
      name: clientName(client),
      archived: Boolean(client.archived_at),
      service_order_agreed_at: client.service_order_agreed_at ?? null,
      payment_received_at: client.payment_received_at ?? null,
      linkSentAt: client.created_at ?? null,
      lastMovementAt: client.last_activity_at ?? client.created_at ?? null,
    }));
  const known = new Set(estimateProspects.map((p) => p.id));
  const prospectFacts: ProspectFacts[] = [
    ...estimateProspects,
    ...prospects
      .filter((p) => !known.has(p.id))
      .map((p) => ({ id: p.id, name: p.name || p.email, status: p.status, archived: Boolean(p.archived_at), clientId: p.client_id, lastMovementAt: p.updated_at ?? null })),
  ];
  // Notes, follow-ups and calls: what counts as movement, and whether a next step is still ahead.
  const activity: Record<string, PersonActivity> = {};
  const note = (key: string, patch: PersonActivity) => {
    const entry = (activity[key] ??= {});
    if (patch.last && (!entry.last || patch.last > entry.last)) entry.last = patch.last;
    if (patch.nextStepOn && (!entry.nextStepOn || patch.nextStepOn > entry.nextStepOn)) entry.nextStepOn = patch.nextStepOn;
  };
  for (const item of items) {
    const key = item.clientId ? `client:${item.clientId}` : `prospect:${item.prospectId}`;
    note(key, { last: item.createdAt, nextStepOn: item.kind === "follow_up" && !item.doneAt ? item.dueOn : null });
  }
  for (const p of prospects) {
    const call = p.nextCall?.start_time;
    if (call) note(`prospect:${p.id}`, { nextStepOn: call.slice(0, 10) });
  }
  const card = scorecard(peopleWithEstimates(estimates, prospectFacts, clientFacts, { now: new Date().toISOString(), activity }));

  return (
    <details className="group/score rounded-card border border-border bg-surface">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-sm px-lg py-sm transition-colors duration-hover hover:bg-background">
        <div className="flex flex-wrap items-baseline gap-x-md">
          <h2 className={panelTitle}>How Good Are My Estimates</h2>
          <p className="text-body-sm text-muted">
            {card.first.tooFew ? `${card.first.people} of ${MIN_SCORED} closed deals scored so far.` : `${card.first.people} closed deals scored.`} {card.coverage.withEstimate} of{" "}
            {card.coverage.open} in the pipeline have an estimate.
          </p>
        </div>
        <ChevronDown className="h-4 w-4 transition-transform duration-hover group-open/score:rotate-180" />
      </summary>
      <div className="border-t border-border px-lg py-md">
        {error ? <p className="text-body-sm text-error">{error}</p> : <ScorecardBody card={card} />}
      </div>
    </details>
  );
}
