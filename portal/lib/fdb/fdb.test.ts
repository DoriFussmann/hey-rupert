import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { buildDateOf, derivedDiff, fileChecks, yearBefore } from "./checks.ts";
import { firmChequesToGbp, isPartnerTitle, readAmount, readDate } from "./flows.ts";
import { describe, nextVersion } from "./publish.ts";
import { buildModel, lookalikesOf, type SimFirm } from "./similarity.ts";
import { tablesSql } from "./sql-gen.ts";
import { TABS, columnName, exportHeaders } from "./tabs.ts";
import { compareTab, loadRows, pieceRanges, readBook, shapeProblems, writeBook, type Book, type Sheet } from "./workbook.ts";

const portal = join(import.meta.dirname, "..", "..");

test("column names: snake case of the workbook headers, unique per tab", () => {
  assert.equal(columnName("FirmID A"), "firm_id_a");
  assert.equal(columnName("Industry (self-declared)"), "industry_self_declared");
  assert.equal(columnName("X / Twitter"), "x_twitter");
  assert.equal(columnName("LinkedIn"), "linkedin");
  assert.equal(columnName("Contact LinkedIn"), "contact_linkedin");
  assert.equal(columnName("FundFinder Profile"), "fundfinder_profile");
  assert.equal(columnName("Deals (v11.1 text)"), "deals_v11_1_text");
  assert.equal(columnName("Firm Name (contact row, v11.1)"), "firm_name_contact_row_v11_1");
  for (const tab of TABS) {
    const columns = exportHeaders(tab).map(columnName);
    assert.equal(new Set(columns).size, columns.length, tab.name);
  }
});

test("v13 has twelve tabs with the Guide's columns", () => {
  assert.equal(TABS.length, 12);
  assert.equal(TABS.find((tab) => tab.name === "Firms")!.headers.length, 45);
  assert.equal(TABS.find((tab) => tab.name === "Contacts")!.headers.length, 36);
  assert.deepEqual(exportHeaders(TABS.find((tab) => tab.name === "Firm Similarity")!).slice(-4), ["Source", "Added In", "First Added", "Last Updated"]);
  assert.deepEqual(exportHeaders(TABS.find((tab) => tab.name === "Changelog")!), [...TABS.find((tab) => tab.name === "Changelog")!.headers]);
});

test("supabase/fdb_tables.sql is generated from tabs.ts and up to date", () => {
  assert.equal(readFileSync(join(portal, "supabase", "fdb_tables.sql"), "utf8"), tablesSql());
});

test("the functions file guards deletes, audit columns and logs every change", () => {
  const sql = readFileSync(join(portal, "supabase", "fdb_functions.sql"), "utf8");
  assert.match(sql, /rows are never deleted/);
  assert.match(sql, /fdb_guard_audit\('deals_v11_1_text', 'firm_match'\)/);
  assert.match(sql, /create trigger fdb_log after update/);
  // Nothing of live matching is touched.
  for (const table of ["fund_db_versions", "fund_investments", "added_funds", "match_runs", "outreach_messages"]) {
    assert.ok(!new RegExp(`(insert into|update|delete from|alter table|drop table)\\s+(public\\.)?${table}\\b`, "i").test(sql), table);
  }
});

function sheet(header: string[], rows: (string | null)[][]): Sheet {
  return { header, rows };
}

function tinyBook(): Book {
  const def = (name: string) => [...TABS.find((tab) => tab.name === name)!.headers];
  const row = (name: string, values: Record<string, string>) => def(name).map((header) => values[header] ?? null);
  return {
    README: sheet(def("README"), []),
    Firms: sheet(def("Firms"), [
      row("Firms", { FirmID: "F00001", "Firm Name": "Acme", Source: "Database", "Rounds in DB": "1", "Companies in DB": "1", "Last Deal Date": "2026-10-01", "Deals Last 12m": "1", "Leads in DB": "1", Contacts: "1" }),
      row("Firms", { FirmID: "F00002", "Firm Name": "Beta", Source: "Database", Contacts: "0" }),
    ]),
    Contacts: sheet(def("Contacts"), [row("Contacts", { ContactID: "P000001", FirmID: "F00001", Source: "x" })]),
    Companies: sheet(def("Companies"), [row("Companies", { CompanyID: "C00001", "Company Name": "Co", Rounds: "1", "Last Round Date": "2026-10-01", "Investors in DB": "1", "Investors Named": "2", Source: "x" })]),
    Rounds: sheet(def("Rounds"), [row("Rounds", { RoundID: "R00001", CompanyID: "C00001", Date: "2026-10-01", "Date Precision": "Month", "Round Type": "Seed", "Investors in DB": "1", "Investors Named": "2", Source: "x" })]),
    "Round Investors": sheet(def("Round Investors"), [
      row("Round Investors", { RoundID: "R00001", FirmID: "F00001", "Firm Name": "Acme", Lead: "Yes", Source: "x" }),
      row("Round Investors", { RoundID: "R00001", "Firm Name": "Some Angel", Source: "x" }),
    ]),
    "Firm Similarity": sheet(def("Firm Similarity"), [row("Firm Similarity", { "FirmID A": "F00001", "FirmID B": "F00002" })]),
    Clients: sheet(def("Clients"), []),
    "Client Comparables": sheet(def("Client Comparables"), []),
    "Match Log": sheet(def("Match Log"), []),
    Outcomes: sheet(def("Outcomes"), []),
    Changelog: sheet(def("Changelog"), [row("Changelog", { Version: "13.0", Date: "2026-12-17" })]),
  };
}

test("section 9 checks pass on a clean workbook and catch each problem", () => {
  const book = tinyBook();
  assert.deepEqual(shapeProblems(book), []);
  assert.equal(buildDateOf(book), "2026-12-17");
  assert.equal(yearBefore("2026-12-17"), "2025-12-17");
  assert.deepEqual(derivedDiff(book, "2026-12-17"), []);
  assert.ok(fileChecks(book).every((check) => check.ok), JSON.stringify(fileChecks(book).filter((check) => !check.ok)));

  const broken = tinyBook();
  broken.Contacts!.rows.push([...broken.Contacts!.rows[0]].map((cell, index) => (index === 1 ? "F09999" : cell)));
  broken.Rounds!.rows[0][4] = "Year";
  broken.Firms!.rows[1][41] = "5";
  const failed = fileChecks(broken).filter((check) => !check.ok).map((check) => check.check);
  assert.ok(failed.some((name) => name.startsWith("Every ID unique")));
  assert.ok(failed.some((name) => name.startsWith("Contacts, Round Investors")));
  assert.ok(failed.some((name) => name.startsWith("Dates parse")));
  assert.ok(failed.some((name) => name.startsWith("Derived fields")));

  const missing = tinyBook();
  delete missing.Outcomes;
  missing.Firms!.header[1] = "Name";
  assert.equal(shapeProblems(missing).length, 2);
});

test("deals in the last 12 months: after the date a year before, up to the build date", () => {
  const book = tinyBook();
  book.Rounds!.rows[0][3] = "2025-12-17";
  book.Firms!.rows[0][38] = "2025-12-17";
  book.Companies!.rows[0][4] = "2025-12-17";
  const diff = derivedDiff(book, "2026-12-17");
  assert.deepEqual(diff.map((entry) => [entry.column, entry.computed]), [["Deals Last 12m", null]]);
});

test("the workbook round-trips cell by cell", async () => {
  const book = tinyBook();
  const buffer = await writeBook(TABS.map((tab) => ({ name: tab.name, header: [...tab.headers], rows: book[tab.name]!.rows })));
  const back = await readBook(buffer);
  for (const tab of TABS) {
    const result = compareTab(tab.name, [...tab.headers], book[tab.name]!.rows, back[tab.name]!.rows);
    assert.equal(result.differences, 0, tab.name);
  }
  const changed = back.Firms!.rows.map((row) => [...row]);
  changed[0][1] = "Acme Capital";
  const diff = compareTab("Firms", book.Firms!.header, book.Firms!.rows, changed);
  assert.equal(diff.differences, 1);
  assert.deepEqual(diff.sample[0], { tab: "Firms", row: 2, column: "Firm Name", file: "Acme", tables: "Acme Capital" });
  assert.equal(compareTab("Firms", book.Firms!.header, book.Firms!.rows, changed.slice(0, 1)).differences, 46);
});

test("load pieces: row order, columns, added_in; pieces stay small", () => {
  const book = tinyBook();
  const firms = TABS.find((tab) => tab.name === "Firms")!;
  const rows = loadRows(firms, book.Firms!, 0, 2, "13.0");
  assert.equal(rows[1].row_order, 2);
  assert.equal(rows[0].firm_name, "Acme");
  assert.equal(rows[0].added_in, "13.0");
  assert.equal(rows[1].rounds_in_db, null);
  const big = sheet(["A"], Array.from({ length: 4500 }, (_, index) => [String(index)]));
  assert.deepEqual(pieceRanges(big), [{ from: 0, to: 2000 }, { from: 2000, to: 4000 }, { from: 4000, to: 4500 }]);
  const wide = sheet(["A"], Array.from({ length: 10 }, () => ["x".repeat(300_000)]));
  assert.ok(pieceRanges(wide).length >= 4);
});

test("dates, amounts and partner titles typed in the add forms", () => {
  assert.deepEqual(readDate("2026"), { date: "2026-01-01", precision: "Year" });
  assert.deepEqual(readDate("2026-03"), { date: "2026-03-01", precision: "Month" });
  assert.deepEqual(readDate("2026-03-14"), { date: "2026-03-14", precision: "Day" });
  assert.deepEqual(readDate("March 2026"), { date: null, precision: null });
  assert.deepEqual(readDate("2024-02-30"), { date: null, precision: null });
  assert.deepEqual(readDate("2024-13"), { date: null, precision: null });
  assert.deepEqual(readDate("2024-02-29"), { date: "2024-02-29", precision: "Day" });
  assert.equal(readAmount("2.5M"), "2500000");
  assert.equal(readAmount("$750k"), "750000");
  assert.equal(readAmount("1,200,000"), "1200000");
  assert.equal(readAmount("lots"), null);
  assert.ok(isPartnerTitle("General Partner"));
  assert.ok(isPartnerTitle("Co-Founder & Managing Partner"));
  assert.ok(isPartnerTitle("Managing Director"));
  assert.ok(!isPartnerTitle("Investment Analyst"));
  assert.ok(!isPartnerTitle("Associate"));
});

test("versions: v13.0 → v13.1 → v13.10", () => {
  assert.equal(nextVersion("13.0"), "13.1");
  assert.equal(nextVersion("13.9"), "13.10");
  assert.equal(nextVersion(null), "13.1");
  const line = describe({
    version: "13.1",
    build: "2026-12-18",
    step: "checked",
    applied: [
      { batch: "a", title: "Add firm X", kind: "add_firm", result: { inserted: 2, filled: 0, conflicts: 0 } },
      { batch: "b", title: "Edit firm Y", kind: "edit", result: { inserted: 0, filled: 1, conflicts: 1 } },
    ],
    derived: { fdb_firms: 3 },
    similarity: { firms: 2, rows: 40 },
  });
  assert.equal(line, "2 staged batches merged (firm adds 1, edits 1); 2 rows added; 1 empty fields filled; 1 different values sent to review; 3 derived values recomputed; siblings recomputed for 2 firms.");
});

test("lookalikes: profile as in v13, top 20 above 0.2, merged firms left out", () => {
  const firm = (id: string, extra: Partial<SimFirm>): SimFirm => ({
    id, name: id, stage: "Seed; Series A", region: "North America", type: "Venture Capital Investment Firm", industry: "Software",
    vertical: null, description: null, portfolioSectors: null, active: true, ...extra,
  });
  const firms = [
    firm("A", { industry: "Fintech; Software", description: "Accounts payable automation for construction" }),
    firm("B", { industry: "Fintech", description: "Payments automation for construction companies" }),
    firm("C", { stage: "Buyout; Growth Equity", region: "Europe", type: "Private Equity Investment Firm", industry: "Industrials" }),
    firm("D", { active: false }),
  ];
  const model = buildModel(firms, [
    { firmId: "A", companyId: "C1", companyName: "Example Co" },
    { firmId: "B", companyId: "C1", companyName: "Example Co" },
  ]);
  const rows = lookalikesOf(model, "A", "2026-12-18");
  assert.deepEqual(rows.map((row) => row.firm_id_b), ["B"]);
  assert.equal(rows[0].profile, "1");
  assert.equal(rows[0].network, "1");
  assert.ok(Number(rows[0].thematic) > 0);
  assert.ok(Math.abs(Number(rows[0].score) - (0.5 * Number(rows[0].thematic) + 0.3 + 0.2)) <= 0.001);
  // v13's value for Stage {Growth Equity} vs {Buyout, Growth Equity}, same region and type: 3 / sqrt(3 × 4).
  const p = buildModel([firm("X", { stage: "Growth Equity" }), firm("Y", { stage: "Buyout; Growth Equity" })], []);
  assert.equal(lookalikesOf(p, "X", "d")[0].profile, "0.866");
  assert.deepEqual(lookalikesOf(model, "D", "d"), []);
});

test("imported cheque sizes are stored in GBP at the database's rates", () => {
  const fx = { USD: 0.8, EUR: 0.85 };
  const usd = firmChequesToGbp({ "Firm Name": "Example Fund", "Cheque Min": "5M", "Cheque Max": "30,000,000", "Cheque Currency": "usd" }, fx);
  assert.deepEqual(usd.record, { "Firm Name": "Example Fund", "Cheque Min (GBP)": "4000000", "Cheque Max (GBP)": "24000000" });
  assert.match(usd.note ?? "", /USD stored as £4000000 to £24000000/);
  const gbp = firmChequesToGbp({ "Cheque Min": "250k", "Cheque Currency": "GBP" }, fx);
  assert.deepEqual(gbp, { record: { "Cheque Min (GBP)": "250000" }, note: null });
  const unknown = firmChequesToGbp({ "Cheque Max": "1M" }, fx);
  assert.deepEqual(unknown.record, {});
  assert.match(unknown.note ?? "", /no currency/);
  assert.match(firmChequesToGbp({ "Cheque Min": "1M", "Cheque Currency": "JPY" }, fx).note ?? "", /No GBP rate known for JPY/);
  assert.deepEqual(firmChequesToGbp({ "Firm Name": "X" }, fx), { record: { "Firm Name": "X" }, note: null });
});

test("verticals are matched by label, known spelling, then similarity, before one is proposed", async () => {
  const { matchVertical, matchSector, similarity } = await import("./lists.ts");
  const lists = {
    sectors: [{ id: "sector.grp.software", label: "Software & IT" }, { id: "sector.grp.financial", label: "Financial services" }],
    verticals: [
      { id: "sector.ai_ml", label: "AI/ML", sector: "Software & IT", sectorId: "sector.grp.software", status: "active" as const, aliases: ["machine learning", "artificial intelligence"] },
      { id: "sector.fintech", label: "Fintech", sector: "Financial services", sectorId: "sector.grp.financial", status: "active" as const, aliases: [] },
      { id: "sector.cybersecurity", label: "Cybersecurity", sector: "Software & IT", sectorId: "sector.grp.software", status: "active" as const, aliases: [] },
    ],
  };
  assert.equal(matchVertical("FINTECH", lists)?.by, "label");
  assert.equal(matchVertical("ai / ml", lists)?.vertical.label, "AI/ML");
  assert.deepEqual([matchVertical("Machine Learning", lists)?.by, matchVertical("Machine Learning", lists)?.vertical.label], ["alias", "AI/ML"]);
  assert.equal(matchVertical("Cyber security", lists), null, "two words vs one: not similar enough by tokens");
  assert.equal(matchVertical("Cybersecurity services", lists)?.by, "similar");
  assert.equal(matchVertical("Brand visibility for AI assistants", lists), null);
  assert.equal(matchVertical("", lists), null);
  assert.equal(matchSector("financial Services", lists), "Financial services");
  assert.equal(matchSector("Fintech", lists), null);
  assert.equal(similarity("Real Estate/Construction", "real estate & construction"), 1);
});

test("columns added after v13 export after the workbook's own and before the tracking columns", () => {
  const firms = TABS.find((tab) => tab.name === "Firms")!;
  const headers = exportHeaders(firms);
  assert.equal(firms.headers.length, 45, "v13's 45 firm columns unchanged");
  assert.deepEqual(headers.slice(45), ["Financing Type", "Invests in Funds", "Sectors From Deals", "Verticals From Deals", "Mandate", "Mandate Strength", "Mandate Sectors", "Added In", "First Added", "Last Updated"]);
  const investors = TABS.find((tab) => tab.name === "Round Investors")!;
  assert.deepEqual(exportHeaders(investors).slice(-4), ["Board Seat", "Added In", "First Added", "Last Updated"]);
  assert.ok(exportHeaders(TABS.find((tab) => tab.name === "Companies")!).includes("AI Filled"));
});

test("a rejected vertical's label is read as the vertical its companies moved to", async () => {
  const { matchVertical } = await import("./lists.ts");
  const lists = {
    sectors: [{ id: "sector.grp.consumer", label: "Consumer & commerce" }],
    verticals: [{ id: "sector.e_commerce", label: "E-commerce", sector: "Consumer & commerce", sectorId: "sector.grp.consumer", status: "active" as const, aliases: [] }],
    moved: [{ label: "Agentic Commerce", to: "E-commerce", sector: "Consumer & commerce" }],
  };
  assert.equal(matchVertical("agentic commerce", lists)?.vertical.label, "E-commerce");
  assert.equal(matchVertical("agentic payments", lists), null);
});
