// The matching as a partner sees it (a Matching Only company's portal): who
// fits and why. Everything about the campaign that a real client would get
// (inboxes, months, emails, contacts, the outreach list) is left out or named
// neutrally. It works on finished summaries, so a real client's stay exactly
// as they are. Pure module.

import type { Detail, Summary, SummaryStep, SummaryTable } from "./core.ts";

/** Columns that count people to email. */
const DROPPED_COLUMNS = new Set(["contacts", "planContacts", "funds"]);
const COLUMN_LABEL: Record<string, string> = { plan: "Matched", outreach: "Matched", planFunds: "Matched funds" };
const DROPPED_DETAILS = new Set(["Contacts found", "Contacts in the plan"]);
const DETAIL_LABEL: Record<string, string> = { "In the plan": "Matched", "On your outreach list": "Matched" };
const MATCHED = "Matched Investors";

const n = (value: number) => value.toLocaleString("en-US");

function table(source: SummaryTable): SummaryTable {
  const columns = source.columns
    .filter((column) => !DROPPED_COLUMNS.has(column.key))
    .map((column) => ({ ...column, label: COLUMN_LABEL[column.key] ?? column.label }));
  const keep = new Set(columns.map((column) => column.key));
  // The rows too, not only the columns: what is dropped never reaches the partner's browser.
  const pick = (row: SummaryTable["rows"][number]) => Object.fromEntries(Object.entries(row).filter(([key]) => keep.has(key)));
  const details = (list: Detail[]) =>
    list.filter((item) => !DROPPED_DETAILS.has(item.label)).map((item) => ({ ...item, label: DETAIL_LABEL[item.label] ?? item.label }));
  return {
    ...source,
    columns,
    rows: source.rows.map(pick),
    ...(source.details ? { details: source.details.map(details) } : {}),
    ...(source.total ? { total: pick(source.total) } : {}),
  };
}

function planStep(step: SummaryStep): SummaryStep {
  const tables = step.tables.map((item) => ({
    ...item,
    ...(item.title ? { title: MATCHED } : {}),
    ...(item.total ? { total: { ...item.total, tier: MATCHED } } : {}),
  }));
  // The last table lists the plan's funds, one row each.
  const funds = step.tables[step.tables.length - 1]?.rows.length ?? 0;
  return {
    key: step.key,
    button: step.button,
    title: MATCHED,
    headline: { value: funds, label: funds === 1 ? "Matched fund" : "Matched funds" },
    tables,
  };
}

function investorsStep(step: SummaryStep): SummaryStep {
  const listed = step.tables[0]?.rows.filter((row) => row.outreach === "Yes").length ?? 0;
  return { ...step, headline: step.headline ? { ...step.headline, label: `Investors, ${n(listed)} matched` } : null };
}

export function partnerSummary(summary: Summary): Summary {
  return {
    ...summary,
    steps: summary.steps.map((step) => {
      const reworded = step.key === "step5" ? planStep(step) : step.key === "investors" ? investorsStep(step) : step;
      return { ...reworded, tables: reworded.tables.map(table) };
    }),
  };
}
