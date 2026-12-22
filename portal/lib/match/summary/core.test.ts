import assert from "node:assert/strict";
import { test } from "node:test";
import { landscapeSummary, matchingSummary, minus } from "./core.ts";
import { summaryFactsText } from "./email-facts.ts";
import { hasPlanStep, partnerSummaries } from "./partner.ts";
import { readFileSync } from "node:fs";
import type { CheckRow } from "../landscape/check.ts";
import type { Competitor } from "../landscape/core.ts";
import type { Investor } from "../landscape/investors.ts";

const competitor = (name: string): Competitor => ({
  id: name, name, website: `https://${name}.com/`, oneLiner: `${name} does AR`, hq: "NYC, US", stage: "Seed", geography: "United States",
  primarySector: "Fintech", secondarySectors: [], sectorsChecked: true, source: "web", why: "",
  funding: { totalRaised: "$10M", lastRound: "$5M Seed", lastRoundDate: "2025-04", investors: ["Acme VC"] },
  newsUrl: "https://news.com/a", newsTitle: "Raises $5M", links: { website: "live", news: "live" },
});
const investor = (id: string, name: string, kind: Investor["kind"] = "fund"): Investor => ({
  id, name, website: "", kind, source: "research", backed: [{ competitorId: "Monk", competitor: "Monk", round: "Seed", lead: true, sourceUrl: "" }],
});
const row = (inv: Investor, bucket: CheckRow["bucket"], firmId: string | null, action: CheckRow["action"] = null) =>
  ({ investor: inv, bucket, firmId, action, added: null }) as unknown as CheckRow;

const investors = [investor("a", "Acme VC"), investor("b", "Bolt"), investor("c", "Jane Doe", "angel")];
const rows = [row(investors[0], "in_list", "F1"), row(investors[1], "not_in_list", "F2", "bring_back"), row(investors[2], "missing_angel", null)];

test("the matching summary: one step per stage, clean numbers, (n) deductions", () => {
  const s = matchingSummary({
    clientName: "Argentl",
    dry: { totalFunds: 10172, fundCount: 1195, steps: [{ step: "financing", chosenLabels: ["Equity"], before: 10172, removed: 2567, left: 7605 }] },
    landscape: { competitors: [competitor("Monk")], investors },
    rows,
    roster: { dry: 1195, broughtBack: 1, added: 0, combined: 1196, excluded: 2, total: 1194, backed: 20, addedFailed: 0, addedMissing: 0, gone: 0 },
    plan: {
      inputs: { inboxes: 1, emailsPerInboxPerDay: 30, sendingDaysPerWeek: 5, warmupWeeks: 2, warmupPercent: 50, followUps: 1, followUpDelayDays: 7, contactsPerFund: 2, months: 2 },
      capacityContacts: 3,
      planned: [{ firmId: "F1", tier: "core", rank: 1, slots: 2 }, { firmId: "F2", tier: "core", rank: 2, slots: 1 }],
      funds: [
        { firmId: "F1", name: "Acme VC", website: "", source: "Dry Match", tier: "core", hit: [], backed: ["Monk"], sameStage: ["Monk"], lookAlike: 0.5, focus: 2, contacts: 2, rank: 1 },
        { firmId: "F2", name: "Bolt", website: "", source: "Brought back", tier: "core", hit: [], backed: ["Monk"], sameStage: [], lookAlike: 0.4, focus: 3, contacts: 2, rank: 2 },
      ],
    },
  });
  assert.deepEqual(s.steps.map((x) => x.button), ["Step 1", "Step 2", "Step 4", "Step 5"]);
  assert.equal(s.steps[0].tables[0].rows[1].removed, "(2,567)");
  assert.equal(minus(16), "(16)");
  const plan = s.steps[3];
  assert.equal(plan.headline?.value, 3);
  assert.equal(plan.tables[1].rows.length, 2);
  const facts = summaryFactsText(s, landscapeSummary({ clientName: "Argentl", companies: [competitor("Monk")], investors, rows, outreach: new Set(["F1"]) }));
  assert.match(facts, /Started from 10,172 funds/);
  assert.match(facts, /1 researched, and the 3 investors behind them/);
  assert.match(facts, /In the plan: 3 contacts at 2 funds/);
  assert.match(facts, /1\. Acme VC: Core; backed Monk\./);
  assert.match(facts, /Competitors you may name \(at most 3\): Monk\./);
  // Nothing about who confirmed or when.
  assert.ok(!JSON.stringify(s).match(/confirmed|@|20\d\d-\d\d-\d\dT/i));
});

test("the landscape overview: competitors with sources, and who is on the outreach list", () => {
  const s = landscapeSummary({ clientName: "Argentl", companies: [competitor("Monk")], investors, rows, outreach: new Set(["F1"]) });
  assert.deepEqual(s.steps.map((x) => x.button), ["Competitors", "Their Investors"]);
  // One line per row; the source and the rest are in the details.
  assert.deepEqual(Object.keys(s.steps[0].tables[0].rows[0]), ["name", "hq", "round"]);
  assert.deepEqual(s.steps[0].tables[0].details![0].find((d) => d.label === "Source")!.value, { text: "Raises $5M", href: "https://news.com/a" });
  const list = s.steps[1].tables[0].rows.map((r) => [r.name, r.outreach]);
  assert.deepEqual(list, [["Acme VC", "Yes"], ["Bolt", "No"], ["Jane Doe", "No"]]);
});

test("the partner's view: the whole roster is the match, with no trace of a campaign plan", () => {
  // 500 on the roster, 120 contacts each: a real plan would reach a fraction of them.
  const letters = (i: number) => String.fromCharCode(65 + Math.floor(i / 26), 65 + (i % 26));
  const tiers = ["core", "sphere", "tier3", "tier4", "outside"] as const;
  const funds = Array.from({ length: 500 }, (_, i) => ({
    firmId: `F${i + 1}`, name: `Fund ${letters(i)}`, website: "", source: "Dry Match", tier: tiers[i % 5], hit: [], backed: [], sameStage: [],
    lookAlike: 0.5, focus: 2, contacts: 120, rank: i + 1,
  }));
  const inputs = {
    clientName: "Argentl",
    dry: { totalFunds: 9000, fundCount: 499, steps: [] },
    landscape: { competitors: [competitor("Monk")], investors },
    rows,
    like: { companies: [competitor("Peer")], investors, rows },
    roster: { dry: 499, broughtBack: 1, added: 0, combined: 500, excluded: 0, total: 500, backed: 2, addedFailed: 0, addedMissing: 0, gone: 0 },
    funds,
  };
  const shown = partnerSummaries(inputs);
  const text = JSON.stringify(shown);
  assert.doesNotMatch(text, /120/);
  assert.doesNotMatch(text, /inbox|month|emails?\b|contact|outreach (roster|list)|\bplan\b|step5/i);
  assert.ok(!hasPlanStep(shown.matching));

  const matched = shown.matching.steps.at(-1)!;
  assert.equal(matched.title, "Matched Investors");
  assert.deepEqual(matched.headline, { value: 500, label: "Matched investors" });
  const list = matched.tables.at(-1)!;
  assert.equal(list.rows.length, 500);
  assert.deepEqual(list.columns.map((c) => c.label), ["Investor", "Type", "Tier", "Source"]);
  assert.deepEqual(Object.keys(list.rows[0]), ["name", "type", "tier", "source"]);

  // F1 and F2 are on the roster; the angel isn't in the database.
  for (const overview of [shown.landscape!, shown.peers!]) {
    const step = overview.steps[1];
    assert.equal(step.headline?.label, "Investors, 2 on the matched list");
    assert.ok(step.tables[0].columns.some((c) => c.label === "On the matched list"));
    assert.deepEqual(step.tables[0].rows.map((r) => r.outreach), ["Yes", "Yes", "No"]);
  }
});

test("a Matching Only company is finalized from its roster: no plan is read or asked for", () => {
  const server = readFileSync(new URL("./server.ts", import.meta.url), "utf8");
  assert.match(server, /const plan = matchOnly \? null : await savedPlan\(/);
  assert.match(server, /return \{ ok: true, value: \{ \.\.\.summaries, planId: null \} \};/);
});
