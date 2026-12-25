import assert from "node:assert/strict";
import test from "node:test";
import { dateAccepted, dateHint, dealDate, dealGaps, dealsFrom, firmGaps, firmRecord, parseRoundText, roundTypeOf, withFound, type LegacyFund, type LegacyInvestment } from "./carry.ts";

const fund = (patch: Partial<LegacyFund> = {}): LegacyFund => ({
  id: "a1", firmId: "RUP-5AC57BBC", name: "Athletic Ventures", kind: "fund", website: "https://www.athletic.vc/", description: "A fund.", hqCity: "Sydney",
  hqCountry: "Australia", foundedYear: null, firmType: "Venture capital firm", stages: ["Series A"], geographies: ["Australia", "United States"],
  industries: ["Software"], verticals: ["AI/ML"], financing: ["Equity"], notes: "Checked.",
  contacts: [
    { first: "Tim", last: "Wikman", title: "Investment Team", email: "Tim@athletic.vc", linkedin: "https://www.linkedin.com/in/tim-wikman" },
    { first: "No", last: "Title", title: "", email: "no@athletic.vc" },
    { first: "Bad", last: "Mail", title: "Partner", email: "not-an-email" },
    { first: "Tim", last: "Again", title: "Partner", email: "tim@athletic.vc" },
  ],
  ...patch,
});
const spell = (_header: string, label: string) => label;

test("an added fund becomes an Add a Firm record in the database's spelling", () => {
  const record = firmRecord(fund(), spell);
  assert.equal(record.firmId, "RUP-5AC57BBC");
  assert.equal(record.fields["Type of Firm"], "Venture Capital Investment Firm");
  assert.equal(record.fields.Geography, "Australia; United States");
  assert.equal(record.fields["Vertical (self-declared)"], "AI/ML");
  assert.deepEqual(firmGaps(record), []);
  assert.deepEqual(record.contacts, [{ "First Name": "Tim", "Last Name": "Wikman", Title: "Investment Team", "Work Email": "tim@athletic.vc", "Contact LinkedIn": "https://www.linkedin.com/in/tim-wikman" }]);
  assert.equal(record.contactsLeftOut.length, 3);
});

test("nothing incomplete: a missing required field is a gap until it is found, and nothing is defaulted", () => {
  const record = firmRecord(fund({ financing: [], firmType: "", hqCountry: "" }), spell);
  assert.deepEqual(firmGaps(record), ["Type of Firm", "Financing", "HQ Country"]);
  assert.deepEqual(firmGaps(record, { Financing: "Equity", "Type of Firm": "Venture Capital Investment Firm" }), ["HQ Country"]);
  // What was found fills empty fields only.
  assert.equal(withFound({ Stage: "Seed" }, { Stage: "Series B", Financing: "Equity" }).Stage, "Seed");
  // A label the database's list doesn't have is dropped, so the field counts as missing.
  assert.deepEqual(firmGaps(firmRecord(fund({ stages: ["Mystery"] }), (header, label) => (header === "Stage" ? "" : label))), ["Stage"]);
});

test("an angel is an Individual Angel and needs no website", () => {
  const record = firmRecord(fund({ kind: "angel", name: "Aaron Levie", website: "", firmType: "" }), spell);
  assert.equal(record.fields["Type of Firm"], "Individual Angel");
  assert.deepEqual(firmGaps(record), []);
});

test("round text: type, amount, date and lead are read; nothing is guessed", () => {
  assert.deepEqual(parseRoundText("$17M Series A (lead); also Series B", 2026).map((m) => [m.type, m.currency, m.amount, m.lead]), [
    ["Series A", "USD", "17000000", true],
    ["Series B", null, null, false],
  ]);
  assert.deepEqual(parseRoundText("$5M Seed (2025) and $41M Series A", 2026).map((m) => [m.type, m.amount, m.date]), [
    ["Seed", "5000000", "2025"],
    ["Series A", "41000000", null],
  ]);
  assert.deepEqual(parseRoundText("Pre-seed (Dec 2024, ~€820k)", 2026).map((m) => [m.type, m.amount, m.date]), [["Pre-Seed", null, "2024-12"]]);
  assert.equal(parseRoundText("€14M Series A (Oct 2025)", 2026)[0].currency, "EUR");
  assert.equal(roundTypeOf("$23M Series A extension"), "Series A extension");
  assert.equal(roundTypeOf("$15M Pre-Series A"), "Pre-Series A");
  assert.equal(roundTypeOf("$6.5M Seed+"), "Seed+");
  assert.equal(roundTypeOf("some funding"), null);
  assert.equal(dateHint("Feb 2023", 2026), "2023-02");
  assert.equal(dateHint("2031", 2026), null);
  assert.equal(dateHint("Angel", 2026), null);
});

const row = (patch: Partial<LegacyInvestment>): LegacyInvestment => ({
  firmId: "F1", investorName: "One", company: "Acme", companyKey: "acme", companyWebsite: "https://acme.com", companySectors: ["Software"], round: "$5M Seed", lead: false,
  sourceUrl: "https://news.example/a", coInvestors: [], ...patch,
});

test("investment rows become one deal per company, round and amount, with every investor", () => {
  const { deals, unread } = dealsFrom(
    [
      row({ firmId: "F1", investorName: "One", round: "$5M Seed (2025)", lead: true, coInvestors: ["Two Capital", "Outside Angel"] }),
      row({ firmId: "F2", investorName: "Two Capital", round: "$5M Seed; also Series A", lead: true }),
      row({ firmId: "F3", investorName: "Three", round: "Seed" }),
      row({ firmId: "F4", investorName: "Four", round: "$40M Series A (lead)" }),
      row({ firmId: "F5", investorName: "Five", round: "a round" }),
    ],
    "client",
    2026,
  );
  assert.equal(deals.length, 2);
  const seed = deals.find((deal) => deal.roundType === "Seed")!;
  assert.equal(seed.key, "client|acme|seed|USD5000000");
  assert.equal(seed.date, "2025");
  // One is the lead (a single-round row). Two's lead flag sits on a row naming two rounds, so it isn't counted.
  assert.deepEqual(seed.investors, [
    { name: "One", firmId: "F1", lead: true },
    { name: "Two Capital", firmId: "F2", lead: false },
    { name: "Three", firmId: "F3", lead: false },
    { name: "Outside Angel", firmId: null, lead: false },
  ]);
  assert.ok(seed.notes.some((note) => /Two Capital: marked lead/.test(note)));
  const seriesA = deals.find((deal) => deal.roundType === "Series A")!;
  assert.deepEqual(seriesA.investors.map((investor) => [investor.firmId, investor.lead]), [["F2", false], ["F4", true]]);
  assert.equal(seriesA.amount, "40000000");
  assert.deepEqual(unread.map((entry) => entry.investor), ["Five"]);
});

test("two rounds of one type are kept apart by amount; a mention with no amount isn't placed", () => {
  const { deals, unread } = dealsFrom(
    [row({ firmId: "F1", round: "$2M Seed (2020)" }), row({ firmId: "F2", investorName: "Two", round: "$6M Seed (2023)" }), row({ firmId: "F3", investorName: "Three", round: "Seed" })],
    "client",
    2026,
  );
  assert.deepEqual(deals.map((deal) => [deal.amount, deal.date, deal.investors.length]), [["2000000", "2020", 1], ["6000000", "2023", 1]]);
  assert.equal(unread.length, 1);
});

test("a round goes in only with a date: from the text, or a looked-up one that fits", () => {
  const { deals } = dealsFrom([row({ round: "$5M Seed (2025)" }), row({ company: "Beta", companyKey: "beta", round: "$9M Series A" })], "client", 2026);
  const [seed, seriesA] = deals;
  assert.deepEqual(dealGaps(seed, { companyKnown: true, vertical: null }), []);
  assert.deepEqual(dealGaps(seriesA, { companyKnown: false, vertical: null }), ["Date", "Company Vertical"]);
  assert.deepEqual(dealGaps(seriesA, { companyKnown: false, vertical: "Developer Tools" }, { date: "2025-06-03" }), []);
  // The looked-up date wins when it is more exact; a year that doesn't fit the text is refused.
  assert.equal(dealDate(seed, { date: "2025-03-14" }), "2025-03-14");
  assert.equal(dealDate(seed, null), "2025");
  assert.equal(dateAccepted(seed, "2025-03-14", "2026-12-24").ok, true);
  assert.equal(dateAccepted(seed, "2022-01-01", "2026-12-24").ok, false);
  assert.equal(dateAccepted(seriesA, "2027-01-01", "2026-12-24").ok, false);
  assert.equal(dateAccepted(seriesA, "sometime", "2026-12-24").ok, false);
});
