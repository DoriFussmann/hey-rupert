import { UpdateDedicated } from "@/app/admin/clients/[id]/match-only/update-dedicated";
import type { Dedicated } from "@/lib/match/dedicated-server";
import { websiteHref } from "@/lib/setup";

/** The dedicated funds for the saved boxes, as the next push would publish them. */
export function DedicatedPreview({
  clientId,
  boxes,
  result,
  outdated,
  groupPublished,
}: {
  clientId: string;
  boxes: string[];
  result: { ok: true; value: Dedicated } | { ok: false; error: string };
  /** The partner sees something else than these funds. */
  outdated: boolean;
  groupPublished: boolean;
}) {
  const note = outdated ? (
    <UpdateDedicated
      clientId={clientId}
      note={groupPublished ? "The partner still sees the old Dedicated Funds." : "The published match is older than these Dedicated Funds: the partner doesn't see them yet."}
    />
  ) : null;
  if (!result.ok) {
    return (
      <>
        {note}
        <p role="alert" className="mt-md text-body-sm text-error">
          {result.error}
        </p>
      </>
    );
  }
  const { funds, others, rosterConfirmed } = result.value;
  return (
    <>
      {note}
      {boxes.length === 0 ? (
        <p className="mt-md text-body-sm text-muted">0 dedicated funds: no boxes ticked.</p>
      ) : funds.length === 0 ? (
        <p className="mt-md text-body-sm text-muted">
          0 dedicated funds. No fund in the Funds Database carries these mandates yet. Mandates are added on a firm&apos;s page; staged ones count after
          Publish.
        </p>
      ) : (
        <>
          <p className="mt-md text-body-sm text-heading">
            {funds.length.toLocaleString("en-US")} dedicated {funds.length === 1 ? "fund" : "funds"}
          </p>
          <p className="text-body-sm text-muted">
            Not filtered by stage, geography, cheque size or financing: check them yourself before you point a partner to one.
            {rosterConfirmed ? "" : " Funds also on the matched list are marked once Step 4 is confirmed."}
          </p>
          <div className={`mt-sm ${funds.length > 15 ? "max-h-[420px] overflow-auto" : "overflow-x-auto"}`}>
            <table className="w-full text-left text-body-sm">
              <thead className="text-label uppercase tracking-label text-muted">
                <tr>
                  <th className="py-xs pr-md font-medium">Fund</th>
                  <th className="py-xs pr-md font-medium">Covers</th>
                  <th className="py-xs pr-md font-medium">Strength</th>
                  <th className="py-xs font-medium">Sectors It States</th>
                </tr>
              </thead>
              <tbody>
                {funds.map((fund) => {
                  const href = websiteHref(fund.website);
                  return (
                    <tr key={fund.firmId} className="border-t border-border align-top">
                      <td className="py-xs pr-md text-heading">
                        {href ? (
                          <a href={href} target="_blank" rel="noopener noreferrer" className="text-primary no-underline hover:underline">
                            {fund.name}
                          </a>
                        ) : (
                          fund.name
                        )}
                        {fund.onRoster ? <span className="block text-muted">Also on the matched list</span> : null}
                      </td>
                      <td className="py-xs pr-md text-secondary">{fund.covers.join(", ")}</td>
                      <td className="py-xs pr-md text-secondary">{fund.strength ?? "Not stated"}</td>
                      <td className="py-xs text-secondary">{fund.sectors.join(", ") || "Any industry"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
      {others.length > 0 ? (
        <div className="mt-md text-body-sm text-warning">
          <p>
            Mandate: check. {others.length === 1 ? "This fund is" : "These funds are"} on the matched list but {others.length === 1 ? "invests" : "invest"} only in founders or
            businesses you did not tick:
          </p>
          <ul className="mt-xs list-disc pl-lg">
            {others.map((fund) => (
              <li key={fund.firmId}>
                {fund.name}: {fund.mandates.join(", ")}
              </li>
            ))}
          </ul>
          <p className="mt-xs text-muted">Only you see this note. The partner still sees them on the matched list, without it.</p>
        </div>
      ) : null}
    </>
  );
}
