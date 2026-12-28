import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_RULES, NOTHING_KNOWN, aliasMapping, audit, cleanRules, keysOf, kindOf, readRecords, splitName, verdictLine, withCheckColumn, withoutRows, type Known, type Mapping } from "./intake.ts";
import type { Sheet } from "./workbook.ts";

const sheetOf = (header: string[], rows: (string | null)[][]): Sheet => ({ header, rows });
const run = (sheet: Sheet, known: Known = NOTHING_KNOWN, rules = DEFAULT_RULES, lists = {}) => {
  const mapping: Mapping = { sheet: "Sheet1", columns: aliasMapping(sheet.header) };
  const records = readRecords(sheet, mapping);
  return { mapping, records, result: audit(records, mapping, known, rules, lists) };
};
const FIRM = ["Firm Name", "Website", "Type of Firm", "Stage", "Financing", "Geography", "HQ Country", "Industry"];
const PERSON = ["First Name", "Last Name", "Title", "Email"];
const acme = ["Acme Ventures", "acme.vc", "Venture Capital Investment Firm", "Seed", "Equity", "Europe", "United Kingdom", "Fintech"];

test("headers are mapped by alias; the columns decide the kind", () => {
  const firms = aliasMapping(["Fund", "URL", "Investment Stage", "Mystery"]);
  assert.deepEqual(firms, { Fund: "Firm Name", URL: "Website", "Investment Stage": "Stage", Mystery: null });
  assert.equal(kindOf(firms), "firms");
  assert.equal(kindOf(aliasMapping(["Firm", "Name", "Email"])), "contacts");
  const deals = aliasMapping(["Company", "Website", "Round", "Date", "Investors"]);
  assert.equal(deals.Company, "Company Name");
  assert.equal(deals.Website, "Company Website");
  assert.equal(kindOf(deals), "deals");
  assert.equal(aliasMapping(["Company", "Website"]).Company, "Firm Name");
  assert.equal(kindOf(aliasMapping(["Foo", "Bar"])), null);
});

test("records: full names are split, list columns joined, row numbers are the file's", () => {
  assert.deepEqual(splitName("Ana Maria de Souza"), { first: "Ana", last: "Maria de Souza" });
  const sheet = sheetOf(["Firm", "Name", "Stage", "Stages"], [["Acme", " Jo  Bloggs ", "Seed", "Series A"], [null, null, null, null]]);
  const records = readRecords(sheet, { sheet: "s", columns: { Firm: "Firm Name", Name: "Full Name", Stage: "Stage", Stages: "Stage" } });
  assert.deepEqual(records[0], { row: 2, values: { "Firm Name": "Acme", "First Name": "Jo", "Last Name": "Bloggs", Stage: "Seed; Series A" } });
  assert.deepEqual(records[1], { row: 3, values: {} });
  assert.deepEqual(keysOf(records).names, ["acme"]);
});

test("a complete new firm with one contact passes; without a contact it needs one", () => {
  const withPerson = run(sheetOf([...FIRM, ...PERSON], [[...acme, "Jo", "Bloggs", "Partner", "jo@acme.vc"]]));
  assert.equal(withPerson.result.verdict.ready, true);
  assert.deepEqual(withPerson.result.verdict.firms, { new: 1, existing: 0 });
  assert.deepEqual(withPerson.result.verdict.contacts, { new: 1, existing: 0 });
  const alone = run(sheetOf(FIRM, [acme]));
  assert.equal(alone.result.verdict.ready, false);
  assert.deepEqual(alone.result.rows[0].problems, ["contacts_min"]);
  assert.equal(run(sheetOf(FIRM, [acme]), NOTHING_KNOWN, { ...DEFAULT_RULES, minContacts: 0 }).result.verdict.ready, true);
});

test("required fields: a missing column is one task, a missing cell another; angels need no website", () => {
  const noStage = run(sheetOf(FIRM.filter((h) => h !== "Stage"), [acme.filter((_, i) => i !== 3)]), NOTHING_KNOWN, { ...DEFAULT_RULES, minContacts: 0 });
  const task = noStage.result.tasks.find((entry) => entry.key === "missing:Stage")!;
  assert.match(task.title, /No Stage column/);
  assert.equal(task.unit, "firms");
  const angel = [...acme];
  angel[1] = "";
  angel[2] = "Individual Angel";
  const fund = [...acme];
  fund[0] = "Other Fund";
  fund[1] = "";
  const result = run(sheetOf(FIRM, [angel, fund]), NOTHING_KNOWN, { ...DEFAULT_RULES, minContacts: 0 }).result;
  assert.equal(result.rows[0].state, "ok");
  assert.deepEqual(result.rows[1].problems, ["missing:Website"]);
  assert.equal(verdictLine(result.verdict), "Not ready: 1 of 2 rows pass, 1 need work.");
});

test("found in the database: by website fills, by name alone asks, several firms need a FirmID", () => {
  const known: Known = {
    firms: [
      { id: "F00001", name: "Acme Ventures", domain: "acme.vc", country: "United Kingdom", contacts: 2, staged: false },
      { id: "F00002", name: "Twin Capital", domain: "twin.com", country: "France", contacts: 0, staged: false },
      { id: "F00003", name: "Offices", domain: "offices.com", country: null, contacts: 1, staged: false },
      { id: "F00004", name: "Offices NY", domain: "offices.com", country: null, contacts: 1, staged: false },
    ],
    contacts: [{ id: "C1", email: "jo@acme.vc", firmId: "F00001", staged: false }],
    companies: [],
  };
  const twin = ["Twin Capital", "twincap.io", acme[2], acme[3], acme[4], acme[5], "Germany", acme[7]];
  const offices = ["Offices", "offices.com", ...acme.slice(2)];
  const { result } = run(sheetOf(FIRM, [acme, twin, offices]), known);
  assert.equal(result.rows[0].state, "ok");
  assert.match(result.rows[0].note, /F00001\) is in the database/);
  assert.deepEqual(result.rows[0].info, ["in_db"]);
  assert.deepEqual(result.rows[1].problems, ["name_match"]);
  assert.deepEqual(result.rows[2].problems, ["firm_ambiguous"]);
  assert.equal(run(sheetOf(FIRM, [acme]), known, { ...DEFAULT_RULES, existing: "skip" }).result.rows[0].state, "skip");
  const different = run(sheetOf([...FIRM, "Different Fund", ...PERSON], [[...twin, "Yes", "Al", "Ko", "GP", "al@twincap.io"]]), known);
  assert.equal(different.result.verdict.ready, true);
});

test("contacts: repeats, bad addresses and missing fields; a known email only fills", () => {
  const known: Known = { firms: [{ id: "F00001", name: "Acme Ventures", domain: "acme.vc", country: null, contacts: 1, staged: false }], contacts: [{ id: "C1", email: "jo@acme.vc", firmId: "F00001", staged: false }], companies: [] };
  const header = ["Firm Name", "Website", ...PERSON];
  const { result } = run(sheetOf(header, [
    ["Acme Ventures", "acme.vc", "Jo", "Bloggs", null, "JO@acme.vc"],
    ["Acme Ventures", "acme.vc", "Al", "Ko", "Partner", "al@acme.vc"],
    ["Acme Ventures", "acme.vc", "Al", "Ko", "Partner", "al@acme.vc"],
    ["Acme Ventures", "acme.vc", "Bo", "Li", null, "bo at acme"],
    [null, null, "No", "Firm", "GP", "no@firm.com"],
  ]), known);
  assert.deepEqual(result.rows.map((row) => row.state), ["ok", "ok", "fail", "fail", "fail"]);
  assert.deepEqual(result.rows[2].problems, ["dup_email"]);
  assert.deepEqual(result.rows[3].problems, ["bad_email", "missing:Title"]);
  assert.deepEqual(result.rows[4].problems, ["no_firm"]);
  assert.deepEqual(result.verdict.contacts, { new: 1, existing: 1 });
  assert.ok(result.tasks.find((task) => task.key === "dup_email")!.removable);
});

test("closed lists and file rules", () => {
  const odd = [...acme];
  odd[3] = "Seed; Early";
  const rules = cleanRules({ minContacts: 0, extraFirm: ["LinkedIn", "Nonsense"], existing: "nope" });
  assert.deepEqual(rules, { minContacts: 0, extraFirm: ["LinkedIn"], extraContact: [], existing: "fill" });
  const { result } = run(sheetOf(FIRM, [odd]), NOTHING_KNOWN, rules, { Stage: ["Pre-Seed", "Seed", "Series A"] });
  assert.deepEqual(result.rows[0].problems, ["value:Stage", "extra:LinkedIn"]);
  assert.equal(cleanRules(null).minContacts, 1);
});

test("deals: required fields, dates, investors, new companies, repeats", () => {
  const known: Known = { firms: [{ id: "F1", name: "Acme Ventures", domain: null, country: null, contacts: 0, staged: false }], contacts: [], companies: [{ id: "CO1", name: "Lumen", domain: "lumen.io", variants: "Lumen Freight", staged: false }] };
  const header = ["Company", "Round", "Date", "Amount", "Currency", "Investors", "Company Vertical"];
  const { result } = run(sheetOf(header, [
    ["Lumen Freight", "Seed", "2026-03", "2.5M", "USD", "Acme Ventures; Unknown Angels", null],
    ["Newco", "Seed", "March 2026", "5M", null, null, null],
    ["Lumen Freight", "Seed", "2026-03", null, null, "Acme Ventures", null],
  ]), known);
  assert.equal(result.verdict.kind, "deals");
  assert.equal(result.rows[0].state, "ok");
  assert.match(result.rows[0].note, /CO1\) is in the database; 1 of 2 investors/);
  assert.deepEqual(result.rows[1].problems, ["bad_date", "missing:Currency", "no_investors", "missing:Company Vertical"]);
  assert.deepEqual(result.rows[2].problems, ["dup_deal"]);
  assert.equal(result.tasks.find((task) => task.key === "name_only")!.count, 1);
});

test("unrecognised files fail as a whole; empty rows are removable", () => {
  const { result } = run(sheetOf(["Foo", "Bar"], [["a", "b"]]));
  assert.equal(result.verdict.ready, false);
  assert.equal(result.tasks[0].key, "structure");
  const empty = run(sheetOf(["Firm Name", "Junk"], [[null, "x"]]));
  assert.deepEqual(empty.result.rows[0].problems, ["empty"]);
});

test("the check column and row removal", () => {
  const sheet = sheetOf(FIRM, [acme, ["", "other.vc", ...acme.slice(2)]]);
  const { result } = run(sheet, NOTHING_KNOWN, { ...DEFAULT_RULES, minContacts: 0 });
  const checked = withCheckColumn(sheet, result.rows);
  assert.equal(checked.header[0], "Rupert Check");
  assert.equal(checked.rows[0][0], "OK: New firm.");
  assert.match(String(checked.rows[1][0]), /^FIX: /);
  assert.deepEqual(withCheckColumn(checked, result.rows).header, checked.header);
  assert.equal(withoutRows(sheet, new Set([3])).rows.length, 1);
});
