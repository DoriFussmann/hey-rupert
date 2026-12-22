// The matching of a Matching Only company, as its partner sees it: who fits
// and why. There is no campaign, so the Final Roster is the match: nothing
// here is read from a plan (inboxes, months, capacity), and no plan is needed.
// The same tables as a real client's are built, then the campaign's columns
// and the plan step are left out and the rest is named for a partner. A real
// client's summaries never pass through here. Pure module.

import { PLAN_DEFAULTS, type PlanFund } from "../plan/core.ts";
import {
  landscapeSummary,
  matchingSummary,
  peersSummary,
  type Detail,
  type MatchingInputs,
  type Summary,
  type SummaryStep,
  type SummaryTable,
} from "./core.ts";

const PLAN_STEP = "step5";
const MATCHED = "Matched Investors";
const ON_LIST = "On the matched list";
const DROPPED_COLUMNS = new Set(["contacts", "plan"]);
const DROPPED_DETAILS = new Set(["Contacts found", "In the plan"]);

const n = (value: number) => value.toLocaleString("en-US");

/** The table without the columns that belong to a campaign: out of the rows and details too, so they never reach the browser. */
function table(source: SummaryTable): SummaryTable {
  const columns = source.columns.filter((column) => !DROPPED_COLUMNS.has(column.key));
  const pick = (row: SummaryTable["rows"][number]) => Object.fromEntries(Object.entries(row).filter(([key]) => !DROPPED_COLUMNS.has(key)));
  const details = (list: Detail[]) => list.filter((item) => !DROPPED_DETAILS.has(item.label));
  return {
    ...source,
    columns,
    rows: source.rows.map(pick),
    ...(source.details ? { details: source.details.map(details) } : {}),
    ...(source.total ? { total: pick(source.total) } : {}),
  };
}

/** Step 4: the roster, as the matched investors. */
function rosterStep(step: SummaryStep): SummaryStep {
  return {
    ...step,
    title: MATCHED,
    headline: step.headline ? { ...step.headline, label: step.headline.value === 1 ? "Matched investor" : "Matched investors" } : null,
    tables: step.tables.map((item) => ({
      ...table(item),
      ...(item.title ? { title: "Every Matched Investor" } : {}),
      ...(item.total ? { total: { ...item.total, source: MATCHED } } : {}),
    })),
  };
}

/** An overview's investors: whether each is on the roster, never whether a campaign would reach it. */
function overview(summary: Summary): Summary {
  return {
    ...summary,
    steps: summary.steps.map((step) => {
      if (step.key !== "investors") return step;
      const listed = step.tables[0].rows.filter((row) => row.outreach === "Yes").length;
      return {
        ...step,
        headline: step.headline ? { ...step.headline, label: `Investors, ${n(listed)} on the matched list` } : null,
        tables: step.tables.map((item) => ({
          ...item,
          columns: item.columns.map((column) => (column.key === "outreach" ? { ...column, label: ON_LIST } : column)),
          ...(item.details
            ? { details: item.details.map((list) => list.map((d) => (d.label === "On your outreach list" ? { ...d, label: ON_LIST } : d))) }
            : {}),
        })),
      };
    }),
  };
}

export type PartnerInputs = Omit<MatchingInputs, "plan"> & {
  /** Every investor on the confirmed roster, with its tier. */
  funds: PlanFund[];
};

export function partnerSummaries(input: PartnerInputs): { matching: Summary; landscape: Summary | null; peers: Summary | null } {
  const { funds, ...rest } = input;
  const full = matchingSummary({ ...rest, plan: { inputs: PLAN_DEFAULTS, capacityContacts: 0, planned: [], funds } });
  const roster = new Set(funds.map((fund) => fund.firmId));
  const { clientName, landscape, like, rows } = input;
  return {
    matching: {
      ...full,
      steps: full.steps.filter((step) => step.key !== PLAN_STEP).map((step) => (step.key === "step4" ? rosterStep(step) : step)),
    },
    landscape: landscape
      ? overview(landscapeSummary({ clientName, companies: landscape.competitors, investors: landscape.investors, rows, outreach: roster }))
      : null,
    peers: like?.companies.length
      ? overview(peersSummary({ clientName, companies: like.companies, investors: like.investors, rows: like.rows, outreach: roster }))
      : null,
  };
}

/** A summary made from a campaign plan: never one a partner may see. */
export const hasPlanStep = (summary: Summary) => summary.steps.some((step) => step.key === PLAN_STEP);

export const FINALIZED_WITH_PLAN =
  "This matching was finalized with a campaign plan. Reopen Matching, finalize it again, then push.";
