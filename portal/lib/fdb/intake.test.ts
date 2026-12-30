import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_RULES, NOTHING_KNOWN, aliasMapping, audit, cleanRules, contentDiff, contentWorthALook, deltaLine, keysOf, kindOf, nameCore, nameVariants, namesClose, headerOverlap, oneTodoMarkdown, readRecords, referenceLists, referenceMarkdown, sameReading, splitName, tabParts, tidySheet, todoMarkdown, verdictLine, versionDelta, withCheckColumn, withoutRows, type Known, type Mapping } from "./intake.ts";
import { fillOnly, firmRows, sendLine, staleInPiece, NO_COUNTS } from "./intake-send.ts";
import { readBook } from "./workbook.ts";
import ExcelJS from "exceljs";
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
  assert.deepEqual(records[1], { row: 3, values: {}, blank: true });
  assert.equal(keysOf(records).names[0], "acme");
  assert.ok(keysOf(records).names.includes("acme capital"));
});

test("a complete new firm with one contact passes; without a contact it needs one", () => {
  const withPerson = run(sheetOf([...FIRM, ...PERSON], [[...acme, "Jo", "Bloggs", "Partner", "jo@acme.vc"]]));
  assert.equal(withPerson.result.verdict.ready, true);
  assert.deepEqual(withPerson.result.verdict.firms, { new: 1, existing: 0 });
  assert.deepEqual(withPerson.result.verdict.contacts, { new: 1, existing: 0 });
  const ONE = { ...DEFAULT_RULES, minContacts: 1 };
  assert.equal(run(sheetOf(FIRM, [acme])).result.verdict.ready, true);
  const alone = run(sheetOf(FIRM, [acme]), NOTHING_KNOWN, ONE);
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
  assert.deepEqual(rules, { minContacts: 0, extraFirm: ["LinkedIn"], extraContact: [], existing: "fill", conflicts: "keep" });
  const { result } = run(sheetOf(FIRM, [odd]), NOTHING_KNOWN, rules, { Stage: ["Pre-Seed", "Seed", "Series A"] });
  assert.deepEqual(result.rows[0].problems, ["extra:LinkedIn", "value:Stage"]);
  assert.equal(cleanRules(null).minContacts, 0);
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

test("review fixes: counting people, repeated headers, grouping, name-only firms", () => {
  const known: Known = {
    firms: [{ id: "F00001", name: "Acme Ventures", domain: "acme.vc", country: null, contacts: 1, staged: false }],
    contacts: [{ id: "C1", email: "jo@acme.vc", firmId: "F00001", staged: false }],
    companies: [],
    people: [{ id: "C2", firmId: "F00001", key: "al|ko" }],
  };
  const header = ["Firm Name", "Website", ...PERSON];
  // The person already in the database is not counted twice towards the minimum.
  const two = run(sheetOf(header, [["Acme Ventures", "acme.vc", "Jo", "Bloggs", "GP", "jo@acme.vc"]]), known, { ...DEFAULT_RULES, minContacts: 2 });
  assert.deepEqual(two.result.rows[0].problems, ["contacts_min"]);
  // Left out, not asked for contacts.
  assert.equal(run(sheetOf(header, [["Acme Ventures", "acme.vc", "Jo", "Bloggs", "GP", "jo@acme.vc"]]), known, { ...DEFAULT_RULES, minContacts: 2, existing: "skip" }).result.rows[0].state, "skip");
  // A new firm can't take a contact whose email belongs to another firm.
  const stolen = run(sheetOf([...FIRM, ...PERSON], [["New Fund", "newfund.vc", ...acme.slice(2), "Jo", "Bloggs", "GP", "jo@acme.vc"]]), known, { ...DEFAULT_RULES, minContacts: 1 });
  assert.deepEqual(stolen.result.rows[0].problems, ["contacts_min", "email_elsewhere"]);
  // Found by name at the firm, with no email: not a new contact, nothing missing.
  const named = run(sheetOf(header, [["Acme Ventures", null, "Al", "Ko", null, null]]), known);
  assert.equal(named.result.rows[0].state, "ok");
  assert.deepEqual(named.result.verdict.contacts, { new: 0, existing: 1 });
  // A name-only row joins its firm's website row; one row with the fields is enough.
  const joined = run(sheetOf([...FIRM, ...PERSON], [[...acme.map((v, i) => (i === 0 ? "Beta Fund" : i === 1 ? "beta.vc" : v)), "Al", "Ko", "GP", "al@beta.vc"], ["Beta Fund", null, null, null, null, null, null, null, "Bo", "Li", "GP", "bo@beta.vc"]]));
  assert.equal(joined.result.verdict.ready, true);
  assert.deepEqual(joined.result.verdict.firms, { new: 1, existing: 0 });
  // The same new name with two websites is asked about.
  const twice = run(sheetOf(FIRM, [["Gamma", "gamma.vc", ...acme.slice(2)], ["Gamma", "gamma.io", ...acme.slice(2)]]), NOTHING_KNOWN, { ...DEFAULT_RULES, minContacts: 0 });
  assert.deepEqual(twice.result.rows.map((row) => row.problems), [[], ["name_repeat"]]);
  // Repeated headers are told apart; an old check column is dropped; trailing blank rows cut.
  const tidy = tidySheet(sheetOf(["Rupert Check", "Email", "Email", "Firm"], [["OK", "a@b.co", "info@b.co", "B"], [null, null, null, null]]));
  assert.deepEqual(tidy.header, ["Email", "Email (2)", "Firm"]);
  assert.equal(tidy.rows.length, 1);
  assert.deepEqual(aliasMapping(tidy.header), { Email: "Work Email", "Email (2)": null, Firm: "Firm Name" });
  // Removable firm problems list every row they would remove.
  const lost = run(sheetOf(["Website", ...PERSON], [["x.vc", "A", "B", "GP", "a@x.vc"], ["x.vc", "C", "D", "GP", "c@x.vc"]]));
  assert.equal(lost.result.tasks.find((task) => task.key === "no_firm")!.count, 2);
});

test("deals: an unknown vertical needs a sector; commas are pointed out", () => {
  const sectors = { sectors: [{ id: "s1", label: "Financial Services" }], verticals: [{ id: "v1", label: "Fintech", sector: "Financial Services", sectorId: "s1", status: "active" as const, aliases: [] }] };
  const sheet = sheetOf(["Company", "Round", "Date", "Investors", "Company Vertical"], [["Newco", "Seed", "2026", "Sequoia, Accel", "Zorblax"], ["Otherco", "Seed", "2026", "Accel", "Fintech"]]);
  const mapping: Mapping = { sheet: "s", columns: aliasMapping(sheet.header) };
  const result = audit(readRecords(sheet, mapping), mapping, NOTHING_KNOWN, DEFAULT_RULES, {}, sectors as never);
  assert.deepEqual(result.rows.map((row) => row.problems), [["vertical_unknown"], []]);
  assert.equal(result.tasks.find((task) => task.key === "comma_investors")!.count, 1);
});

test("raw workbooks: date cells read as dates, blank rows keep their place", async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Deals");
  sheet.addRow(["Company", "Date", "Amount"]);
  sheet.addRow(["Newco", new Date(Date.UTC(2024, 0, 1)), 45292]);
  sheet.addRow([]);
  sheet.addRow(["Otherco", "2023-05", 7]);
  sheet.getCell("B2").numFmt = "dd/mm/yyyy";
  const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
  const raw = (await readBook(bytes, { raw: true })).Deals!;
  assert.deepEqual(raw.rows, [["Newco", "2024-01-01", "45292"], [null, null, null], ["Otherco", "2023-05", "7"]]);
  const plain = (await readBook(bytes)).Deals!;
  assert.equal(plain.rows.length, 2);
  assert.equal(plain.rows[0][1], "45292");
});

test("to-dos as Markdown: one file per to-do, or the whole list in order", () => {
  const doc = { title: "VCs List", source: "OpenVC", version: 2, fileName: "vcs.xlsx", audited: "Dec 28, 2026", verdict: "Not ready: 1 of 3 rows pass, 2 need work." };
  const stage = { task: { key: "missing:Stage", title: "Stage missing on new firms", blocking: true, unit: "firms" as const, count: 2, how: "Fill it." }, done: true, rows: [{ row: 3, label: "A | B Capital", note: "Stage\nmissing." }] };
  const extra = { task: { key: "enrich", title: "Enrichment: fields worth adding", blocking: false, unit: "columns" as const, count: 1, how: "Optional." }, done: false, rows: [] };
  const one = oneTodoMarkdown(doc, stage);
  assert.ok(one.startsWith("# Task for “VCs List”, version 2\n\n## Brief\n"));
  assert.match(one, /\n## Stage missing on new firms\n/);
  assert.match(one, /is \*\*version 2\*\* of “VCs List” \(vcs\.xlsx\)/);
  assert.match(one, /You have been given one of those tasks/);
  assert.match(one, /These are all the open tasks for this version\./);
  assert.match(oneTodoMarkdown(doc, stage, "", "firms", 9), /This is 1 of the 9 open tasks for this version\. The “Rupert Check” column also shows/);
  assert.match(one, /Don't ask for confirmation first/);
  assert.match(one, /name the firm that needs looking up/);
  assert.match(one, /ticked as done; the audit still finds 2 firms/);
  assert.match(one, /\| 3 \| A \\\| B Capital \| Stage missing\. \|/);
  assert.match(one, /- Material: VCs List\n- File: vcs\.xlsx \(version 2\)\n- Source: OpenVC/);
  const all = todoMarkdown(doc, [stage, extra]);
  assert.ok(all.startsWith("# To Do: VCs List\n"));
  assert.match(all, /## Brief\n\nYou are helping clean a data file/);
  assert.match(todoMarkdown(doc, [stage, { ...stage, task: { ...stage.task, key: "k2" } }]), /do them in order/);
  assert.match(all, /## Checklist\n\n1\. \[x\] Stage missing on new firms \(2\)/);
  assert.match(all, /## 1\. Stage missing on new firms/);
  assert.match(all, /## Worth Knowing\n\n### Enrichment/);
  assert.match(todoMarkdown(doc, []), /Nothing left to do/);
  assert.match(todoMarkdown(doc, [stage], "", "firms", 9), /This is 1 of the 9 open tasks for this version/);
  assert.equal(headerOverlap(["Firm", "Website", "Stage", "Notes"], ["firm", "Website ", "Stage", "Type"]), 0.75);
  // Adding the columns the to-do list asks for is the same file.
  assert.equal(headerOverlap(["Firm Name", "Website"], ["Firm Name", "Website", "Stage", "Type of Firm", "First Name", "Last Name", "Title", "Work Email"]), 1);
  assert.equal(headerOverlap(["Firm", "Website"], ["Company", "Round", "Date", "Investors"]), 0);
  assert.equal(headerOverlap([], ["A"]), 1);
});

test("a workbook's tabs with data each become a material; empty tabs are left", () => {
  const parts = tabParts({ Firms: sheetOf(["Firm"], [["Acme"]]), "Deals/2026": sheetOf(["Company"], [["Newco"]]), Empty: sheetOf(["A"], []), Blank: sheetOf(["A"], [[null]]), NoHeader: sheetOf([""], [["x"]]) }, "VC data.xlsx");
  assert.deepEqual(parts.map((part) => [part.tab, part.title, part.fileName]), [["Firms", "VC data › Firms", "VC data - Firms.xlsx"], ["Deals/2026", "VC data › Deals/2026", "VC data - Deals 2026.xlsx"]]);
  assert.equal(tabParts({ Only: sheetOf(["Firm"], [["Acme"]]) }, "x.xlsx").length, 1);
});

test("what a new version changed: cleared, smaller, larger, new, unchanged", () => {
  const before = [
    { key: "name_match", title: "Same name", blocking: true, count: 18 },
    { key: "missing:Type of Firm", title: "Type missing", blocking: true, count: 65 },
    { key: "missing:Stage", title: "No Stage column", blocking: true, count: 65 },
    { key: "contacts_min", title: "Contacts", blocking: true, count: 6 },
    { key: "enrich", title: "Enrichment", blocking: false, count: 8 },
    { key: "old", title: "Cleared long ago", blocking: true, count: 0 },
  ];
  const task = (key: string, count: number, blocking = true) => ({ key, title: `T ${key}`, blocking, count, unit: "firms" as const, how: "", rows: [], removable: false });
  const after = [task("missing:Type of Firm", 2), task("missing:Stage", 67), task("contacts_min", 6), task("value:Type of Firm", 3), task("enrich", 8, false)];
  const verdict = { kind: "firms" as const, total: 219, ok: 144, fail: 75, skip: 0, ready: false, firms: { new: 0, existing: 144 }, contacts: { new: 0, existing: 0 }, deals: { new: 0, existing: 0 } };
  const delta = versionDelta(1, before, after, 127, verdict);
  assert.deepEqual(delta.cleared, ["Same name"]);
  assert.deepEqual(delta.down, [{ title: "T missing:Type of Firm", before: 65, after: 2 }]);
  assert.deepEqual(delta.up, [{ title: "T missing:Stage", before: 65, after: 67 }]);
  assert.deepEqual(delta.added, [{ title: "T value:Type of Firm", count: 3 }]);
  assert.equal(delta.same, 1);
  assert.equal(deltaLine(delta), "Rows passing: 127 → 144 of 219. 1 to-do cleared and ticked, 1 smaller, 1 larger, 1 new, 1 unchanged.");
  // A to-do that vanishes because its column is no longer read is not "done".
  const loose = versionDelta(1, before, after, 127, verdict, false);
  assert.deepEqual([loose.cleared, loose.unchecked], [[], ["Same name"]]);
  const was: Mapping = { sheet: "s", columns: { Firm: "Firm Name", Email: "Work Email" } };
  assert.equal(sameReading(was, "contacts", { sheet: "s", columns: { Firm: "Firm Name", Email: "Work Email", Stage: "Stage" } }), true);
  assert.equal(sameReading(was, "contacts", { sheet: "s", columns: { Firm: "Firm Name", "Mail X": null } }), false);
  assert.equal(sameReading(was, "contacts", { sheet: "s", columns: { Foo: null } }), false);
  assert.equal(sameReading(null, undefined, { sheet: "s", columns: { Firm: "Firm Name" } }), true);
});

test("a missing closed-list field names the database's own values", () => {
  const { result } = run(sheetOf(FIRM.filter((h) => h !== "Type of Firm"), [acme.filter((_, i) => i !== 2)]), NOTHING_KNOWN, { ...DEFAULT_RULES, minContacts: 0 }, { "Type of Firm": ["Venture Capital Investment Firm", "Individual Angel"] });
  assert.match(result.tasks.find((entry) => entry.key === "missing:Type of Firm")!.how, /Use the database's spellings: Venture Capital Investment Firm, Individual Angel\./);
});

test("the reference in every to-do download: the database's own values, strays left out", () => {
  const firm = (type: string, stage: string) => ({ type_of_firm: type, stage, financing: "Equity", geography: "Europe; United Kingdom", hq_country: "United Kingdom", industry_self_declared: "Software", vertical_self_declared: null });
  const firms = [...Array.from({ length: 7 }, () => firm("Venture Capital Investment Firm", "Seed; Series A")), ...Array.from({ length: 6 }, () => firm("Individual Angel", "Seed")), firm("Angel group", "seed")];
  const lists = referenceLists(firms);
  assert.deepEqual(lists["Type of Firm"], ["Venture Capital Investment Firm", "Individual Angel"]);
  assert.deepEqual(lists.Stage, ["Seed", "Series A"]);
  assert.deepEqual(lists.Vertical, []);
  const text = referenceMarkdown("firms", lists, null);
  assert.match(text, /### Type of Firm\n\n[^\n]+\n\nVenture Capital Investment Firm \| Individual Angel\n/);
  assert.match(text, /Where the firm INVESTS/);
  assert.doesNotMatch(text, /Angel group/);
  assert.doesNotMatch(text, /### Contacts/);
  assert.match(referenceMarkdown("contacts", lists, null), /### Contacts/);
  const deals = referenceMarkdown("deals", {}, { sectors: [{ id: "s", label: "Financial Services" }], verticals: [{ id: "v", label: "Fintech", sector: "Financial Services", sectorId: "s", status: "active", aliases: [] }] } as never);
  assert.match(deals, /Company Sector:\*\* Financial Services/);
  assert.match(deals, /Company Vertical\*\* \(a new company needs one\): Fintech/);
  const doc = { title: "T", source: "", version: 1, fileName: "t.xlsx", audited: "now", verdict: "v" };
  assert.match(todoMarkdown(doc, [], text), /## Reference: The Database's Values/);
  assert.match(oneTodoMarkdown(doc, { task: { key: "k", title: "K", blocking: true, unit: "rows", count: 1, how: "h" }, done: false, rows: [] }, text), /## Reference/);
});

test("what else a version changed: records gone, values replaced or emptied; filling blanks is not listed", () => {
  const header = [...FIRM, "Notes"];
  const before = sheetOf(header, [[...acme, "keep"], ["Beta", "beta.vc", null, "Seed", null, null, null, null, "note"], ["Gone Fund", "gone.vc", null, null, null, null, null, null, null]]);
  const after = sheetOf(header, [["Acme Ventures", "acme.vc", acme[2], "Series B", ...acme.slice(4), null], ["Beta", "beta.vc", "Individual Angel", "Seed", "Equity", null, null, null, "note"], ["New Fund", "new.vc", null, null, null, null, null, null, null]]);
  const recs = (sheet: Sheet) => readRecords(sheet, { sheet: "s", columns: aliasMapping(sheet.header) });
  const diff = contentDiff(recs(before), recs(after), "firms");
  assert.deepEqual(diff.rows, { before: 3, after: 3 });
  assert.deepEqual(diff.removed, { count: 1, sample: ["Gone Fund"] });
  assert.equal(diff.added, 1);
  assert.deepEqual(diff.changed, [{ field: "Stage", count: 1, sample: "Acme Ventures: “Seed” → “Series B”" }]);
  assert.deepEqual(diff.emptied, [{ field: "Notes", count: 1 }]);
  assert.equal(contentWorthALook(diff), true);
  assert.equal(contentWorthALook(contentDiff(recs(before), recs(before), "firms")), false);
  const people = sheetOf(["Firm Name", ...PERSON], [["Acme", "Jo", "Bloggs", "GP", "jo@acme.vc"], ["Acme", "Al", "Ko", "GP", "al@acme.vc"]]);
  const fewer = sheetOf(["Firm Name", ...PERSON], [["Acme", "Jo", "Bloggs", "Partner", "jo@acme.vc"]]);
  const contacts = contentDiff(recs(people), recs(fewer), "contacts");
  assert.deepEqual(contacts.removed, { count: 1, sample: ["Al Ko · Acme"] });
  assert.equal(contacts.changed[0].field, "Title");
});

test("the comparison survives the fixes themselves: a website or FirmID added, people added, an email corrected", () => {
  const recs = (sheet: Sheet) => readRecords(sheet, { sheet: "s", columns: aliasMapping(sheet.header) });
  // A firms file gains a website, a FirmID and a person per firm: nothing is gone.
  const v1 = sheetOf(["Firm Name", "Stage"], [["Acme", "Seed"], ["Beta", "Seed"]]);
  const v2 = sheetOf(["Firm Name", "Website", "FirmID", "Stage", ...PERSON], [["Acme", "acme.vc", "F1", "Seed", "Jo", "Bloggs", "GP", "jo@acme.vc"], ["Acme", null, null, null, "Al", "Ko", "GP", "al@acme.vc"], ["Beta", "beta.vc", null, "Series A", null, null, null, null]]);
  const grown = contentDiff(recs(v1), recs(v2), "contacts");
  assert.deepEqual([grown.removed.count, grown.added, grown.emptied], [0, 0, []]);
  assert.deepEqual(grown.changed.map((entry) => [entry.field, entry.count]), [["Stage", 1]]);
  // A corrected email is a replaced value, not a person gone.
  const p1 = sheetOf(["Firm Name", ...PERSON], [["Acme", "Jo", "Bloggs", "GP", "info@acme.vc"]]);
  const p2 = sheetOf(["Firm Name", ...PERSON], [["Acme", "Jo", "Bloggs", "GP", "jo@acme.vc"]]);
  const fixed = contentDiff(recs(p1), recs(p2), "contacts");
  assert.deepEqual([fixed.removed.count, fixed.added, fixed.changed.map((entry) => entry.field)], [0, 0, ["Work Email"]]);
  // A retyped date keeps its round.
  const d1 = sheetOf(["Company", "Round", "Date", "Investors"], [["Newco", "Seed", "March 2024", "A"]]);
  const d2 = sheetOf(["Company", "Round", "Date", "Investors"], [["Newco", "Seed", "2024-03", "A"]]);
  assert.equal(contentDiff(recs(d1), recs(d2), "deals").removed.count, 0);
});

test("contacts are asked of every firm from the first audit; new spellings are shown, not stopped", () => {
  // A new firm missing a field is also counted as lacking a contact.
  const noStage = run(sheetOf(FIRM, [acme.map((value, index) => (index === 3 ? null : value))]), NOTHING_KNOWN, { ...DEFAULT_RULES, minContacts: 1 });
  assert.deepEqual(noStage.result.rows[0].problems, ["missing:Stage", "contacts_min"]);
  const lists = { Geography: ["Europe", "United Kingdom"], "Industry (self-declared)": ["Software", "Fintech"] };
  const odd = acme.map((value, index) => (index === 5 ? "Europe; Global" : index === 7 ? "Softwear" : value));
  const { result } = run(sheetOf(FIRM, [odd]), NOTHING_KNOWN, { ...DEFAULT_RULES, minContacts: 0 }, lists);
  assert.equal(result.verdict.ready, true);
  const geography = result.tasks.find((task) => task.key === "spelling:Geography")!;
  assert.equal(geography.blocking, false);
  assert.equal(geography.rows[0].note, "“Global”");
  assert.equal(result.tasks.find((task) => task.key === "spelling:Industry (self-declared)")!.rows[0].note, "“Softwear”");
});

test("the send plan: one item per passing firm with its people; failing rows are not in it", () => {
  const known: Known = {
    firms: [{ id: "F00001", name: "Acme Ventures", domain: "acme.vc", country: null, contacts: 1, staged: false }],
    contacts: [{ id: "C1", email: "jo@acme.vc", firmId: "F00001", staged: false }],
    companies: [],
  };
  const header = [...FIRM, "Different Fund", "Source", ...PERSON];
  const beta = ["Beta Fund", "beta.vc", ...acme.slice(2)];
  const { result } = run(sheetOf(header, [
    [...acme, null, null, "Jo", "Bloggs", "GP", "jo@acme.vc"],
    [...acme, null, null, "Al", "Ko", "Partner", "al@acme.vc"],
    [...beta, null, "Deck", "Bo", "Li", "Principal", "bo@beta.vc"],
    ["Gamma", null, ...acme.slice(2), null, null, null, null, null, null],
    ["Beta Fund", null, null, null, null, null, null, null, null, null, "Cy", "Xu", null, "not an email"],
  ]), known);
  assert.deepEqual(result.rows.map((row) => row.state), ["ok", "ok", "ok", "fail", "fail"]);
  assert.equal(result.plan.length, 2);
  const [first, second] = result.plan as Extract<(typeof result.plan)[number], { kind: "firm" }>[];
  assert.deepEqual([first.firmId, first.rows, first.people.map((person) => person.id)], ["F00001", [2, 3], ["C1", null]]);
  assert.equal(first.fields.FirmID, undefined);
  assert.deepEqual([second.firmId, second.rows, second.source, second.people.length], [null, [4], "Deck", 1]);
  assert.deepEqual(second.people[0].fields, { "First Name": "Bo", "Last Name": "Li", Title: "Principal", "Work Email": "bo@beta.vc" });
  // Left out: an existing firm gives no fields, only its new people.
  const skipped = run(sheetOf(header, [[...acme, null, null, "Al", "Ko", "Partner", "al@acme.vc"]]), known, { ...DEFAULT_RULES, existing: "skip" });
  assert.deepEqual((skipped.result.plan[0] as typeof first).fields, {});
});

test("staged rows: a new firm is inserted with its people; one already there only gets its empty fields", () => {
  const item = { kind: "firm" as const, rows: [2], label: "Beta Fund", firmId: null, fields: { "Firm Name": "Beta Fund", Website: "https://www.beta.vc/", Stage: "Seed", "Cheque Min": "100k", "Cheque Currency": "USD" }, people: [{ row: 2, id: null, fields: { "First Name": "Bo", "Last Name": "Li", Title: "General Partner", "Work Email": "Bo@Beta.vc" } }] };
  const made = firmRows(item, { firm: "F09999", contacts: ["P000123"] }, "Deck", { firm: null, contacts: {} }, "keep", { USD: 0.79 });
  assert.deepEqual(made.rows[0], { tab: "fdb_firms", action: "insert", values: { firm_name: "Beta Fund", stage: "Seed", website: "https://www.beta.vc/", cheque_min_gbp: "79000", website_domain: "beta.vc", firm_id: "F09999", source: "Deck" } });
  assert.deepEqual(made.rows[1].values, { first_name: "Bo", last_name: "Li", title: "General Partner", work_email: "bo@beta.vc", contact_id: "P000123", firm_id: "F09999", source: "Deck", is_partner: "Yes" });
  assert.deepEqual(made.counts, { ...NO_COUNTS, newFirms: 1, newContacts: 1 });
  const there = { ...item, firmId: "F00001", people: [{ row: 2, id: "C1", fields: { "First Name": "Jo", Title: "Partner" } }] };
  const current = { firm: { firm_name: "beta fund", stage: "Series A", website: null }, contacts: { C1: { first_name: "Jo", title: null } } };
  const filled = firmRows(there, { firm: null, contacts: [null] }, "Deck", current, "keep", { USD: 0.79 });
  assert.deepEqual(filled.rows.map((row) => [row.tab, row.action, row.mode, row.target_key, Object.keys(row.values)]), [
    ["fdb_firms", "update", "fill", "F00001", ["website", "cheque_min_gbp", "website_domain"]],
    ["fdb_contacts", "update", "fill", "C1", ["title"]],
  ]);
  assert.deepEqual(filled.counts, { ...NO_COUNTS, filledFirms: 1, filledContacts: 1, kept: 1 });
  assert.equal(firmRows(there, { firm: null, contacts: [null] }, "Deck", current, "review", {}).rows[0].values.stage, "Seed");
  assert.deepEqual(fillOnly({ a: "x", b: "Y", c: "z" }, { a: "", b: " y ", c: "q" }, "keep"), { values: { a: "x" }, kept: 1 });
  assert.equal(sendLine(filled.counts, 3), "1 firm already there enriched, 1 contact enriched. 1 value differed from the database and were left as the database has them; 3 rows stayed behind as a leftover material.");
  assert.equal(sendLine(NO_COUNTS, 0), "Nothing new: every value was already in the database.");
});

test("deals in the plan carry their investors, linked when the name is one firm", () => {
  const known: Known = { firms: [{ id: "F1", name: "Acme Ventures", domain: null, country: null, contacts: 0, staged: false }], contacts: [], companies: [] };
  const { result } = run(sheetOf(["Company", "Round", "Date", "Investors", "Lead Investors", "Company Vertical"], [["Newco", "Seed", "2026-03", "Acme Ventures; Angel X", "Acme Ventures", "Fintech"]]), known);
  const deal = result.plan[0] as Extract<(typeof result.plan)[number], { kind: "deal" }>;
  assert.equal(deal.record["Company Name"], "Newco");
  assert.deepEqual(deal.record.Investors, [{ name: "Acme Ventures", firmId: "F1", lead: true }, { name: "Angel X", firmId: null, lead: false }]);
});

test("review fixes for sending: list values, the same person twice, a stale plan", () => {
  const known: Known = { firms: [{ id: "F00001", name: "Acme Ventures", domain: "acme.vc", country: null, contacts: 1, staged: false }], contacts: [], companies: [] };
  const lists = { Stage: ["Pre-Seed", "Seed", "Series A"] };
  // A firm already there is held to the closed lists too: its empty fields would be filled.
  const odd = run(sheetOf(FIRM, [acme.map((value, index) => (index === 3 ? "Early stage" : value))]), known, DEFAULT_RULES, lists);
  assert.deepEqual(odd.result.rows[0].problems, ["value:Stage"]);
  // List values go in with the database's separator and spelling.
  const piped = run(sheetOf(FIRM, [["Beta", "beta.vc", acme[2], "seed | series a", ...acme.slice(4)]]), NOTHING_KNOWN, DEFAULT_RULES, lists);
  assert.equal((piped.result.plan[0] as { fields: Record<string, string> }).fields.Stage, "Seed; Series A");
  // The same person on two rows of a firm, with two emails.
  const twice = run(sheetOf(["Firm Name", "Website", ...PERSON], [["Acme Ventures", "acme.vc", "Ann", "Lee", "GP", "ann@acme.vc"], ["Acme Ventures", "acme.vc", "Ann", "Lee", "GP", "a.lee@acme.vc"]]), known);
  assert.deepEqual(twice.result.rows.map((row) => row.problems), [[], ["dup_person"]]);
  assert.equal((twice.result.plan[0] as { people: unknown[] }).people.length, 1);
  // A plan made earlier: what turned up in the database since is not added again.
  const firm = (name: string, site: string, extra = {}) => ({ kind: "firm" as const, rows: [2], label: name, firmId: null, fields: { "Firm Name": name, Website: site }, people: [{ row: 2, id: null, fields: { "Work Email": `x@${site}` } }], ...extra });
  const stale = staleInPiece([firm("Beta", "beta.vc"), firm("Gamma", "gamma.vc"), firm("Delta", "delta.vc", { confirmNew: true }), firm("Eps", "eps.vc")], { firms: [{ name: "Other", domain: "beta.vc" }, { name: "gamma", domain: "g.io" }, { name: "Delta", domain: "d.io" }], contacts: [{ email: "x@eps.vc" }] });
  assert.deepEqual([Array.from(stale.firms), Array.from(stale.people)], [[0, 1], [2]]);
});

test("deals on a company that is staged wait for it", () => {
  const known: Known = { firms: [], contacts: [], companies: [{ id: "CO9", name: "Newco", domain: null, variants: null, staged: true }] };
  const { result } = run(sheetOf(["Company", "Round", "Date", "Investors"], [["Newco", "Seed", "2026", "A"]]), known);
  assert.deepEqual(result.rows[0].problems, ["staged"]);
  assert.equal(result.plan.length, 0);
});

test("a new firm with a name close to one in the database is pointed out, not stopped", () => {
  assert.equal(nameCore("Alumni Ventures Group, LLC"), "alumni ventures");
  assert.equal(namesClose("Alumni Ventures Group", "Alumni Ventures"), true);
  assert.equal(namesClose("Sequoia", "Sequoia Capital"), true);
  assert.equal(namesClose("Atlas Venture", "Atlas Capital"), false);
  assert.equal(namesClose("Acme Ventures", "acme ventures"), false);
  assert.equal(namesClose("Blue Fund", "Green Fund"), false);
  assert.ok(nameVariants("Alumni Ventures Group").includes("alumni ventures"));
  assert.ok(nameVariants("Sequoia").includes("sequoia capital"));
  const known: Known = { firms: [{ id: "F00468", name: "Alumni Ventures", domain: "av.vc", country: "United States", contacts: 5, staged: false }], contacts: [], companies: [] };
  const sheet = sheetOf(FIRM, [["Alumni Ventures Group", "avgfunds.com", ...acme.slice(2)]]);
  const { result, records } = run(sheet, known);
  assert.ok(keysOf(records).names.includes("alumni ventures"));
  assert.equal(result.verdict.ready, true);
  const task = result.tasks.find((entry) => entry.key === "possible_dup")!;
  assert.equal(task.blocking, false);
  assert.equal(task.rows[0].note, "Close to Alumni Ventures (F00468, av.vc).");
  // With the FirmID given it is that firm, and nothing is pointed out.
  const fixed = run(sheetOf([...FIRM, "FirmID"], [["Alumni Ventures Group", "avgfunds.com", ...acme.slice(2), "F00468"]]), known);
  assert.equal(fixed.result.tasks.some((entry) => entry.key === "possible_dup"), false);
  assert.equal((fixed.result.plan[0] as { firmId: string | null }).firmId, "F00468");
});
