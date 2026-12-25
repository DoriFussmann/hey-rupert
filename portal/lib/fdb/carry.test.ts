import assert from "node:assert/strict";
import test from "node:test";
import { dateAccepted, dateHint, dealDate, dealGaps, dealsFrom, firmGaps, firmRecord, judgeDealLookup, parseRoundText, roundTypeOf, withFound, type LegacyFund, type LegacyInvestment } from "./carry.ts";

const TODAY = "2026-12-24";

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

const read = (value: string) => parseRoundText(value, TODAY).map((m) => [m.type, m.currency, m.amount, m.date, m.lead]);

test("round text: type, amount, date and lead are read", () => {
  assert.deepEqual(read("$17M Series A (lead); also Series B"), [["Series A", "USD", "17000000", null, true], ["Series B", null, null, null, false]]);
  assert.deepEqual(read("$5M Seed (2025) and $41M Series A"), [["Seed", "USD", "5000000", "2025", false], ["Series A", "USD", "41000000", null, false]]);
  assert.deepEqual(read("Pre-seed (Dec 2024, ~€820k)"), [["Pre-Seed", null, null, "2024-12", false]]);
  assert.deepEqual(read("€14M Series A (Oct 2025)"), [["Series A", "EUR", "14000000", "2025-10", false]]);
  assert.deepEqual(read("€5M Seed (co-lead); also Series A and Series B").map((m) => m[0]), ["Seed", "Series A", "Series B"]);
  assert.deepEqual(read("$5 million Seed"), [["Seed", "USD", "5000000", null, false]]);
  assert.deepEqual(read("$5M seed round"), [["Seed", "USD", "5000000", null, false]]);
  assert.equal(roundTypeOf("Series A extension"), "Series A extension");
  assert.equal(roundTypeOf("Pre-Series A"), "Pre-Series A");
  assert.equal(roundTypeOf("Seed+"), "Seed+");
  assert.equal(roundTypeOf("early round"), "Early round");
});

test("round text that says more than one round, or anything else, is not read (never guessed)", () => {
  for (const value of ["$2M Seed, $10M Series A", "Seed / Series A", "Seed through Series B", "$50M Series A and B", "Seed (lead), Series A (follow-on)", "US$17M Series A", "some funding", "Angel round"]) {
    assert.deepEqual(read(value).map((m) => m[0]), [null], value);
  }
  assert.equal(roundTypeOf("Series A and B"), null);
});

test("a lead is counted only from a note that says just lead or co-lead", () => {
  assert.equal(read("Series A (co-lead)")[0][4], true);
  assert.equal(read("Series A (led)")[0][4], true);
  for (const value of ["Series A (non-lead)", "Series A (not lead)", "Series A (lead: Sequoia)", "Series A (co-led with Mayfield, 2023)"]) assert.equal(read(value)[0][4], false, value);
});

test("a date is taken only from a note that is just a date, and never a future one", () => {
  assert.equal(dateHint("Feb 2023", TODAY), "2023-02");
  assert.equal(dateHint("October 2025", TODAY), "2025-10");
  assert.equal(dateHint("2020", TODAY), "2020");
  for (const value of ["2031", "Jan 2027", "Angel", "Marathon 2022", "May field 2023", "company founded 2019", "expected 2027", "2021-2023", "as of June 2025"]) assert.equal(dateHint(value, TODAY), null, value);
  // A name before the year is not a month; the year, a part of its own, still counts.
  assert.equal(read("Series A (co-led with Mayfield, 2023)")[0][3], "2023");
  assert.equal(read("Seed (Octopus, 2024)")[0][3], "2024");
  assert.equal(read("Seed (company founded 2019)")[0][3], null);
  // Two dates in one piece may be two rounds: the piece is not read at all.
  assert.deepEqual(read("Series C (2021, 2023)")[0].slice(0, 1), [null]);
  assert.equal(dealsFrom([row({ round: "Seed (Mar 2021, 2024)" }), row({ firmId: "F2", investorName: "Two", round: "Seed (2022)" })], "client", TODAY).deals.length, 1);
  assert.deepEqual(dealsFrom([row({ round: "Seed (Mar 2021, 2024)" }), row({ firmId: "F2", investorName: "Two", round: "Seed (2022)" })], "client", TODAY).deals[0].investors.map((investor) => investor.firmId), ["F2"]);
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
    TODAY,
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

test("two rounds of one type are kept apart only when each amount has its own year; co-investors are not guessed between them", () => {
  const { deals, unread } = dealsFrom(
    [
      row({ firmId: "F1", round: "$2M Seed (2020)", coInvestors: ["Two", "Outside Angel"] }),
      row({ firmId: "F2", investorName: "Two", round: "$6M Seed (2023)", coInvestors: ["One"] }),
      row({ firmId: "F3", investorName: "Three", round: "Seed" }),
    ],
    "client",
    TODAY,
  );
  assert.deepEqual(deals.map((deal) => [deal.amount, deal.date, deal.investors.map((investor) => investor.name)]), [["2000000", "2020", ["One"]], ["6000000", "2023", ["Two"]]]);
  assert.equal(unread.length, 1);
  // Different amounts with no year to tell them apart: one round reported two ways, or two rounds. Held, all of it.
  const unclear = dealsFrom([row({ firmId: "F1", round: "$17M Series A" }), row({ firmId: "F2", investorName: "Two", round: "$17.5M Series A" })], "client", TODAY);
  assert.equal(unclear.deals.length, 0);
  assert.equal(unclear.unread.length, 2);
});

test("mentions of one round type that give different dates are held: it may be two rounds", () => {
  const { deals, unread } = dealsFrom([row({ firmId: "F1", round: "$5M Seed (Mar 2024)" }), row({ firmId: "F2", investorName: "Two", round: "$5M Seed (Nov 2024)" }), row({ firmId: "F3", investorName: "Three", round: "$5M Seed (2024)" })], "client", TODAY);
  assert.equal(deals.length, 0);
  assert.equal(unread.length, 3);
  // Two rounds of one type that only their year tells apart are not merged, and their co-investors are not mixed.
  const strategic = dealsFrom([row({ firmId: "F1", round: "Strategic round (2021)", coInvestors: ["X"] }), row({ firmId: "F2", investorName: "Two", round: "Strategic round (2024)", coInvestors: ["Y"] })], "client", TODAY);
  assert.equal(strategic.deals.length, 0);
  assert.equal(dealsFrom([row({ firmId: "F1", round: "$2M Seed (2021)" }), row({ firmId: "F2", investorName: "Two", round: "Seed (2024)" })], "client", TODAY).deals.length, 0);
  const agreed = dealsFrom([row({ firmId: "F1", round: "$5M Seed (Mar 2024)" }), row({ firmId: "F3", investorName: "Three", round: "$5M Seed (2024)" })], "client", TODAY);
  assert.equal(agreed.deals[0].date, "2024-03");
});

test("a round goes in only with a date: from the text, or a looked-up one that fits it", () => {
  const { deals } = dealsFrom([row({ round: "$5M Seed (2025)" }), row({ company: "Beta", companyKey: "beta", round: "$9M Series A" })], "client", TODAY);
  const [seed, seriesA] = deals;
  assert.deepEqual(dealGaps(seed, { companyKnown: true, vertical: null }), []);
  assert.deepEqual(dealGaps(seriesA, { companyKnown: false, vertical: null }), ["Date", "Company Vertical"]);
  assert.deepEqual(dealGaps(seriesA, { companyKnown: false, vertical: "Developer Tools" }, { date: "2025-06-03" }), []);
  assert.equal(dealDate(seed, { date: "2025-03-14" }, TODAY), "2025-03-14");
  assert.equal(dealDate(seed, null, TODAY), "2025");
  // A date looked up earlier that no longer fits the record is dropped, not sent.
  assert.equal(dealDate(seed, { date: "2023-05-01" }, TODAY), "2025");
  assert.equal(dealDate(seriesA, { date: "2031-01-01" }, TODAY), null);
  assert.equal(dateAccepted(seed, "2025-03-14", TODAY).ok, true);
  // The year on record is kept: a date a year away is refused, not swapped in.
  assert.equal(dateAccepted(seed, "2024-11-05", TODAY).ok, false);
  assert.equal(dateAccepted(seed, "2026-01-10", TODAY).ok, false);
  assert.equal(dateAccepted(seriesA, "2027-01-01", TODAY).ok, false);
  assert.equal(dateAccepted(seriesA, "sometime", TODAY).ok, false);
});

test("a lookup is used only when it searched the web and found this very round", () => {
  const { deals } = dealsFrom([row({ company: "Beta", companyKey: "beta", round: "$9M Series A" }), row({ company: "Gamma", companyKey: "gamma", round: "Seed" })], "client", TODAY);
  const [seriesA, seed] = deals;
  const fx = { USD: 0.79, EUR: 0.85, GBP: 1 };
  const answer = { searched: true, roundType: "Series A", date: "2025-06-03", amount: "9000000", currency: "USD" };
  assert.deepEqual(judgeDealLookup(seriesA, answer, fx, TODAY), { ok: true, date: "2025-06-03", amount: null, currency: null });
  // From the model's memory: nothing is taken.
  assert.equal(judgeDealLookup(seriesA, { ...answer, searched: false }, fx, TODAY).ok, false);
  // No round type stated, one that can't be read, or another round: not this round.
  assert.equal(judgeDealLookup(seriesA, { ...answer, roundType: null }, fx, TODAY).ok, false);
  assert.equal(judgeDealLookup(seriesA, { ...answer, roundType: "Venture round" }, fx, TODAY).ok, false);
  assert.equal(judgeDealLookup(seriesA, { ...answer, roundType: "Series B" }, fx, TODAY).ok, false);
  // Another size: not this round. Another currency is compared at the database's rates; no rate, no match.
  assert.equal(judgeDealLookup(seriesA, { ...answer, amount: "40000000" }, fx, TODAY).ok, false);
  assert.equal(judgeDealLookup(seriesA, { ...answer, amount: "8400000", currency: "EUR" }, fx, TODAY).ok, true);
  assert.equal(judgeDealLookup(seriesA, { ...answer, amount: "9000000", currency: "JPY" }, fx, TODAY).ok, false);
  assert.equal(judgeDealLookup(seriesA, { ...answer, date: null }, fx, TODAY).ok, false);
  // An amount in a currency the database has no rate for is not taken (the date is).
  assert.deepEqual(judgeDealLookup(seed, { searched: true, roundType: "Seed", date: "2024-02", amount: "3000000", currency: "XYZ" }, fx, TODAY), { ok: true, date: "2024-02", amount: null, currency: null });
  // An amount too small to be a round is not taken, and "$5 Seed" is not read at all.
  assert.deepEqual(judgeDealLookup(seed, { searched: true, roundType: "Seed", date: "2024-02", amount: "17", currency: "USD" }, fx, TODAY), { ok: true, date: "2024-02", amount: null, currency: null });
  assert.deepEqual(read("$5 Seed").map((m) => m[0]), [null]);
  // A round on record with no amount takes the amount found with its date.
  assert.deepEqual(judgeDealLookup(seed, { searched: true, roundType: "Seed round", date: "2024-02", amount: "3000000", currency: "USD" }, fx, TODAY), { ok: true, date: "2024-02", amount: "3000000", currency: "USD" });
});
