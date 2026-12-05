import assert from "node:assert/strict";
import { test } from "node:test";
import type { Contact, Firm, FundDb } from "../match/engine/index.mjs";
import {
  DIMENSIONS,
  cleanValue,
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
  for (let i = 0; i < 2; i += 1) add(firm({ country: "", region: "Western Europe", stages: ["Seed"], vert: [] }), 0);
  for (let i = 0; i < 2; i += 1) add(firm({ country: "", region: "North America", stages: ["Seed"], vert: [] }), 0);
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
  for (const us of ["U.S.A", "US", "U.S.", "United States of America", "Puerto Rico"]) assert.equal(regionOf(us, ""), "United States", us);
  assert.equal(normalizeCountry("Korea, Republic of"), "Korea (South)");
  assert.equal(normalizeCountry("Viet Nam"), "Vietnam");
  assert.equal(regionOf("Viet Nam", ""), "Asia-Pacific");
  assert.equal(regionOf("Iran", ""), "Middle East and Africa");
  for (const c of ["Georgia", "Armenia", "Azerbaijan"]) assert.equal(regionOf(c, ""), "Europe", c);
  // Offshore domiciles say nothing about where a fund works.
  for (const c of ["Bermuda", "Cayman Islands", "British Virgin Islands", "Jersey"]) assert.equal(regionOf(c, "Europe"), NOT_STATED, c);
  // A provider region naming two regions is not guessed.
  for (const r of ["Europe & Middle East", "EMEA", "Europe and Asia"]) assert.equal(regionOf("", r), NOT_STATED, r);
  assert.equal(regionOf("", "Asia Pacific"), "Asia-Pacific");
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
  assert.deepEqual(stage.values[0], { value: "Seed", funds: 25 + 12 + 8 + 6 + 3 + 4 });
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

test("US vs Europe by stage: two dimensions with filters, every cell shown exactly", () => {
  const db = fixture();
  const result = runDataSpec(db, spec({ group_by: ["stage", "region"], filters: [{ dimension: "region", values: ["United States", "Europe"] }], measure: "both", top: 6 }))!;
  assert.deepEqual(result.columns, ["Stage", "United States", "Europe", "All Funds", "Contacts"]);
  assert.deepEqual(result.rows, [
    ["Series A", 40, 10, 50, 90],
    ["Seed", 25, 22, 47, 70],
    ["Series B", 15, 0, 15, 30],
  ]);
  assert.equal(result.total_funds, 72);
  assert.equal(result.total_contacts, 110);
  assert.equal(result.value_columns, 2);
  assert.match(result.note!, /counted once under each/);
  assert.match(result.note!, /region \(hq\) is United States or Europe/);
  assert.ok(!isThin(result));
});

test("a filter on a grouped field limits its rows or columns to the filter's values", () => {
  const db = fixture();
  const result = runDataSpec(db, spec({ group_by: ["stage", "region"], filters: [{ dimension: "region", values: ["United States", "Europe"] }, { dimension: "stage", values: ["Seed", "Series A"] }], top: 6 }))!;
  assert.deepEqual(
    result.rows.map((r) => r[0]),
    ["Series A", "Seed"],
    "the US funds doing Series A and B pass the filter, but no Series B row is printed",
  );
  const oneD = runDataSpec(db, spec({ group_by: ["stage"], filters: [{ dimension: "stage", values: ["Series B"] }] }))!;
  assert.deepEqual(oneD.rows, [["Series B", 15]]);
});

test("a cell of 1 to 4 funds is folded away, never hidden: nothing can be recovered by subtraction", () => {
  const db = fixture();
  db.firms[40].stages = ["Series B"]; // one UK fund now does Series B only
  const result = runDataSpec(db, spec({ group_by: ["stage", "region"], filters: [{ dimension: "region", values: ["United States", "Europe"] }], top: 6 }));
  assert.ok(result);
  for (const row of result.rows) for (const cell of row.slice(1)) assert.ok(typeof cell === "number" && (cell === 0 || cell >= MIN_FUNDS), row.join(","));
  // The one Series B fund in Europe is never a cell of its own.
  assert.ok(!(result.rows.some((r) => r[0] === "Series B") && result.columns.includes("Europe")));
  // The reviewer's example: no "<5" and no exact row total with a hidden cell.
  assert.doesNotMatch(JSON.stringify(result), /<5/);
});

test("filters keep only matching funds; several filters all apply", () => {
  const db = fixture();
  const result = runDataSpec(db, spec({ group_by: ["country"], filters: [{ dimension: "region", values: ["Europe"] }, { dimension: "stage", values: ["Seed"] }] }))!;
  // The two funds with no country fold into "Other"; at 2 funds it takes the smallest country (Germany, 8) with it.
  assert.deepEqual(result.rows, [
    ["United Kingdom", 12],
    [OTHER, 10],
  ]);
  assert.equal(result.total_funds, 22);
});

test("values under 5 funds fold into Other; nothing is left out, so totals are the totals of what is shown", () => {
  const db = fixture();
  const result = runDataSpec(db, spec({ group_by: ["country"], top: 3, measure: "both" }))!;
  assert.deepEqual(
    result.rows.map((r) => r[0]),
    ["United States", "United Kingdom", "Germany", OTHER],
  );
  // France 8 + Canada 6 + Israel 3 + no country 4.
  assert.deepEqual(rowOf(result.rows, OTHER)!.slice(0, 2), [OTHER, 8 + 6 + 3 + 4]);
  assert.equal(result.rows.reduce((n, r) => n + (r[1] as number), 0), result.total_funds);
  assert.equal(result.rows.reduce((n, r) => n + (r[2] as number), 0), result.total_contacts);
  // "Other" at 2 funds would show a small group: the smallest kept value joins it.
  const tiny = runDataSpec(db, spec({ group_by: ["country"], filters: [{ dimension: "region", values: ["Europe", "Canada"] }], top: 12 }))!;
  assert.deepEqual(tiny.rows, [
    ["United Kingdom", 12],
    ["Germany", 10],
    ["France", 8],
    [OTHER, 8],
  ]);
  assert.equal(tiny.total_funds, 38);
  // No note ever says funds were left out, with or without a number.
  for (const d of DIMENSIONS) {
    const r = runDataSpec(db, spec({ group_by: [d], top: 3 }));
    assert.doesNotMatch(r?.note ?? "", /left out/, d);
  }
});

test("a multi-value field: a fund under a kept value is never called left out, and Other counts each fund once", () => {
  const db = fixture();
  db.firms[0].stages = ["Seed", "Pre-Seed"]; // Pre-Seed: 1 fund, folded; the fund still shows under Seed
  const result = runDataSpec(db, spec({ group_by: ["stage"], top: 12 }))!;
  assert.doesNotMatch(result.note!, /left out/);
  assert.ok(result.rows.every((r) => r[0] !== "Pre-Seed"));
  for (const row of result.rows) assert.ok(safe(row[1] as number), row.join(","));
});

test("profile values are cleaned: no control characters, single spaces, at most 80 characters", () => {
  const db = fixture();
  for (let i = 0; i < 6; i += 1) db.firms[i].type = `Venture\u0000  Capital\nFirm ${"x".repeat(120)}`;
  const type = fundDataProfile(db).dimensions.find((d) => d.dimension === "type")!;
  const odd = type.values.find((v) => v.value.startsWith("Venture Capital Firm"))!;
  assert.ok(odd, JSON.stringify(type.values));
  assert.ok(odd.value.length <= 80);
  assert.doesNotMatch(odd.value, /[\u0000-\u001f]|\s{2}/);
  assert.equal(cleanValue(" a\u0007b \t c "), "a b c");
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

const safe = (n: number) => n === 0 || n >= MIN_FUNDS;

/** A small seeded random generator, so a failure can be replayed. */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomDb(rand: () => number): FundDb {
  const pick = <T,>(list: T[]) => list[Math.floor(rand() * list.length)];
  const some = <T,>(list: T[], max: number) => Array.from(new Set(Array.from({ length: 1 + Math.floor(rand() * max) }, () => pick(list))));
  const countries = ["United States", "United States", "United States", "United Kingdom", "Germany", "France", "Canada", "Israel", "Japan", "", "Bermuda"];
  const firms: Firm[] = [];
  const contacts: Contact[] = [];
  const n = 30 + Math.floor(rand() * 220);
  for (let i = 0; i < n; i += 1) {
    const f: Firm = {
      id: `R${i}`,
      name: `Random Fund ${i}`,
      type: pick(["Venture Capital Investment Firm", "Venture Capital Investment Firm", "Family Investment Office", "Angel Investor Group"]),
      region: pick(["", "Europe", "North America", "Asia"]),
      year: rand() < 0.1 ? null : 1975 + Math.floor(rand() * 50),
      stages: rand() < 0.05 ? [] : some(["Pre-Seed", "Seed", "Seed", "Series A", "Series B", "Growth Equity"], 3),
      fin: [],
      ind: some(["Software", "Software", "Financial Services", "Biotechnology", "Manufacturing"], 2),
      vert: rand() < 0.1 ? [] : some(["Fintech", "SaaS", "AI/ML", "Healthtech", "Climate Tech"], 2),
      geo: some(["United States", "Europe", "Canada", "Israel", "Asia"], 2),
      city: "",
      state: "",
      country: pick(countries),
      web: "",
      email: "",
      phone: "",
      nContacts: 0,
      offices: [],
    };
    firms.push(f);
    contacts.push(...people(f, Math.floor(rand() * 5)));
  }
  return { firms, contacts };
}

/** Numbers of a table by label: row label → column label → number. */
function grid(result: { columns: string[]; rows: (string | number)[][] }) {
  const out = new Map<string, Map<string, number>>();
  for (const row of result.rows) out.set(String(row[0]), new Map(result.columns.slice(1).map((c, i) => [c, Number(row[i + 1])])));
  return out;
}

test("property: for every table the code would publish, no number or difference of numbers is a count of 1 to 4 funds", () => {
  const multi = new Set(["stage", "industry", "vertical", "geography"]);
  let published = 0;
  let twoD = 0;
  for (let seed = 1; seed <= 40; seed += 1) {
    const rand = random(seed);
    const db = randomDb(rand);
    const profile = fundDataProfile(db);
    for (let k = 0; k < 40; k += 1) {
      const dims = [...DIMENSIONS].sort(() => rand() - 0.5);
      const group = rand() < 0.5 ? [dims[0]] : [dims[0], dims[1]];
      const filters = Array.from({ length: Math.floor(rand() * 3) }, () => {
        const d = profile.dimensions[Math.floor(rand() * profile.dimensions.length)];
        const values = d.values.filter(() => rand() < 0.4).map((v) => v.value);
        return { dimension: d.dimension, values: values.length ? values : d.values.slice(0, 1).map((v) => v.value) };
      }).filter((f) => f.values.length > 0);
      const checked = validateDataSpec({ group_by: group, filters, measure: "funds", top: 3 + Math.floor(rand() * 10) }, profile);
      if (!checked.ok) continue;
      const s = checked.spec;
      const result = runDataSpec(db, s);
      if (!result || isThin(result)) continue;
      published += 1;
      const where = `seed ${seed}, ${JSON.stringify(s)}`;
      const [d1, d2] = s.group_by;
      const g = grid(result);
      // 1. Every number shown is 0 or at least 5.
      for (const [r, cells] of g) for (const [c, n] of cells) assert.ok(safe(n), `${where}: ${r}/${c} = ${n}`);
      assert.ok(safe(result.total_funds), where);
      // The contacts version has the same rows and columns (folding depends on fund counts only).
      const contacts = runDataSpec(db, { ...s, measure: "contacts" })!;
      assert.deepEqual(contacts.rows.map((r) => r[0]), result.rows.map((r) => r[0]), where);

      // The one-dimension tables of both fields under the same filters.
      const one1 = runDataSpec(db, { ...s, group_by: [d1] });
      const one2 = d2 ? runDataSpec(db, { ...s, group_by: [d2], top: Math.min(s.top, 6) }) : null;
      for (const t of [one1, one2]) if (t) assert.equal(t.total_funds, result.total_funds, `${where}: totals differ between tables`);

      const fundsCol = d2 ? "All Funds" : "Funds";
      // 2. Nothing is left out: with one value per fund, the rows add up to the total.
      if (!multi.has(d1)) assert.equal([...g.values()].reduce((n, cells) => n + cells.get(fundsCol)!, 0), result.total_funds, where);
      // 3. Overlap: a multi-value field with exactly two rows, rows minus total.
      if (multi.has(d1) && g.size === 2) assert.ok(safe([...g.values()].reduce((n, cells) => n + cells.get(fundsCol)!, 0) - result.total_funds), where);
      if (!d2) continue;
      const colLabels = result.columns.slice(1, -1);
      for (const [r, cells] of g) {
        const sum = colLabels.reduce((n, c) => n + cells.get(c)!, 0);
        // 4. A row total minus its cells: 0 with one value per fund, a safe overlap with two columns.
        if (!multi.has(d2)) assert.equal(cells.get("All Funds")! - sum, 0, `${where}: row ${r}`);
        else if (colLabels.length === 2) assert.ok(safe(sum - cells.get("All Funds")!), `${where}: row ${r}`);
        // 5. The same row in the one-dimension table: the same number, so no difference to exploit.
        const g1 = one1 ? grid(one1) : null;
        if (g1?.has(r) && r !== OTHER) assert.equal(g1.get(r)!.get("Funds"), cells.get("All Funds"), `${where}: row ${r} vs 1-D`);
      }
      // 7. The 2-D "Other" row against the 1-D table of the row field, the same way.
      if (one1 && !multi.has(d1) && g.has(OTHER)) {
        const g1 = grid(one1);
        const inOther = [...g1.keys()].filter((label) => label !== OTHER && !g.has(label));
        const derived = g.get(OTHER)!.get("All Funds")! - inOther.reduce((n, label) => n + g1.get(label)!.get("Funds")!, 0);
        assert.ok(safe(derived), `${where}: Other row vs 1-D gives ${derived}`);
      }
      twoD += 1;
      // 6. Columns against the one-dimension table of the column field.
      if (one2 && !multi.has(d1)) {
        const g2 = grid(one2);
        const colSum = (c: string) => [...g.values()].reduce((n, cells) => n + cells.get(c)!, 0);
        for (const c of colLabels) if (c !== OTHER && g2.has(c)) assert.equal(colSum(c), g2.get(c)!.get("Funds"), `${where}: column ${c} vs 1-D`);
        if (colLabels.includes(OTHER) && !multi.has(d2)) {
          // 2-D "Other" minus the 1-D values it holds that the 1-D table shows: what is left is the 1-D "Other" (shown, safe) or 0.
          const inOther = [...g2.keys()].filter((label) => label !== OTHER && !colLabels.includes(label));
          const derived = colSum(OTHER) - inOther.reduce((n, label) => n + g2.get(label)!.get("Funds")!, 0);
          assert.ok(safe(derived), `${where}: Other column vs 1-D gives ${derived}`);
        }
      }
    }
  }
  assert.ok(published > 200, `only ${published} tables published`);
  assert.ok(twoD > 50, `only ${twoD} two-dimension tables published`);
});
