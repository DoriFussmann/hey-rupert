import Link from "next/link";
import { RANGE_PRESETS, type ResolvedRange } from "@/lib/outreach/day-summary";

// The period toggle shared by the Day Summary and Campaign Analytics: Day, 7 Days, 30 Days,
// Week to Date, Month to Date, and optionally Custom (two dates). Plain links and a GET form; no client script.

const chip = "inline-flex min-h-[40px] items-center rounded-md px-md text-body-sm transition-colors duration-hover";

export function RangePicker({
  basePath,
  range,
  anchor = "",
  min,
  max,
  custom = true,
}: {
  basePath: string;
  range: ResolvedRange | null;
  /** A #fragment to land on after a click. */
  anchor?: string;
  min: string;
  max: string;
  /** Show the Custom two-date form. */
  custom?: boolean;
}) {
  return (
    <div className="grid gap-sm">
      <nav aria-label="Period" className="flex flex-wrap gap-xs rounded-card border border-border bg-surface p-xs">
        {RANGE_PRESETS.filter((p) => p.value !== "custom").map((p) => {
          const on = range?.preset === p.value;
          return (
            <Link
              key={p.value}
              href={`${basePath}?range=${p.value}${anchor}`}
              aria-current={on ? "page" : undefined}
              className={`${chip} ${on ? "bg-heading text-white" : "text-secondary hover:text-heading"}`}
            >
              {p.label}
            </Link>
          );
        })}
      </nav>
      {custom ? (
      <form action={`${basePath}${anchor}`} className="flex flex-wrap items-center gap-xs text-body-sm text-secondary">
        <input type="hidden" name="range" value="custom" />
        <label htmlFor={`${anchor || "r"}-start`}>Custom</label>
        <input
          id={`${anchor || "r"}-start`}
          type="date"
          name="start"
          min={min}
          max={max}
          defaultValue={range?.preset === "custom" ? range.from : min}
          className="rounded-md border border-border bg-surface px-sm py-xs"
        />
        <label htmlFor={`${anchor || "r"}-end`}>to</label>
        <input
          id={`${anchor || "r"}-end`}
          type="date"
          name="end"
          min={min}
          max={max}
          defaultValue={range?.preset === "custom" ? range.to : max}
          className="rounded-md border border-border bg-surface px-sm py-xs"
        />
        <button
          type="submit"
          aria-current={range?.preset === "custom" ? "page" : undefined}
          className={`rounded-md border px-md py-xs ${range?.preset === "custom" ? "border-heading bg-heading text-white" : "border-border bg-surface text-secondary hover:text-heading"}`}
        >
          Show
        </button>
      </form>
      ) : null}
    </div>
  );
}
