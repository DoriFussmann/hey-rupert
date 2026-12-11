import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_LIVE_SETTINGS, paceCap } from "./live.ts";
import { weekPlan } from "./readiness.ts";
import { forecastSettings, goLiveForecastFrom, goLiveForecastHint, goLivePushSplit, plannedByDayOf, plannedDays, pushCell, weekScope } from "./readiness-flow.ts";

// The CEO's walk-through of Weekly Readiness steps 1 to 3 (2026-12-11): step 2's scope replaces Hold
// out, step 3 plans full pace from Send Day 11 before Go Live is approved, and step 17 loads only
// the real cap for such a day.

const WEEK = "2026-12-14";
const settings = DEFAULT_LIVE_SETTINGS; // ramp [15, 15], daily limit 30, no Go Live approval

// ---------------------------------------------------------------------------
// Step 2: in scope = sending at least one day

test("step 2: a live client sending this week is in, with its days", () => {
  const s = weekScope({ weekStart: WEEK, live: true, sendStartDay: "2026-12-02" });
  assert.deepEqual(s, { sending: true, days: 5, reason: "5 days" });
});

test("step 2: a client starting mid-week sends from its start; the days before are named", () => {
  const s = weekScope({ weekStart: WEEK, live: true, sendStartDay: "2026-12-16" });
  assert.equal(s.sending, true);
  assert.equal(s.days, 3);
  assert.equal(s.reason, "3 days (off: Mon before the start, Tue before the start)");
});

test("step 2: not sending, with the first reason that applies", () => {
  assert.deepEqual(weekScope({ weekStart: WEEK, live: false, sendStartDay: null }), { sending: false, days: 0, reason: "Not live yet" });
  assert.match(weekScope({ weekStart: WEEK, live: true, testPilot: true, sendStartDay: null }).reason, /^Test Pilot/);
  assert.equal(weekScope({ weekStart: WEEK, live: true, sendStartDay: "2026-12-02", paused: true, stoppedBy: "client" }).reason, "Stopped by the client");
  assert.equal(weekScope({ weekStart: WEEK, live: true, sendStartDay: "2026-12-02", paused: true }).reason, "Paused");
  assert.equal(weekScope({ weekStart: WEEK, live: true, sendStartDay: "2026-12-21" }).reason, "Starts Mon 21 Dec, after this week");
  // A hold stored on a week before Hold out was removed still counts as out (stored weeks keep working).
  const held = weekScope({ weekStart: WEEK, live: true, sendStartDay: "2026-12-02", held: true });
  assert.equal(held.sending, false);
  assert.match(held.reason, /^Held out/);
});

test("step 2: every day turned off (This Week or step 3 confirmed) is out of the week", () => {
  const off = { "2026-12-14": false, "2026-12-15": false, "2026-12-16": false, "2026-12-17": false, "2026-12-18": false };
  const s = weekScope({ weekStart: WEEK, live: true, sendStartDay: "2026-12-02", choices: off });
  assert.equal(s.sending, false);
  assert.equal(s.reason, "Every day off: Mon turned off, Tue turned off, Wed turned off, Thu turned off, Fri turned off");
  // One day left on: in, sending that day.
  const one = weekScope({ weekStart: WEEK, live: true, sendStartDay: "2026-12-02", choices: { ...off, "2026-12-16": true } });
  assert.equal(one.sending, true);
  assert.equal(one.days, 1);
});

test("step 2: a holiday is off by default and on when chosen; a day before the start can't be turned on", () => {
  // Christmas week: Fri Dec 25.
  const xmas = weekScope({ weekStart: "2026-12-21", live: true, sendStartDay: "2026-12-02" });
  assert.equal(xmas.days, 4);
  assert.match(xmas.reason, /off: Fri Christmas Day/);
  assert.equal(weekScope({ weekStart: "2026-12-21", live: true, sendStartDay: "2026-12-02", choices: { "2026-12-25": true } }).days, 5);
  // Starts Fri; Mon "turned on" doesn't count before the start.
  assert.equal(weekScope({ weekStart: WEEK, live: true, sendStartDay: "2026-12-18", choices: { "2026-12-14": true } }).days, 1);
});

// ---------------------------------------------------------------------------
// Step 3: full pace from Send Day 11 before Go Live is approved

test("step 3: Send Day 11 inside the week and no approval → full pace forecast from that day (the real data of Dec 14)", () => {
  // Argentl: Send Day 1 Wed Dec 2, so day 9 is Mon Dec 14 and day 11 Wed Dec 16.
  assert.equal(goLiveForecastFrom({ start: "2026-12-02", settings, weekStart: WEEK }), "2026-12-16");
  // Dex World: Send Day 1 Thu Dec 3, so day 11 is Thu Dec 17.
  assert.equal(goLiveForecastFrom({ start: "2026-12-03", settings, weekStart: WEEK }), "2026-12-17");
  // Aegis360: days 3 to 7 this week: no day 11, no forecast.
  assert.equal(goLiveForecastFrom({ start: "2026-12-10", settings, weekStart: WEEK }), null);
});

test("step 3: no forecast once Go Live is approved, without a Soft Launch, or when day 11 was before the week", () => {
  assert.equal(goLiveForecastFrom({ start: "2026-12-02", settings: { ...settings, full_pace_from: "2026-12-16" }, weekStart: WEEK }), null);
  assert.equal(goLiveForecastFrom({ start: "2026-12-02", settings: { ...settings, ramp: [] }, weekStart: WEEK }), null);
  assert.equal(goLiveForecastFrom({ start: "2026-12-02", settings, weekStart: "2026-12-21" }), null);
  assert.equal(goLiveForecastFrom({ start: null, settings, weekStart: WEEK }), null);
});

test("step 3: the forecast caps are 15 before day 11 and 30 from it; the real caps stay 15", () => {
  const from = goLiveForecastFrom({ start: "2026-12-02", settings, weekStart: WEEK });
  const planned = forecastSettings(settings, from);
  const days = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"];
  assert.deepEqual(days.map((d) => paceCap(planned, "2026-12-02", d)), [15, 15, 30, 30, 30]);
  assert.deepEqual(days.map((d) => paceCap(settings, "2026-12-02", d)), [15, 15, 15, 15, 15]);
  assert.equal(forecastSettings(settings, null), settings);
  assert.equal(goLiveForecastHint(30), "30 from day 11 once Go Live is approved on the day-10 email");
});

// ---------------------------------------------------------------------------
// Steps 4 to 17: the plan at step 3's numbers, the push at the real cap

const plan = (s: typeof settings) =>
  weekPlan({
    weekStart: WEEK,
    launchDay: "2026-12-02",
    paceStart: "2026-12-02",
    sendStartDay: "2026-12-02",
    settings: s,
    followups: 2,
    contacts: [],
    waiting: 500,
    nextPushDay: WEEK,
  });

test("steps 4 on plan the forecast; step 17 pushes only the real cap on a day waiting for Go Live", () => {
  const from = goLiveForecastFrom({ start: "2026-12-02", settings, weekStart: WEEK });
  const forecast = plan(forecastSettings(settings, from));
  const real = plan(settings);
  assert.deepEqual(forecast.days.map((d) => d.cap), [15, 15, 30, 30, 30]);
  assert.deepEqual(real.days.map((d) => d.cap), [15, 15, 15, 15, 15]);
  const days = plannedDays(forecast);
  assert.equal(days.length, 120); // New-lead slots at step 3's numbers (no follow-ups due: no contacts)
  const split = goLivePushSplit({ days, realRoom: Object.fromEntries(real.days.map((d) => [d.day, d.needed])), forecastFrom: from });
  assert.equal(split.push.length, 75); // 15 a day
  assert.equal(split.wait.length, 45); // 15 more on each of Wed, Thu, Fri, after approval
  assert.ok(split.wait.every((d) => d >= "2026-12-16"));
  // The stored plan per day is what was pushed: 15 each.
  assert.deepEqual(plannedByDayOf(real, split.push), { "2026-12-14": 15, "2026-12-15": 15, "2026-12-16": 15, "2026-12-17": 15, "2026-12-18": 15 });
});

test("step 17: To add short of the week fills days in order; a day's real room is never exceeded", () => {
  const days = [...Array(15).fill("2026-12-14"), ...Array(15).fill("2026-12-15"), ...Array(20).fill("2026-12-16")];
  const split = goLivePushSplit({ days, realRoom: { "2026-12-14": 15, "2026-12-15": 15, "2026-12-16": 12 }, forecastFrom: "2026-12-16" });
  assert.equal(split.push.length, 42);
  assert.equal(split.push.filter((d) => d === "2026-12-16").length, 12);
  assert.deepEqual(split.wait, Array(8).fill("2026-12-16"));
});

test("step 17: no forecast (approved, or no day 11 this week) pushes everything as before", () => {
  const days = ["2026-12-16", "2026-12-16", "2026-12-17"];
  assert.deepEqual(goLivePushSplit({ days, realRoom: {}, forecastFrom: null }), { push: days, wait: [] });
});

test("step 17's cell: leads waiting for Go Live are said, and don't make the push short", () => {
  const c = pushCell({ limit: 75, ready: 75, pushed: 75, already: 0, held: [], waitGoLive: 45, error: null });
  assert.equal(c.state, "ok");
  assert.match(c.detail, /45 more wait for Go Live: the evening push adds them once it is approved\./);
  assert.doesNotMatch(pushCell({ limit: 5, ready: 5, pushed: 5, already: 0, held: [], error: null }).detail, /Go Live/);
});

test("step 19's summary names the leads waiting for Go Live and why a client isn't sending", async () => {
  const { summaryEmail } = await import("./readiness-flow.ts");
  const email = summaryEmail({
    weekStart: WEEK,
    portalUrl: "https://portal.example",
    pushAvailable: true,
    clients: [
      { company: "Argentl", held: false, sendingDays: "5", prep: null, watches: [], pushed: 75, pushedByDay: "Mon 15, Tue 15, Wed 15, Thu 15, Fri 15", waitGoLive: 45, waitGoLiveByDay: "Wed 15, Thu 15, Fri 15" },
      { company: "Lucyd", held: true, outReason: "Not live yet", sendingDays: "–", prep: null, watches: [] },
    ],
  });
  assert.match(email.text, /- Waiting for Go Live: 45 verified leads not pushed \(planned Wed 15, Thu 15, Fri 15\); the evening push adds them once Go Live is approved on the day-10 email/);
  assert.match(email.text, /Not sending this week: Lucyd \(Not live yet\)\./);
  assert.match(email.subject, /1 client ready, 1 not sending$/);
});

test("step 3: no forecast once Send Day 10 is over without approval (planGate's rule)", () => {
  // Argentl: day 10 is Tue Dec 15. Up to and on it, the forecast stands; from Wed it is held at 15.
  assert.equal(goLiveForecastFrom({ start: "2026-12-02", settings, weekStart: WEEK, today: "2026-12-11" }), "2026-12-16");
  assert.equal(goLiveForecastFrom({ start: "2026-12-02", settings, weekStart: WEEK, today: "2026-12-15" }), "2026-12-16");
  assert.equal(goLiveForecastFrom({ start: "2026-12-02", settings, weekStart: WEEK, today: "2026-12-16" }), null);
});
