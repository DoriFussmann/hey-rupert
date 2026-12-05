import assert from "node:assert/strict";
import { test } from "node:test";
import type { Contact, Firm, FundDb } from "../match/engine/index.mjs";
import {
  DIMENSIONS,
  MIN_FUNDS,
  NOT_STATED,
  OTHER,
  asOfLabel,
  fundDataProfile,
  isThin,
  normalizeCountry,
  profileText,
  regionOf,
  resultMarkdown,
  runDataSpec,
  validateDataSpec,
  type DataSpec,
} from "./fund-data.ts";

let seq = 0;
function firm(over: Partial<Firm>): Firm {
  seq += 1;
  return {
    id: `F${seq}`,
    name: `Harbor Peak Ventures ${seq}`,
    type: "Venture Capital Investment Firm",
    region: "",
    year: 2015,
    stages: ["Seed"],
    fin: ["Equity"],
    ind: ["Software"],
    vert: ["SaaS"],
    geo: ["United States"],
    city: `Secret City ${seq}`,
    state: "",
    country: "United States",
    web: `https://fund${seq}.example.com`,
    email: `hello@fund${seq}.example.com`,
    phone: "",
    nContacts: 0,
    offices: [],
    ...over,
  };
}

function people(f: Firm, n: number): Contact[] {
  return Array.from({ length: n }, (_, i) => ({
    fid: f.id,
    first: `Person${f.id}x${i}`,
    last: "Example",
    prefix: "",
    title: "Partner",
    email: `p${i}@${f.id}.example.com`,
    phone: "",
    city: f.city,
    state: "",
    country: f.country,
    officeType: "HQ",
    principal: i === 0,
    lead: false,
    matchQ: "",
  }));
}

/** 40 US, 30 European (12 UK, 10 Germany, 8 France), 6 Canadian, 3 Israeli, 2 by provider region only, 2 with no place. */
function fixture(): FundDb {
  seq = 0;
  const firms: Firm[] = [];
  const contacts: Contact[] = [];
  const add = (f: Firm, n: number) => {
    firms.push(f);
    contacts.push(...people(f, n));
  };
  for (let i = 0; i < 25; i += 1) add(firm({ country: "United States", stages: ["Seed", "Series A"], vert: ["Fintech", "SaaS"], year: 2012 }), 2);
  for (let i = 0; i < 15; i += 1) add(firm({ country: i % 2 ? "USA" : "United States", stages: ["Series A", "Series B"], vert: ["Fintech"], year: 2004 }), 2);
  for (let i = 0; i < 12; i += 1) add(firm({ country: "United Kingdom", stages: ["Seed"], geo: ["Europe"], year: 2018 }), 1);
  for (let i = 0; i < 10; i += 1) add(firm({ country: "Germany", stages: i < 8 ? ["Seed"] : ["Series A"], geo: ["Europe"], year: 2019 }), 1);
  for (let i = 0; i < 8; i += 1) add(firm({ country: "France", stages: ["Series A"], geo: ["Europe"], year: 2020, type: "Family Investment Office" }), 1);
  for (let i = 0; i < 6; i += 1) add(firm({ country: "Canada", stages: ["Seed"], geo: ["Canada"], year: null }), 1);
  for (let i = 0; i < 3; i += 1) add(firm({ country: "Israel", stages: ["Seed"], geo: ["Israel"], year: 2016 }), 3);
  for (let i = 0; i < 2; i += 1) add(firm({ country: "", region: "Western Europe", stages: [], vert: [] }), 0);
  for (let i = 0; i < 2; i += 1) add(firm({ country: "", region: "North America", stages: [], vert: [] }), 0);
  return { firms, contacts };
}

const spec = (over: Partial<DataSpec>): DataSpec => ({ group_by: ["region"], filters: [], measure: "funds", top: 8, ...over });
const rowOf = (rows: (string | number)[][], label: string) => rows.find((r) => r[0] === label);

test("regions come from the HQ country; the provider's Region only when it is unambiguous", () => {
  assert.equal(regionOf("United States", "North America"), "United States");
  assert.equal(regionOf("USA", ""), "United States");
  assert.equal(regionOf("Canada", "North America"), "Canada");
  for (const c of ["United Kingdom", "UK", "England", "Germany", "Switzerland", "Norway", "Poland"]) assert.equal(regionOf(c, ""), "Europe", c);
  assert.equal(regionOf("Israel", ""), "Middle East and Africa");
  assert.equal(regionOf("Singapore", ""), "Asia-Pacific");
  assert.equal(regionOf("Brazil", ""), "Latin America");
  assert.equal(regionOf("", "Western Europe"), "Europe");
  assert.equal(regionOf("", "North America"), NOT_STATED, "North America cannot tell the US from Canada");
  assert.equal(regionOf("Atlantis", "Europe"), NOT_STATED, "an unknown country is not guessed from the region");
  assert.equal(regionOf("", ""), NOT_STATED);
  assert.equal(normalizeCountry(" u.s.a. "), "United States");
  assert.equal(normalizeCountry("South Korea"), "Korea (South)");
});

test("the profile: totals, every dimension, values with 5 or more funds, most first, counts only", () => {
  const db = fixture();
  const profile = fundDataProfile(db);
  assert.equal(profile.total_funds, 83);
  assert.equal(profile.total_contacts, 25 * 2 + 15 * 2 + 30 + 6 + 9);
  assert.deepEqual(
    profile.dimensions.map((d) => d.dimension),
    [...DIMENSIONS],
  );
  const region = profile.dimensions.find((d) => d.dimension === "region")!;
  assert.deepEqual(region.values, [
    { value: "United States", funds: 40 },
    { value: "Europe", funds: 32 },
    { value: "Canada", funds: 6 },
  ]);
  // Israel (3) and Not stated (2) are under 5 funds: left out.
  const country = profile.dimensions.find((d) => d.dimension === "country")!;
  assert.deepEqual(
    country.values.map((v) => v.value),
    ["United States", "United Kingdom", "Germany", "France", "Canada"],
  );
  const stage = profile.dimensions.find((d) => d.dimension === "stage")!;
  assert.ok(stage.multi);
  assert.deepEqual(stage.values[0], { value: "Seed", funds: 25 + 12 + 8 + 6 + 3 });
  const founded = profile.dimensions.find((d) => d.dimension === "founded")!;
  assert.deepEqual(
    founded.values.map((v) => v.value),
    ["2010s", "2000s", "2020s", NOT_STATED],
  );
  const type = profile.dimensions.find((d) => d.dimension === "type")!;
  assert.deepEqual(
    type.values.map((v) => v.value),
    ["Venture Capital Investment Firm", "Family Investment Office"],
  );
  for (const d of ["industry", "vertical", "geography"] as const) assert.ok(profile.dimensions.find((x) => x.dimension === d)!.values.length > 0, d);
  // Nothing in the profile names a fund, a person, a website, an email or a city.
  const text = JSON.stringify(profile) + profileText(profile);
  assert.doesNotMatch(text, /Harbor Peak|Person|example\.com|Secret City/);
});

test("one dimension: funds, contacts or both, each value with its count", () => {
  const db = fixture();
  const both = runDataSpec(db, spec({ group_by: ["region"], measure: "both" }), "December 2026")!;
  assert.deepEqual(both.columns, ["Region (HQ)", "Funds", "Contacts"]);
  assert.deepEqual(rowOf(both.rows, "United States"), ["United States", 40, 80]);
  assert.deepEqual(rowOf(both.rows, "Europe"), ["Europe", 32, 30]);
  assert.deepEqual(rowOf(both.rows, "Canada"), ["Canada", 6, 6]);
  assert.equal(both.total_funds, 83);
  assert.equal(both.as_of, "December 2026");
  const contacts = runDataSpec(db, spec({ group_by: ["country"], measure: "contacts" }))!;
  assert.deepEqual(contacts.columns, ["Country (HQ)", "Contacts"]);
  assert.deepEqual(rowOf(contacts.rows, "United States"), ["United States", 80]);
  // Every dimension can be counted on its own.
  for (const d of DIMENSIONS) {
    const result = runDataSpec(db, spec({ group_by: [d] }));
    assert.ok(result && result.rows.length > 0, d);
  }
});

test("US vs Europe by stage: two dimensions with filters; cells under 5 funds are hidden", () => {
  const db = fixture();
  const result = runDataSpec(db, spec({ group_by: ["stage", "region"], filters: [{ dimension: "region", values: ["United States", "Europe"] }], measure: "both", top: 6 }))!;
  assert.deepEqual(result.columns, ["Stage", "United States", "Europe", "All Funds", "Contacts"]);
  assert.deepEqual(rowOf(result.rows, "Seed"), ["Seed", 25, 20, 45, 70]);
  assert.deepEqual(rowOf(result.rows, "Series A"), ["Series A", 40, 10, 50, 90]);
  assert.deepEqual(rowOf(result.rows, "Series B"), ["Series B", 15, 0, 15, 30]);
  assert.equal(result.total_funds, 72);
  assert.equal(result.total_contacts, 110);
  assert.match(result.note!, /counted once under each/);
  assert.match(result.note!, /region \(hq\) is United States or Europe/);
  assert.ok(!isThin(result));

  // A cell with 1 to 4 funds shows "<5", never the number.
  const small = runDataSpec(db, spec({ group_by: ["region", "stage"] }))!;
  const europe = rowOf(small.rows, "Europe")!;
  const seriesB = small.columns.indexOf("Series B");
  assert.equal(europe[seriesB], 0);
  const db2 = fixture();
  db2.firms[40].stages = ["Series B"]; // one UK fund now does Series B
  const hidden = runDataSpec(db2, spec({ group_by: ["region", "stage"] }))!;
  assert.equal(rowOf(hidden.rows, "Europe")![hidden.columns.indexOf("Series B")], `<${MIN_FUNDS}`);
  assert.match(hidden.note!, /fewer than 5 funds; the number is not shown/);
});

test("filters keep only matching funds; several filters all apply", () => {
  const db = fixture();
  const result = runDataSpec(db, spec({ group_by: ["country"], filters: [{ dimension: "region", values: ["Europe"] }, { dimension: "stage", values: ["Seed"] }] }))!;
  assert.deepEqual(result.rows, [
    ["United Kingdom", 12],
    ["Germany", 8],
  ]);
  assert.equal(result.total_funds, 20);
});

test("values under 5 funds fold into Other; an Other under 5 is left out with a note", () => {
  const db = fixture();
  const result = runDataSpec(db, spec({ group_by: ["country"], top: 3 }))!;
  assert.deepEqual(
    result.rows.map((r) => r[0]),
    ["United States", "United Kingdom", "Germany", OTHER],
  );
  // France 8 + Canada 6 + Israel 3 + no country 4 (Not stated, under 5 funds, folds with them).
  assert.deepEqual(rowOf(result.rows, OTHER), [OTHER, 8 + 6 + 3 + 4]);
  assert.ok(result.rows.every((r) => r[0] !== "Israel"));
  const tiny = runDataSpec(db, spec({ group_by: ["country"], filters: [{ dimension: "region", values: ["Europe", "Canada"] }], top: 12 }))!;
  // Two funds by provider region only have no country: under 5, left out.
  assert.ok(tiny.rows.every((r) => r[0] !== OTHER && r[0] !== NOT_STATED));
  assert.match(tiny.note!, /2 funds in smaller groups are left out/);
});

test("too thin to publish: fewer than 2 value rows or fewer than 30 funds", () => {
  const db = fixture();
  const oneRow = runDataSpec(db, spec({ group_by: ["region"], filters: [{ dimension: "region", values: ["Canada"] }] }))!;
  assert.ok(isThin(oneRow));
  const fewFunds = runDataSpec(db, spec({ group_by: ["country"], filters: [{ dimension: "region", values: ["Europe"] }, { dimension: "stage", values: ["Series A"] }] }))!;
  assert.equal(fewFunds.total_funds, 10);
  assert.ok(isThin(fewFunds));
  assert.ok(!isThin(runDataSpec(db, spec({ group_by: ["region"] }))!));
});

test("no table ever shows a fund's or a person's name, website or email", () => {
  const db = fixture();
  const forbidden = new Set<string>();
  for (const f of db.firms) for (const v of [f.name, f.web, f.email, f.city]) if (v) forbidden.add(v.toLowerCase());
  for (const c of db.contacts) for (const v of [`${c.first} ${c.last}`, c.first, c.email]) forbidden.add(v.toLowerCase());
  const measures = ["funds", "contacts", "both"] as const;
  let tables = 0;
  for (const a of DIMENSIONS) {
    for (const b of [undefined, ...DIMENSIONS.filter((d) => d !== a)]) {
      for (const measure of measures) {
        const result = runDataSpec(db, spec({ group_by: b ? [a, b] : [a], measure, top: 12 }));
        assert.ok(result, `${a} ${b ?? ""}`);
        tables += 1;
        for (const cell of [...result.columns, ...result.rows.flat(), result.note ?? ""]) {
          if (typeof cell !== "string") continue;
          assert.ok(!forbidden.has(cell.toLowerCase()), `${a}/${b}: ${cell}`);
          assert.doesNotMatch(cell, /Harbor Peak|Person|example\.com|Secret City/);
        }
        // No row stands for a single fund.
        for (const row of result.rows) {
          for (const cell of row.slice(1)) if (measure === "funds" && typeof cell === "number") assert.ok(cell === 0 || cell >= MIN_FUNDS, `${a}/${b}: ${row.join(",")}`);
        }
      }
    }
  }
  assert.equal(tables, DIMENSIONS.length * DIMENSIONS.length * 3);
});

test("a table that would show a name from the database is refused", () => {
  const db = fixture();
  db.firms[0].name = "Germany"; // a fund whose name is also a country
  assert.equal(runDataSpec(db, spec({ group_by: ["country"] })), null);
  assert.ok(runDataSpec(db, spec({ group_by: ["stage"] })));
});

test("a fund in the database twice (same id) counts once", () => {
  const db = fixture();
  db.firms.push({ ...db.firms[0] });
  assert.equal(fundDataProfile(db).total_funds, 83);
});

test("specs are checked against the profile", () => {
  const profile = fundDataProfile(fixture());
  const ok = validateDataSpec({ group_by: ["Stage", "region"], filters: [{ dimension: "region", values: ["united states", "EUROPE"] }], measure: "both", top: 40 }, profile);
  assert.ok(ok.ok);
  assert.deepEqual(ok.spec, { group_by: ["stage", "region"], filters: [{ dimension: "region", values: ["United States", "Europe"] }], measure: "both", top: 12 });
  const plain = validateDataSpec({ group_by: "country" }, profile);
  assert.ok(plain.ok);
  assert.deepEqual(plain.spec, { group_by: ["country"], filters: [], measure: "funds", top: 8 });
  const unknownDim = validateDataSpec({ group_by: ["fund_size"] }, profile);
  assert.ok(!unknownDim.ok);
  assert.match(unknownDim.error, /"fund_size" is not a dimension/);
  const unknownValue = validateDataSpec({ group_by: ["stage"], filters: [{ dimension: "region", values: ["Mars"] }] }, profile);
  assert.ok(!unknownValue.ok);
  assert.match(unknownValue.error, /"Mars" is not a region value/);
  // Israel has 3 funds: not in the profile, so it cannot be asked for.
  assert.ok(!validateDataSpec({ group_by: ["stage"], filters: [{ dimension: "country", values: ["Israel"] }] }, profile).ok);
  assert.ok(!validateDataSpec({ group_by: ["stage", "stage"] }, profile).ok);
  assert.ok(!validateDataSpec({ group_by: ["stage", "region", "type"] }, profile).ok);
  assert.ok(!validateDataSpec({ group_by: [] }, profile).ok);
});

test("as of: month and year; the table as markdown", () => {
  assert.equal(asOfLabel("2026-12-04T10:00:00Z"), "December 2026");
  assert.equal(asOfLabel(null, new Date("2027-01-15T00:00:00Z")), "January 2027");
  const md = resultMarkdown({ columns: ["Region", "Funds"], rows: [["United States", 4210], ["Europe", 32]], total_funds: 4242, total_contacts: 0, as_of: "December 2026" });
  assert.equal(md, "| Region | Funds |\n| --- | ---: |\n| United States | 4,210 |\n| Europe | 32 |");
});
