import Link from "next/link";
import { RangePicker } from "@/components/range-picker";
import { percent } from "@/lib/outreach/analytics";
import { bounceLine, type DaySummary, type ResolvedRange } from "@/lib/outreach/day-summary";

// The client's Day Summary on the Live Campaign page: one small card for the chosen period. On a
// sending day it fills in as the day goes ("so far"); once the window closes it is that day's
// final count. Bounces read calmly: they happen, and each one is handled.

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="min-w-0">
      <p className="text-label uppercase tracking-label text-muted">{label}</p>
      <p className="mt-xs font-mono text-h3 text-heading">{value}</p>
      {note ? <p className="text-body-sm text-muted">{note}</p> : null}
    </div>
  );
}

export function DaySummaryCard({
  summary,
  range,
  live,
  basePath,
  launchDay,
  today,
}: {
  summary: DaySummary;
  range: ResolvedRange;
  /** Today's sending window is still open: the numbers are "so far". */
  live: boolean;
  basePath: string;
  launchDay: string;
  today: string;
}) {
  const s = summary;
  const checked = s.checks.passedWeb + s.checks.passedHunter + s.checks.passedEarlier + s.checks.caught;
  const title = range.preset === "day" ? `Day Summary · ${range.label}${live ? " so far" : ""}` : `Summary · ${range.label}`;
  return (
    <section id="day-summary" className="mb-lg scroll-mt-lg rounded-card border border-border bg-surface px-lg py-lg">
      <div className="flex flex-wrap items-start justify-between gap-md">
        <div>
          <h2 className="text-h3">{title}</h2>
          <p className="mt-xs text-body-sm text-secondary">
            {range.preset === "day" && !live && range.to === today ? "Final for the day. " : ""}
            <Link href="/portal/campaigns" className="underline">Full analytics</Link>
          </p>
        </div>
        <RangePicker basePath={basePath} range={range} anchor="#day-summary" min={launchDay} max={today} />
      </div>

      <div className="mt-md grid grid-cols-2 gap-md sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="First emails" value={String(s.firsts)} />
        <Stat label="Follow-ups" value={String(s.followups)} />
        <Stat label="Delivered" value={String(s.delivered)} note={s.sent ? `${percent(s.deliveryRate)} of ${s.sent} sent` : undefined} />
        <Stat label="Opened" value={String(s.opened)} />
        <Stat label="Replies" value={String(s.replies)} />
        <Stat label="Meetings" value={String(s.meetings)} />
      </div>

      <div className="mt-lg border-t border-border pt-md">
        <h3 className="text-h4">Web &amp; Hunter Check</h3>
        <p className="mt-xs max-w-prose text-body-sm text-secondary">
          Every address is checked the evening before it&apos;s sent: first on the web (a page shows this exact address and the person is
          still at the fund), then with Hunter if the web can&apos;t confirm it. An address that doesn&apos;t pass is never sent; another
          partner at the same fund is Swapped in.
        </p>
        <ul className="mt-sm grid gap-xs text-body-sm text-secondary">
          <li>
            {checked === 0
              ? "No addresses checked for this period."
              : `${checked} checked: ${s.checks.passedWeb} confirmed on the web, ${s.checks.passedHunter} with Hunter${s.checks.passedEarlier ? `, ${s.checks.passedEarlier} by earlier emails or Rupert's own review` : ""}.`}
          </li>
          {s.checks.caught > 0 ? (
            <li>{`${s.checks.caught} caught before sending${s.swappedFunds.length ? `; another partner was Swapped in at ${s.swappedFunds.join(", ")}` : ""}.`}</li>
          ) : null}
          <li>{bounceLine(s.bounces)}</li>
        </ul>
      </div>
    </section>
  );
}
