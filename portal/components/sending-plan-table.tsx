import { weekLabel, type PlanWeek } from "@/lib/outreach/live";

// The week-by-week sending plan: shown to the client before and after launch,
// and to Rupert. The current week (or, before launch, the first) is
// highlighted in the Live banner's green. A week at full pace only if Rupert approves Go Live after
// the Soft Launch (not approved yet) says so under its number.

const STATUS: Record<PlanWeek["status"], string> = {
  done: "Done",
  current: "This week",
  next: "Next",
  planned: "Planned",
};

export function SendingPlanTable({ weeks, note, pause }: { weeks: PlanWeek[]; note?: string; /** Shown while the campaign is paused (planPauseNote). */ pause?: string | null }) {
  if (weeks.length === 0) return null;
  return (
    <div>
      {note ? <p className="max-w-prose text-body-sm text-secondary">{note}</p> : null}
      {pause ? (
        <p className="mt-sm max-w-prose rounded-card border px-md py-sm text-body-sm" style={{ backgroundColor: "#e6edf5", borderColor: "#b9cbde", color: "#1f3856" }}>
          {pause}
        </p>
      ) : null}
      <div className="mt-sm overflow-x-auto">
        <table className="w-full min-w-[640px] border-collapse text-body-sm">
          <thead>
            <tr className="text-left text-label uppercase tracking-label text-muted">
              <th className="py-sm pl-sm pr-sm font-medium">Week</th>
              <th className="px-sm py-sm font-medium">Dates</th>
              <th className="px-sm py-sm font-medium">Phase</th>
              <th className="px-sm py-sm text-right font-medium">Emails / Day (Max)</th>
              <th className="px-sm py-sm text-right font-medium">New Investors</th>
              <th className="px-sm py-sm text-right font-medium">Emails That Week (Approx.)</th>
              <th className="py-sm pl-sm pr-sm font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {weeks.map((week) => {
              const on = week.status === "current" || week.status === "next";
              return (
                <tr
                  key={week.week}
                  className="border-t"
                  style={on ? { backgroundColor: "#e6edf5", borderColor: "#b9cbde" } : { borderColor: "#d8e1eb" }}
                >
                  <td className="py-sm pl-sm pr-sm" style={on ? { color: "#1f3856", fontWeight: 500 } : undefined}>
                    Week {week.week}
                  </td>
                  <td className="px-sm py-sm text-secondary">{weekLabel(week.start, week.end)}</td>
                  <td className="px-sm py-sm">
                    <span
                      className="rounded-full px-sm py-[2px] text-[12px]"
                      style={on ? { backgroundColor: "#ffffff", color: "#1f3856", border: "1px solid #b9cbde" } : { backgroundColor: "#eef2f7", color: "#47586e" }}
                    >
                      {week.phase}
                    </span>
                  </td>
                  <td className="px-sm py-sm text-right font-mono text-mono" title={week.assumed ? "Once Rupert approves the full pace after the Soft Launch" : undefined}>
                    {week.cap}
                    {week.assumed ? <span className="block font-sans text-[11px] text-muted">once approved</span> : null}
                  </td>
                  <td className="px-sm py-sm text-right font-mono text-mono">{week.newInvestors}</td>
                  <td className="px-sm py-sm text-right font-mono text-mono">~{week.emails}</td>
                  <td className="py-sm pl-sm pr-sm" style={on ? { color: "#1f3856", fontWeight: 500 } : { color: "#5b6b80" }}>
                    {on ? "● " : ""}
                    {STATUS[week.status]}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
