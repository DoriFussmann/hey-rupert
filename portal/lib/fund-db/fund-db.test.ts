import assert from "node:assert/strict";
import test from "node:test";
import { readIntake, tableToLines, textToTable } from "./intake.ts";
import { buildDirectory, directoryDeals, directoryFacets, groupRounds, parseDeal, readAmount, searchContacts, searchFirms, suggest } from "./directory.ts";
import { compareVersions, describeComparison, isLaterVersion, versionLabelOfFile } from "./compare.ts";
import { buildOverview, overviewMarkdown, readDeal, wholePercent } from "./overview.ts";
import {
  applyEnrichment,
  buildIndex,
  buildRows,
  enrichTargets,
  firmPrefix,
  nextVersion,
  rowsMissingKey,
  scanLines,
  versionProblems,
} from "./scan.ts";
import { BASE_COLUMNS, DB_COLUMNS, domainOf, emailDomain, headerTarget, splitName, standardize, websiteValue } from "./schema.ts";
import { readSheet, rowsDigest, writeWorkbook } from "./workbook.ts";

const header = [...BASE_COLUMNS] as string[];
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
    records: 4, contacts: 4, overviews: 0, firmsWithoutOverview: 0, firms: 3, columns: 39, missingColumns: [], duplicateEmails: 1, noEmail: 1,
    noFirstName: 0, blocked: 1, firmsMissingRequired: 3,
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
  // A file already in the database's layout keeps its own notes, status and source.
  assert.equal(headerTarget("Contact Status"), "Contact Status");
  assert.equal(headerTarget("Email"), "Email");
  assert.equal(headerTarget("E-mail"), "Work Email");
  assert.equal(readIntake([["Email", "Fund"], ["a@b.vc", "B"]], "").kind, "table");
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
      { values: { "First Name": "Hal", "Work Email": "hal@north.vc", Financing: "Equity", Industry: "Software", Geography: "Israel", "HQ Country": "Israel", Website: "north.vc" } },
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
  assert.deepEqual(scans[0].missingRequired, ["Website", "Type of Firm", "Stage", "Financing", "Industry or Vertical", "Geography", "HQ Country"]);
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
      { values: { "First Name": "Gil", "Work Email": "gil@north.vc", "Firm Name": "North", Stage: "Seed", "Type of Firm": "vc", Financing: "Equity", Vertical: "ai", Geography: "Israel", "HQ Country": "Israel", Website: "north.vc" } },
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
  assert.deepEqual(required[0].fields, ["Website", "Type of Firm", "Stage", "Financing", "Geography", "HQ Country", "Industry"]);
  assert.deepEqual(required[0].people, []);
  assert.equal(required[0].firm.Website, "north.vc");

  const all = enrichTargets(scans, "all", 200);
  assert.deepEqual(all.map((target) => target.key), ["new:north.vc", "old:F00001"]);
  assert.ok(all[0].fields.includes("Year Founded"));
  assert.deepEqual(all[0].people.map((person) => person.email), ["gil@north.vc"]);
  assert.deepEqual(all[1].fields, []);
  assert.equal(enrichTargets(scans, "all", 1).length, 1);

  const filled = applyEnrichment(lines, required[0], {
    values: { Website: "north.vc", "Type of Firm": "Venture Capital Investment Firm", Stage: "Seed", Financing: "Equity", Geography: "Global", "HQ Country": "Israel", Industry: "Software", "Year Founded": "1999" },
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

test("a firm is only matched when it is clear which firm is meant", () => {
  const twins = buildIndex("x", {
    header,
    rows: [
      record({ FirmID: "F1", "Firm Name": "Horizon Ventures", Website: "http://www.horizonvc.com/", "First Name": "A", "Work Email": "a@horizonvc.com" }),
      record({ FirmID: "F2", "Firm Name": "Sequoia Capital", Website: "http://www.sequoiacap.com/", "First Name": "B", "Work Email": "b@sequoiacap.com" }),
      record({ FirmID: "F3", "Firm Name": "Sequoia Capital China", Website: "http://www.sequoiacap.com/", "First Name": "C", "Work Email": "c@sequoiacap.com" }),
      record({ FirmID: "RUP-0001", "Firm Name": "Dana Cohen", "Type of Firm": "Individual Angel", Website: "https://www.linkedin.com/in/danacohen", "First Name": "Dana", "Work Email": "dana@gmail.com" }),
    ],
  });
  const firmFields = { "Type of Firm": "Individual Angel", Stage: "Seed", Financing: "Equity", Industry: "Software", Geography: "Israel", "HQ Country": "Israel" };
  const { scans } = scanLines(
    [
      // A shared host is not a firm's website.
      { values: { "First Name": "Yossi", "Work Email": "yossi@gmail.com", "Firm Name": "Yossi Levi", Website: "linkedin.com/in/yossilevi", ...firmFields } },
      // Same name, another website: a new firm, left out until included.
      { values: { "First Name": "Kim", "Work Email": "kim@horizon.vc", "Firm Name": "Horizon Ventures", Website: "horizon.vc", ...firmFields } },
      // Two firms share the domain: the admin has to say which.
      { values: { "First Name": "Lee", "Work Email": "lee@sequoiacap.com" } },
      { values: { "First Name": "Lee", "Work Email": "lee2@sequoiacap.com", FirmID: "f3" } },
      { values: { "First Name": "Max", "Work Email": "max@x.vc", FirmID: "F999" } },
      { values: { "First Name": "Ned", "Work Email": "mailto:ned@horizonvc.com", "Firm Name": "Horizon" } },
    ],
    twins,
  );
  assert.equal(scans[0].firm.kind, "new");
  assert.equal(scans[0].status, "ready");
  assert.equal(scans[1].firm.kind, "new");
  assert.equal(scans[1].included, false);
  assert.match(scans[1].firmNote ?? "", /F1 has the same name/);
  assert.equal(scans[2].status, "missing");
  assert.match(scans[2].missingRequired.join(), /2 firms share this email domain \(F2, F3\)/);
  assert.deepEqual(scans[3].firm, { kind: "existing", id: "F3", name: "Sequoia Capital China" });
  assert.equal(scans[3].status, "ready");
  // A FirmID the database does not hold is the upload's own ID for a new firm.
  assert.deepEqual(scans[4].firm, { kind: "new", key: "id:f999", name: "", id: "F999" });
  assert.deepEqual(scans[5].firm, { kind: "existing", id: "F1", name: "Horizon Ventures" });
  assert.equal(scans[5].resolved["Work Email"], "ned@horizonvc.com");
  assert.match(scans[5].firmNote ?? "", /email's domain/);
});

test("a value holding a comma is not split when the input uses semicolons, and stored lists split on semicolons only", () => {
  assert.equal(standardize("Geography", "Korea, Republic of; Israel", {}).value, "Israel; Korea, Republic of");
  assert.equal(standardize("Geography", "Israel, United States (Mid-Atlantic)", {}).value, "Israel; United States (Mid-Atlantic)");
  const odd = buildIndex("x", { header, rows: [record({ FirmID: "F1", "Firm Name": "A", Industry: "Media, Entertainment; Software", "First Name": "A" })] });
  assert.deepEqual(odd.lists.Industry, ["Media, Entertainment", "Software"]);
});

test("a file in the database's layout brings its own FirmIDs, notes and source; an angel needs no website", () => {
  const firm = { "Type of Firm": "Venture Capital Investment Firm", Stage: "Seed", Financing: "Equity", Industry: "Software", Geography: "United States", "HQ Country": "United States" };
  const { scans } = scanLines(
    [
      { values: { FirmID: "LND-0001", "Firm Name": "Garry Example", "Type of Firm": "Individual Angel", Stage: "Seed", Financing: "Equity", Industry: "Software", Geography: "United States", "HQ Country": "United States", "First Name": "Garry", "Work Email": "garry@acme.vc", "Status Note": "Email unverified", Source: "Client landscapes", Notes: "From a landscape" } },
      { values: { FirmID: "LND-0002", "Firm Name": "No Site Ventures", ...firm, "First Name": "Al", "Work Email": "al@nosite.com" } },
      { values: { FirmID: "LND-0003", "Firm Name": "Acme Ventures", ...firm, Website: "https://other.vc", "First Name": "Bea", "Work Email": "bea@other.vc" } },
      { values: { FirmID: "not an id!", "Firm Name": "X", "First Name": "Cal", "Work Email": "cal@x.vc" } },
    ],
    index,
  );
  // The given ID wins over the email's domain (acme.vc is a firm in the database).
  assert.deepEqual(scans[0].firm, { kind: "new", key: "id:lnd-0001", name: "Garry Example", id: "LND-0001" });
  assert.equal(scans[0].status, "ready");
  assert.deepEqual(scans[1].missingRequired, ["Website"]);
  assert.equal(scans[2].status, "ready");
  assert.equal(scans[2].included, false);
  assert.match(scans[2].firmNote ?? "", /F00001 in the database has the same name/);
  assert.match(scans[3].missingRequired.join(), /not a usable ID/);
  const { rows } = buildRows(scans, index, "8", "Typed source");
  const at = (row: string[], column: string) => row[header.indexOf(column)];
  assert.equal(rows.length, 1);
  assert.equal(at(rows[0], "FirmID"), "LND-0001");
  assert.equal(at(rows[0], "Source"), "Client landscapes");
  assert.equal(at(rows[0], "Status Note"), "Email unverified");
  assert.equal(at(rows[0], "Notes"), "From a landscape");
  assert.equal(at(rows[0], "Changed In"), "v8");
});

test("the overview counts firms and contacts, and firms by how many contacts they have", () => {
  const overview = buildOverview("7.2", base);
  assert.equal(overview.records, 4);
  assert.equal(overview.firms, 3);
  assert.equal(overview.matchable, 2);
  assert.equal(overview.blocked, 1);
  assert.equal(overview.noEmail, 1);
  assert.deepEqual(overview.contactsPerFirm, { average: 1.3, median: 1, largest: 2 });
  assert.deepEqual(overview.bySize, [
    { label: "1 contact", firms: 2, contacts: 2 },
    { label: "2 to 3", firms: 1, contacts: 2 },
  ]);
  assert.deepEqual(overview.largestFirms[0], { name: "Acme Ventures", contacts: 2 });
  const group = (title: string) => overview.groups.find((item) => item.title === title)!;
  assert.deepEqual(group("By Firm Type").rows, [
    { label: "Venture Capital Investment Firm", firms: 1, contacts: 2 },
    { label: "Individual Angel", firms: 1, contacts: 1 },
    { label: "Private Equity Investment Firm", firms: 1, contacts: 1 },
  ]);
  // A firm counts once in every stage it has; a firm with none is counted too.
  assert.deepEqual(group("By Stage").rows.map((row) => [row.label, row.firms]), [["Seed", 1], ["Series A", 1], ["Buyout", 1], ["No stage", 1], ["Pre-Seed", 1]]);
  assert.deepEqual(group("By Contact Status").rows.map((row) => [row.label, row.contacts]), [["Matchable (no status)", 3], ["Left firm", 1]]);
  assert.deepEqual(overview.coverage.find((item) => item.field === "Work Email"), { field: "Work Email", filled: 3 });
});

// ---------------------------------------------------------------------------
// v11: one Overview row per fund, then its contacts

const v11Header = [...DB_COLUMNS] as string[];
function v11(values: Record<string, string>) {
  return v11Header.map((column) => values[column] ?? "");
}
const acmeShared = { ...acme, "HQ Country": "United States" };
const v11Table = {
  header: v11Header,
  rows: [
    v11({ ...acmeShared, "Record Type": "Overview", "First Name": "Fund Overview", Title: "Fund Overview", "Contact Status": "Not a contact",
      Deals: "Nov 2026, $4m Seed, Tano (lead); Oct 2026, Series B, Griffin (follow-on); Seed, Lute", LinkedIn: "https://www.linkedin.com/company/acme/",
      "Website Check": "ok", "Website Checked On": "2026-12-01", "Activity Status": "active" }),
    v11({ ...acmeShared, "Record Type": "Contact", "First Name": "Ann", "Last Name": "Lee", "Work Email": "ann@acme.vc", "Contact LinkedIn": "https://www.linkedin.com/in/annlee" }),
    v11({ ...acmeShared, "Record Type": "Contact", "First Name": "Bo", "Work Email": "bo@acme.vc", "Contact Status": "Left firm" }),
    v11({ FirmID: "RUP-0009", "Firm Name": "Quiet Fund", "Type of Firm": "Venture Capital Investment Firm", Stage: "Seed", Financing: "Equity",
      Industry: "Software", Geography: "Europe", "HQ Country": "France", Website: "http://quiet.vc/", "Record Type": "Overview",
      "First Name": "Fund Overview", "Contact Status": "Not a contact", "Website Check": "moved: Redirects to calm.vc" }),
  ],
};

test("v11: Overview rows are funds, not contacts, and hold the fund's own fields", () => {
  const index = buildIndex("11", v11Table);
  assert.equal(index.health.records, 4);
  assert.equal(index.health.contacts, 2);
  assert.equal(index.health.overviews, 2);
  assert.equal(index.health.firms, 2);
  assert.equal(index.health.firmsWithoutOverview, 0);
  assert.equal(index.health.noEmail, 0);
  assert.equal(index.health.noFirstName, 0);
  assert.equal(index.health.blocked, 1);
  assert.equal(index.health.firmsMissingRequired, 0);
  assert.deepEqual(index.emails, ["ann@acme.vc", "bo@acme.vc"]);
  const acmeFirm = index.firms.find((firm) => firm.id === "F00001")!;
  assert.match(acmeFirm.values.Deals ?? "", /Tano/);
  assert.equal(acmeFirm.values["HQ Country"], "United States");
  assert.equal(index.people.length, 2);
});

test("v11: a new firm is added with its Overview row first; its own fields stay there", () => {
  const index = buildIndex("11", v11Table);
  const fund = { "Firm Name": "North", Website: "north.vc", "Type of Firm": "vc", Stage: "Seed", Financing: "Equity", Industry: "Software", Geography: "Israel", "HQ Country": "Israel" };
  const { scans } = scanLines(
    [
      { values: { ...fund, "First Name": "Gil", "Work Email": "gil@north.vc", Deals: "Jan 2026, $2m Seed, Kite", "Fund Description": "Seed fund in Israel.", "Contact LinkedIn": "https://www.linkedin.com/in/gil" } },
      { values: { "First Name": "Hal", "Work Email": "hal@north.vc", Title: "Partner" } },
      { values: { "First Name": "Cy", "Work Email": "cy@acme.vc" } },
    ],
    index,
  );
  assert.deepEqual(scans.map((scan) => scan.status), ["ready", "ready", "ready"]);
  const { rows, newFirms, overviews } = buildRows(scans, index, "11.1", "Typed");
  assert.equal(newFirms, 1);
  assert.equal(overviews, 1);
  assert.equal(rows.length, 4);
  const at = (row: string[], column: string) => row[v11Header.indexOf(column)];
  assert.equal(at(rows[0], "Record Type"), "Overview");
  assert.equal(at(rows[0], "First Name"), "Fund Overview");
  assert.equal(at(rows[0], "Work Email"), "");
  assert.equal(at(rows[0], "Deals"), "Jan 2026, $2m Seed, Kite");
  assert.equal(at(rows[0], "Fund Description"), "Seed fund in Israel.");
  assert.equal(at(rows[0], "Contact Status"), "Not a contact");
  assert.equal(at(rows[1], "Record Type"), "Contact");
  assert.equal(at(rows[1], "Deals"), "");
  assert.equal(at(rows[1], "Stage"), "Seed");
  assert.equal(at(rows[1], "Contact LinkedIn"), "https://www.linkedin.com/in/gil");
  assert.equal(at(rows[2], "FirmID"), at(rows[1], "FirmID"));
  assert.equal(at(rows[3], "FirmID"), "F00001");
  assert.equal(at(rows[3], "Record Type"), "Contact");
  assert.equal(at(rows[3], "HQ Country"), "United States");
  assert.equal(at(rows[3], "Deals"), "");
  // An Overview row needs a firm and FirmID; a contact also its email and first name.
  assert.equal(rowsMissingKey(v11Header, rows), 0);
  assert.equal(rowsMissingKey(v11Header, [v11({ FirmID: "X", "Record Type": "Overview" })]), 1);
  assert.equal(rowsMissingKey(v11Header, [v11({ FirmID: "X", "Firm Name": "X", "Record Type": "Contact", "First Name": "A" })]), 1);
  // A v7.2 workbook gets no Overview rows.
  assert.equal(buildRows(scanLines([{ values: { ...fund, "First Name": "Gil", "Work Email": "gil@north.vc" } }], buildIndex("7.2", base)).scans, buildIndex("7.2", base), "7.3", "T").overviews, 0);
});

test("v11: Fill All with AI also asks for the fund's own fields and people's LinkedIn", () => {
  const index = buildIndex("11", v11Table);
  const lines = [{ values: { "Firm Name": "North", Website: "north.vc", "First Name": "Gil", "Work Email": "gil@north.vc", Title: "Partner" } }];
  const { scans } = scanLines(lines, index);
  const all = enrichTargets(scans, "all", 200, true);
  for (const column of ["HQ Country", "Deals", "Fund Description", "LinkedIn", "Leads Rounds", "Cheque Min (GBP)"]) assert.ok(all[0].fields.includes(column as never), column);
  assert.deepEqual(all[0].people.map((person) => person.email), ["gil@north.vc"]);
  // Without Overview rows there is nowhere to keep them.
  assert.ok(!enrichTargets(scans, "all", 200, false)[0].fields.includes("Deals" as never));
  assert.ok(!enrichTargets(scans, "required", 200, true)[0].fields.includes("Deals" as never));
  const filled = applyEnrichment(lines, all[0], {
    values: { Deals: "Mar 2026, Seed, Kite" },
    titles: {},
    linkedins: { "gil@north.vc": "https://www.linkedin.com/in/gil" },
    source: "north.vc",
  });
  assert.equal(filled[0].values.Deals, "Mar 2026, Seed, Kite");
  assert.equal(filled[0].values["Contact LinkedIn"], "https://www.linkedin.com/in/gil");
  assert.equal(filled[0].ai?.["Contact LinkedIn"], "north.vc");
});

test("v11: the overview counts contacts without Overview rows, funds without contacts, and deals", () => {
  const overview = buildOverview("11", v11Table);
  assert.equal(overview.records, 4);
  assert.equal(overview.contacts, 2);
  assert.equal(overview.overviews, 2);
  assert.equal(overview.firms, 2);
  assert.equal(overview.firmsWithoutContacts, 1);
  assert.equal(overview.matchable, 1);
  assert.equal(overview.noEmail, 0);
  assert.deepEqual(overview.bySize.map((row) => row.label), ["No contacts", "2 to 3"]);
  assert.equal(overview.deals.funds, 1);
  assert.equal(overview.deals.total, 3);
  assert.equal(overview.deals.lead, 1);
  assert.equal(overview.deals.followOn, 1);
  assert.deepEqual(overview.deals.byRound, [
    { label: "Seed", funds: 1, deals: 2 },
    { label: "Series B", funds: 1, deals: 1 },
  ]);
  assert.deepEqual(overview.deals.byYear.map((row) => row.label), ["2026", "No date"]);
  const check = overview.groups.find((group) => group.column === "Website Check")!;
  assert.deepEqual(check.rows.map((row) => row.label).sort(), ["moved", "ok"]);
  const stage = overview.groups.find((group) => group.column === "Stage")!;
  // Firm-level groups count each fund once, with its contacts.
  assert.deepEqual(stage.rows.find((row) => row.label === "Seed"), { label: "Seed", firms: 2, contacts: 2 });
  const deals = overview.fundCoverage.find((item) => item.field === "Deals")!;
  assert.equal(deals.filled, 1);
  assert.equal(overview.coverage.find((item) => item.field === "Contact LinkedIn")?.filled, 1);
  assert.deepEqual(readDeal("Dec 2025, £7m round, Bolt Insight"), { round: "Other round", year: "2025", lead: false, followOn: false });
  assert.deepEqual(readDeal("May 2020, $52m Series D, Symend (lead, follow-on)"), { round: "Series C and later", year: "2020", lead: true, followOn: true });
  // A v7.2 workbook counts as before.
  assert.equal(buildOverview("7.2", base).contacts, 4);
});

test("a file offered as a new version is compared with the latest, so nothing goes unseen", () => {
  assert.equal(versionLabelOfFile("Hey Rupert Funds Database v11.xlsx"), "11");
  assert.equal(versionLabelOfFile("Hey_Rupert_Funds_Database_v11.1 (2).xlsx"), "11.1");
  assert.equal(versionLabelOfFile("v11.csv"), null);
  assert.ok(isLaterVersion("11", "10"));
  assert.ok(isLaterVersion("10.1", "10"));
  assert.ok(isLaterVersion("10", "9.3"));
  assert.ok(!isLaterVersion("10", "10"));
  assert.ok(!isLaterVersion("9.9", "10"));

  const result = compareVersions(base, v11Table);
  assert.deepEqual(result.columnsLost, []);
  assert.equal(result.columnsAdded.length, 26);
  assert.equal(result.overviews, 2);
  assert.equal(result.contacts, 2);
  // ann@ is in both (changed: v11 adds HQ Country); bo@ had another spelling; Cy (no email) and Lone Angel's firm are gone.
  assert.equal(result.contactsChanged, 2);
  assert.equal(result.emailsLost.count, 0);
  assert.equal(result.noEmailLost, 1);
  assert.deepEqual(result.firmsLost.sample.sort(), ["F00002", "RUP-0007"]);
  assert.equal(result.firmsAdded, 1);
  assert.match(describeComparison(result), /26 new fields/);
  const same = compareVersions(base, base);
  assert.equal(same.contactsUnchanged, 2);
  assert.equal(same.contactsChanged + same.emailsLost.count + same.firmsLost.count + same.noEmailLost, 0);
});

test("the overview downloads as Markdown, with whole-number shares", () => {
  assert.equal(wholePercent(433, 1000), "43%");
  assert.equal(wholePercent(1, 1000), "<1%");
  assert.equal(wholePercent(999, 1000), ">99%");
  assert.equal(wholePercent(1, 0), "0%");
  const markdown = overviewMarkdown(buildOverview("11", v11Table));
  assert.match(markdown, /^# DB Overview: v11/);
  assert.match(markdown, /\| Funds without contacts \| 1 \| 50% \|/);
  assert.match(markdown, /### Deals by Round/);
  assert.match(markdown, /\| Seed \| 1 \| 100% \| 2 \| 67% \|/);
  assert.match(markdown, /## How Complete the Funds Are/);
  assert.match(markdown, /## By Website Check/);
});

test("the directory finds funds and contacts by name, with filters and suggestions", () => {
  const directory = buildDirectory("11", v11Table);
  assert.equal(directory.firms.length, 2);
  assert.equal(directory.contacts.length, 2);
  const acmeFirm = directory.firms.find((firm) => firm.id === "F00001")!;
  assert.equal(acmeFirm.contacts, 2);
  assert.equal(acmeFirm.matchable, 1);
  assert.match(acmeFirm.deals, /Tano/);
  assert.equal(directory.contacts[0].firm, "Acme Ventures");

  assert.deepEqual(searchFirms(directory, "acme", {}).rows.map((firm) => firm.id), ["F00001"]);
  assert.deepEqual(searchFirms(directory, "quiet.vc", {}).rows.map((firm) => firm.id), ["RUP-0009"]);
  assert.equal(searchFirms(directory, "", { contacts: "without" }).total, 1);
  assert.equal(searchFirms(directory, "", { deals: "with" }).total, 1);
  assert.equal(searchFirms(directory, "", { stage: "Series A" }).total, 1);
  assert.equal(searchFirms(directory, "", { websiteCheck: "moved" }).total, 1);
  assert.equal(searchFirms(directory, "", { hqCountry: "France" }).rows[0].name, "Quiet Fund");
  assert.deepEqual(searchContacts(directory, "ann", {}).rows.map((contact) => contact.email), ["ann@acme.vc"]);
  assert.equal(searchContacts(directory, "", { status: "blocked" }).total, 1);
  assert.equal(searchContacts(directory, "", { linkedin: "with" }).total, 1);
  assert.equal(searchContacts(directory, "acme", { status: "matchable" }).total, 1);
  assert.deepEqual(suggest(directory, "firms", "ac"), ["Acme Ventures"]);
  assert.deepEqual(suggest(directory, "contacts", "bo"), ["bo@acme.vc", "Bo"].sort((a, b) => a.length - b.length));
  assert.deepEqual(suggest(directory, "firms", "a"), []);
  const facets = directoryFacets(directory);
  assert.deepEqual(facets.websiteCheck.map((item) => item.value).sort(), ["moved", "ok"]);
});

test("deals are read into date, amount, round and company", () => {
  assert.deepEqual(readAmount("$4.5m"), { currency: "$", millions: 4.5 });
  assert.deepEqual(readAmount("£500k"), { currency: "£", millions: 0.5 });
  assert.deepEqual(readAmount("$1.15b"), { currency: "$", millions: 1150 });
  assert.equal(readAmount("Seed"), null);
  const deal = parseDeal("Nov 2026, $4m Seed, Tano (lead)");
  assert.deepEqual(
    { when: deal.when, date: deal.date, amount: deal.amount, round: deal.round, company: deal.company, lead: deal.lead },
    { when: 202611, date: "Nov 2026", amount: "$4m", round: "Seed", company: "Tano", lead: true },
  );
  assert.equal(parseDeal("2019, Series A, Symend").when, 201900);
  assert.equal(parseDeal("Series A extension, Acme, Inc.").company, "Acme, Inc.");
  assert.equal(parseDeal("Series A extension, Acme, Inc.").roundText, "Series A extension");
  assert.equal(parseDeal("Oct 2026, £4.9m round, i23").round, "Other round");
  assert.equal(parseDeal("Seedtag").company, "Seedtag");
  assert.equal(parseDeal("Seedtag").round, "Undisclosed round");
  assert.equal(parseDeal("May 2020, $52m Series D, Symend (lead, follow-on)").followOn, true);
  const deals = directoryDeals(buildDirectory("11", v11Table));
  assert.deepEqual(deals.map((item) => item.company), ["Tano", "Griffin", "Lute"]);
  assert.equal(deals[0].fund, "Acme Ventures");
});

test("a round listed under several funds is one row with all its investors", () => {
  const deal = (firmId: string, entry: string) => ({ firmId, fund: `Fund ${firmId}`, fundType: "VC", fundHq: "UK", fundStage: "", ...parseDeal(entry) });
  const rounds = groupRounds([
    deal("A", "Nov 2026, $4m Seed, Tano (lead)"),
    deal("B", "2026, Seed, Tano"),
    deal("C", "Seed, TANO"),
    deal("B", "Oct 2024, Series C, Kite"),
    deal("A", "Series D, Kite"),
    deal("C", "Series D, Kite (follow-on)"),
  ]);
  assert.equal(rounds.length, 3);
  const tano = rounds.find((round) => round.company === "Tano")!;
  assert.equal(tano.date, "Nov 2026");
  assert.equal(tano.amount, "$4m");
  assert.deepEqual(tano.investors.map((investor) => [investor.firmId, investor.lead]), [["A", true], ["B", false], ["C", false]]);
  // Series C and D are different rounds, though the charts group them.
  const kite = rounds.filter((round) => round.company === "Kite");
  assert.deepEqual(kite.map((round) => round.investors.map((investor) => investor.firmId).join()).sort(), ["A,C", "B"]);
});

test("co-investors written after a deal are read, and shown once beside the investors in the database", () => {
  const read = parseDeal("Nov 2026, $4m Seed, Tano (lead) [with Accel / Seedcamp / Fund B]");
  assert.equal(read.company, "Tano");
  assert.equal(read.lead, true);
  assert.deepEqual(read.with, ["Accel", "Seedcamp", "Fund B"]);
  assert.equal(readDeal("Nov 2026, $4m Seed, Tano (lead) [with Accel]").lead, true);
  const deal = (firmId: string, entry: string) => ({ firmId, fund: `Fund ${firmId}`, fundType: "VC", fundHq: "UK", fundStage: "", ...parseDeal(entry) });
  const [round] = groupRounds([
    deal("A", "Nov 2026, $4m Seed, Tano (lead) [with Accel / Seedcamp / Fund B]"),
    deal("B", "Nov 2026, Seed, Tano [with Fund A / Index Ventures]"),
  ]);
  assert.deepEqual(round.investors.map((investor) => investor.firmId), ["A", "B"]);
  assert.deepEqual(round.others, ["Accel", "Index Ventures", "Seedcamp"]);
});
