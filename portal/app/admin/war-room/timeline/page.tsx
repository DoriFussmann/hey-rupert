import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { listClients } from "@/lib/data";
import { relationshipOf } from "@/lib/relationship";
import { formatDate, statusLabel } from "@/lib/format";
import {
  POST_KICKOFF_MILESTONES,
  buildTimeline,
  milestoneText,
} from "@/lib/timeline";

export default async function TimelinePage() {
  const clients = (await listClients()).filter((client) => !client.archived_at && !client.is_match_only && !client.is_demo && relationshipOf(client) !== "prospect");
  const now = new Date();

  const rows = clients
    .map((client) => ({ client, timeline: buildTimeline(client, now) }))
    .sort((a, b) => {
      // Kicked-off clients first, most recent kick-off first.
      if (a.timeline.kickoffAt && b.timeline.kickoffAt) {
        return b.timeline.kickoffAt.localeCompare(a.timeline.kickoffAt);
      }
      if (a.timeline.kickoffAt) return -1;
      if (b.timeline.kickoffAt) return 1;
      return a.client.company_name.localeCompare(b.client.company_name);
    });

  return (
    <>
      <PageHeader
        title="Timeline"
        description="Where every active client stands, counted from Day 1: the day the Service Order is signed and the Setup Fee is paid. Days are calendar days, Pacific time."
      />
      {rows.length === 0 ? (
        <p className="rounded-card border border-border bg-surface px-lg py-lg text-body-sm text-muted">
          No active clients yet.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-card border border-border bg-surface">
          <table className="w-full min-w-[900px] border-collapse text-left text-[13px] leading-snug">
            <thead>
              <tr className="whitespace-nowrap border-b border-border bg-background text-[11px] font-medium uppercase tracking-[0.06em] text-secondary">
                <th scope="col" className="px-md py-[7px] font-medium">Client</th>
                <th scope="col" className="px-md py-[7px] font-medium">Day 1</th>
                <th scope="col" className="px-md py-[7px] font-medium">Today</th>
                {POST_KICKOFF_MILESTONES.map((milestone) => (
                  <th
                    key={milestone.id}
                    scope="col"
                    title={milestone.label}
                    className="px-md py-[7px] font-medium"
                  >
                    {milestone.short}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ client, timeline }) => {
                const byId = new Map(
                  timeline.milestones.map((milestone) => [milestone.id, milestone]),
                );
                return (
                  <tr key={client.id} className="border-b border-border transition-colors duration-hover last:border-b-0 hover:bg-background/60">
                    <th scope="row" className="whitespace-nowrap px-md py-[7px] font-normal">
                      <Link prefetch={false}
                        href={`/admin/clients/${client.id}`}
                        className="font-medium text-heading no-underline hover:text-primary"
                      >
                        {client.company_name || client.founder_name}
                      </Link>
                      <span className="block text-[11px] text-muted">
                        {client.stage ? statusLabel(client.stage) : "—"}
                      </span>
                    </th>
                    {timeline.kickoffAt ? (
                      <>
                        <td className="whitespace-nowrap px-md py-[7px] text-muted">
                          {formatDate(timeline.kickoffAt)}
                        </td>
                        <td className="whitespace-nowrap px-md py-[7px] font-mono text-[12px] text-heading">
                          Day {timeline.today}
                        </td>
                      </>
                    ) : (
                      <td colSpan={2} className="whitespace-nowrap px-md py-[7px] text-muted">
                        Not kicked off yet
                      </td>
                    )}
                    {POST_KICKOFF_MILESTONES.map((column) => {
                      const milestone = byId.get(column.id);
                      const text = milestone ? milestoneText(milestone) : "—";
                      return (
                        <td
                          key={column.id}
                          title={
                            milestone?.at
                              ? `${column.label}: ${formatDate(milestone.at)}`
                              : undefined
                          }
                          className={`whitespace-nowrap px-md py-[7px] font-mono text-[12px] ${
                            text === "—" ? "text-muted" : "text-heading"
                          }`}
                        >
                          {text}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
