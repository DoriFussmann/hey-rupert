import { DEDICATED_PARTNER_LINE, type PartnerDedicatedFund } from "@/lib/match/dedicated";
import { websiteHref } from "@/lib/setup";

/** The Dedicated Funds group of a published match, as the partner reads it. */
export function DedicatedFunds({ funds }: { funds: PartnerDedicatedFund[] }) {
  return (
    <section className="mt-lg rounded-card border border-primary bg-primary-tint/60 px-lg py-md">
      <h3 className="text-h4 text-heading">Dedicated Funds</h3>
      <p className="mt-xs">
        <span className="text-h2 font-light text-heading">{funds.length.toLocaleString("en-US")}</span>{" "}
        <span className="text-body-sm text-secondary">{funds.length === 1 ? "Dedicated fund" : "Dedicated funds"}</span>
      </p>
      <p className="mt-xs max-w-prose text-body-sm text-muted">{DEDICATED_PARTNER_LINE}</p>
      <div className={`mt-md ${funds.length > 25 ? "max-h-[520px] overflow-auto" : "overflow-x-auto"}`}>
        <table className="w-full text-left text-body-sm">
          <thead className="text-label uppercase tracking-label text-muted">
            <tr>
              <th className="py-xs pr-md font-medium">Fund</th>
              <th className="py-xs pr-md font-medium">Its Focus</th>
              <th className="py-xs font-medium">How It Invests</th>
            </tr>
          </thead>
          <tbody>
            {funds.map((fund, index) => {
              const href = websiteHref(fund.website);
              return (
                <tr key={`${fund.name}-${index}`} className="border-t border-border align-top">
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
                  <td className="py-xs pr-md text-secondary">
                    {fund.focus.join(", ")}
                    {fund.sectors.length > 0 ? <span className="block text-muted">Sectors it states: {fund.sectors.join(", ")}</span> : null}
                  </td>
                  <td className="py-xs text-secondary">
                    {fund.strength === "Exclusive" ? "Only in this focus" : fund.strength === "Priority" ? "This focus is a priority" : "Not stated"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
