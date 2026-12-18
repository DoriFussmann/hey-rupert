"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ContactSearch, DealsTab, FirmDetail, FirmSearch } from "@/app/admin/fund-database/versions/db-search";
import { loadDbOverview } from "@/app/admin/fund-database/versions/update-actions";
import { overviewMarkdown, wholePercent, type DealRow, type DbOverview as Overview, type OverviewRow } from "@/lib/fund-db/overview";

type Measure = "firms" | "contacts";
/** What a bar's percent is a share of: all funds or all contacts (deals: funds with deals, all deals). */
type Totals = { firms: number; contacts: number };

function n(value: number) {
  return value.toLocaleString("en-US");
}

const percent = wholePercent;

/** One row per value: its name, a bar to the largest value's scale, and the count. One hue: the bars show size only. */
function Bars({ rows, measure, totals, more, plain }: { rows: OverviewRow[]; measure: Measure; totals: Totals; more?: number; plain?: boolean }) {
  const sorted = [...rows].sort((a, b) => b[measure] - a[measure]);
  const top = Math.max(1, ...sorted.map((row) => row[measure]));
  return (
    <>
      <ul className="space-y-xs">
        {sorted.map((row) => (
          <li
            key={row.label}
            className="grid grid-cols-[minmax(0,11rem)_1fr_7rem] items-center gap-sm text-body-sm"
            title={plain ? `${row.label}: ${n(row.contacts)} contacts` : `${row.label}: ${n(row.firms)} firms, ${n(row.contacts)} contacts`}
          >
            <span className="truncate text-secondary">{row.label}</span>
            <span className="h-2 rounded-full bg-border/60">
              <span className="block h-2 rounded-full bg-primary" style={{ width: `${Math.max(1, (row[measure] / top) * 100)}%` }} />
            </span>
            <Count value={row[measure]} whole={totals[measure]} />
          </li>
        ))}
      </ul>
      {more ? <p className="mt-xs text-body-sm text-muted">And {n(more)} more.</p> : null}
    </>
  );
}

function Card({ title, note, children, wide }: { title: string; note?: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <section className={`rounded-card border border-border bg-surface px-lg py-md ${wide ? "lg:col-span-2 2xl:col-span-3" : ""}`}>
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
  const [tab, setTab] = useState<"firms" | "contacts" | "deals">("firms");
  const [openFirm, setOpenFirm] = useState<string | null>(null);
  // Counts follow the tab: funds on Firms, contacts on Contacts, deals on Deals.
  const measure: Measure = tab === "firms" ? "firms" : "contacts";
  const bodyRef = useRef<HTMLDivElement>(null);
  const openFund = (firmId: string) => {
    setOpenFirm(firmId);
    bodyRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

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

  const toggle = (value: "firms" | "contacts" | "deals", text: string) => (
    <button
      type="button"
      aria-pressed={tab === value}
      onClick={() => setTab(value)}
      className={`px-md py-xs text-body-sm transition-colors duration-hover ${
        tab === value ? "bg-primary text-white" : "bg-surface text-secondary hover:text-heading"
      }`}
    >
      {text}
    </button>
  );

  // Percents are shares of all funds or all contacts; for deals, of funds with deals or of all deals.
  const all: Totals = { firms: overview?.firms ?? 0, contacts: overview?.contacts ?? overview?.records ?? 0 };
  const deals: Totals = { firms: overview?.deals?.funds ?? 0, contacts: overview?.deals?.total ?? 0 };

  function download() {
    if (!overview) return;
    const blob = new Blob([overviewMarkdown(overview)], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `DB Overview v${overview.label}.md`;
    link.click();
    URL.revokeObjectURL(url);
  }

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
                className="my-lg w-full max-w-[96rem] rounded-card border border-border bg-background text-left shadow-lg"
                onClick={(event) => event.stopPropagation()}
              >
                <div className="flex flex-wrap items-center justify-between gap-sm border-b border-border px-lg py-md">
                  <h3 id={titleId} className="text-h4 text-heading">
                    DB Overview <span className="font-mono text-body-sm text-muted">v{overview?.label ?? latest}</span>
                  </h3>
                  <div className="flex items-center gap-sm">
                    <div className="flex overflow-hidden rounded-md border border-border" role="group" aria-label="View">
                      {toggle("firms", "Firms")}
                      {toggle("contacts", "Contacts")}
                      {toggle("deals", "Deals")}
                    </div>
                    <button
                      type="button"
                      onClick={download}
                      disabled={!overview}
                      className="rounded-md border border-border bg-surface px-md py-xs text-body-sm text-secondary hover:text-heading disabled:opacity-40"
                    >
                      Download .md
                    </button>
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

                <div ref={bodyRef} className="px-lg py-md">
                  {openFirm ? (
                    <div className="mb-md">
                      <FirmDetail firmId={openFirm} onClose={() => setOpenFirm(null)} />
                    </div>
                  ) : null}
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
                      <div className="mb-md">
                        {tab === "firms" ? (
                          <FirmSearch onOpen={openFund} />
                        ) : tab === "contacts" ? (
                          <ContactSearch onOpen={openFund} />
                        ) : (
                          <DealsTab onOpen={openFund} />
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-md lg:grid-cols-3 2xl:grid-cols-6">
                        <Tile
                          label="Funds"
                          value={n(overview.firms)}
                          sub={overview.overviews > 0 ? `${n(overview.overviews)} with an Overview row` : `${overview.contactsPerFirm.average} contacts per firm`}
                        />
                        <Tile label="Contacts" value={n(overview.contacts)} sub={`${n(overview.matchable)} matchable`} />
                        <Tile
                          label="Funds Without Contacts"
                          value={n(overview.firmsWithoutContacts)}
                          sub={`${percent(overview.firmsWithoutContacts, overview.firms)} of funds`}
                        />
                        <Tile
                          label="Funds With Deals"
                          value={n(overview.deals.funds)}
                          sub={`${n(overview.deals.total)} deals listed, ${percent(overview.deals.funds, overview.firms)} of funds`}
                        />
                        <Tile label="Blocked" value={n(overview.blocked)} sub={`${percent(overview.blocked, overview.contacts)} of contacts`} />
                        <Tile label="No Email" value={n(overview.noEmail)} sub={`${percent(overview.noEmail, overview.contacts)} of contacts`} />
                      </div>

                      <div className="mt-md grid gap-md lg:grid-cols-2 2xl:grid-cols-3">
                        {tab !== "deals" ? (
                          <>
                            <Card
                              title="Firms by Number of Contacts"
                              note={`Half the firms have ${n(overview.contactsPerFirm.median)} or fewer; the largest has ${n(overview.contactsPerFirm.largest)}.`}
                            >
                              {/* Size bands keep their order: they are a scale, not a ranking. */}
                              <SizeBars rows={overview.bySize} measure={measure} totals={all} />
                            </Card>
                            <Card title="Firms With the Most Contacts" note="The ten largest.">
                              <Bars rows={overview.largestFirms.map((firm) => ({ label: firm.name, firms: firm.contacts, contacts: firm.contacts }))} measure="contacts" totals={all} plain />
                            </Card>
                            {overview.groups.map((group) => (
                              <Card key={group.column} title={group.title} note={group.note}>
                                <Bars rows={group.rows} measure={measure} totals={all} more={group.more} />
                              </Card>
                            ))}
                          </>
                        ) : null}
                        {tab === "deals" && overview.deals.total > 0 ? (
                          <>
                            <Card
                              title="Deals by Round"
                              note={`${n(overview.deals.total)} deals at ${n(overview.deals.funds)} funds; ${n(overview.deals.lead)} led, ${n(overview.deals.followOn)} follow-ons. Firms counts funds, Contacts counts deals.`}
                            >
                              <DealBars rows={overview.deals.byRound} measure={measure} totals={deals} />
                            </Card>
                            <Card title="Deals by Year" note="When the round was announced.">
                              <DealBars rows={overview.deals.byYear} measure={measure} totals={deals} ordered />
                            </Card>
                            <Card title="Funds by Number of Deals" note="Funds with at least one deal listed.">
                              <DealBars rows={overview.deals.byCount} measure={measure} totals={deals} ordered />
                            </Card>
                          </>
                        ) : null}
                        {tab === "firms" && overview.fundCoverage.length > 0 ? (
                          <Card title="How Complete the Funds Are" note="Share of funds with each fund field filled." wide>
                            <Coverage items={overview.fundCoverage} whole={overview.firms} unit="funds" />
                          </Card>
                        ) : null}
                        {tab === "contacts" ? (
                          <Card title="How Complete the Contacts Are" note="Share of contacts with each field filled." wide>
                            <Coverage items={overview.coverage} whole={overview.contacts} unit="contacts" />
                          </Card>
                        ) : null}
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

/** Share of a whole with each field filled, three columns. */
function Coverage({ items, whole, unit }: { items: { field: string; filled: number }[]; whole: number; unit: string }) {
  return (
    <ul className="grid gap-x-lg gap-y-xs sm:grid-cols-2 lg:grid-cols-3">
      {items.map((item) => (
        <li
          key={item.field}
          className="grid grid-cols-[minmax(0,8rem)_1fr_3rem] items-center gap-sm text-body-sm"
          title={`${item.field}: ${n(item.filled)} of ${n(whole)} ${unit}`}
        >
          <span className="truncate text-secondary">{item.field}</span>
          <span className="h-2 rounded-full bg-border/60">
            <span className="block h-2 rounded-full bg-primary" style={{ width: `${whole ? (item.filled / whole) * 100 : 0}%` }} />
          </span>
          <span className="text-right font-mono text-heading">{percent(item.filled, whole)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Deals counts drawn like the other bars: Firms counts funds, Contacts counts deals. */
function DealBars({ rows, measure, totals, ordered }: { rows: DealRow[]; measure: Measure; totals: Totals; ordered?: boolean }) {
  const mapped = rows.map((row) => ({ label: row.label, firms: row.funds, contacts: row.deals }));
  return ordered ? <SizeBars rows={mapped} measure={measure} totals={totals} /> : <Bars rows={mapped} measure={measure} totals={totals} />;
}

/** A count and its share of the whole, rounded: "1,234 · 43%". */
function Count({ value, whole }: { value: number; whole: number }) {
  return (
    <span className="whitespace-nowrap text-right font-mono text-heading">
      {n(value)} <span className="text-muted">{percent(value, whole)}</span>
    </span>
  );
}

/** Like Bars, but in the order given. */
function SizeBars({ rows, measure, totals }: { rows: OverviewRow[]; measure: Measure; totals: Totals }) {
  const top = Math.max(1, ...rows.map((row) => row[measure]));
  return (
    <ul className="space-y-xs">
      {rows.map((row) => (
        <li
          key={row.label}
          className="grid grid-cols-[minmax(0,11rem)_1fr_7rem] items-center gap-sm text-body-sm"
          title={`${row.label}: ${n(row.firms)} firms, ${n(row.contacts)} contacts`}
        >
          <span className="truncate text-secondary">{row.label}</span>
          <span className="h-2 rounded-full bg-border/60">
            <span className="block h-2 rounded-full bg-primary" style={{ width: `${Math.max(1, (row[measure] / top) * 100)}%` }} />
          </span>
          <Count value={row[measure]} whole={totals[measure]} />
        </li>
      ))}
    </ul>
  );
}
