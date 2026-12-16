import assert from "node:assert/strict";
import { test } from "node:test";
import { DRY_SAMPLE, LIVE_TOTALS, PLAN_INPUTS, buildSample, easternAt, generatedFundNames, sampleNames, sampleSetup } from "./sample.ts";
import { HOW_IT_WORKS_HREF, TOUR_PAGES, showHowItWorks, tourHref, tourNeighbours, tourPageFrom } from "./tour.ts";
import { computeAnalytics, contactActivity } from "../outreach/analytics.ts";
import { investorKey } from "../match/landscape/investors.ts";
import { localDate } from "../outreach/live.ts";
import type { SummaryStep } from "../match/summary/core.ts";

// Fixed moments: a weekday afternoon, a weekday morning before sending, a weekend, a holiday week.
const MOMENTS = ["2026-12-16T20:00:00Z", "2026-12-16T13:00:00Z", "2026-12-19T15:00:00Z", "2027-07-05T16:00:00Z", "2027-03-10T15:30:00Z"].map(Date.parse);

const number = (value: unknown) => Number(String(value).replace(/[(),+]/g, ""));
const step = (steps: SummaryStep[], key: string) => {
  const found = steps.find((s) => s.key === key);
  assert.ok(found, `step ${key}`);
  return found;
};

test("the Matching Summary's steps add up", () => {
  for (const now of [...MOMENTS, Date.now()]) {
    const { matching } = buildSample(now);
    const steps = matching.summaries.matching.steps;
    assert.deepEqual(steps.map((s) => s.key), ["step1", "step2", "step4", "step5"]);

    // Step 1: every filter takes the left count down, 9,412 to 486.
    const one = step(steps, "step1").tables[0];
    assert.equal(number(one.rows[0].left), 9412);
    let left = 9412;
    for (const row of one.rows.slice(1)) {
      assert.ok(number(row.left) < left, `${row.step} reduces the list`);
      assert.equal(left - number(row.removed), number(row.left));
      left = number(row.left);
    }
    assert.equal(left, 486);
    assert.equal(number(one.total?.left), DRY_SAMPLE.fundCount);

    // Step 2: what the competitors' investors added.
    const two = step(steps, "step2");
    assert.equal(two.headline?.value, 34 + 21);

    // Step 4: 486 + 34 + 21 − 3 = 538, and the list has every investor.
    const four = step(steps, "step4");
    const [sources, , list] = four.tables;
    assert.deepEqual(sources.rows.map((r) => number(r.investors)), [486, 34, 21, 3]);
    assert.equal(number(sources.total?.investors), 486 + 34 + 21 - 3);
    assert.equal(four.headline?.value, 538);
    assert.equal(list.rows.length, 538);
    assert.equal(matching.funds.length, 538);

    // Step 5: the tier rows add up to the total row; Core and Sphere are in the plan.
    const five = step(steps, "step5").tables[0];
    for (const key of ["funds", "contacts", "planFunds", "planContacts"]) {
      assert.equal(five.rows.reduce((sum, r) => sum + number(r[key]), 0), number(five.total?.[key]), key);
    }
    const inPlan = five.rows.filter((r) => number(r.planFunds) > 0).map((r) => r.tier);
    assert.deepEqual(inPlan, ["Core", "Sphere"]);
    assert.equal(number(five.total?.planContacts), matching.capacityContacts);
    assert.ok(PLAN_INPUTS.months >= 1);

    // The Competitive Landscape Overview: five competitors, the investors behind them.
    const overview = matching.summaries.landscape;
    assert.ok(overview);
    assert.equal(overview.steps[0].tables[0].rows.length, 5);
    assert.equal(overview.steps[1].tables[0].rows.length, 12 + 34 + 21 + 5);
  }
});

test("the live campaign's numbers are consistent: 148 sent, 146 delivered, 90 opened, 4 replies, 1 meeting", () => {
  for (const now of [...MOMENTS, Date.now()]) {
    const { live } = buildSample(now);
    const d = live.data;
    const released = d.replies.filter((r) => r.visibility === "released");
    const totals = computeAnalytics({ messages: d.messages, events: d.events, replies: released, timeZone: d.settings.timezone, period: { from: null, to: null }, days: [] }).totals;
    assert.equal(totals.sent, LIVE_TOTALS.sent);
    assert.equal(totals.delivered, LIVE_TOTALS.delivered);
    assert.equal(totals.opened, LIVE_TOTALS.opened);
    assert.equal(totals.replies, LIVE_TOTALS.replies);
    assert.equal(totals.meetings, LIVE_TOTALS.meetings);
    assert.ok(totals.sent >= totals.delivered && totals.delivered >= totals.opened);

    // Nothing happens after now, or before the launch.
    for (const e of d.events) {
      assert.ok(Date.parse(e.at) <= now, `${e.event_type} at ${e.at} is not in the future`);
      assert.ok(localDate(e.at, d.settings.timezone) >= d.launchDay);
    }
    for (const r of d.replies) assert.ok(Date.parse(r.at) <= now);

    // The lists under the cards match the cards; the client sees no person in them.
    const activity = contactActivity({ messages: d.messages, events: d.events, replies: released, timeZone: d.settings.timezone, period: { from: null, to: null }, people: false });
    assert.equal(activity.replied.length, 4);
    assert.equal(activity.booked.length, 1);

    // The Investor Inbox has the four replies; the tracker has a fund for each one.
    assert.equal(live.replies.inbox.length, 4);
    assert.equal(live.replies.other.length, 1);
    assert.ok(live.tracker.some((f) => f.stage === "meeting"));
    assert.equal(live.tracker.filter((f) => f.stage === "replied" || f.stage === "passed" || f.stage === "meeting").length, 4);
    assert.equal(live.upcoming.days.length, 5);
    for (const day of live.upcoming.days) assert.ok(day.firsts + day.followups <= 15);
  }
});

test("Go Live: the counts are the plan's, and no fee amount is named", () => {
  const { goLive, matching } = buildSample(MOMENTS[0]);
  const planned = matching.planned.reduce((sum, p) => sum + p.slots, 0);
  assert.equal(goLive.counts.wave1 + goLive.counts.wave2, planned);
  assert.equal(goLive.counts.funds, matching.planned.length);
  assert.ok(goLive.plan.length > 0);
  assert.match(goLive.confirmation.text, /Lumen Freight/);
  assert.doesNotMatch(goLive.confirmation.text, /\[(FUND_COUNT|CONTACT_COUNT|APPROVED_INBOX|MONTHLY_FEE|PLAN_MONTHS)\]/);
  assert.doesNotMatch(goLive.confirmation.text, /The Monthly Campaign Fee is \$/);
});

test("each Setup page is the client's turn, earlier steps confirmed", () => {
  for (const id of ["framing", "investor_list", "email_copy", "go_live"] as const) {
    const { item, row } = sampleSetup(id, MOMENTS[0]);
    assert.equal(row.status, "with_client");
    assert.equal(item?.status, "your_turn", id);
  }
});

// Well-known real investors (and real companies the sample must not echo). A sample name must
// never be one of them, by the same "same investor" key the matching uses.
const REAL_NAMES = [
  "Sequoia Capital", "Andreessen Horowitz", "a16z", "Accel", "Benchmark", "Greylock Partners", "Kleiner Perkins", "Lightspeed Venture Partners",
  "Index Ventures", "Founders Fund", "General Catalyst", "Insight Partners", "Tiger Global", "Bessemer Venture Partners", "First Round Capital",
  "Union Square Ventures", "Khosla Ventures", "NEA", "New Enterprise Associates", "GV", "Google Ventures", "Battery Ventures", "Redpoint Ventures",
  "Spark Capital", "Thrive Capital", "Y Combinator", "Techstars", "500 Global", "SV Angel", "Initialized Capital", "Felicis Ventures",
  "Craft Ventures", "Lux Capital", "8VC", "Ribbit Capital", "Coatue", "IVP", "Matrix Partners", "Atomico", "Balderton Capital", "Northzone",
  "Creandum", "Point Nine", "Seedcamp", "LocalGlobe", "Hoxton Ventures", "Speedinvest", "Cherry Ventures", "Project A", "HV Capital",
  "Earlybird", "Partech", "Eurazeo", "Notion Capital", "Octopus Ventures", "Dawn Capital", "Frontline Ventures", "Plug and Play",
  "Flexport", "Project44", "FourKites", "Convoy", "Transfix", "Shipwell", "Freightos", "Sennder", "Forto", "Zencargo", "Loadsmart",
  "Uber Freight", "Trucker Path", "Emerge", "Dynamo Ventures", "Ironspring Ventures", "Schematic Ventures", "Bolt Ventures", "Prologis Ventures",
  "Maersk Growth", "DHL", "UPS Ventures", "FedEx", "Tusk Venture Partners", "Lerer Hippeau", "FirstMark Capital", "RRE Ventures", "Bain Capital Ventures",
  "Brightline Partners", "Tidewater Capital", "Granite Ventures", "Summit Partners", "Harbor Light", "Cedar Ridge", "Willowtree",
];

test("every name in the sample is made up", () => {
  const sample = buildSample(MOMENTS[0]);
  const names = sampleNames(sample);
  assert.ok(names.length > 538);
  const real = new Set(REAL_NAMES.map((name) => investorKey(name)));
  const realLower = new Set(REAL_NAMES.map((name) => name.toLowerCase()));
  for (const name of names) {
    assert.ok(!real.has(investorKey(name)), `${name} looks like a real investor`);
    assert.ok(!realLower.has(name.toLowerCase()), `${name} is a real name`);
  }
  // The generated names never repeat.
  const generated = generatedFundNames(538);
  assert.equal(new Set(generated).size, generated.length);
  // No outbound links: no website, no news link anywhere in the summaries.
  const json = JSON.stringify(sample.matching.summaries);
  assert.doesNotMatch(json, /"href"/);
  // Email addresses use the reserved example domain only.
  for (const m of sample.live.data.messages) assert.match(m.email, /\.example$/);
});

test("Eastern clock times land on the right day and minute, summer and winter", () => {
  assert.equal(easternAt("2026-12-16", "09:00"), "2026-12-16T14:00:00.000Z");
  assert.equal(easternAt("2027-07-06", "09:00"), "2027-07-06T13:00:00.000Z");
});

test("See How It Works shows only before the Statement of Work is confirmed", () => {
  assert.equal(showHowItWorks({ sow_confirmed_at: null }), true);
  assert.equal(showHowItWorks({}), true);
  assert.equal(showHowItWorks({ sow_confirmed_at: "2026-12-01T10:00:00Z" }), false);
  assert.equal(showHowItWorks({ sow_confirmed_at: null, stage: "sow" }), true);
  assert.equal(showHowItWorks({ sow_confirmed_at: null, stage: "setup" }), false, "past the Statement of Work with no date on file: not shown");
  assert.equal(showHowItWorks({ sow_confirmed_at: null, stage: "live" }), false);
  assert.equal(showHowItWorks(null), false);
  assert.equal(showHowItWorks(undefined), false);
});

test("the tour's pages, links and Back / Next", () => {
  assert.deepEqual(TOUR_PAGES.map((p) => p.id), ["narrative", "matching", "copy", "go-live", "live"]);
  assert.equal(tourPageFrom(undefined).id, "narrative");
  assert.equal(tourPageFrom("nope").id, "narrative");
  assert.equal(tourPageFrom(["live"]).id, "live");
  assert.equal(tourHref("copy"), `${HOW_IT_WORKS_HREF}?page=copy`);
  assert.equal(tourNeighbours("narrative").previous, null);
  assert.equal(tourNeighbours("narrative").next?.id, "matching");
  assert.equal(tourNeighbours("live").next, null);
  for (const page of TOUR_PAGES) assert.doesNotMatch(page.line, /—/);
});
