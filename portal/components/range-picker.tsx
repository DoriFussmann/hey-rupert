import Link from "next/link";
import { RANGE_PRESETS, type ResolvedRange } from "@/lib/outreach/day-summary";

// The period toggle shared by the Day Summary and Campaign Analytics: Day, 7 Days, 30 Days,
// Week to Date, Month to Date. Plain links; no client script.

const chip = "inline-flex min-h-[40px] items-center rounded-md px-md text-body-sm transition-colors duration-hover";

export function RangePicker({
  basePath,
  range,
  anchor = "",
}: {
  /** May already carry a query string. */
  basePath: string;
  range: ResolvedRange | null;
  /** A #fragment to land on after a click. */
  anchor?: string;
}) {
  // basePath may already carry a query string (the Live Campaign page's ?view=).
  const join = basePath.includes("?") ? "&" : "?";
  return (
    <nav aria-label="Period" className="flex flex-wrap gap-xs rounded-card border border-border bg-surface p-xs">
      {RANGE_PRESETS.map((p) => {
        const on = range?.preset === p.value;
        return (
          <Link prefetch={false}
            key={p.value}
            href={`${basePath}${join}range=${p.value}${anchor}`}
            aria-current={on ? "page" : undefined}
            className={`${chip} ${on ? "bg-heading text-white" : "text-secondary hover:text-heading"}`}
          >
            {p.label}
          </Link>
        );
      })}
    </nav>
  );
}
