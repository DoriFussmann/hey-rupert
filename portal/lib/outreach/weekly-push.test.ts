import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_LIVE_SETTINGS, firstDayOf, firstEmailDay, newInvestorRoom, type PacedContact } from "./live.ts";
import { weekAhead } from "./war-room.ts";
import { weekPlan } from "./readiness.ts";
import { daySummary } from "./day-summary.ts";
import { upcomingDays } from "./presend.ts";
import { byDayText, landedCell, plannedDays, pushCell, summaryEmail } from "./readiness-flow.ts";

// Weekly Readiness Part B: a week pushed on Saturday, each lead with its planned first-email day.
// Every pacing rule reads the planned day; with none (every contact today) nothing changes.

const settings = { ...DEFAULT_LIVE_SETTINGS };
const SATURDAY_PUSH = "2026-12-05T20:30:00Z"; // Sat Dec 5, 3:30 pm ET
const WEEK = ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"];

/** 30 new leads a day, Monday to Friday, all pushed on Saturday. */
const pushedWeek = (perDay = 30): PacedContact[] => WEEK.flatMap((day) => Array.from({ length: perDay }, () => ({ slot: "active", pushed_at: SATURDAY_PUSH, planned_send_day: day })));

test("firstDayOf: the planned day when set, else exactly firstEmailDay(pushed_at)", () => {
  assert.equal(firstDayOf({ pushed_at: SATURDAY_PUSH, planned_send_day: "2026-12-10" }, settings), "2026-12-10");
  for (const at of ["2026-12-04T01:00:00Z", "2026-12-04T15:00:00Z", "2026-12-05T20:30:00Z", "2026-12-07T23:30:00Z"]) {
    assert.equal(firstDayOf({ pushed_at: at, planned_send_day: null }, settings), firstEmailDay(at, settings));
    assert.equal(firstDayOf({ pushed_at: at }, settings), firstEmailDay(at, settings));
  }
  assert.equal(firstDayOf({ pushed_at: null }, settings), null);
});

test("a week pushed on Saturday: Monday isn't over-full and Tuesday to Friday aren't empty", () => {
  const contacts = pushedWeek();
  for (const day of WEEK) assert.equal(newInvestorRoom(contacts, day, settings, 30, 2), 0, `${day} is exactly full`);
  // Without planned days the same push would all land on Monday: 150 on Monday, nothing after.
  const unplanned = contacts.map((c) => ({ ...c, planned_send_day: null }));
  assert.equal(newInvestorRoom(unplanned, "2026-12-07", settings, 300, 2), 150);
  assert.equal(newInvestorRoom(unplanned, "2026-12-08", settings, 30, 2), 30);
  // The War Room's week reads the same days.
  const week = weekAhead({ today: "2026-12-06", launchDay: "2026-10-01", sendStartDay: null, settings, followups: 2, contacts, queued: 400, nextPushDay: "2026-12-07" });
  assert.deepEqual(week.slice(1, 6).map((d) => [d.loaded, d.firsts]), WEEK.map(() => [30, 30]));
});

test("follow-ups are forecast from the planned day", () => {
  const contacts = pushedWeek(10);
  // Follow-up 1 is 7 calendar days after the first email: Monday's leads on the next Monday, Friday's on the next Friday.
  for (const day of ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"]) assert.equal(newInvestorRoom(contacts, day, settings, 30, 2), 20, `${day}: 10 follow-ups`);
  // The next week's plan sees them day by day.
  const plan = weekPlan({ weekStart: "2026-12-14", launchDay: "2026-10-01", sendStartDay: null, settings, followups: 2, contacts, waiting: 400, nextPushDay: "2026-12-14" });
  assert.deepEqual(plan.days.map((d) => d.followups), [10, 10, 10, 10, 10]);
  assert.deepEqual(plan.days.map((d) => d.needed), [20, 20, 20, 20, 20]);
});

test("after the push the week's plan needs nothing more; a partial push leaves exactly the rest", () => {
  const full = weekPlan({ weekStart: "2026-12-07", launchDay: "2026-10-01", sendStartDay: null, settings, followups: 2, contacts: pushedWeek(), waiting: 400, nextPushDay: "2026-12-07" });
  assert.equal(full.required, 0);
  assert.deepEqual(plannedDays(full), []);
  const partial = pushedWeek().slice(0, 40); // Monday's 30 and 10 of Tuesday's
  const rest = weekPlan({ weekStart: "2026-12-07", launchDay: "2026-10-01", sendStartDay: null, settings, followups: 2, contacts: partial, waiting: 400, nextPushDay: "2026-12-07" });
  assert.equal(rest.required, 110);
  assert.equal(plannedDays(rest)[0], "2026-12-08");
  assert.equal(plannedDays(rest).length, 110);
});

test("planned days fill each sending day's slots in order (holidays and follow-ups respected)", () => {
  const xmas = weekPlan({ weekStart: "2026-12-21", launchDay: "2026-10-01", sendStartDay: null, settings, followups: 2, contacts: [], waiting: 400, nextPushDay: "2026-12-21" });
  const days = plannedDays(xmas);
  assert.equal(days.length, 120);
  assert.equal(days.filter((d) => d === "2026-12-25").length, 0, "nothing planned on Christmas Day");
  assert.equal(byDayText(days), "Mon 30, Tue 30, Wed 30, Thu 30");
  // The plan's numbers and the planned days agree.
  assert.deepEqual(
    xmas.days.filter((d) => d.sending).map((d) => d.needed),
    ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24"].map((day) => days.filter((x) => x === day).length),
  );
});

test("Day Summary: a lead pushed on Saturday counts on its planned day, not Monday", () => {
  const web = "A page shows this exact address for this person.";
  const messages = [
    { id: "a", email: "a@x.vc", fund_name: "X", send_check: "pass" as const, send_check_at: "2026-12-05T19:00:00Z", pushed_at: SATURDAY_PUSH, planned_send_day: "2026-12-10", send_check_note: web },
  ];
  const tz = "America/New_York";
  assert.equal(daySummary({ messages, events: [], replies: [], timeZone: tz, period: { from: "2026-12-07", to: "2026-12-07" } }).checks.passedWeb, 0);
  assert.equal(daySummary({ messages, events: [], replies: [], timeZone: tz, period: { from: "2026-12-10", to: "2026-12-10" } }).checks.passedWeb, 1);
  // No planned day: unchanged (dated from pushed_at, so Monday for a Saturday push).
  const plain = messages.map((m) => ({ ...m, planned_send_day: null }));
  assert.equal(daySummary({ messages: plain, events: [], replies: [], timeZone: tz, period: { from: "2026-12-07", to: "2026-12-07" } }).checks.passedWeb, 1);
});

test("the client's Next 5 Sending Days read the planned days", () => {
  const messages = WEEK.flatMap((day, i) =>
    Array.from({ length: 2 }, (_, k) => ({
      id: `${i}-${k}`,
      slot: "active",
      pushed_at: SATURDAY_PUSH,
      planned_send_day: day,
      person: { email: `p${i}${k}@f.vc`, name: "P", first_name: "P" },
      fund_name: `F${i}`,
      firm_id: `f${i}`,
      tier: 1,
      position: 0,
      emails: [],
      status: "approved",
      approved_hash: null,
    })),
  ) as never[];
  const days = upcomingDays(messages, { settings, today: "2026-12-07", liveDay: "2026-10-01", wave2Released: false, followupsPerContact: 2 });
  assert.deepEqual(days.map((d) => d.firsts), [2, 2, 2, 2, 2]);
});

test("step 17's cell: a failure or a held-back lead is red; a short week amber", () => {
  const base = { limit: 150, ready: 160, pushed: 150, already: 0, held: [], error: null };
  assert.equal(pushCell(base).state, "ok");
  assert.match(pushCell(base).detail, /Instantly decides the real day/);
  assert.equal(pushCell({ ...base, pushed: 40, error: "Instantly 500: try again." }).state, "problem");
  assert.match(pushCell({ ...base, pushed: 40, error: "Instantly 500." }).detail, /Re-do pushes only what isn't in Instantly yet/);
  assert.equal(pushCell({ ...base, pushed: 148, held: ["A (F): their emails differ from the market copy"] }).state, "problem");
  assert.equal(pushCell({ ...base, ready: 120, pushed: 120 }).state, "watch");
  assert.equal(pushCell({ ...base, limit: 0, ready: 0, pushed: 0 }).state, "na");
  assert.equal(pushCell({ ...base, pushed: 100 }).state, "problem");
});

test("step 18: Instantly's count against step 5's plus what went since", () => {
  assert.equal(landedCell([{ label: "Market Fit", expected: 180, actual: 180, pushedByStep17: 150 }]).state, "ok");
  const off = landedCell([{ label: "Market Fit", expected: 180, actual: 172, pushedByStep17: 150 }]);
  assert.equal(off.state, "problem");
  assert.match(off.detail, /172 leads in Instantly, 180 expected/);
  assert.equal(landedCell([{ label: "Market Fit", expected: 180, actual: null, error: "Instantly 500", pushedByStep17: 150 }]).state, "watch");
  assert.equal(landedCell([]).state, "na");
});

test("summary email: the push result per client, and no 'not available' line", () => {
  const email = summaryEmail({
    weekStart: "2026-12-07",
    portalUrl: "https://p",
    pushAvailable: true,
    clients: [
      { company: "Argentl", held: false, sendingDays: "5", required: 150, verified: 150, swapped: 2, watches: [], pushed: 150, pushedByDay: "Mon 30, Tue 30, Wed 30, Thu 30, Fri 30" },
      { company: "Dayroom", held: false, sendingDays: "5", required: 0, verified: 0, swapped: 0, watches: [], pushed: null },
    ],
  });
  assert.match(email.text, /Argentl[\s\S]*- Pushed to Instantly: 150 \(planned Mon 30, Tue 30, Wed 30, Thu 30, Fri 30; Instantly decides the real day\)/);
  assert.match(email.text, /Dayroom[\s\S]*- Not pushed this week/);
  assert.doesNotMatch(email.text, /isn't available yet/);
});
