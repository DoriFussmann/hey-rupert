import assert from "node:assert/strict";
import test from "node:test";
import { readIntake, tableToLines, textToTable } from "./intake.ts";
import { applyEnrichment, buildIndex, buildRows, enrichTargets, firmPrefix, nextVersion, scanLines, versionProblems } from "./scan.ts";
import { DB_COLUMNS, domainOf, emailDomain, headerTarget, splitName, standardize, websiteValue } from "./schema.ts";
import { readSheet, rowsDigest, writeWorkbook } from "./workbook.ts";

const header = [...DB_COLUMNS] as string[];
function record(values: Record<string, string>) {
  return header.map((column) => values[column] ?? "");
}
const acme = {
  FirmID: "F00001", "Firm Name": "Acme Ventures", "Type of Firm": "Venture Capital Investment Firm", Region: "North America",
  Stage: "Seed; Series A", Financing: "Equity", Industry: "Software", Vertical: "AI/ML; SaaS", Geography: "United States",
  Website: "http://www.acme.vc/", Source: "Funds_Merged_Criteria",
};
const base = {
  header,
  rows: [
    record({ ...acme, "First Name": "Ann", "Last Name": "Lee", "Work Email": "ann@acme.vc", Title: "Partner" }),
    record({ ...acme, "First Name": "Bo", "Last Name": "Chan", "Work Email": "Bo@Acme.vc", "Contact Status": "Left firm" }),
    record({ FirmID: "F00002", "Firm Name": "Old & Co", "Type of Firm": "Private Equity Investment Firm", Stage: "Buyout; Pre-Seed", Financing: "Debt; Equity", Industry: "Diversified", Geography: "Europe", Website: "http://oldco.com/", "First Name": "Cy", "Work Email": "" }),
    record({ FirmID: "RUP-0007", "Firm Name": "Lone Angel", "Type of Firm": "Individual Angel", "First Name": "Di", "Work Email": "ann@acme.vc" }),
  ],
};
const index = buildIndex("7.2", base);

test("the index counts what the database holds", () => {
  assert.deepEqual(index.health, {
    records: 4, firms: 3, columns: 39, missingColumns: [], duplicateEmails: 1, noEmail: 1, noFirstName: 0, blocked: 1, firmsMissingRequired: 1,
  });
  assert.deepEqual(index.emails, ["ann@acme.vc", "bo@acme.vc"]);
  assert.deepEqual(index.lists.Stage, ["Buyout", "Pre-Seed", "Seed", "Series A"]);
  assert.ok(index.lists["Type of Firm"]?.includes("Individual Angel"));
  assert.deepEqual(buildIndex("x", { header: ["FirmID", "Work Email"], rows: [] }).health.missingColumns.includes("Firm Name"), true);
});

test("messy headers are read as schema columns", () => {
  assert.equal(headerTarget("E-mail Address"), "Work Email");
  assert.equal(headerTarget("FUND"), "Firm Name");
  assert.equal(headerTarget("Full Name"), "name");
  assert.equal(headerTarget("job_title"), "Title");
  assert.equal(headerTarget("Changed In"), null);
  assert.equal(headerTarget("Contact Status"), null);
  assert.equal(headerTarget("FirmID"), "FirmID");
  assert.equal(headerTarget("Favourite colour"), null);
  assert.deepEqual(splitName("Lee, Ann"), { first: "Ann", last: "Lee" });
  assert.deepEqual(splitName("Jean de La Roche"), { first: "Jean", last: "de La Roche" });
});

test("values are brought to the database's spelling", () => {
  const lists = index.lists;
  assert.deepEqual(standardize("Stage", "seed, SERIES A; pre seed", lists), { value: "Pre-Seed; Seed; Series A", unknown: [] });
  assert.deepEqual(standardize("Stage", "Early stage", lists), { value: "Pre-Seed; Seed; Series A", unknown: [] });
  assert.deepEqual(standardize("Stage", "Mega round; Seed", lists), { value: "Seed", unknown: ["Mega round"] });
  assert.deepEqual(standardize("Type of Firm", "VC", lists), { value: "Venture Capital Investment Firm", unknown: [] });
  assert.deepEqual(standardize("Type of Firm", "Hedge fund", lists), { value: "", unknown: ["Hedge fund"] });
  assert.equal(standardize("Geography", "Global", lists).value, "Africa; Asia; Europe; Latin America; Middle East; North America");
  assert.equal(standardize("Geography", "Israel; USA", lists).value, "Israel; United States");
  assert.equal(standardize("Work Email", " Ann@Acme.VC ", lists).value, "ann@acme.vc");
  assert.equal(domainOf("http://www.Acme.vc/team"), "acme.vc");
  assert.equal(emailDomain("x@gmail.com"), "");
  assert.equal(websiteValue("acme.vc"), "http://www.acme.vc/");
  assert.equal(websiteValue("https://acme.vc/x"), "https://acme.vc/x");
});

test("a table with a header row is read; anything else goes to the AI reader", () => {
  const text = "Fund\tName\tEmail\tRole\tShoe size\nAcme Ventures\tEve Stone\teve@acme.vc\tPrincipal\t9\n";
  const intake = readIntake(textToTable(text), text);
  assert.equal(intake.kind, "table");
  if (intake.kind !== "table") return;
  const { lines, map } = tableToLines(intake.header, intake.rows, intake.targets);
  assert.deepEqual(lines, [{ "Firm Name": "Acme Ventures", "First Name": "Eve", "Last Name": "Stone", "Work Email": "eve@acme.vc", Title: "Principal" }]);
  assert.deepEqual(map.ignored, ["Shoe size"]);
  assert.equal(readIntake(textToTable("eve@acme.vc,Eve,Acme"), "eve@acme.vc,Eve,Acme").kind, "text");
  assert.equal(readIntake(textToTable("Met Eve Stone of Acme at the dinner."), "x").kind, "text");
});

test("lines are checked against the database", () => {
  const { scans, counts } = scanLines(
    [
      { values: { "First Name": "Eve", "Last Name": "Stone", "Work Email": "eve@acme.vc", "Firm Name": "ACME" } },
      { values: { "First Name": "Ann", "Work Email": "ANN@acme.vc", "Firm Name": "Acme Ventures" } },
      { values: { "First Name": "Ann", "Last Name": "Lee", "Work Email": "ann.lee@acme.vc" } },
      { values: { "First Name": "Eve", "Work Email": "eve@acme.vc" } },
      { values: { "First Name": "Gil", "Work Email": "gil@north.vc", "Firm Name": "North", Stage: "Seed", "Type of Firm": "vc" } },
      { values: { "First Name": "Hal", "Work Email": "hal@north.vc", Financing: "Equity", Industry: "Software", Geography: "Israel", Website: "north.vc" } },
      { values: { "First Name": "Ida", "Work Email": "not-an-email", "Firm Name": "Old & Co" } },
    ],
    index,
  );
  // Existing firm found by email domain: the firm's own fields are used.
  assert.equal(scans[0].status, "ready");
  assert.deepEqual(scans[0].firm, { kind: "existing", id: "F00001", name: "Acme Ventures" });
  assert.equal(scans[0].resolved["Firm Name"], "Acme Ventures");
  assert.equal(scans[0].resolved.Stage, "Seed; Series A");
  assert.equal(scans[1].status, "in_db");
  // Same name at the same firm under another email: can be added, but not by default.
  assert.equal(scans[2].status, "ready");
  assert.equal(scans[2].possibleDuplicate, true);
  assert.equal(scans[2].included, false);
  assert.equal(scans[3].status, "repeated");
  // Two lines at one new firm share its fields.
  assert.equal(scans[4].firm.kind, "new");
  assert.equal(scans[4].status, "ready");
  assert.equal(scans[4].resolved.Website, "http://www.north.vc/");
  assert.equal(scans[5].resolved["Firm Name"], "North");
  assert.equal(scans[5].resolved["Type of Firm"], "Venture Capital Investment Firm");
  assert.equal(scans[6].status, "missing");
  assert.deepEqual(scans[6].missingRequired, ["Work Email (not an address)"]);
  assert.deepEqual(counts, { lines: 7, ready: 4, missing: 1, inDb: 1, repeated: 1, toAdd: 3, newFirms: 1 });
});

test("a new firm without its required fields is not ready, and the admin's choice is kept", () => {
  const lines = [
    { values: { "First Name": "Jo", "Work Email": "jo@fresh.vc", "Firm Name": "Fresh", Stage: "Mega round" } },
    { values: { "First Name": "Ann", "Last Name": "Lee", "Work Email": "al@acme.vc" }, include: true },
  ];
  const { scans } = scanLines(lines, index);
  assert.equal(scans[0].status, "missing");
  assert.deepEqual(scans[0].missingRequired, ["Website", "Type of Firm", "Stage", "Financing", "Industry or Vertical", "Geography"]);
  assert.deepEqual(scans[0].unknown, ["Stage: Mega round"]);
  assert.equal(scans[1].included, true);
});

test("version numbers follow the rules", () => {
  assert.deepEqual(nextVersion("7.2", 9), { label: "7.3", kind: "Point" });
  assert.deepEqual(nextVersion("7.2", 10), { label: "8", kind: "Major" });
  assert.deepEqual(nextVersion("8", 1), { label: "8.1", kind: "Point" });
  assert.equal(firmPrefix("Israel VC Forum"), "IVF");
  assert.equal(firmPrefix("angels.csv"), "AC");
  assert.equal(firmPrefix("Rupert"), "RUP");
  assert.equal(firmPrefix("5"), "NEW");
});

test("new records are appended in the schema, and the written file is proven sound", async () => {
  const { scans } = scanLines(
    [
      { values: { "First Name": "Eve", "Work Email": "eve@acme.vc" } },
      { values: { "First Name": "Gil", "Work Email": "gil@north.vc", "Firm Name": "North", Stage: "Seed", "Type of Firm": "vc", Financing: "Equity", Vertical: "ai", Geography: "Israel", Website: "north.vc" } },
      { values: { "First Name": "Hal", "Work Email": "hal@north.vc" } },
      { values: { "First Name": "Zed", "Work Email": "ann@acme.vc" } },
    ],
    index,
  );
  const { rows, newFirms } = buildRows(scans, index, "7.3", "Rupert");
  assert.equal(rows.length, 3);
  assert.equal(newFirms, 1);
  const at = (row: string[], column: string) => row[header.indexOf(column)];
  assert.equal(at(rows[0], "FirmID"), "F00001");
  assert.equal(at(rows[1], "FirmID"), "RUP-0008");
  assert.equal(at(rows[2], "FirmID"), "RUP-0008");
  assert.equal(at(rows[2], "Vertical"), "AI/ML");
  assert.equal(at(rows[1], "Changed In"), "v7.3");
  assert.equal(at(rows[1], "Source"), "Rupert");
  assert.equal(at(rows[1], "Contact Status"), "");

  const buffer = await writeWorkbook({ header, rows: [...base.rows, ...rows] });
  const back = await readSheet(buffer, "All Contacts");
  assert.ok(back.ok);
  if (!back.ok) return;
  const written = buildIndex("7.3", back.table);
  const facts = {
    base: { header, records: 4, duplicateEmails: index.health.duplicateEmails, digest: rowsDigest(base.rows, 4) },
    written: { header: back.table.header, records: back.table.rows.length, duplicateEmails: written.health.duplicateEmails, baseDigest: rowsDigest(back.table.rows, 4), newRowsMissingKey: 0 },
    added: 3,
  };
  assert.deepEqual(versionProblems(facts), []);
  assert.deepEqual(versionProblems({ ...facts, added: 2 }), ["Record count is 7, expected 4 + 2."]);
  assert.deepEqual(versionProblems({ ...facts, base: { ...facts.base, digest: "x" } }), ["Existing records changed."]);
});

test("AI is asked only for what a firm lacks, and its answers land on the lines", () => {
  const lines = [
    { values: { "First Name": "Gil", "Work Email": "gil@north.vc", "Firm Name": "North", Stage: "Mega round" } },
    { values: { "First Name": "Hal", "Last Name": "Oz", "Work Email": "hal@north.vc", Title: "Partner" } },
    { values: { "First Name": "Eve", "Work Email": "eve@acme.vc" } },
    { values: { "First Name": "Ann", "Work Email": "ann@acme.vc" } },
    { values: { "First Name": "Noa", "Work Email": "noa@gmail.com" } },
  ];
  const { scans } = scanLines(lines, index);
  const required = enrichTargets(scans, "required", 200);
  assert.equal(required.length, 1);
  assert.equal(required[0].key, "new:north.vc");
  assert.deepEqual(required[0].fields, ["Website", "Type of Firm", "Stage", "Financing", "Geography", "Industry"]);
  assert.deepEqual(required[0].people, []);
  assert.equal(required[0].firm.Website, "north.vc");

  const all = enrichTargets(scans, "all", 200);
  assert.deepEqual(all.map((target) => target.key), ["new:north.vc", "old:F00001"]);
  assert.ok(all[0].fields.includes("Year Founded"));
  assert.deepEqual(all[0].people.map((person) => person.email), ["gil@north.vc"]);
  assert.deepEqual(all[1].fields, []);
  assert.equal(enrichTargets(scans, "all", 1).length, 1);

  const filled = applyEnrichment(lines, required[0], {
    values: { Website: "north.vc", "Type of Firm": "Venture Capital Investment Firm", Stage: "Seed", Financing: "Equity", Geography: "Global", Industry: "Software", "Year Founded": "1999" },
    titles: {},
    source: "north.vc/about",
  });
  assert.equal(filled[0].values.Stage, "Seed");
  assert.equal(filled[0].ai?.Stage, "north.vc/about");
  assert.equal(filled[0].values["Year Founded"], undefined);
  assert.equal(lines[0].values.Stage, "Mega round");
  const after = scanLines(filled, index).scans;
  assert.equal(after[0].status, "ready");
  assert.equal(after[1].status, "ready");
  assert.equal(after[1].resolved.Geography, "Africa; Asia; Europe; Latin America; Middle East; North America");
  assert.deepEqual(enrichTargets(after, "required", 200), []);
});
