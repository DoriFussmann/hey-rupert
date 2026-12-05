"use client";

import type { ReactNode } from "react";
import { primaryButton, type Message } from "@/app/admin/newsletter/styles";
import { STEPS, type IssueStep } from "@/lib/newsletter/flow";
import type { DataResult } from "@/lib/newsletter/fund-data";

// Pieces shared by the four steps of an issue: the stepper, the two-column
// layout, the Continue bar, messages and the database table.

export function Status({ message }: { message: Message | null }) {
  if (!message) return null;
  return (
    <p role={message.kind === "error" ? "alert" : "status"} className={`text-body-sm ${message.kind === "error" ? "text-error" : "text-muted"}`}>
      {message.text}
    </p>
  );
}

export function Notes({ notes }: { notes: string[] }) {
  if (notes.length === 0) return null;
  return (
    <ul className="grid gap-xs rounded-md border border-border bg-background p-sm text-body-sm text-body">
      {notes.map((note, index) => (
        <li key={index}>{note}</li>
      ))}
    </ul>
  );
}

export function Stepper({
  current,
  done,
  canOpen,
  busy,
  onOpen,
}: {
  current: IssueStep;
  done: Record<IssueStep, boolean>;
  canOpen: (step: IssueStep) => boolean;
  busy: boolean;
  onOpen: (step: IssueStep) => void;
}) {
  return (
    <nav aria-label="Issue steps">
      <ol className="flex flex-wrap gap-xs">
        {STEPS.map(({ n, label }) => {
          const isCurrent = n === current;
          const state = isCurrent ? "Current" : done[n] ? "Done" : "Not Yet";
          const open = !isCurrent && canOpen(n);
          const tone = isCurrent ? "border-primary bg-primary-tint text-primary" : done[n] ? "border-border bg-surface text-heading" : "border-border bg-background text-muted";
          return (
            <li key={n}>
              <button
                type="button"
                aria-current={isCurrent ? "step" : undefined}
                disabled={!open || busy}
                onClick={() => onOpen(n)}
                title={open ? `Open step ${n}` : isCurrent ? "You are here" : "Finish the steps before this one first"}
                className={`flex items-center gap-xs rounded-md border px-md py-xs text-body-sm transition-colors duration-hover ${tone} ${open ? "hover:border-primary" : ""} disabled:cursor-default`}
              >
                <span aria-hidden="true" className={`inline-flex h-[20px] w-[20px] items-center justify-center rounded-full border text-label ${done[n] && !isCurrent ? "border-success text-success" : "border-current"}`}>
                  {done[n] && !isCurrent ? "✓" : n}
                </span>
                <span>{label}</span>
                <span className="sr-only">({state})</span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** Inputs on the left third, results on the right two thirds; stacked on small screens, inputs first. */
export function StepLayout({ left, right, sticky = false }: { left: ReactNode; right: ReactNode; sticky?: boolean }) {
  return (
    <div className="grid gap-lg lg:grid-cols-3 lg:items-start">
      <div className={`grid gap-md lg:col-span-1 ${sticky ? "lg:sticky lg:top-lg lg:max-h-[calc(100vh-3rem)] lg:overflow-y-auto" : ""}`}>{left}</div>
      <div className="grid min-w-0 gap-md lg:col-span-2">{right}</div>
    </div>
  );
}

export function Panel({ title, description, children, actions }: { title: string; description?: ReactNode; children?: ReactNode; actions?: ReactNode }) {
  return (
    <section className="rounded-card border border-border bg-surface">
      <div className="flex flex-wrap items-start justify-between gap-sm border-b border-border px-md py-md">
        <div className="min-w-0">
          <h2 className="text-h4">{title}</h2>
          {description ? <p className="mt-xs text-body-sm text-muted">{description}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap gap-xs">{actions}</div> : null}
      </div>
      {children ? <div className="grid gap-md px-md py-md">{children}</div> : null}
    </section>
  );
}

/** The one primary Continue of a step, with the plain reason it is not ready. */
export function ContinueBar({ label = "Continue", reason, busy, onContinue }: { label?: string; reason: string | null; busy: boolean; onContinue: () => void }) {
  return (
    <div className="grid gap-xs rounded-card border border-border bg-surface px-md py-md">
      <button type="button" className={`${primaryButton} w-full`} disabled={busy || Boolean(reason)} onClick={onContinue}>
        {label}
      </button>
      {reason ? <p className="text-body-sm text-muted">{reason}</p> : null}
    </div>
  );
}

export function DataTable({ result }: { result: DataResult }) {
  return (
    <div className="overflow-x-auto rounded-md border border-border">
      <table className="w-full text-left text-body-sm">
        <thead>
          <tr className="border-b border-border text-label uppercase tracking-label text-muted">
            {result.columns.map((column, i) => (
              <th key={i} className={`px-sm py-xs font-normal ${i > 0 ? "text-right" : ""}`}>
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {result.rows.map((row, r) => (
            <tr key={r} className="border-b border-border last:border-b-0">
              {row.map((cell, i) => (
                <td key={i} className={`px-sm py-xs ${i > 0 ? "text-right font-mono text-body" : "text-heading"}`}>
                  {typeof cell === "number" ? cell.toLocaleString("en-US") : cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
