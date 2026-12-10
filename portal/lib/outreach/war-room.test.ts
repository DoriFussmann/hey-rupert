import { test } from "node:test";
import assert from "node:assert/strict";
import {
  attentionFor,
  attentionVerdict,
  bounceCell,
  bySeverity,
  comingUp,
  copyCell,
  deliveryCell,
  inboxCell,
  jobCell,
  leadsCell,
  nextBatchCell,
  overall,
  repliesCell,
  runningCell,
  scheduleCell,
  sendingCell,
  splitAttention,
  staleClearedKeys,
  weekAhead,
  type Cell,
  type Cells,
} from "./war-room.ts";
import { DEFAULT_LIVE_SETTINGS } from "./live.ts";

const NOW = Date.parse("2026-12-03T13:40:00Z");
const ok: Cell = { state: "ok", value: "", detail: "fine" };
const cells = (over: Partial<Cells> = {}): Cells => ({ running: ok, inbox: ok, sending: ok, delivery: ok, bounce: ok, replies: ok, nextBatch: ok, leads: ok, schedule: ok, copy: ok, ...over });

test("bounce: 3% is a watch, 5% a problem, and only from 30 sent", () => {
  assert.equal(bounceCell({ sent: 15, bounced: 1 }).state, "na");
  assert.equal(bounceCell({ sent: 29, bounced: 5 }).state, "na");
  assert.equal(bounceCell({ sent: 43, bounced: 2 }).state, "watch");
  assert.equal(bounceCell({ sent: 43, bounced: 2 }).value, "4.7%");
  assert.equal(bounceCell({ sent: 100, bounced: 2 }).state, "ok");
  assert.equal(bounceCell({ sent: 100, bounced: 3 }).state, "watch");
  assert.equal(bounceCell({ sent: 100, bounced: 5 }).state, "problem");
  assert.equal(bounceCell({ sent: 0, bounced: 0 }).state, "na");
});

test("delivered: the same lines turned round", () => {
  assert.equal(deliveryCell({ sent: 15, bounced: 1 }).state, "na");
  assert.equal(deliveryCell({ sent: 100, bounced: 2 }).state, "ok");
  assert.equal(deliveryCell({ sent: 43, bounced: 2 }).state, "watch");
  assert.equal(deliveryCell({ sent: 100, bounced: 6 }).state, "problem");
  assert.equal(deliveryCell({ sent: 0, bounced: 0 }).state, "na");
});

test("running: our pause, Instantly's own stops, and no answer from Instantly", () => {
  const base = { pausedAt: null, holidayPausedAt: null, stopReason: null };
  assert.equal(runningCell({ ...base, statuses: [1, 1, 3] }).state, "ok");
  assert.equal(runningCell({ ...base, statuses: [1, 2] }).state, "problem");
  assert.equal(runningCell({ ...base, statuses: [1, -2] }).value, "Bounce protect");
  assert.equal(runningCell({ ...base, statuses: [0] }).state, "problem");
  assert.equal(runningCell({ ...base, statuses: [] }).state, "problem");
  assert.equal(runningCell({ ...base, statuses: null }).state, "watch");
  assert.equal(runningCell({ ...base, pausedAt: "2026-12-01T00:00:00Z", statuses: [2] }).state, "problem");
  assert.equal(runningCell({ ...base, holidayPausedAt: "2026-12-25T10:00:00Z", pausedAt: "2026-12-25T10:00:00Z", statuses: [2] }).state, "pending");
});

test("inbox: disconnected and paused are problems; unknown or stale is a watch", () => {
  const at = new Date(NOW - 60_000).toISOString();
  assert.equal(inboxCell({ email: "a@b.co", status: 1, checkedAt: at, now: NOW }).state, "ok");
  assert.equal(inboxCell({ email: "a@b.co", status: -1, checkedAt: at, now: NOW }).state, "problem");
  assert.equal(inboxCell({ email: "a@b.co", status: 2, checkedAt: at, now: NOW }).state, "problem");
  assert.equal(inboxCell({ email: "a@b.co", status: null, checkedAt: null, now: NOW }).state, "watch");
  assert.equal(inboxCell({ email: "a@b.co", status: 1, checkedAt: new Date(NOW - 27 * 3_600_000).toISOString(), now: NOW }).state, "watch");
  assert.equal(inboxCell({ email: null, status: null, checkedAt: null, now: NOW }).state, "problem");
});

test("sending: through the day", () => {
  const base = { weekday: true, holiday: null, paused: false, planned: 15, sent: 0, bounced: 0, unhandledBounces: 0, from: "09:00", to: "17:00", remaining: 400 };
  assert.equal(sendingCell({ ...base, clock: "08:40" }).state, "ok");
  assert.equal(sendingCell({ ...base, clock: "08:40" }).value, "0 of 15");
  assert.equal(sendingCell({ ...base, clock: "10:30" }).state, "ok");
  assert.equal(sendingCell({ ...base, clock: "11:00" }).state, "problem");
  assert.equal(sendingCell({ ...base, clock: "11:00", sent: 4 }).state, "ok");
  assert.equal(sendingCell({ ...base, clock: "17:05", sent: 15 }).state, "ok");
  assert.equal(sendingCell({ ...base, clock: "17:05", sent: 15, bounced: 1 }).state, "watch");
  assert.equal(sendingCell({ ...base, clock: "12:00", sent: 5, bounced: 1, unhandledBounces: 1 }).state, "watch");
  assert.equal(sendingCell({ ...base, clock: "08:40", planned: 0 }).state, "problem");
  assert.equal(sendingCell({ ...base, clock: "08:40", planned: 0, remaining: 0 }).state, "ok");
  assert.equal(sendingCell({ ...base, clock: "12:00", weekday: false }).state, "na");
  assert.equal(sendingCell({ ...base, clock: "12:00", holiday: "Christmas Day" }).state, "na");
  assert.equal(sendingCell({ ...base, clock: "12:00", paused: true }).state, "na");
  // Activated with a start day still ahead: nothing is due, and that is not a fault.
  assert.equal(sendingCell({ ...base, clock: "12:00", planned: 0, startsOn: "Fri, Dec 4" }).state, "na");
});

test("replies: green means none waiting, whatever the total", () => {
  assert.equal(repliesCell({ pending: 0, oldestPendingAt: null, total: 0, now: NOW }).state, "ok");
  assert.equal(repliesCell({ pending: 0, oldestPendingAt: null, total: 7, now: NOW }).value, "7");
  assert.equal(repliesCell({ pending: 2, oldestPendingAt: new Date(NOW - 3_600_000).toISOString(), total: 2, now: NOW }).state, "watch");
  assert.equal(repliesCell({ pending: 1, oldestPendingAt: new Date(NOW - 25 * 3_600_000).toISOString(), total: 2, now: NOW }).state, "problem");
});

test("next batch: full, verified, waiting for tonight, or short", () => {
  const base = { dayLabel: "Fri, Dec 4", paused: false, room: 15, loaded: 0, followups: 0, ready: 0, queued: 400, pushAhead: true };
  assert.equal(nextBatchCell({ ...base, room: 0, loaded: 2, followups: 13 }).state, "ok");
  assert.equal(nextBatchCell({ ...base, ready: 15 }).state, "ok");
  assert.equal(nextBatchCell({ ...base, ready: 6 }).state, "pending");
  assert.equal(nextBatchCell({ ...base, ready: 6, pushAhead: false, loaded: 9, room: 6, queued: 3 }).state, "ok");
  assert.equal(nextBatchCell({ ...base, pushAhead: false, room: 5, loaded: 10 }).state, "watch");
  assert.equal(nextBatchCell({ ...base, pushAhead: false }).state, "problem");
  assert.equal(nextBatchCell({ ...base, queued: 0, followups: 12 }).state, "ok");
  assert.equal(nextBatchCell({ ...base, queued: 0 }).state, "na");
  assert.equal(nextBatchCell({ ...base, paused: true }).state, "na");
});

test("leads: a watch under 5 sending days left", () => {
  assert.equal(leadsCell({ remaining: 466, dailyCap: 15, started: 59, total: 525 }).state, "ok");
  assert.equal(leadsCell({ remaining: 60, dailyCap: 15, started: 400, total: 460 }).state, "watch");
  assert.equal(leadsCell({ remaining: 75, dailyCap: 15, started: 400, total: 475 }).state, "ok");
  assert.equal(leadsCell({ remaining: 0, dailyCap: 30, started: 500, total: 500 }).state, "na");
  assert.equal(leadsCell({ remaining: 0, dailyCap: 30, started: 0, total: 0 }).state, "problem");
});

test("week ahead: first emails on the day they go out, follow-ups 7 days on, free places filled from the line", () => {
  // Go Live approved long ago: full pace from sending day 11 (the Soft Launch gate, 2026-12-10).
  const settings = { ...DEFAULT_LIVE_SETTINGS, to: "17:00", full_pace_from: "2000-01-01" };
  const pushed = (at: string, n: number, over: object = {}) => Array.from({ length: n }, () => ({ slot: "active", pushed_at: at, ...over }));
  const contacts = [
    // Added Thu Nov 26 in the evening push (8pm Eastern): first emails Fri Nov 27, follow-ups Fri Dec 4.
    ...pushed("2026-11-27T01:00:00Z", 13),
    ...pushed("2026-11-27T01:00:00Z", 1, { bounced_at: "2026-11-27T15:00:00Z" }),
    // Added Wed Dec 2 in the evening: first emails today, Thu Dec 3.
    ...pushed("2026-12-03T01:00:00Z", 15),
    { slot: "reserve", pushed_at: null },
  ];
  const week = weekAhead({ today: "2026-12-03", launchDay: "2026-11-27", sendStartDay: null, settings, followups: 1, contacts, queued: 20, nextPushDay: "2026-12-04" });
  assert.equal(week.length, 7);
  assert.deepEqual(week.map((d) => d.sending), [true, true, false, false, true, true, true]);
  // Today: what is loaded, nothing added.
  assert.deepEqual([week[0].firsts, week[0].loaded, week[0].followups, week[0].cap], [15, 15, 0, 15]);
  // Friday: 13 follow-ups (the bounced contact gets none), so 2 new investors from the line.
  assert.deepEqual([week[1].firsts, week[1].loaded, week[1].followups], [2, 0, 13]);
  assert.equal(week[2].cap, 0);
  // Monday takes 15 of the 18 left, Tuesday the last 3.
  assert.equal(week[4].firsts, 15);
  assert.equal(week[5].firsts, 3);
  assert.equal(week[6].firsts, 0);
  // Nothing goes out before the campaign's start day.
  const held = weekAhead({ today: "2026-12-03", launchDay: "2026-12-01", sendStartDay: "2026-12-04", settings, followups: 1, contacts: pushed("2026-12-01T15:00:00Z", 15), queued: 100, nextPushDay: "2026-12-04" });
  assert.deepEqual([held[0].firsts, held[0].sending, held[0].before, held[1].firsts], [0, false, true, 15]);
  // After this evening's push ran (the next one fills Monday), Friday keeps what it has: no more are added to it.
  const pushedFri = weekAhead({ today: "2026-12-03", launchDay: "2026-11-27", sendStartDay: null, settings, followups: 1, contacts: pushed("2026-12-04T01:00:00Z", 5), queued: 50, nextPushDay: "2026-12-07" });
  assert.deepEqual([pushedFri[1].firsts, pushedFri[1].loaded, pushedFri[4].firsts], [5, 5, 15]);
  const xmas = weekAhead({ today: "2026-12-24", launchDay: "2026-11-27", sendStartDay: null, settings, followups: 1, contacts: [], queued: 0, nextPushDay: "2026-12-28" });
  assert.equal(xmas[1].sending, false);
  assert.ok(xmas[1].holiday);
  // The starting pace is 10 sending days of 15, then 30 (here counted from the launch day, Fri 27 Nov, as no paceStart is given).
  const ramp = weekAhead({ today: "2026-12-09", launchDay: "2026-11-27", sendStartDay: null, settings, followups: 1, contacts: [], queued: 0, nextPushDay: "2026-12-10" });
  assert.deepEqual(ramp.filter((d) => d.sending).map((d) => d.cap), [15, 15, 30, 30, 30]);
});

test("schedule: an empty sending day while investors wait is a watch", () => {
  const day = (d: string, firsts: number, followups: number, sending = true) => ({ day: d, sending, holiday: null, cap: sending ? 15 : 0, firsts, loaded: firsts, followups });
  const full = [day("2026-12-03", 15, 0), day("2026-12-04", 2, 13), day("2026-12-05", 0, 0, false)];
  assert.equal(scheduleCell({ week: full, paused: false, remaining: 100 }).state, "ok");
  assert.equal(scheduleCell({ week: [...full, day("2026-12-07", 0, 0)], paused: false, remaining: 100 }).state, "watch");
  assert.equal(scheduleCell({ week: [day("2026-12-07", 0, 0)], paused: false, remaining: 0 }).state, "na");
  assert.equal(scheduleCell({ week: full, paused: true, remaining: 100 }).state, "problem");
});

test("copy: confirmed is green; open or unwritten funds are a watch", () => {
  assert.equal(copyCell({ status: "confirmed", version: 2, unwritten: 0 }).state, "ok");
  assert.equal(copyCell({ status: "with_client", version: 2, unwritten: 0 }).state, "watch");
  assert.equal(copyCell({ status: "confirmed", version: 2, unwritten: 3 }).state, "watch");
  assert.equal(copyCell({ status: null, version: null, unwritten: 0 }).state, "na");
});

test("the row is its worst check; not-due and too-early never count", () => {
  assert.deepEqual(overall(cells()), { state: "ok", note: "All good." });
  const pending: Cell = { state: "pending", value: "Tonight", detail: "later" };
  const na: Cell = { state: "na", value: "", detail: "early" };
  assert.equal(overall(cells({ nextBatch: pending, bounce: na })).state, "ok");
  const watch: Cell = { state: "watch", value: "4.7%", detail: "Bounce is up." };
  const problem: Cell = { state: "problem", value: "Paused", detail: "It is paused." };
  assert.equal(overall(cells({ bounce: watch })).state, "watch");
  const both = overall(cells({ bounce: watch, running: problem }));
  assert.equal(both.state, "problem");
  assert.ok(both.note.startsWith("It is paused."));
  assert.deepEqual(
    bySeverity([
      { state: "ok" as const, company: "B" },
      { state: "problem" as const, company: "Z" },
      { state: "watch" as const, company: "C" },
      { state: "ok" as const, company: "A" },
    ]).map((r) => r.company),
    ["Z", "C", "A", "B"],
  );
  assert.deepEqual(attentionFor({ company: "X", cells: cells({ bounce: watch, running: problem }) }).map((i) => i.level), ["now", "watch"]);
});

test("coming up: the step-up, crowded follow-up days and holidays", () => {
  const day = (d: string, cap: number, firsts: number, followups: number, holiday: string | null = null) => ({ day: d, sending: cap > 0, holiday, cap, firsts, loaded: firsts, followups });
  const items = comingUp({
    company: "Dayroom Labs",
    remaining: 400,
    week: [day("2026-12-09", 15, 1, 14), day("2026-12-10", 15, 0, 15), day("2026-12-11", 30, 30, 0), day("2026-12-12", 0, 0, 0)],
  });
  assert.equal(items.length, 2);
  assert.match(items[0].what, /steps up from 15 to 30/);
  assert.match(items[1].what, /Follow-ups take most of Thu, Dec 10/);
  const holiday = comingUp({ company: "X", remaining: 0, week: [day("2026-12-24", 15, 0, 5), day("2026-12-25", 0, 0, 0, "Christmas Day")] });
  assert.equal(holiday.length, 1);
  assert.match(holiday[0].what, /Christmas Day/);
});

test("jobs: failed or not run for a day is a problem", () => {
  const run = (hours: number, okRun: boolean | null = true) => ({ job: "presend", label: "The nightly check", startedAt: new Date(NOW - hours * 3_600_000).toISOString(), ok: okRun });
  assert.equal(jobCell(run(5), NOW).state, "ok");
  assert.equal(jobCell(run(5, false), NOW).state, "problem");
  assert.equal(jobCell(run(30), NOW).state, "problem");
  assert.equal(jobCell({ ...run(60), staleMs: 74 * 3_600_000 }, NOW).state, "ok");
  assert.equal(jobCell({ job: "x", label: "X", startedAt: null, ok: null }, NOW).state, "watch");
  // Started, no result: still running for a few minutes, then it never finished.
  assert.equal(jobCell(run(0.1, null), NOW).state, "ok");
  assert.equal(jobCell(run(2, null), NOW).state, "problem");
});

test("clearing: a cleared line leaves the list and the headline, and returns when its condition changes", () => {
  const watch: Cell = { state: "watch", value: "4.7%", detail: "Bounce is up." };
  const problem: Cell = { state: "problem", value: "Paused", detail: "It is paused." };
  const dex = attentionFor({ id: "c1", company: "Dex", cells: cells({ running: problem, bounce: watch }) });
  const acme = attentionFor({ id: "c2", company: "Acme", cells: cells({ replies: watch }) });
  const soon = comingUp({ id: "c1", company: "Dex", remaining: 0, week: [{ day: "2026-12-25", sending: false, holiday: "Christmas Day", cap: 0, firsts: 0, loaded: 0, followups: 0 }] });
  const items = [...dex, ...acme, ...soon];
  assert.deepEqual(items.map((i) => i.key), ["c1:running:problem", "c1:bounce:watch", "c2:replies:watch", "c1:holiday:2026-12-25"]);

  // Nothing cleared: one client with a problem, one more to watch (Dex's watch is the same client).
  const none = splitAttention(items, new Set());
  assert.equal(attentionVerdict({ ...none, live: 2 }), "1 problem needs you now.");

  // The problem cleared: it is off the list and out of the count; both watches remain.
  const one = splitAttention(items, new Set(["c1:running:problem"]));
  assert.deepEqual(one.open.map((i) => i.key), ["c1:bounce:watch", "c2:replies:watch", "c1:holiday:2026-12-25"]);
  assert.equal(attentionVerdict({ ...one, live: 2 }), "Nothing new needs you. 2 to watch.");

  // Everything cleared.
  const all = splitAttention(items, new Set(items.map((i) => i.key)));
  assert.equal(all.open.length, 0);
  assert.equal(attentionVerdict({ ...all, live: 2 }), "Nothing new needs you.");

  // Only a "coming up" line cleared: the headline is as if nothing was.
  assert.equal(attentionVerdict({ ...splitAttention(soon, new Set(soon.map((i) => i.key))), live: 2 }), "All 2 campaigns are running. Nothing to look at.");
  assert.equal(attentionVerdict({ open: [], cleared: [], live: 0 }), "No campaign is live.");

  // A watch that became a problem has a new key, so the cleared watch doesn't hide it; the old key is forgotten.
  const worse = attentionFor({ id: "c1", company: "Dex", cells: cells({ bounce: problem }) });
  assert.equal(splitAttention(worse, new Set(["c1:bounce:watch"])).open.length, 1);
  assert.deepEqual(staleClearedKeys(["c1:bounce:watch", "c1:bounce:problem"], worse), ["c1:bounce:watch"]);
});
