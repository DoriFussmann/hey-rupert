import { test } from "node:test";
import assert from "node:assert/strict";
import { MANDATE_LABELS, checkMandateFields, mandateMatch, readMandates, readStrength } from "./mandates.ts";
import { FIRM_EDITABLE } from "./flows.ts";
import { TABS, exportHeaders } from "./tabs.ts";

test("mandates: the list has 15 values, read case-blind, in list order, unknown values apart", () => {
  assert.equal(MANDATE_LABELS.length, 15);
  assert.deepEqual(readMandates("black founders; Women Founders; women founders ;Space Founders"), { labels: ["Women Founders", "Black Founders"], unknown: ["Space Founders"] });
  assert.deepEqual(readMandates(null), { labels: [], unknown: [] });
  assert.equal(readStrength(" exclusive "), "Exclusive");
  assert.equal(readStrength("strong"), null);
});

test("mandates: a match is the same box, or the umbrella for any identity box", () => {
  assert.deepEqual(mandateMatch(["Women Founders", "Black Founders"], ["Black Founders", "Student Founders"]), ["Black Founders"]);
  assert.deepEqual(mandateMatch(["Underrepresented Founders"], ["Immigrant Founders"]), ["Underrepresented Founders"]);
  assert.deepEqual(mandateMatch(["Underrepresented Founders"], ["Student Founders", "Outside Major Hubs"]), []);
  assert.deepEqual(mandateMatch(["Women Founders", "Underrepresented Founders"], ["Women Founders"]), ["Women Founders", "Underrepresented Founders"]);
  assert.deepEqual(mandateMatch([], ["Women Founders"]), []);
});

test("mandates: firm fields are stored in the list's spelling, and a value off the list is refused", () => {
  const ok = checkMandateFields({ Mandate: "latino founders;women founders", "Mandate Strength": "priority", "Mandate Sectors": " Health ;Climate; " });
  assert.deepEqual(ok, { ok: true, values: { Mandate: "Women Founders; Latino Founders", "Mandate Strength": "Priority", "Mandate Sectors": "Health; Climate" } });
  assert.equal(checkMandateFields({ Mandate: "Female founders" }).ok, false);
  assert.equal(checkMandateFields({ "Mandate Strength": "Only" }).ok, false);
  assert.deepEqual(checkMandateFields({ "Firm Name": "X", Mandate: "" }), { ok: true, values: {} });
});

test("mandates: the three firm columns can be typed and are exported after v13's own", () => {
  for (const header of ["Mandate", "Mandate Strength", "Mandate Sectors"]) assert.ok(FIRM_EDITABLE.includes(header), header);
  assert.ok(!FIRM_EDITABLE.includes("Financing Type"), "derived columns stay out");
  const headers = exportHeaders(TABS.find((tab) => tab.name === "Firms")!);
  assert.deepEqual(headers.slice(49, 52), ["Mandate", "Mandate Strength", "Mandate Sectors"]);
});
