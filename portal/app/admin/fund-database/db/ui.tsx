import Link from "next/link";
import type { ReactNode } from "react";

// Small pieces shared by the Funds Database pages.

export const card = "rounded-card border border-border bg-surface";
export const buttonClass =
  "rounded-md border border-border bg-surface px-md py-xs text-body-sm text-secondary transition-colors duration-hover hover:text-heading disabled:opacity-50";
export const primaryClass =
  "rounded-md bg-primary px-md py-xs text-body-sm font-medium text-white transition-opacity duration-hover hover:opacity-90 disabled:opacity-50";
export const inputClass = "rounded-md border border-border bg-surface px-sm py-xs text-body-sm text-heading";
export const th = "px-md py-sm text-left font-medium";
export const td = "px-md py-sm align-top";

export function n(value: number | string | null | undefined): string {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? number.toLocaleString("en-US") : String(value);
}

export const TABS = [
  ["overview", "Overview"],
  ["firms", "Firms"],
  ["contacts", "Contacts"],
  ["deals", "Deals"],
  ["companies", "Companies"],
  ["needs", "Needs Contacts"],
  ["dedicated", "Dedicated Funds"],
  ["add", "Add"],
  ["materials", "Materials"],
  ["carry", "From Matching"],
  ["staged", "Staged & Publish"],
  ["review", "Review"],
  ["versions", "Versions"],
] as const;
export type TabKey = (typeof TABS)[number][0];

export function DbNav({ active, counts }: { active: TabKey | null; counts?: { staged: number; review: number } }) {
  return (
    <nav className="mb-lg flex flex-wrap gap-xs border-b border-border" aria-label="Funds Database">
      {TABS.map(([key, label]) => {
        const badge = key === "staged" ? counts?.staged : key === "review" ? counts?.review : undefined;
        return (
          <Link
            key={key}
            prefetch={false}
            href={`/admin/fund-database/db?tab=${key}`}
            aria-current={active === key ? "page" : undefined}
            className={`-mb-px border-b-2 px-md py-sm text-body-sm transition-colors duration-hover ${
              active === key ? "border-primary text-heading" : "border-transparent text-secondary hover:text-heading"
            }`}
          >
            {label}
            {badge ? <span className="ml-xs rounded-full bg-primary/10 px-xs text-label text-primary">{badge}</span> : null}
          </Link>
        );
      })}
    </nav>
  );
}

export function FirmLink({ id, name }: { id: string | null; name: string }) {
  if (!id) return <span className="text-secondary" title="Not in the database (name only)">{name} <span className="text-muted">(name only)</span></span>;
  return (
    <Link prefetch={false} href={`/admin/fund-database/db/firm/${encodeURIComponent(id)}`} className="text-heading underline-offset-2 hover:underline">
      {name}
    </Link>
  );
}

export function CompanyLink({ id, name }: { id: string; name: string }) {
  return (
    <Link prefetch={false} href={`/admin/fund-database/db/company/${encodeURIComponent(id)}`} className="text-heading underline-offset-2 hover:underline">
      {name}
    </Link>
  );
}

export function Section({ title, note, children, action }: { title: string; note?: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="mt-xl">
      <div className="mb-sm flex flex-wrap items-baseline justify-between gap-sm">
        <h2 className="text-h4 text-heading">{title}</h2>
        {action}
      </div>
      {note ? <p className="mb-md max-w-prose text-body-sm text-muted">{note}</p> : null}
      {children}
    </section>
  );
}

export function Pager({ total, page, size, href }: { total: number; page: number; size: number; href: (page: number) => string }) {
  const pages = Math.max(1, Math.ceil(total / size));
  return (
    <div className="mt-md flex items-center justify-between text-body-sm text-muted">
      <span>
        {n(total)} found{pages > 1 ? ` · page ${page + 1} of ${n(pages)}` : ""}
      </span>
      <span className="flex gap-sm">
        {page > 0 ? (
          <Link prefetch={false} className={buttonClass} href={href(page - 1)}>
            ← Previous
          </Link>
        ) : null}
        {page + 1 < pages ? (
          <Link prefetch={false} className={buttonClass} href={href(page + 1)}>
            Next →
          </Link>
        ) : null}
      </span>
    </div>
  );
}

export function Select({ name, label, value, options }: { name: string; label: string; value?: string; options: string[] | null }) {
  return (
    <label className="flex flex-col gap-xs text-label uppercase tracking-label text-muted">
      {label}
      <select name={name} defaultValue={value ?? ""} className={`${inputClass} normal-case tracking-normal`}>
        <option value="">Any</option>
        {(options ?? []).map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </label>
  );
}

export function Investors({ list }: { list: { id: number; firmId: string | null; name: string; lead: boolean; followOn: boolean; boardSeat?: boolean; note?: string | null }[] }) {
  if (!list.length) return <span className="text-muted">No other investors recorded</span>;
  return (
    <span className="flex flex-wrap gap-x-md gap-y-xs">
      {list.map((investor) => (
        <span key={investor.id} title={investor.note ?? undefined}>
          <FirmLink id={investor.firmId} name={investor.name} />
          {investor.lead ? <span className="ml-xs rounded-full bg-primary/10 px-xs text-label text-primary">lead</span> : null}
          {investor.followOn ? <span className="ml-xs text-label text-muted">follow-on</span> : null}
          {investor.boardSeat ? <span className="ml-xs rounded-full bg-warning/10 px-xs text-label text-warning">board</span> : null}
        </span>
      ))}
    </span>
  );
}

export function money(amount: string | null, currency: string | null): string {
  if (!amount) return "";
  const value = Number(amount);
  if (!Number.isFinite(value)) return `${amount} ${currency ?? ""}`;
  const short = value >= 1e9 ? `${(value / 1e9).toFixed(1)}B` : value >= 1e6 ? `${(value / 1e6).toFixed(1).replace(/\.0$/, "")}M` : value >= 1e3 ? `${Math.round(value / 1e3)}k` : String(value);
  return `${currency ?? ""} ${short}`.trim();
}

export function roundDate(date: string | null, precision: string | null): string {
  if (!date) return "Undated";
  if (precision === "Year") return date.slice(0, 4);
  if (precision === "Month") return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
  return date;
}
