import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_LIVE_SETTINGS, firstDayOf, firstEmailDay, newInvestorRoom, pushChunking, type PacedContact } from "./live.ts";
import { weekAhead } from "./war-room.ts";
import { weekPlan } from "./readiness.ts";
import { daySummary } from "./day-summary.ts";
import { upcomingDays } from "./presend.ts";
import { byDayText, landedCell, plannedDays, pushCell, selectWeekLeads, summaryEmail } from "./readiness-flow.ts";

// Weekly Readiness Part B: a week pushed on Saturday, each lead with its planned first-email day.
// Every pacing rule reads the planned day; with none (every contact today) nothing changes.

// Go Live approved long ago (the Soft Launch gate, 2026-12-10): full pace from sending day 11, as these tests were written for.
const settings = { ...DEFAULT_LIVE_SETTINGS, full_pace_from: "2000-01-01" };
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
  assert.match(email.text, /Argentl[\s\S]*- In Instantly for the week: 150 new leads \(planned Mon 30, Tue 30, Wed 30, Thu 30, Fri 30; Instantly decides the real day\)/);
  assert.match(email.text, /Dayroom[\s\S]*- Not pushed this week/);
  assert.doesNotMatch(email.text, /isn't available yet/);
});

test("firstDayOf: the three shapes, and a stale planned day after a bounce", () => {
  // Pushed only (every nightly push and Swap): exactly firstEmailDay.
  assert.equal(firstDayOf({ pushed_at: "2026-12-08T01:00:00Z" }, settings), firstEmailDay("2026-12-08T01:00:00Z", settings));
  // Pushed Saturday (firstEmailDay Monday), planned Thursday: Thursday. Planned Monday: Monday.
  assert.equal(firstEmailDay(SATURDAY_PUSH, settings), "2026-12-07");
  assert.equal(firstDayOf({ pushed_at: SATURDAY_PUSH, planned_send_day: "2026-12-10" }, settings), "2026-12-10");
  assert.equal(firstDayOf({ pushed_at: SATURDAY_PUSH, planned_send_day: "2026-12-07" }, settings), "2026-12-07");
  // A bounce's corrected address re-pushed Wednesday evening, planned day still Monday: Thursday, not Monday.
  assert.equal(firstDayOf({ pushed_at: "2026-12-10T01:00:00Z", planned_send_day: "2026-12-07" }, settings), "2026-12-10");
  // Not pushed (the corrected address waiting in line): not loaded anywhere, whatever its planned day.
  const waiting = { slot: "active", pushed_at: null, planned_send_day: "2026-12-07" };
  assert.equal(firstDayOf(waiting, settings), null);
  assert.equal(newInvestorRoom([waiting], "2026-12-07", settings, 30, 2), 30);
  const week = weekAhead({ today: "2026-12-06", launchDay: "2026-10-01", sendStartDay: null, settings, followups: 2, contacts: [waiting], queued: 0, nextPushDay: "2026-12-07" });
  assert.equal(week[1].loaded, 0);
});

test("weekly push chunks: 50 at a time with skip-if-in-campaign; today's push exactly as before", () => {
  assert.deepEqual(pushChunking({ weekly: true }), { size: 50, skipIfInCampaign: false });
  assert.deepEqual(pushChunking({ weekly: true, skipIfInCampaign: true }), { size: 50, skipIfInCampaign: false }, "never Instantly's flag: it skips an address in ANY campaign of the workspace");
  assert.deepEqual(pushChunking({ weekly: false }), { size: 1000, skipIfInCampaign: false });
  assert.deepEqual(pushChunking({ weekly: false, skipIfInCampaign: true }), { size: 1000, skipIfInCampaign: false }, "the same-day Swap push no longer gets Instantly's flag either");
});

test("step 17's pick: listed and Swap replacements, verified and not in Instantly; re-check failures aren't pushed and take no place", () => {
  type M = { id: string; send_check: "pass" | "fail" | null; pushed_at?: string | null; replaces_message_id?: string | null };
  const queue: M[] = [
    { id: "swapIn", send_check: "pass", replaces_message_id: "out" }, // step-10 Swap for a listed lead
    { id: "a", send_check: "pass" },
    { id: "bounced", send_check: "pass" },
    { id: "pushed", send_check: "pass", pushed_at: "2026-12-05T20:00:00Z" }, // a retry: already in, never again
    { id: "unchecked", send_check: null },
    { id: "notListed", send_check: "pass" },
    { id: "b", send_check: "pass" },
    { id: "c", send_check: "pass" },
  ];
  const listed = new Set(["out", "a", "bounced", "pushed", "unchecked", "b", "c"]);
  const pick = selectWeekLeads({ queue, listed, limit: 3, recheck: (m) => (m.id === "bounced" ? "An earlier email to this address bounced." : null) });
  assert.deepEqual(pick.push.map((m) => m.id), ["swapIn", "a", "b"]);
  assert.deepEqual(pick.failed.map((f) => [f.lead.id, f.reason]), [["bounced", "An earlier email to this address bounced."]]);
  // A retry after everything went picks nothing.
  const done = queue.map((m) => ({ ...m, pushed_at: "2026-12-05T20:00:00Z" }));
  assert.deepEqual(selectWeekLeads({ queue: done, listed, limit: 10, recheck: () => null }).push, []);
  // A re-check failure shows red in the step.
  assert.equal(pushCell({ limit: 3, ready: 3, pushed: 3, already: 0, held: [], failedRecheck: ["Bo (F): An earlier email to this address bounced."], error: null }).state, "problem");
});

// The nightly job keeps running for every client. These prove it only fills gaps around a pushed week.

/** Last week's 10 a day (Mon Nov 30 – Fri Dec 4), whose first follow-ups fall in the week of Dec 7; two replied. */
const lastWeek = (): PacedContact[] =>
  ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"].flatMap((day, d) =>
    Array.from({ length: 10 }, (_, i) => ({ slot: "active", pushed_at: `${day}T14:00:00Z`, replied_at: d === 1 && i < 2 ? "2026-12-02T15:00:00Z" : null })),
  );

/** The week planned and pushed on Saturday exactly as step 17 does: plannedDays from the plan, the i-th lead the i-th day. */
function pushWeekOnSaturday(before: PacedContact[], count?: number) {
  const plan = weekPlan({ weekStart: "2026-12-07", launchDay: "2026-10-01", sendStartDay: null, settings, followups: 2, contacts: before, waiting: 400, nextPushDay: "2026-12-07" });
  const days = plannedDays(plan);
  const pushed = days.slice(0, count ?? days.length).map((day) => ({ slot: "active", pushed_at: SATURDAY_PUSH, planned_send_day: day }));
  return { plan, days, contacts: [...before, ...pushed] };
}

test("nightly (a): a fully pushed week leaves no room on any evening, Sun to Thu, for the next day", () => {
  const { plan, contacts } = pushWeekOnSaturday(lastWeek());
  assert.deepEqual(plan.days.map((d) => d.followups), [10, 8, 10, 10, 10], "follow-ups due, two of Tuesday's replied");
  for (const day of WEEK) {
    // runDueWaves / pushBatchDetailed: room for the next day under that week's cap, follow-ups and start day included.
    assert.equal(newInvestorRoom(contacts, day, settings, 30, 2, null), 0, `${day}: nothing more to add`);
    assert.equal(newInvestorRoom(contacts, day, settings, 30, 2, null, true), 0, `${day}: same with a same-day Swap's view`);
  }
});

test("nightly (b): a copy group that failed at step 17 is pushed by the nightly run, up to each day's room", () => {
  const before = lastWeek();
  const { days } = pushWeekOnSaturday(before);
  // Every third planned lead was in the failed group: never pushed, so no planned day written.
  const pushed = days.map((day, i) => (i % 3 === 2 ? null : { slot: "active", pushed_at: SATURDAY_PUSH, planned_send_day: day })).filter(Boolean) as PacedContact[];
  let contacts = [...before, ...pushed];
  const failedOn = (day: string) => days.filter((d, i) => d === day && i % 3 === 2).length;
  for (const day of WEEK) {
    const room = newInvestorRoom(contacts, day, settings, 30, 2, null);
    assert.equal(room, failedOn(day), `${day}: room for exactly the failed group's leads`);
    // The evening before, the nightly push adds them (no planned day: dated from pushed_at, the next day).
    const evening = `${day}T00:30:00Z`; // the evening before, 7:30 pm ET, after the window
    contacts = [...contacts, ...Array.from({ length: room }, () => ({ slot: "active", pushed_at: evening }))];
    assert.equal(newInvestorRoom(contacts, day, settings, 30, 2, null), 0, `${day}: full after the nightly push`);
  }
});

test("nightly (c): a bounce on Tuesday frees its place for the same-day Swap", () => {
  const { contacts } = pushWeekOnSaturday(lastWeek());
  const tuesday = contacts.findIndex((c) => c.planned_send_day === "2026-12-08");
  const bounced = contacts.map((c, i) => (i === tuesday ? { ...c, bounced_at: "2026-12-08T15:00:00Z" } : c));
  // pushSwapToday reads the room with freeBouncedFirsts: one place.
  assert.equal(newInvestorRoom(bounced, "2026-12-08", settings, 30, 2, null, true), 1);
  const swapped = [...bounced, { slot: "active", pushed_at: "2026-12-08T16:00:00Z" }];
  assert.equal(firstDayOf(swapped[swapped.length - 1], settings), "2026-12-08", "a Swap's day is its real push day");
  assert.equal(newInvestorRoom(swapped, "2026-12-08", settings, 30, 2, null, true), 0);
});

test("nightly (d): the week after a pushed week pushes normally: room is the cap less its follow-ups", () => {
  const { contacts } = pushWeekOnSaturday(lastWeek());
  const next = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"];
  const plan = weekPlan({ weekStart: "2026-12-14", launchDay: "2026-10-01", sendStartDay: null, settings, followups: 2, contacts, waiting: 400, nextPushDay: "2026-12-14" });
  for (const [i, day] of next.entries()) {
    const room = newInvestorRoom(contacts, day, settings, 30, 2, null);
    assert.equal(room, 30 - plan.days[i].followups, `${day}`);
    // The nightly push and next week's plan agree day by day (at full pace with two follow-ups this
    // week is mostly follow-ups: Dec 7's leads' first and Nov 30's second).
    assert.equal(room, plan.days[i].needed, `${day}: nightly room = the plan's slots`);
  }
  assert.deepEqual(plan.days.map((d) => d.followups), [30, 30, 30, 30, 30]);
  // A week with no pushed week before it (only last week's leads): the nightly run has room as usual.
  assert.equal(newInvestorRoom(lastWeek(), "2026-12-07", settings, 30, 2, null), 20);
});
