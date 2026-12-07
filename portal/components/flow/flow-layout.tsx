import type { ReactNode } from "react";

// The layout of a step on the admin client page, the same idea as a
// Newsletter issue: what Rupert does on the left quarter (inputs, the step's
// buttons, the client's comments), what he needs to see on the right three
// quarters (the document, the list, the checks). Stacked on small screens,
// the left side first. No hooks: usable from server and client components.

export function FlowLayout({ id, left, right, className = "" }: { id?: string; left: ReactNode; right: ReactNode; className?: string }) {
  return (
    <div id={id} className={`grid scroll-mt-lg gap-lg lg:grid-cols-4 lg:items-start ${className}`}>
      {/* The left side stays in view while the right side scrolls (its own scroll when it is taller than the window), so the client's comments and the step's buttons are at hand while Rupert edits. 4.5rem clears the sticky top bar. */}
      <div className="grid min-w-0 content-start gap-md lg:sticky lg:top-[4.5rem] lg:col-span-1 lg:max-h-[calc(100vh-5.5rem)] lg:overflow-y-auto lg:overscroll-contain lg:pr-xs">{left}</div>
      <div className="grid min-w-0 content-start gap-md lg:col-span-3">{right}</div>
    </div>
  );
}

/** A card in either column: a short title row (with buttons on its right), then the content. */
export function FlowPanel({
  id,
  title,
  meta,
  actions,
  tone = "plain",
  flush = false,
  children,
}: {
  id?: string;
  title?: ReactNode;
  /** A few words next to the title: a version, a count, a date. */
  meta?: ReactNode;
  actions?: ReactNode;
  /** "mine": Rupert's move (green edge). "client": waiting on the client (amber edge). */
  tone?: "plain" | "mine" | "client";
  /** No padding around the content: for tables and lists that run edge to edge. */
  flush?: boolean;
  children?: ReactNode;
}) {
  const edge = tone === "mine" ? "border-primary/40" : tone === "client" ? "border-warning/40" : "border-border";
  return (
    <section id={id} className={`min-w-0 scroll-mt-lg rounded-card border bg-surface ${edge}`}>
      {title || actions ? (
        <div className={`flex flex-wrap items-center justify-between gap-sm px-md py-sm ${children ? "border-b border-border" : ""}`}>
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-sm">
            {title ? <h3 className="text-h4">{title}</h3> : null}
            {meta ? <span className="text-body-sm text-muted">{meta}</span> : null}
          </div>
          {actions ? <div className="flex flex-wrap items-center gap-xs">{actions}</div> : null}
        </div>
      ) : null}
      {children ? <div className={flush ? "min-w-0" : "grid min-w-0 gap-md px-md py-md"}>{children}</div> : null}
    </section>
  );
}

export const flowPrimaryButton =
  "inline-flex min-h-[40px] items-center justify-center rounded-md bg-primary px-md py-sm text-body-sm text-white no-underline transition-colors duration-hover hover:bg-primary-hover disabled:opacity-40";
export const flowButton =
  "inline-flex min-h-[40px] items-center justify-center rounded-md border border-border bg-surface px-md py-sm text-body-sm text-secondary no-underline transition-colors duration-hover hover:text-heading disabled:opacity-40";
export const flowSmallButton =
  "inline-flex items-center justify-center rounded-md border border-border bg-surface px-sm py-xs text-body-sm text-secondary no-underline transition-colors duration-hover hover:text-heading disabled:opacity-40";
