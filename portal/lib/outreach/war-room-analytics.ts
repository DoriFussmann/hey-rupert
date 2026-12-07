// The War Room's Analytics tab: one row of campaign numbers per live client for a period, and
// their total. Pure: the loading is in war-room-analytics-server.ts.

import { addDays } from "./live.ts";
import type { AnalyticsRow } from "./analytics.ts";

export const HUB_RANGES = [
  { value: "day", label: "Today" },
  { value: "7d", label: "7 Days" },
  { value: "30d", label: "30 Days" },
  { value: "all", label: "All Time" },
] as const;

export type HubRange = (typeof HUB_RANGES)[number]["value"];

export function hubRange(value: string | string[] | undefined): HubRange {
  const asked = Array.isArray(value) ? value[0] : value;
  return HUB_RANGES.some((r) => r.value === asked) ? (asked as HubRange) : "30d";
}

/** The period's first day (null: since launch). The last day is always today. */
export function hubFrom(range: HubRange, today: string): string | null {
  if (range === "all") return null;
  if (range === "day") return today;
  return addDays(today, range === "7d" ? -6 : -29);
}

/**
 * Every client's row added up. Rates are worked out again from the sums (an average of the clients'
 * rates would let a client with 10 emails weigh as much as one with 1,000).
 */
export function totalRow(rows: AnalyticsRow[], name = "All Clients"): AnalyticsRow {
  const sum = (pick: (r: AnalyticsRow) => number) => rows.reduce((n, r) => n + pick(r), 0);
  const delivered = sum((r) => r.delivered);
  const opened = sum((r) => r.opened);
  const replies = sum((r) => r.replies);
  return {
    name,
    sent: sum((r) => r.sent),
    bounced: sum((r) => r.bounced),
    delivered,
    opened,
    openRate: delivered > 0 ? Math.min(1, opened / delivered) : null,
    replies,
    replyRate: delivered > 0 ? replies / delivered : null,
    meetings: sum((r) => r.meetings),
  };
}

/** bounced / sent, or null with nothing sent. */
export function bounceRate(row: Pick<AnalyticsRow, "sent" | "bounced">): number | null {
  return row.sent > 0 ? row.bounced / row.sent : null;
}
