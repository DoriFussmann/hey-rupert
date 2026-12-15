"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { loadDbOverview } from "@/app/admin/fund-database/versions/update-actions";
import type { DbOverview as Overview, OverviewRow } from "@/lib/fund-db/overview";

type Measure = "firms" | "contacts";

function n(value: number) {
  return value.toLocaleString("en-US");
}

function percent(part: number, whole: number) {
  if (!whole) return "0%";
  const share = (part / whole) * 100;
  return `${share > 0 && share < 1 ? "<1" : share > 99 && share < 100 ? ">99" : Math.round(share)}%`;
}

/** One row per value: its name, a bar to the largest value's scale, and the count. One hue: the bars show size only. */
function Bars({ rows, measure, more, plain }: { rows: OverviewRow[]; measure: Measure; more?: number; plain?: boolean }) {
  const sorted = [...rows].sort((a, b) => b[measure] - a[measure]);
  const top = Math.max(1, ...sorted.map((row) => row[measure]));
  return (
    <>
      <ul className="space-y-xs">
        {sorted.map((row) => (
          <li
            key={row.label}
            className="grid grid-cols-[minmax(0,11rem)_1fr_4.5rem] items-center gap-sm text-body-sm"
            title={plain ? `${row.label}: ${n(row.contacts)} contacts` : `${row.label}: ${n(row.firms)} firms, ${n(row.contacts)} contacts`}
          >
            <span className="truncate text-secondary">{row.label}</span>
            <span className="h-2 rounded-full bg-border/60">
              <span className="block h-2 rounded-full bg-primary" style={{ width: `${Math.max(1, (row[measure] / top) * 100)}%` }} />
            </span>
            <span className="text-right font-mono text-heading">{n(row[measure])}</span>
          </li>
        ))}
      </ul>
      {more ? <p className="mt-xs text-body-sm text-muted">And {n(more)} more.</p> : null}
    </>
  );
}

function Card({ title, note, children, wide }: { title: string; note?: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <section className={`rounded-card border border-border bg-surface px-lg py-md ${wide ? "lg:col-span-2" : ""}`}>
      <h4 className="text-body-sm font-medium text-heading">{title}</h4>
      {note ? <p className="mb-sm text-body-sm text-muted">{note}</p> : <div className="mb-sm" />}
      {children}
    </section>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-card border border-border bg-surface px-lg py-md">
      <p className="text-label uppercase tracking-label text-muted">{label}</p>
      <p className="text-h3 font-light text-heading">{value}</p>
      {sub ? <p className="text-body-sm text-muted">{sub}</p> : null}
    </div>
  );
}

/** The DB Overview button and its window: counts of the latest version, by firm and by contact. */
export function DbOverview({ latest }: { latest: string }) {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [measure, setMeasure] = useState<Measure>("firms");

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [open]);

  async function show() {
    setOpen(true);
    if (overview?.label === latest) return;
    setOverview(null);
    setError(null);
    try {
      const result = await loadDbOverview();
      if (result.ok) setOverview(result.overview);
      else setError(result.error);
    } catch {
      setError("The overview could not be loaded. Close this and try again.");
    }
  }

  const toggle = (value: Measure, text: string) => (
    <button
      type="button"
      aria-pressed={measure === value}
      onClick={() => setMeasure(value)}
      className={`px-md py-xs text-body-sm transition-colors duration-hover ${
        measure === value ? "bg-primary text-white" : "bg-surface text-secondary hover:text-heading"
      }`}
    >
      {text}
    </button>
  );

  return (
    <>
      <button
        type="button"
        onClick={show}
        className="rounded-md bg-primary px-md py-sm text-body-sm text-white transition-colors duration-hover hover:bg-primary-hover"
      >
        DB Overview
      </button>
      {open && typeof document !== "undefined"
        ? createPortal(
            <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-heading/40 p-md" onClick={() => setOpen(false)} role="presentation">
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                className="my-lg w-full max-w-5xl rounded-card border border-border bg-background text-left shadow-lg"
                onClick={(event) => event.stopPropagation()}
              >
                <div className="flex flex-wrap items-center justify-between gap-sm border-b border-border px-lg py-md">
                  <h3 id={titleId} className="text-h4 text-heading">
                    DB Overview <span className="font-mono text-body-sm text-muted">v{overview?.label ?? latest}</span>
                  </h3>
                  <div className="flex items-center gap-sm">
                    <div className="flex overflow-hidden rounded-md border border-border" role="group" aria-label="Count by">
                      {toggle("firms", "Firms")}
                      {toggle("contacts", "Contacts")}
                    </div>
                    <button
                      ref={closeRef}
                      type="button"
                      onClick={() => setOpen(false)}
                      className="rounded-md border border-border bg-surface px-md py-xs text-body-sm text-secondary hover:text-heading"
                    >
                      Close
                    </button>
                  </div>
                </div>

                <div className="px-lg py-md">
                  {error ? (
                    <p role="alert" className="text-body-sm text-error">
                      {error}
                    </p>
                  ) : !overview ? (
                    <p role="status" className="text-body-sm text-muted">
                      Counting v{latest}… the first time takes up to a minute.
                    </p>
                  ) : (
                    <>
                      <div className="grid grid-cols-2 gap-md lg:grid-cols-4">
                        <Tile label="Contacts" value={n(overview.records)} sub={`${n(overview.matchable)} matchable`} />
                        <Tile label="Firms" value={n(overview.firms)} sub={`${overview.contactsPerFirm.average} contacts per firm`} />
                        <Tile label="Blocked" value={n(overview.blocked)} sub={`${percent(overview.blocked, overview.records)} of contacts`} />
                        <Tile label="No Email" value={n(overview.noEmail)} sub={`${percent(overview.noEmail, overview.records)} of contacts`} />
                      </div>

                      <div className="mt-md grid gap-md lg:grid-cols-2">
                        <Card
                          title="Firms by Number of Contacts"
                          note={`Half the firms have ${n(overview.contactsPerFirm.median)} or fewer; the largest has ${n(overview.contactsPerFirm.largest)}.`}
                        >
                          {/* Size bands keep their order: they are a scale, not a ranking. */}
                          <SizeBars rows={overview.bySize} measure={measure} />
                        </Card>
                        <Card title="Firms With the Most Contacts" note="The ten largest.">
                          <Bars rows={overview.largestFirms.map((firm) => ({ label: firm.name, firms: firm.contacts, contacts: firm.contacts }))} measure="contacts" plain />
                        </Card>
                        {overview.groups.map((group) => (
                          <Card key={group.column} title={group.title} note={group.note}>
                            <Bars rows={group.rows} measure={measure} more={group.more} />
                          </Card>
                        ))}
                        <Card title="How Complete the Records Are" note="Share of contacts with each field filled." wide>
                          <ul className="grid gap-x-lg gap-y-xs sm:grid-cols-2 lg:grid-cols-3">
                            {overview.coverage.map((item) => (
                              <li
                                key={item.field}
                                className="grid grid-cols-[minmax(0,8rem)_1fr_3rem] items-center gap-sm text-body-sm"
                                title={`${item.field}: ${n(item.filled)} of ${n(overview.records)} contacts`}
                              >
                                <span className="truncate text-secondary">{item.field}</span>
                                <span className="h-2 rounded-full bg-border/60">
                                  <span className="block h-2 rounded-full bg-primary" style={{ width: `${overview.records ? (item.filled / overview.records) * 100 : 0}%` }} />
                                </span>
                                <span className="text-right font-mono text-heading">{percent(item.filled, overview.records)}</span>
                              </li>
                            ))}
                          </ul>
                        </Card>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

/** Like Bars, but in the order given. */
function SizeBars({ rows, measure }: { rows: OverviewRow[]; measure: Measure }) {
  const top = Math.max(1, ...rows.map((row) => row[measure]));
  return (
    <ul className="space-y-xs">
      {rows.map((row) => (
        <li
          key={row.label}
          className="grid grid-cols-[minmax(0,11rem)_1fr_4.5rem] items-center gap-sm text-body-sm"
          title={`${row.label}: ${n(row.firms)} firms, ${n(row.contacts)} contacts`}
        >
          <span className="truncate text-secondary">{row.label}</span>
          <span className="h-2 rounded-full bg-border/60">
            <span className="block h-2 rounded-full bg-primary" style={{ width: `${Math.max(1, (row[measure] / top) * 100)}%` }} />
          </span>
          <span className="text-right font-mono text-heading">{n(row[measure])}</span>
        </li>
      ))}
    </ul>
  );
}
