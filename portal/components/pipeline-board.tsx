import Link from "next/link";
import type { PipelineStage } from "@/lib/outreach/live";
import type { ClientFund } from "@/lib/outreach/replies-server";

// The Engagement Tracker: where each fund stands, one table under the other, with a tier filter.
// Shown on the Live Campaign page. Each table is a panel, closed until clicked. Replied holds every fund that answered, passes included, with
// what it said; funds whose emails are only queued are not shown.

const TABLES: { id: string; label: string; hint: string; stages: PipelineStage[] }[] = [
  { id: "contacted", label: "Contacted", hint: "Emailed, no answer yet.", stages: ["contacted"] },
  { id: "replied", label: "Replied", hint: "Answered, with what they said.", stages: ["replied", "passed"] },
  { id: "meeting", label: "Meeting Booked", hint: "A meeting is on the calendar.", stages: ["meeting"] },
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
            <Link prefetch={false}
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
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-sm">
        {TABLES.map((table) => {
          const items = funds.filter((fund) => table.stages.includes(fund.stage)).sort((a, b) => a.fund.localeCompare(b.fund));
          const answered = table.id === "replied";
          return (
            <details key={table.id} aria-label={table.label} className="group min-w-0 overflow-hidden rounded-card border border-border bg-surface">
              <summary className="flex cursor-pointer list-none flex-wrap items-baseline gap-sm px-md py-sm transition-colors duration-hover hover:bg-background [&::-webkit-details-marker]:hidden">
                <span aria-hidden className="w-[10px] text-[10px] text-muted transition-transform duration-hover group-open:rotate-90">▸</span>
                <h2 className="text-h4">{table.label}</h2>
                <span className="font-mono text-mono text-muted">{items.length}</span>
                <span className="text-body-sm text-muted">{table.hint}</span>
              </summary>
              <div className="border-t border-border">
              {items.length === 0 ? (
                <p className="px-md py-md text-body-sm text-muted">None yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-body-sm">
                    <thead>
                      <tr className="bg-background text-label uppercase tracking-label text-muted">
                        <th scope="col" className="px-md py-xs font-medium">Fund</th>
                        {answered ? <th scope="col" className="px-md py-xs font-medium">Their Answer</th> : null}
                        <th scope="col" className="px-md py-xs font-medium">Investors</th>
                        <th scope="col" className="px-md py-xs font-medium">Tier</th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((fund) => (
                        <tr key={fund.firm_id} className="border-t border-border">
                          <td className="px-md py-sm text-heading">{fund.fund}</td>
                          {answered ? <td className="px-md py-sm text-heading">{fund.answer || "–"}</td> : null}
                          <td className="whitespace-nowrap px-md py-sm text-muted">{fund.contacts}</td>
                          <td className="whitespace-nowrap px-md py-sm text-muted">{TIER[fund.tier] ?? ""}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              </div>
            </details>
          );
        })}
      </div>
    </>
  );
}
