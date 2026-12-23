import type { ReactNode } from "react";
import { SendingPlanTable } from "@/components/sending-plan-table";
import { FundActivity } from "@/components/fund-activity";
import { RangePicker } from "@/components/range-picker";
import { percent, type AnalyticsRow } from "@/lib/outreach/analytics";
import type { CampaignData, ClientAnalytics } from "@/lib/outreach/analytics-server";

// Campaign Analytics, shared by the client's portal page and Rupert's admin
// page. `people`: show the investors' names under each fund (Rupert only; the
// client sees funds, as on the Engagement Tracker).

/** Sending days the Emails Sent per Day chart shows: enough to read the trend, few enough to fit a phone without scrolling. */
const CHART_DAYS = 14;
/** On a phone (below md), the last this many. */
const CHART_DAYS_SMALL = 7;
const WEEKDAY = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" });
const MONTH_DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** ["Wed", "Dec 2"]: two short lines, so 14 labels fit under their bars. */
function dayParts(day: string): [string, string] {
  const at = new Date(`${day}T12:00:00Z`);
  return [WEEKDAY.format(at), MONTH_DAY.format(at)];
}

function BreakdownTable({ title, first, rows }: { title: string; first: string; rows: AnalyticsRow[] }) {
  return (
    <section className="min-w-0 flex-[1_1_480px] rounded-card border border-border bg-surface px-lg py-lg">
      <h2 className="text-h4">{title}</h2>
      {rows.length === 0 ? (
        <p className="mt-sm text-body-sm text-muted">Nothing sent in this period.</p>
      ) : (
        <div className="mt-sm overflow-x-auto">
          <table className="w-full min-w-[440px] border-collapse text-body-sm">
            <thead>
              <tr className="text-left text-label uppercase tracking-label text-muted">
                <th className="py-sm pr-sm font-medium">{first}</th>
                <th className="px-sm py-sm text-right font-medium">Sent</th>
                <th className="px-sm py-sm text-right font-medium">Delivered</th>
                <th className="px-sm py-sm font-medium">Open Rate</th>
                <th className="px-sm py-sm text-right font-medium">Replies</th>
                <th className="py-sm pl-sm text-right font-medium">Meetings</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.name} className="border-t border-border">
                  <td className="py-sm pr-sm text-heading">{row.name}</td>
                  <td className="px-sm py-sm text-right font-mono text-mono">{row.sent}</td>
                  <td className="px-sm py-sm text-right font-mono text-mono">{row.delivered}</td>
                  <td className="px-sm py-sm">
                    <span className="flex items-center gap-sm">
                      <span className="h-[6px] flex-1 overflow-hidden rounded-full bg-[#e3eaf2]">
                        <span className="block h-[6px] bg-primary" style={{ width: `${Math.round((row.openRate ?? 0) * 100)}%` }} />
                      </span>
                      <span className="w-12 text-right font-mono text-mono">{percent(row.openRate)}</span>
                    </span>
                  </td>
                  <td className="px-sm py-sm text-right font-mono text-mono">{row.replies}</td>
                  <td className="py-sm pl-sm text-right font-mono text-mono">{row.meetings}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function CampaignAnalyticsView({
  data,
  view,
  basePath,
  people,
  header,
}: {
  data: CampaignData;
  view: ClientAnalytics;
  basePath: string;
  people: boolean;
  header: ReactNode;
}) {
  const { totals, tiers, types, daily } = view.analytics;
  // The chart fits the card: the last CHART_DAYS sending days of the period.
  const shown = daily.slice(-CHART_DAYS);
  const max = Math.max(1, ...shown.map((d) => d.sent));

  // A count on each card, and under it the rate it is judged by. Opened and Replied are of delivered
  // emails; their footnotes are at the bottom of the page.
  const cards: { label: string; value: string; rate?: string; note?: string; href: string }[] = [
    { label: "Sent", value: String(totals.sent), href: "#who-we-sent-to" },
    { label: "Delivered", value: String(totals.delivered), rate: `${percent(totals.sent ? totals.delivered / totals.sent : null)} of sent`, href: "#who-got-it" },
    { label: "Opened", value: String(totals.opened), rate: `${percent(totals.openRate)} of delivered`, note: "1", href: "#who-opened" },
    { label: "Replied", value: String(totals.replies), rate: `${percent(totals.replyRate)} of delivered`, note: "2", href: "#who-replied" },
    { label: "Booked", value: String(totals.meetings), href: "#who-booked" },
  ];

  return (
    <>
      {header}
      <div className="mb-lg flex flex-wrap items-end justify-between gap-md">
        <div>
          <p className="text-label uppercase tracking-label text-muted">
            Live campaign · Week {data.currentWeek}
            {data.pausedAt ? " · paused" : ""}
          </p>
          <p className="mt-xs text-body-sm text-secondary">
            Showing {view.label} · {view.dates}
          </p>
        </div>
        <div>
          <RangePicker basePath={basePath} range={view.range} />
        </div>
      </div>

      <div className="grid gap-md sm:grid-cols-2 lg:grid-cols-5">
        {cards.map((card) => (
          <a
            key={card.label}
            href={card.href}
            className="group rounded-card border border-border bg-surface px-md py-md no-underline transition-colors duration-hover hover:border-primary"
          >
            <p className="text-label uppercase tracking-label text-muted transition-colors duration-hover group-hover:text-primary">{card.label}</p>
            <p className="mt-xs font-mono text-h2 text-heading">{card.value}</p>
            {card.rate ? (
              <p className="mt-xs text-body-sm text-secondary">
                {card.rate}
                {card.note ? <sup className="ml-[2px] text-[10px] text-muted">{card.note}</sup> : null}
              </p>
            ) : null}
          </a>
        ))}
      </div>

      <section className="mt-lg rounded-card border border-border bg-surface px-lg py-lg">
        <div className="flex flex-wrap items-baseline justify-between gap-sm">
          <h2 className="text-h4">Emails Sent per Day</h2>
          <p className="text-body-sm text-muted">First emails and follow-ups · {daily.length > CHART_DAYS_SMALL ? <span className="md:hidden">last {CHART_DAYS_SMALL} sending days · </span> : null}{daily.length > CHART_DAYS ? <span className="hidden md:inline">last {CHART_DAYS} sending days · </span> : null}weekdays, 9am–5pm Eastern</p>
        </div>
        {daily.length === 0 ? (
          <p className="mt-sm text-body-sm text-muted">No sending days in this period yet.</p>
        ) : (
          // Bars and labels share a column each, so they always line up; never wider than the card.
          <div className="mt-md flex items-end gap-xs sm:gap-sm">
            {shown.map((d, i) => {
              const [weekday, date] = dayParts(d.day);
              return (
                <div key={d.day} className={`min-w-0 flex-1 flex-col items-center ${i < shown.length - CHART_DAYS_SMALL ? "hidden md:flex" : "flex"}`}>
                  <div className="flex h-[170px] w-full flex-col items-center justify-end gap-xs border-b border-border">
                    <span className="font-mono text-[12px] text-secondary">{d.sent}</span>
                    <div className="w-full max-w-[44px] rounded-t bg-primary" style={{ height: `${Math.max(3, Math.round((d.sent / max) * 130))}px` }} />
                  </div>
                  <span className="mt-xs text-center text-[11px] leading-tight text-muted">
                    <span className="block">{weekday}</span>
                    <span className="block whitespace-nowrap">{date}</span>
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <FundActivity activity={view.activity} people={people} timeZone={data.settings.timezone} />

      <div className="mt-lg flex flex-wrap gap-lg">
        <BreakdownTable title="By Tier" first="Tier" rows={tiers} />
        <BreakdownTable title="By Fund Type" first="Fund type" rows={types} />
      </div>

      <section className="mt-lg rounded-card border border-border bg-surface px-lg py-lg">
        <h2 className="text-h4">Sending Plan</h2>
        <SendingPlanTable
          weeks={data.plan}
          pause={data.planPause}
          note={`${data.activeTotal} investors · weekdays only, 9am–5pm Eastern · up to 15 emails sent a day in the Soft Launch, then up to 30 once Rupert approves the full pace, follow-ups included, bounces counted as sent · follow-ups ${data.settings.followup_days[0]} and ${data.settings.followup_days[1]} days apart.`}
        />
      </section>

      <div className="mt-lg max-w-prose space-y-xs text-[12px] leading-relaxed text-muted">
        <p>Delivered is sent minus bounced. Links aren&apos;t tracked: the emails carry none, and tracked links hurt delivery.</p>
        <p>
          <sup className="mr-[2px]">1</sup>Open rate: delivered emails opened at least once, out of all delivered emails (a first email and each follow-up
          count separately). Opens come from a tiny image in the email, so they are an estimate: some email apps block it, and some (Apple Mail) load it
          on their own.
        </p>
        <p>
          <sup className="mr-[2px]">2</sup>Reply rate: investor replies out of all delivered emails. Automatic replies, such as out-of-office notes, are
          not counted.
        </p>
      </div>
    </>
  );
}
