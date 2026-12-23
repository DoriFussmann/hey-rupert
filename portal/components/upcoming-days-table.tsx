import type { UpcomingDay } from "@/lib/outreach/presend";

// The client's Live page: the next five sending days, one row each, with a
// few of the funds getting a first email that day. Today is the row in the
// Live banner's green (no "Today" label). Every row is one line: the number
// columns are as wide as their content, and the funds take the rest.

const dayText = (day: string) =>
  new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

/** Funds named on a row: three fit on one line beside the numbers. */
const FUNDS_SHOWN = 3;

export function UpcomingDaysTable({ days, today, paused, backDay }: { days: UpcomingDay[]; today: string; paused: boolean; /** Paused for a break, due back this day (YYYY-MM-DD). */ backDay?: string | null }) {
  if (days.length === 0) return null;
  return (
    <section className="mt-lg rounded-card border border-border bg-surface px-lg py-lg">
      <h2 className="text-h3">{paused && backDay ? "First 5 Sending Days Back" : "Next 5 Sending Days"}</h2>
      <p className="mt-xs text-body-sm text-secondary">
        {paused && backDay
          ? `Your campaign is on a break, so nothing goes out until ${dayText(backDay)}. This is what the first days back look like: follow-ups that came due during the break go first.`
          : paused
          ? "Your campaign is paused, so nothing goes out until it starts again. This is what the days look like once it does."
          : "Weekdays, 9am to 5pm Eastern. A follow-up goes 5 business days after the first email."}
      </p>
      <div className="mt-md overflow-x-auto">
        <table className="w-full min-w-[640px] border-collapse text-body-sm">
          <thead>
            <tr className="whitespace-nowrap text-left text-label uppercase tracking-label text-muted">
              <th className="w-px py-sm pl-sm pr-lg font-medium">Day</th>
              <th className="w-px px-md py-sm text-right font-medium">First Emails</th>
              <th className="w-px px-md py-sm text-right font-medium">Follow-Ups</th>
              <th className="w-px px-md py-sm text-right font-medium">Total</th>
              <th className="py-sm pl-lg pr-sm font-medium">Some of the Funds</th>
            </tr>
          </thead>
          <tbody>
            {days.map((d) => {
              const on = d.day === today;
              const shown = d.funds.slice(0, FUNDS_SHOWN);
              const more = d.fundCount - shown.length;
              const funds = shown.length ? `${shown.join(", ")}${more > 0 ? ` +${more} more` : ""}` : d.followups ? "Follow-ups only" : "—";
              return (
                <tr key={d.day} className="border-t" style={on ? { backgroundColor: "#e6edf5", borderColor: "#b9cbde" } : { borderColor: "#d8e1eb" }}>
                  <td className="whitespace-nowrap py-sm pl-sm pr-lg" style={on ? { color: "#1f3856", fontWeight: 500 } : undefined} aria-current={on ? "date" : undefined}>
                    {dayText(d.day)}
                  </td>
                  <td className="px-md py-sm text-right font-mono text-mono">{d.firsts}</td>
                  <td className="px-md py-sm text-right font-mono text-mono">{d.followups}</td>
                  <td className="px-md py-sm text-right font-mono text-mono">{d.firsts + d.followups}</td>
                  {/* max-w-0 lets the cell take the width left over and cut a long list with "…" instead of wrapping. */}
                  <td className="max-w-0 truncate py-sm pl-lg pr-sm text-secondary" title={funds}>
                    {funds}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-sm text-body-sm text-muted">
        An estimate: each morning Rupert checks the day&apos;s contacts first, and may swap one for a colleague at the same fund.
      </p>
    </section>
  );
}
