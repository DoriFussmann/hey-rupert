import Link from "next/link";
import { StatusBadge } from "@/components/status-badge";
import type { PipelineStage } from "@/lib/outreach/live";
import type { ClientFund } from "@/lib/outreach/replies-server";

// The Engagement Tracker: where each fund stands, with a tier filter. Shown on the Live Campaign page.

const columns: { status: PipelineStage; label: string }[] = [
  { status: "queued", label: "Queued" },
  { status: "contacted", label: "Contacted" },
  { status: "replied", label: "Replied" },
  { status: "meeting", label: "Meeting" },
  { status: "passed", label: "Passed" },
];

const TIER: Record<number, string> = { 1: "Core", 2: "Sphere", 3: "Tier 3", 4: "Tier 4" };

const FILTERS = [
  { tier: null, label: "All tiers" },
  { tier: 1, label: "Core" },
  { tier: 2, label: "Sphere" },
  { tier: 3, label: "Tier 3" },
  { tier: 4, label: "Tier 4" },
];

export function PipelineBoard({
  funds: all,
  tier,
  basePath,
}: {
  funds: ClientFund[];
  tier: number | null;
  /** May already carry a query string (e.g. "/portal/live-campaign?view=tracker"). */
  basePath: string;
}) {
  const funds = tier ? all.filter((fund) => fund.tier === tier) : all;
  const join = basePath.includes("?") ? "&" : "?";
  return (
    <>
      <nav aria-label="Tier" className="mb-lg flex w-fit flex-wrap gap-xs rounded-card border border-border bg-surface p-xs">
        {FILTERS.map((f) => {
          const on = f.tier === tier;
          return (
            <Link
              key={f.label}
              href={f.tier ? `${basePath}${join}tier=${f.tier}` : basePath}
              aria-current={on ? "page" : undefined}
              className={`inline-flex min-h-[40px] items-center rounded-md px-md text-body-sm ${on ? "bg-heading text-white" : "text-secondary hover:text-heading"}`}
            >
              {f.label}
            </Link>
          );
        })}
      </nav>
      <div className="grid gap-md xl:grid-cols-3">
        {columns.map((column) => {
          const items = funds.filter((fund) => fund.stage === column.status);
          return (
            <section key={column.status} className="rounded-card border border-border bg-surface p-md">
              <div className="mb-md flex items-center justify-between gap-sm">
                <h2 className="text-h4">{column.label}</h2>
                <span className="font-mono text-mono text-muted">{items.length}</span>
              </div>
              <ul className="grid gap-sm">
                {items.length === 0 ? (
                  <li className="px-sm py-md text-body-sm text-muted">Empty</li>
                ) : (
                  items.map((fund) => (
                    <li key={fund.firm_id} className="rounded-md border border-border bg-background px-md py-md">
                      <p className="text-body-sm text-heading">{fund.fund}</p>
                      {fund.contacts ? <p className="mt-xs text-body-sm text-muted">{fund.contacts}</p> : null}
                      <div className="mt-sm flex items-center gap-sm">
                        <StatusBadge status={fund.stage} />
                        <span className="text-body-sm text-muted">{TIER[fund.tier] ?? ""}</span>
                      </div>
                    </li>
                  ))
                )}
              </ul>
            </section>
          );
        })}
      </div>
    </>
  );
}
