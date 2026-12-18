import assert from "node:assert/strict";
import { test } from "node:test";
import { whyLines, type WhyInput } from "./reply-why.ts";

const empty: WhyInput = {
  source: null,
  criteria: [],
  backed: [],
  comparables: [],
  clientNamed: false,
  investments: [],
  profile: null,
  site: null,
  added: null,
  listReasons: [],
  listWhy: "",
};

test("a Dry Match fund: the client's criteria, the competitor it backed with its round, its profile and website", () => {
  const lines = whyLines({
    ...empty,
    source: "dry",
    criteria: [
      { step: "financing", labels: ["Equity"] },
      { step: "stage", labels: ["Series A"] },
      { step: "geography", labels: ["United States", "Israel"] },
      { step: "sector", labels: ["Software & IT"] },
    ],
    backed: ["Upflow"],
    investments: [{ company: "Upflow", round: "Seed", date: "", url: "https://example.com/upflow" }],
    profile: { type: "VC", stages: ["Seed", "Series A"], financing: [], industries: ["Software"], verticals: ["SaaS"], geography: ["Europe"], hq: "New York, US" },
    site: { at: "2026-10-21", description: "Seed and early Series A investor in B2B software.", stages: ["Seed", "Series A"], sectors: [] },
  });
  assert.equal(lines[0], "It passed every filter of the client's search: financing Equity; stage Series A; geography United States, Israel; sector Software & IT.");
  assert.equal(lines[1], "It backed a competitor of the founder's company: Upflow (Seed, https://example.com/upflow).");
  assert.match(lines[2], /^The Fund Database lists it as: type VC; stages Seed, Series A; sectors Software, SaaS; invests in Europe; based in New York, US\.$/);
  assert.match(lines[3], /^Its website \(checked 2026-10-21\) said: "Seed and early Series A investor in B2B software\."; stages Seed, Series A\.$/);
  assert.equal(lines.length, 4);
});

test("an added fund, named by the founder, with nothing else known", () => {
  const lines = whyLines({ ...empty, source: "added", clientNamed: true, added: { description: "Fintech seed fund", notes: "", sources: ["https://a.example"] } });
  assert.deepEqual(lines, [
    "Rupert added it by hand during the research.",
    "The founder named this fund as one to pitch.",
    "Recorded when added: Fintech seed fund",
    "Sources: https://a.example",
  ]);
});

test("nothing on record gives no lines", () => {
  assert.deepEqual(whyLines(empty), []);
});

test("a backed company with only a source link shows the link, with no empty parts", () => {
  const lines = whyLines({ ...empty, comparables: ["Acme"], investments: [{ company: "acme", round: "", date: "", url: "https://x.example" }] });
  assert.deepEqual(lines, ["It backed a company like the founder's: Acme (https://x.example)."]);
});
