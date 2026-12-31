// The list and its plan as a Markdown file (Step 4, "Download Plan"): what was
// built, with which settings, how long the campaign runs and every fund with
// its reason. Pure: the screen writes a calculation that was not saved with
// the same function, without the fund list.

import { ladderRows, type BuildSummary } from "./planner.ts";
import type { PlanSize } from "./plan.ts";

export type MonthLine = { month: number; from: string; to: string; first: number; follow: number; w1: number; w2: number; w3: number; w4: number };
export type FundLine = { rank: number; firmId: string; name: string; wave: number | null; score: number | null; reasons: string[]; contact: string; notes: string[] };
export type LeftOutLine = { group: string; reason: string; funds: number };

const n = (value: number) => value.toLocaleString("en-US");
/** A table cell: no pipes or line breaks. */
const cell = (text: string | number | null | undefined) => String(text ?? "").replace(/\|/g, "/").replace(/\s*\n\s*/g, " ").trim();
const table = (head: string[], rows: (string | number | null | undefined)[][]) => [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)].join("\n");
const sizeRow = (label: string, s: PlanSize) => [label, n(s.funds), n(s.emails), n(s.sendingDays), s.weeks, s.months, s.lastDay ?? ""];

export function planMarkdown(input: {
  client: string;
  /** False for a Recalculate that was not saved: the numbers only, no fund list. */
  saved: boolean;
  summary: BuildSummary;
  months?: MonthLine[];
  funds?: FundLine[];
  leftOut?: LeftOutLine[];
  databaseVersion?: string | null;
}): string {
  const { summary: s } = input;
  const c = s.counts;
  const out: string[] = [];
  out.push(`# ${input.client}: investor list and sending plan`, "");
  out.push(input.saved ? `The saved list, built ${s.at.slice(0, 16).replace("T", " ")} UTC.` : `A calculation only (Recalculate), run ${s.at.slice(0, 16).replace("T", " ")} UTC. Nothing was saved, so there is no fund list below.`);
  if (input.databaseVersion) out.push(`Funds Database v${input.databaseVersion}.`);
  out.push("", "## Settings", "");
  out.push(`- Lookalike similarity: ${s.settings.lookalikeCut.toFixed(2)} or more`);
  out.push(`- Profile matches (stated specialists in Wave 3, the rest Wave 4): ${s.settings.profile ? "included" : "not included"}`);
  if (s.legacy) out.push(`- Funds on the current plan not emailed yet: ${s.settings.legacy ? "carried over" : "not carried over"}`);
  out.push(`- Sending: 15 emails a day for the first 10 sending days, then 30. Monday to Friday. One follow-up a fund, 7 days after the first email. A month is 4.3 weeks. First email ${s.start}.`);

  out.push("", "## The plan", "");
  out.push(table(["Plan", "Funds", "Emails", "Sending days", "Weeks", "Months", "Last email"], [sizeRow("Every fund on the list (a contact found for each fund without one)", s.size.all), sizeRow("Only funds with a contact today", s.size.contactsOnly)]));

  out.push("", "## How the funds got on the list", "", "Each fund is counted once, under the strongest reason it is on the list.", "");
  out.push(
    table(
      ["Reason", "Funds"],
      (
        [
          ["In a comparable's round", c.viaDeal],
          ["Lookalike of one of those funds", c.viaLookalike],
          ["Co-investor of a fund on the list", c.viaCoinvestor],
          ["Mandate match", c.viaMandate],
          ["Carried over from the current plan only", c.viaLegacy],
          ["Stated specialist (Wave 3)", c.specialists ?? 0],
          ["Other profile match (Wave 4)", c.viaProfile === undefined ? undefined : c.viaProfile - (c.specialists ?? 0)],
          ["Named by the client only", c.viaNamedOnly],
          ["**On the list**", c.onList],
        ] as [string, number | undefined][]
      )
        .filter(([label, count]) => (count ?? 0) > 0 || label.startsWith("**"))
        .map(([label, count]) => [label, n(count ?? 0)]),
    ),
  );
  out.push("", `- Waves: 1 = ${n(c.wave1 ?? 0)}, 2 = ${n(c.wave2 ?? 0)}, 3 = ${n(c.wave3 ?? 0)}, 4 = ${n(c.wave4 ?? 0)}`);
  out.push(`- No contact yet (one to find before the sending day): ${n(s.noContact)}`);
  out.push(`- Already emailed or queued by the live campaign, kept off the list: ${n(c.alreadyContacted ?? 0)}`);
  out.push(`- Removed for a conflict with a direct competitor: ${n(c.removedConflicts ?? 0)}`);
  out.push(`- Left out by a filter or an exclusion: ${n(c.filteredOut ?? 0)}`);
  out.push(`- Funds in the comparables' rounds before any filter: ${n(c.megaList ?? 0)} (plus ${n(c.nameOnly ?? 0)} investors known by name only)`);

  if (s.legacy) {
    const l = s.legacy;
    out.push("", "## Compared with the current plan", "");
    out.push(`The current plan is the list legacy matching chose for sending${l.planAt ? ` (confirmed ${l.planAt.slice(0, 10)})` : ""}. The new engine found ${l.planned ? Math.round(((l.found.emailed + l.found.notEmailed) / l.planned) * 100) : 0}% of it by itself.`, "");
    out.push(
      table(
        ["", "Funds", "Already emailed", "Not emailed yet"],
        [
          ["On the current plan", n(l.planned), n(l.emailed), n(l.notEmailed)],
          ["Found by the new engine too", n(l.found.emailed + l.found.notEmailed), n(l.found.emailed), n(l.found.notEmailed)],
          ["Found, but left out by a filter or a conflict", n(l.leftOut.emailed + l.leftOut.notEmailed), n(l.leftOut.emailed), n(l.leftOut.notEmailed)],
          ["Not found by the new engine", n(l.notFound.emailed + l.notFound.notEmailed), n(l.notFound.emailed), n(l.notFound.notEmailed)],
        ],
      ),
    );
    if (l.leftOut.reasons.length) out.push("", `Left out by: ${l.leftOut.reasons.map((r) => `${r.reason} (${n(r.funds)})`).join("; ")}.`);
    out.push("", `On the list only because they are carried over: ${n(l.carriedOnly)}.${l.roster ? ` Of the ${n(l.roster.total)} funds on the wider legacy roster, the new engine found ${n(l.roster.found)}.` : ""}`);
  }

  out.push("", "## Other similarity settings", "", "The row marked built is exact; the others are estimates from this list.", "");
  out.push(table(["Similarity", "Lookalikes before filters", "Funds on the list", "Sending days", "Weeks", "Months", ""], ladderRows(s).map((r) => [`${r.cut.toFixed(2)} or more`, n(r.lookalikes), r.built ? n(r.funds) : `about ${n(r.funds)}`, r.built ? n(r.size.sendingDays) : `about ${n(r.size.sendingDays)}`, r.size.weeks, r.size.months, r.built ? "built" : ""])));

  if (input.months?.length) {
    out.push("", "## Month by month", "", "A month is a month of the service (4.3 weeks of sending days), counted from the first email.", "");
    out.push(table(["Month", "Dates", "First emails", "Follow-ups", "Wave 1", "Wave 2", "Wave 3", "Wave 4"], input.months.map((m) => [`Month ${m.month}`, `${m.from} to ${m.to}`, n(m.first), n(m.follow), n(m.w1), n(m.w2), n(m.w3), n(m.w4)])));
  }
  if (input.leftOut?.length) {
    out.push("", "## Left off the list", "");
    out.push(table(["Group", "Reason", "Funds"], input.leftOut.map((r) => [r.group, r.reason, n(r.funds)])));
  }
  if (input.funds?.length) {
    out.push("", `## The list (${n(input.funds.length)} funds)`, "");
    out.push(table(["#", "Fund", "FirmID", "Wave", "Score", "Why it is here", "Check", "Contact"], input.funds.map((f) => [f.rank, f.name, f.firmId, f.wave ?? "", f.score ?? "", f.reasons.join("; "), f.notes.join("; "), f.contact])));
  }
  return `${out.join("\n")}\n`;
}

/** A file name for the download: the client, the date, and whether it was saved. */
export function planFileName(client: string, at: string, saved: boolean) {
  const slug = client.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "client";
  return `${slug}-investor-plan-${at.slice(0, 10)}${saved ? "" : "-calculation"}.md`;
}
