import { byCheckBack, checkBack, dayIn, formatWhen, sourceTag } from "@/lib/prospects/core";
import { ADMIN_TIME_ZONE, type ProspectListItem } from "@/lib/prospects/server";
import { ChevronDown } from "@/components/chevron";
import { AddPotentialButton } from "@/app/admin/potential-add";
import { ProspectRow } from "@/app/admin/prospect-row-actions";

/**
 * People to check on later who haven't booked a call that happened: an email
 * exchange, a call that fell through, an old Statement of Work. Each has a note
 * and a day to check back; the ones due come first. Booking a call on Cal.com
 * with the same email moves them to Calls Booked.
 */
export function PotentialList({ prospects, error }: { prospects: ProspectListItem[]; error?: string }) {
  const today = dayIn(ADMIN_TIME_ZONE);
  const rows = byCheckBack(prospects.filter((p) => p.status === "potential" && !p.archived_at));
  const due = rows.filter((p) => checkBack(p.check_back_on, today).due).length;

  return (
    <details className="group/potential mb-lg rounded-card border border-border bg-surface">
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-sm px-lg py-md transition-colors duration-hover hover:bg-background group-open/potential:border-b group-open/potential:border-border [&::-webkit-details-marker]:hidden">
        <h2 className="text-h4">
          Potential Prospects to Follow Up <span className="text-muted">({rows.length})</span>
          {due ? <span className="ml-sm text-body-sm text-warning">{due} Due</span> : null}
        </h2>
        <span className="flex items-center gap-md">
          <span className="hidden text-body-sm text-muted sm:inline">No call yet. People to check on later.</span>
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border bg-surface">
            <ChevronDown className="h-4 w-4 transition-transform duration-hover group-open/potential:rotate-180" />
          </span>
        </span>
      </summary>
      <div className="flex flex-wrap items-center justify-between gap-sm border-b border-border px-lg py-sm">
        <p className="text-body-sm text-muted">Someone in Calls Booked moves here when you set their status to Potential.</p>
        <AddPotentialButton />
      </div>
      {error ? (
        <p className="px-lg py-lg text-body-sm text-error">{error}</p>
      ) : rows.length === 0 ? (
        <p className="px-lg py-lg text-body-sm text-muted">No one to follow up with right now.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1180px] text-left text-body-sm">
            <thead>
              <tr className="border-b border-border text-label uppercase tracking-label text-muted">
                <th className="px-lg py-sm font-medium">Person</th>
                <th className="px-lg py-sm font-medium">Company</th>
                <th className="px-lg py-sm font-medium">Source</th>
                <th className="px-lg py-sm font-medium">Note</th>
                <th className="px-lg py-sm font-medium">Check Back</th>
                <th className="px-lg py-sm text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => {
                const source = sourceTag(p.utm, p.heard_from);
                const when = checkBack(p.check_back_on, today);
                const note = p.potential_note?.trim() || null;
                const site = (p.website ?? "").replace(/^https?:\/\//i, "").replace(/\/$/, "");
                return (
                  <ProspectRow
                    key={p.id}
                    prospect={{
                      id: p.id,
                      name: p.name,
                      email: p.email,
                      companyName: p.company_name,
                      website: p.website,
                      status: p.status,
                      // The call that didn't happen is history here: its time isn't edited from this panel.
                      callId: null,
                      callStart: null,
                      archived: false,
                      potentialNote: p.potential_note,
                      checkBackOn: p.check_back_on,
                    }}
                  >
                    <td className="px-lg py-md">
                      <span className="text-primary">{p.name || p.email}</span>
                      <p className="text-body-sm text-muted">{p.email}</p>
                    </td>
                    <td className="px-lg py-md text-body">{p.company_name || site || <span className="text-muted">–</span>}</td>
                    <td className="px-lg py-md text-body">
                      {source ? (
                        <>
                          {source.label}
                          {source.detail ? <p className="text-body-sm text-muted">{source.detail}</p> : null}
                        </>
                      ) : (
                        <span className="text-muted">Unknown</span>
                      )}
                    </td>
                    <td className="max-w-[420px] px-lg py-md text-body-sm text-secondary">
                      {note ? (
                        <p className="line-clamp-3 whitespace-pre-line" title={note}>
                          {note}
                        </p>
                      ) : (
                        <span className="text-muted">–</span>
                      )}
                      {p.lastCall ? <p className="mt-xs text-muted">Call booked for {formatWhen(p.lastCall.start_time, null, ADMIN_TIME_ZONE)}</p> : null}
                    </td>
                    <td className="px-lg py-md text-body">
                      {when.due ? <span className="text-warning">Due · {when.text}</span> : p.check_back_on ? when.text : <span className="text-muted">{when.text}</span>}
                    </td>
                  </ProspectRow>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}
