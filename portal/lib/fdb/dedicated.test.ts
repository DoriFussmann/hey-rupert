import { test } from "node:test";
import assert from "node:assert/strict";
import { addFirmHref, addFirmPrefill, filterFunds, readCandidates, readFundRow, readProposal, summarize, type DedicatedFund } from "./dedicated.ts";

const fund = (id: string, name: string, mandates: string[], strength: DedicatedFund["strength"], extra: Partial<DedicatedFund> = {}): DedicatedFund => ({
  id, name, domain: `${name.toLowerCase()}.vc`, type: "VC", hq: "United States", stage: "Seed", mandates, strength, sectors: "", inactive: false, ...extra,
});
const FUNDS = [
  fund("F1", "Beta", ["Women Founders", "Black Founders"], "Priority"),
  fund("F2", "Alpha", ["Women Founders"], "Exclusive"),
  fund("F3", "Gamma", ["LGBTQ+ Founders"], null, { inactive: true }),
];

test("dedicated: a fund counts once in the total and once in each of its groups", () => {
  const summary = summarize(FUNDS);
  assert.deepEqual([summary.total, summary.exclusive, summary.priority, summary.notStated, summary.inactive], [3, 1, 1, 1, 1]);
  assert.equal(summary.groups.length, 15);
  const of = (label: string) => summary.groups.find((group) => group.label === label);
  assert.deepEqual(of("Women Founders"), { label: "Women Founders", group: "founder", total: 2, exclusive: 1, priority: 1 });
  assert.equal(of("Black Founders")?.total, 1);
  assert.equal(of("LGBTQ+ Founders")?.total, 1);
  assert.equal(of("Veteran Founders")?.total, 0);
});

test("dedicated: filter by group, strength and name; Exclusive first", () => {
  assert.deepEqual(filterFunds(FUNDS, {}).map((entry) => entry.id), ["F2", "F1", "F3"]);
  assert.deepEqual(filterFunds(FUNDS, { group: "Women Founders" }).map((entry) => entry.id), ["F2", "F1"]);
  assert.deepEqual(filterFunds(FUNDS, { strength: "Not stated" }).map((entry) => entry.id), ["F3"]);
  assert.deepEqual(filterFunds(FUNDS, { group: "Women Founders", strength: "Priority", query: "bet" }).map((entry) => entry.id), ["F1"]);
  assert.deepEqual(filterFunds(FUNDS, { query: "f3" }).map((entry) => entry.id), ["F3"]);
});

test("dedicated: a row's fields are read in the list's spelling", () => {
  assert.deepEqual(readFundRow({ mandate: "black founders; Women Founders", mandate_strength: "exclusive", mandate_sectors: " Health " }), { mandates: ["Women Founders", "Black Founders"], strength: "Exclusive", sectors: "Health" });
  assert.deepEqual(readFundRow({ mandate: null }), { mandates: [], strength: null, sectors: "" });
});

test("dedicated: research is kept to the list; no mandate means no strength or sectors; a source must be a web address", () => {
  assert.deepEqual(readProposal({ mandates: ["Women Founders", "Space Founders"], strength: "Exclusive", sectors: "Health", evidence: " Says  so. ", source: "https://x.vc/about" }), {
    mandates: ["Women Founders"], strength: "Exclusive", sectors: "Health", evidence: "Says so.", source: "https://x.vc/about",
  });
  assert.deepEqual(readProposal({ mandates: [], strength: "Priority", sectors: "Health", evidence: "Nothing stated.", source: "their site" }), { mandates: [], strength: null, sectors: "", evidence: "Nothing stated.", source: "" });
  assert.deepEqual(readProposal({ mandates: "nonsense", source: "javascript:alert(1)" }).source, "");
});

test("dedicated: candidates carry the group asked for, once each by name, capped", () => {
  const list = readCandidates(
    [{ name: "Alpha", website: "alpha.vc", also: ["Black Founders", "Nope"], strength: "Priority", evidence: "x", source: "https://a.vc" }, { name: "alpha" }, { website: "no-name.vc" }, null, { name: "Beta" }],
    "Women Founders",
  );
  assert.deepEqual(list.map((entry) => entry.name), ["Alpha", "Beta"]);
  assert.deepEqual(list[0].mandates, ["Women Founders", "Black Founders"]);
  assert.equal(list[0].strength, "Priority");
  assert.deepEqual(readCandidates([{ name: "A" }], "Space Founders"), []);
  assert.equal(readCandidates(Array.from({ length: 30 }, (_, index) => ({ name: `Fund ${index}` })), "Women Founders").length, 15);
  assert.deepEqual(readCandidates("not a list", "Women Founders"), []);
});

test("dedicated: the Add a Firm link round-trips, and drops mandate values off the list", () => {
  const href = addFirmHref({ name: "Alpha & Co", website: "alpha.vc", hq: "Canada", mandates: ["Women Founders", "LGBTQ+ Founders"], strength: "Exclusive", sectors: "Health", source: "https://alpha.vc/about" });
  assert.ok(href.startsWith("/admin/fund-database/db?tab=add&kind=firm&"));
  const params = Object.fromEntries(new URL(href, "https://x").searchParams);
  assert.deepEqual(addFirmPrefill(params), {
    fields: { "Firm Name": "Alpha & Co", Website: "alpha.vc", "HQ Country": "Canada", Mandate: "Women Founders; LGBTQ+ Founders", "Mandate Strength": "Exclusive", "Mandate Sectors": "Health" },
    source: "https://alpha.vc/about",
  });
  assert.deepEqual(addFirmPrefill({ tab: "add", mandate: "Space Founders", strength: "Exclusive" }), { fields: {}, source: "" });
  assert.equal(addFirmHref({ mandates: [] }), "/admin/fund-database/db?tab=add&kind=firm");
});
