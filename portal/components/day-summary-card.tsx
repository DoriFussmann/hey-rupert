import { percent } from "@/lib/outreach/analytics";
import { bounceShort, type DaySummary } from "@/lib/outreach/day-summary";

// The client's Day Summary on the Live Campaign page: one small card for the current sending day.
// It fills in as the day goes ("so far"); once the window closes it is that day's final count.
// Bounces read calmly: they happen, and each one is handled. Other periods are in Campaign Analytics.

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
  dayLabel,
  live,
  isToday,
}: {
  summary: DaySummary;
  /** "Today", or the last sending day on a weekend. */
  dayLabel: string;
  /** Today's sending window is still open: the numbers are "so far". */
  live: boolean;
  isToday: boolean;
}) {
  const s = summary;
  const checked = s.checks.passedWeb + s.checks.passedHunter + s.checks.passedEarlier + s.checks.caught;
  const caught = s.checks.caught
    ? `${s.checks.caught} caught and Swapped${s.swappedFunds.length ? ` (${s.swappedFunds.join(", ")})` : ""}`
    : "";
  return (
    <section id="day-summary" className="mb-lg scroll-mt-lg rounded-card border border-border bg-surface px-lg py-lg">
      <h2 className="text-h3">{`Day Summary · ${dayLabel}${live ? " so far" : ""}`}</h2>
      {!live && isToday ? <p className="mt-xs text-body-sm text-secondary">Final for the day.</p> : null}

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
          Every address is checked the evening before sending. One that doesn&apos;t pass is never sent; another partner at the same
          fund is Swapped in.
        </p>
        <p className="mt-sm text-body-sm text-secondary">
          {checked === 0 ? "No addresses checked for this day." : [`${checked} checked`, caught, bounceShort(s.bounces)].filter(Boolean).join(" · ")}
        </p>
      </div>
    </section>
  );
}
