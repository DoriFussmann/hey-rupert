import { test } from "node:test";
import assert from "node:assert/strict";
import { planFileName, planMarkdown } from "./plan-md.ts";
import { sizeForFunds } from "./plan.ts";
import type { BuildSummary } from "./planner.ts";

const summary: BuildSummary = {
  settings: { lookalikeCut: 0.45, profile: true, legacy: true },
  counts: { onList: 1234, viaDeal: 133, viaLookalike: 400, viaCoinvestor: 23, viaLegacy: 78, viaProfile: 600, viaMandate: 0, viaNamedOnly: 0, wave1: 111, wave2: 167, wave3: 356, wave4: 600, alreadyContacted: 110, removedConflicts: 9, filteredOut: 70, megaList: 260, nameOnly: 74 },
  size: { all: sizeForFunds(1234, "2027-01-04"), contactsOnly: sizeForFunds(1100, "2027-01-04") },
  noContact: 134,
  ladder: [{ cut: 0.5, funds: 271, estimate: 1100 }, { cut: 0.45, funds: 600, estimate: 1234 }, { cut: 0.4, funds: 1070, estimate: 1500 }],
  legacy: { planned: 278, emailed: 136, notEmailed: 142, found: { emailed: 110, notEmailed: 60 }, leftOut: { emailed: 6, notEmailed: 4, reasons: [{ reason: "Email domain blocked after bounces", funds: 6 }] }, notFound: { emailed: 20, notEmailed: 78 }, carriedOnly: 78, roster: { total: 1227, found: 900 }, planAt: "2026-11-05T19:20:03Z" },
  start: "2027-01-04",
  at: "2026-12-30T23:10:00.000Z",
};

test("the plan as Markdown: settings, plan, reasons, comparison, other settings, months, left out and every fund", () => {
  const md = planMarkdown({
    client: "Argentl",
    saved: true,
    summary,
    months: [{ month: 1, from: "2027-01-04", to: "2027-02-02", first: 250, follow: 220, w1: 60, w2: 100, w3: 90, w4: 0 }],
    leftOut: [{ group: "Already emailed", reason: "Already emailed in the current campaign", funds: 110 }],
    funds: [
      { rank: 1, firmId: "F00523", name: "Andreessen Horowitz (a16z)", wave: 1, score: 100, reasons: ["Led Series D of Decagon, Jan 2026", "Sibling of X | Y"], notes: ["stage unknown"], contact: "Jane Doe, Partner" },
      { rank: 2, firmId: "F1", name: "No Contact Fund", wave: 4, score: 3, reasons: ["Profile match: invests at Seed in Fintech"], notes: [], contact: "contact to find" },
    ],
  });
  assert.ok(md.startsWith("# Argentl: investor list and sending plan\n"));
  assert.ok(md.includes("The saved list, built 2026-12-30 23:10 UTC."));
  assert.ok(md.includes("- Lookalike similarity: 0.45 or more"));
  assert.ok(md.includes("- Funds on the current plan not emailed yet: carried over"));
  assert.ok(md.includes(`| Every fund on the list (a contact found for each fund without one) | 1,234 | 2,468 | ${summary.size.all.sendingDays} | ${summary.size.all.weeks} | ${summary.size.all.months} | ${summary.size.all.lastDay} |`));
  assert.ok(md.includes("| Lookalike of one of those funds | 400 |"));
  assert.ok(!md.includes("| Mandate match |")); // empty reasons are left out
  assert.ok(md.includes("| **On the list** | 1,234 |"));
  assert.ok(md.includes("The new engine found 61% of it by itself."));
  assert.ok(md.includes("| Not found by the new engine | 98 | 20 | 78 |"));
  assert.ok(md.includes("| 0.45 or more | 600 | 1,234 |") && md.includes("| built |"));
  assert.ok(md.includes("| 0.40 or more | 1,070 | about 1,500 |"));
  assert.ok(md.includes("| Month 1 | 2027-01-04 to 2027-02-02 | 250 | 220 | 60 | 100 | 90 | 0 |"));
  assert.ok(md.includes("| Already emailed | Already emailed in the current campaign | 110 |"));
  assert.ok(md.includes("## The list (2 funds)"));
  // A pipe in a reason must not break the table.
  assert.ok(md.includes("| 1 | Andreessen Horowitz (a16z) | F00523 | 1 | 100 | Led Series D of Decagon, Jan 2026; Sibling of X / Y | stage unknown | Jane Doe, Partner |"));
  assert.ok(md.includes("| 2 | No Contact Fund | F1 | 4 | 3 | Profile match: invests at Seed in Fintech |  | contact to find |"));
  assert.ok(md.endsWith("\n"));
});

test("a calculation that was not saved: the numbers, no fund list; a client with no current plan has no comparison", () => {
  const md = planMarkdown({ client: "Argentl", saved: false, summary: { ...summary, legacy: null } });
  assert.ok(md.includes("A calculation only (Recalculate)"));
  assert.ok(!md.includes("## The list") && !md.includes("## Month by month") && !md.includes("## Compared with the current plan"));
  assert.ok(!md.includes("Funds on the current plan not emailed yet"));
  assert.equal(planFileName("Argentl", summary.at, false), "argentl-investor-plan-2026-12-30-calculation.md");
  assert.equal(planFileName("Ra'Zhinda Technology", summary.at, true), "ra-zhinda-technology-investor-plan-2026-12-30.md");
  assert.equal(planFileName("  ", summary.at, true), "client-investor-plan-2026-12-30.md");
});
