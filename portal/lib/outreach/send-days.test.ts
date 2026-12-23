import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_LIVE_SETTINGS,
  addDays,
  isPaceDay,
  isWeekendDay,
  isSendDay,
  nthSendingDay,
  paceCap,
  paceWeek,
  paceWeekOf,
  planGate,
  sendDayHolds,
  sendingDayFrom,
  sendingDayNumber,
  sendingPlan,
  softLaunchHint,
  withChoices,
  type LiveSettings,
  type PacedContact,
  type SendDayHolds,
} from "./live.ts";
import { commitment, goLiveFrom, softLaunchProgress } from "./soft-launch.ts";
import { weekAhead } from "./war-room.ts";
import { federalHolidayOn } from "./holidays.ts";
import { upcomingDays } from "./presend.ts";
import { dayPlan } from "./daily-check.ts";
import { weekPlan } from "./readiness.ts";

// The Soft Launch counts Send Days (CEO, 2026-12-10): "only days we are sending; client can say I
// don't want to send this upcoming Monday, so it is not a Send Day." Past days count when the client
// meant to send and the campaign sent; today (before the window closes) and later days count unless
// held (a Weekly Readiness day turned off, a pause or stop, a holiday pause). A client with no held
// day gets exactly the numbers it had before (the calendar rule), on every screen.

const HELD: LiveSettings = { ...DEFAULT_LIVE_SETTINGS };
/** Eastern noon / 6 pm (after the 5 pm window) on a December day (EST, UTC-5). */
const noon = (day: string) => Date.parse(`${day}T17:00:00Z`);
const evening = (day: string) => Date.parse(`${day}T23:00:00Z`);
const at = (day: string) => `${day}T15:00:00Z`;

/** Every pace day from `start` up to `through` (inclusive) as sent. */
function sentEvery(start: string, through: string, skip: string[] = []) {
  const out: string[] = [];
  for (let d = start; d <= through; d = addDays(d, 1)) if (isPaceDay(d) && !skip.includes(d)) out.push(at(d));
  return out;
}

/** A client's holds at `now` with every pace day sent (none held), unless told otherwise. */
function holdsAt(input: { start: string; now: number; settings?: LiveSettings; skip?: string[]; choices?: Record<string, boolean>; pausedAt?: string | null; holidayPausedAt?: string | null; sentAt?: string[] | null }): SendDayHolds {
  const settings = input.settings ?? HELD;
  const today = new Date(input.now - 5 * 3_600_000).toISOString().slice(0, 10);
  const closed = input.now >= Date.parse(`${today}T22:00:00Z`);
  const through = closed ? today : addDays(today, -1);
  return sendDayHolds({
    now: input.now,
    settings,
    pausedAt: input.pausedAt ?? null,
    holidayPausedAt: input.holidayPausedAt ?? null,
    choices: new Map(Object.entries(input.choices ?? {})),
    sentAt: input.sentAt === undefined ? sentEvery(input.start, through, input.skip) : input.sentAt,
    complete: true,
  });
}

// Production today: Argentl (first sending day Wed 2 Dec), Dex World (Thu 3 Dec); Aegis360's start isn't
// in the code, so two more starts around it (Mon 7 Dec, and a Thanksgiving-week one, Mon 23 Nov).
const STARTS = ["2026-12-02", "2026-12-03", "2026-12-07", "2026-11-23"];
const NOWS = [noon("2026-12-10"), evening("2026-12-10"), noon("2026-12-12"), evening("2026-12-18"), noon("2026-12-24")];
const SETTINGS: LiveSettings[] = [HELD, { ...HELD, full_pace_from: "2026-12-16" }, { ...HELD, full_pace_from: "2000-01-01" }, { ...HELD, ramp: [10, 15, 20] }];

test("no held day: every number equals the calendar rule's (the output before Send Days), day by day", () => {
  for (const start of STARTS) {
    for (const now of NOWS) {
      for (const settings of SETTINGS) {
        const holds = holdsAt({ start, now, settings });
        for (let d = addDays(start, -3); d <= addDays(start, 70); d = addDays(d, 1)) {
          if (d >= start) assert.equal(isSendDay(d, holds), isPaceDay(d), `${start} ${d}`);
          assert.equal(sendingDayNumber(start, d, holds), sendingDayNumber(start, d), `number ${start} ${d}`);
          assert.equal(paceWeek(start, d, settings, holds), paceWeek(start, d, settings), `week ${start} ${d}`);
          assert.equal(paceCap(settings, start, d, holds), paceCap(settings, start, d), `cap ${start} ${d}`);
          assert.equal(softLaunchHint(settings, start, d, holds), softLaunchHint(settings, start, d), `hint ${start} ${d}`);
          if (d >= start) assert.equal(sendingDayFrom(d, holds), sendingDayFrom(d), `from ${d}`);
        }
        for (let n = 1; n <= 40; n += 1) assert.equal(nthSendingDay(start, n, holds), nthSendingDay(start, n), `nth ${start} ${n}`);
        const today = holds.today;
        assert.deepEqual(planGate(start, settings, today, holds), planGate(start, settings, today));
        assert.equal(goLiveFrom(start, settings, now, holds), goLiveFrom(start, settings, now));
        for (const todayDone of [true, false]) {
          assert.deepEqual(softLaunchProgress({ start, today, todayDone, settings, holds }), softLaunchProgress({ start, today, todayDone, settings }));
        }
        for (let c = 0; c <= 12; c += 1) assert.equal(commitment(settings, start, c, holds), commitment(settings, start, c));
        assert.equal(paceWeekOf({ live_at: `${addDays(start, -1)}T20:00:00Z`, send_start_day: start }, settings, addDays(today, 1), holds), paceWeekOf({ live_at: `${addDays(start, -1)}T20:00:00Z`, send_start_day: start }, settings, addDays(today, 1)));
        for (const total of [0, 40, 400, 2000]) {
          assert.deepEqual(
            sendingPlan({ total, settings, launchDay: start, today, followups: 2, holds }),
            sendingPlan({ total, settings, launchDay: start, today, followups: 2 }),
            `plan ${start} ${total}`,
          );
        }
      }
    }
  }
});

/**
 * Contacts loaded on each Send Day so far, for the week-ahead views. A past day's first emails went
 * out (first_sent_at, as the webhook records it): a lead with no send on record since its push is
 * one still waiting in Instantly (live.ts RoomCarry.waiting), which is a held day's case, not this one.
 */
function contacts(start: string, through: string, sentToday = false): PacedContact[] {
  const out: PacedContact[] = [];
  for (let d = start; d <= through; d = addDays(d, 1)) {
    if (!isPaceDay(d)) continue;
    for (let i = 0; i < 5; i += 1) out.push({ slot: "active", pushed_at: `${addDays(d, -1)}T01:00:00Z`, planned_send_day: d, ...(d < through || sentToday ? { first_sent_at: `${d}T15:00:00Z` } : {}) });
  }
  return out;
}

test("no held day: the week ahead (War Room, Weekly Readiness), the Next 5 Sending Days and the Daily Check are unchanged", () => {
  for (const start of STARTS) {
    for (const now of NOWS) {
      for (const settings of SETTINGS) {
        const holds = holdsAt({ start, now, settings });
        const today = holds.today;
        const list = contacts(start, today, holds.windowClosed);
        const base = { today, launchDay: start, paceStart: start, sendStartDay: start, settings, followups: 2, contacts: list, queued: 50, nextPushDay: sendingDayFrom(addDays(today, 1)) };
        // Identical up to a federal holiday. From the holiday on, the holds know what the calendar
        // alone can't: the follow-ups due that day wait in Instantly and go on the next Send Day
        // (tested below: "a holiday's follow-ups go on the next Send Day").
        const holidayIn = (from: string, to: string) => {
          for (let d = from; d <= to; d = addDays(d, 1)) if (!isWeekendDay(d) && federalHolidayOn(d)) return d;
          return null;
        };
        const holiday = holidayIn(today, addDays(today, 6));
        const upTo = (week: ReturnType<typeof weekAhead>) => (holiday ? week.filter((d) => d.day < holiday) : week);
        assert.deepEqual(upTo(weekAhead({ ...base, holds })), upTo(weekAhead(base)));
        const plan = { weekStart: sendingDayFrom(addDays(today, 7 - new Date(`${today}T12:00:00Z`).getUTCDay() + 1)), launchDay: start, paceStart: start, sendStartDay: start, settings, followups: 2, contacts: list, waiting: 60, nextPushDay: base.nextPushDay };
        if (!holidayIn(today, addDays(plan.weekStart, 4))) assert.deepEqual(weekPlan({ ...plan, holds }), weekPlan(plan));
        const queue = list.map((c, i) => ({ ...c, id: String(i), fund_name: `F${i}`, firm_id: `f${i}`, tier: 1, wave: 1, position: i, status: "approved", approved_at: "2026-11-01", person: { email: `a${i}@x.vc` } })) as never[];
        const up = { settings, today, liveDay: start, paceStart: start, wave2Released: true, followupsPerContact: 2 };
        assert.deepEqual(upcomingDays(queue, { ...up, holds }), upcomingDays(queue, up));
        for (let d = start; d <= addDays(today, 3); d = addDays(d, 1)) {
          const input = { contacts: [], day: d, settings, followups: 2, sendStartDay: start, paceStart: start };
          assert.deepEqual(dayPlan({ ...input, holds }), dayPlan(input));
        }
      }
    }
  }
});

test("a held Monday inside days 1–10 (Weekly Readiness turned it off): day 10 moves one Send Day later", () => {
  // Argentl: Wed 2 Dec. Calendar: day 10 is Tue 15 Dec, full pace (if approved) from Wed 16.
  const start = "2026-12-02";
  assert.equal(nthSendingDay(start, 10), "2026-12-15");
  const holds = holdsAt({ start, now: noon("2026-12-10"), choices: { "2026-12-14": false } });
  assert.equal(isSendDay("2026-12-14", holds), false);
  assert.equal(nthSendingDay(start, 10, holds), "2026-12-16");
  assert.equal(nthSendingDay(start, 11, holds), "2026-12-17");
  assert.equal(sendingDayNumber(start, "2026-12-15", holds), 9);
  assert.equal(softLaunchHint(HELD, start, "2026-12-15", holds), "Soft Launch · day 9 of 10");
  assert.equal(softLaunchHint(HELD, start, "2026-12-16", holds), "Soft Launch · day 10 of 10");
  // Approved long before: 30 only from Send Day 11 (Thu 17), not Wed 16.
  const approved = { ...HELD, full_pace_from: "2000-01-01" };
  assert.equal(paceCap(approved, start, "2026-12-16"), 30);
  assert.equal(paceCap(approved, start, "2026-12-16", holds), 15);
  assert.equal(paceCap(approved, start, "2026-12-17", holds), 30);
  // The plan's week 2 ends on day 10, one day later; the gate's forecast follows.
  const plan = sendingPlan({ total: 400, settings: HELD, launchDay: start, today: holds.today, followups: 2, holds });
  assert.deepEqual([plan[1].start, plan[1].end], ["2026-12-09", "2026-12-16"]);
  assert.equal(plan[2].start, "2026-12-17");
  assert.deepEqual(planGate(start, HELD, holds.today, holds), { full_pace_from: "2026-12-17", assumed: true });
  // Where the client stands, and the Soft Launch tab's last day.
  const p = softLaunchProgress({ start, today: holds.today, todayDone: false, settings: HELD, holds });
  assert.equal(p.today, 7);
  assert.equal(p.lastDay, "2026-12-16");
  assert.equal(p.clientEmailUntil, "2026-12-23");
});

test("a held Monday in the past: not counted (no sends that day, and the choice says so)", () => {
  // Dex World: Thu 3 Dec; Mon 7 Dec held. Thursday 10 Dec after the window: day 5, not 6.
  const start = "2026-12-03";
  const holds = holdsAt({ start, now: evening("2026-12-10"), choices: { "2026-12-07": false }, skip: ["2026-12-07"] });
  assert.equal(sendingDayNumber(start, "2026-12-10"), 6);
  assert.equal(sendingDayNumber(start, "2026-12-10", holds), 5);
  // A past day with no sends doesn't count even without a recorded choice (a pause since lifted).
  const lifted = holdsAt({ start, now: evening("2026-12-10"), skip: ["2026-12-07"] });
  assert.equal(sendingDayNumber(start, "2026-12-10", lifted), 5);
  // ...and a day turned off that sent anyway doesn't count either (the client didn't mean to send).
  const sentAnyway = holdsAt({ start, now: evening("2026-12-10"), choices: { "2026-12-07": false } });
  assert.equal(sendingDayNumber(start, "2026-12-10", sentAnyway), 5);
});

test("a held day after Go Live is approved: full pace waits for Send Day 11 whatever day was stored", () => {
  // Argentl approved on Thu 10 Dec at noon: full pace from Wed 16 (day 11), stored.
  const start = "2026-12-02";
  const before = holdsAt({ start, now: noon("2026-12-10") });
  assert.equal(goLiveFrom(start, HELD, noon("2026-12-10"), before), "2026-12-16");
  const approved = { ...HELD, full_pace_from: "2026-12-16" };
  // Later the client turns Mon 14 off: day 11 is now Thu 17. Wed 16 stays at 15 although it is stored.
  const held = holdsAt({ start, now: noon("2026-12-11"), choices: { "2026-12-14": false } });
  assert.equal(paceCap(approved, start, "2026-12-15", held), 15);
  assert.equal(paceCap(approved, start, "2026-12-16", held), 15);
  assert.equal(paceCap(approved, start, "2026-12-17", held), 30);
  assert.equal(softLaunchHint(approved, start, "2026-12-16", held), "Soft Launch · day 10 of 10");
  assert.equal(softLaunchHint(approved, start, "2026-12-17", held), null);
  // A new approval now would give the later day.
  assert.equal(goLiveFrom(start, HELD, noon("2026-12-11"), held), "2026-12-17");
});

test("goLiveFrom skips a held day: the next Send Day after the approval, not the next weekday", () => {
  // Argentl, past day 10, approval Friday 18 Dec at noon: Monday 21 Dec, unless the client held it.
  const start = "2026-12-02";
  const free = holdsAt({ start, now: noon("2026-12-18") });
  assert.equal(goLiveFrom(start, HELD, noon("2026-12-18"), free), "2026-12-21");
  const held = holdsAt({ start, now: noon("2026-12-18"), choices: { "2026-12-21": false } });
  assert.equal(goLiveFrom(start, HELD, noon("2026-12-18"), held), "2026-12-22");
  // Christmas (Fri 25) isn't a Send Day: an approval on Thu 24 at noon goes to Mon 28.
  assert.equal(goLiveFrom(start, HELD, noon("2026-12-24"), holdsAt({ start, now: noon("2026-12-24") })), "2026-12-28");
});

test("a holiday pause: the day paused for isn't a Send Day; a holiday the client turned on is", () => {
  const start = "2026-12-02";
  // Paused for today (a day Weekly Readiness turned off, by the holiday guard this morning).
  const paused = holdsAt({ start, now: noon("2026-12-10"), holidayPausedAt: "2026-12-10T10:00:00Z", choices: { "2026-12-10": false } });
  assert.equal(isSendDay("2026-12-10", paused), false);
  // A holiday pause left over from yesterday doesn't hold today (the guard restarts it this morning).
  const stale = holdsAt({ start, now: noon("2026-12-10"), holidayPausedAt: "2026-12-09T10:00:00Z" });
  assert.equal(isSendDay("2026-12-10", stale), true);
  // Christmas: not a Send Day; turned on for this client: one (it sends, at its pace).
  const xmas = holdsAt({ start, now: noon("2026-12-21") });
  assert.equal(isSendDay("2026-12-25", xmas), false);
  const on = holdsAt({ start, now: noon("2026-12-21"), choices: { "2026-12-25": true } });
  assert.equal(isSendDay("2026-12-25", on), true);
  assert.equal(sendingDayNumber(start, "2026-12-25", on), sendingDayNumber(start, "2026-12-25", xmas) + 1);
});

test("a paused (or stopped) campaign: today isn't a Send Day; later days are forecast; once past, only sends count", () => {
  const start = "2026-12-02";
  const paused = holdsAt({ start, now: noon("2026-12-10"), pausedAt: "2026-12-09T23:00:00Z" });
  assert.equal(isSendDay("2026-12-10", paused), false);
  assert.equal(isSendDay("2026-12-11", paused), true);
  assert.equal(sendingDayNumber(start, "2026-12-10", paused), 6);
  assert.equal(nthSendingDay(start, 10, paused), "2026-12-16");
  // Paused all of Thu 10 and Fri 11, restarted Monday: those two days never count.
  const after = holdsAt({ start, now: noon("2026-12-14"), skip: ["2026-12-10", "2026-12-11"] });
  assert.equal(sendingDayNumber(start, "2026-12-14", after), 7);
  assert.equal(nthSendingDay(start, 10, after), "2026-12-17");
  // The cap a paused client would get tomorrow (the evening push skips paused clients anyway) is still 15.
  assert.equal(paceCap({ ...HELD, full_pace_from: "2000-01-01" }, start, "2026-12-15", paused), 15);
});

test("today before and after the sending window closes", () => {
  const start = "2026-12-02";
  // Before 5 pm: today counts unless held (nothing sent yet is normal).
  const morning = holdsAt({ start, now: noon("2026-12-10"), sentAt: sentEvery(start, "2026-12-09") });
  assert.equal(isSendDay("2026-12-10", morning), true);
  assert.equal(sendingDayNumber(start, "2026-12-10", morning), 7);
  // After 5 pm with nothing sent (a technical failure, a pause and restart): it doesn't count.
  const late = holdsAt({ start, now: evening("2026-12-10"), sentAt: sentEvery(start, "2026-12-09") });
  assert.equal(late.windowClosed, true);
  assert.equal(isSendDay("2026-12-10", late), false);
  assert.equal(sendingDayNumber(start, "2026-12-11", late), 7);
  // After 5 pm with sends: it counts, and tomorrow's cap (the evening push) reads day 8.
  const sent = holdsAt({ start, now: evening("2026-12-10") });
  assert.equal(isSendDay("2026-12-10", sent), true);
  assert.equal(sendingDayNumber(start, "2026-12-11", sent), 8);
  // The Day done path (todayDone) on a day that sent: completed includes today.
  assert.equal(softLaunchProgress({ start, today: "2026-12-10", todayDone: true, settings: HELD, holds: sent }).completed, 7);
  assert.equal(softLaunchProgress({ start, today: "2026-12-10", todayDone: true, settings: HELD, holds: late }).completed, 6);
});

test("the sends unreadable: no past day counts, so the Soft Launch is never shorter and the pace never higher", () => {
  const start = "2026-12-02";
  const unread = holdsAt({ start, now: evening("2026-12-18"), sentAt: null });
  assert.equal(sendingDayNumber(start, "2026-12-18", unread), 0);
  // Not approved: the unreadable sends keep the client at 15, never higher than the calendar.
  for (let d = start; d <= "2027-01-31"; d = addDays(d, 1)) {
    assert.ok(sendingDayNumber(start, d, unread) <= sendingDayNumber(start, d), d);
    assert.ok(paceCap(HELD, start, d, unread) <= paceCap(HELD, start, d), d);
  }
});

test("the sends unreadable for an approved client: the calendar counts, so a read error never takes it back to 15", () => {
  const start = "2026-12-02";
  const approved = { ...HELD, full_pace_from: "2026-12-16" };
  const unread = holdsAt({ start, now: evening("2027-01-12"), sentAt: null });
  assert.equal(paceCap(approved, start, "2027-01-13"), 30);
  assert.equal(paceCap(approved, start, "2027-01-13", unread), 30);
  // Before the approved day it still holds at 15.
  assert.equal(paceCap(approved, start, "2026-12-15", unread), 15);
});

test("only a first page of sends read: trusted up to the day before its last day, later days as forecast", () => {
  const holds = sendDayHolds({ now: noon("2026-12-10"), settings: HELD, sentAt: [at("2026-12-02"), at("2026-12-04")], complete: false });
  assert.equal(holds.sentThrough, "2026-12-03");
  assert.equal(isSendDay("2026-12-02", holds), true);
  assert.equal(isSendDay("2026-12-03", holds), false);
  // After the last day fully read: judged as planned (a long history only, well past the Soft Launch).
  assert.equal(isSendDay("2026-12-07", holds), true);
});

test("Weekly Readiness: the week's choices on top of the stored ones", () => {
  const holds = holdsAt({ start: "2026-12-02", now: noon("2026-12-10"), choices: { "2026-12-14": false } });
  const week = withChoices(holds, { "2026-12-15": false });
  assert.equal(isSendDay("2026-12-14", week), false);
  assert.equal(isSendDay("2026-12-15", week), false);
  assert.equal(withChoices(holds, undefined), holds);
  assert.equal(nthSendingDay("2026-12-02", 10, week), "2026-12-17");
});

test("speed: a long plan with holds stays one pass (no walk per day)", () => {
  const start = "2026-12-02";
  const settings = { ...HELD, full_pace_from: "2026-12-16" };
  const t0 = performance.now();
  for (let i = 0; i < 20; i += 1) {
    const holds = holdsAt({ start, now: noon("2026-12-10"), choices: { "2026-12-14": false } });
    sendingPlan({ total: 3000, settings, launchDay: start, today: holds.today, followups: 2, holds });
  }
  const per = (performance.now() - t0) / 20;
  assert.ok(per < 50, `sendingPlan with holds took ${per.toFixed(1)} ms`);
});

// A break (CEO, 2026-12-22): paused with a return day in the note ("Back Jan 4, 2027"). No day before
// the return day is a Send Day, so no forecast shows sending during the break.
const breakHolds = (now: number, backDay: string | null = "2027-01-04") =>
  sendDayHolds({ now, settings: HELD, pausedAt: "2026-12-18T23:56:00Z", backDay, sentAt: sentEvery("2026-12-02", "2026-12-18"), complete: true });

test("a break: no Send Day from today until the return day, then Send Days as usual", () => {
  const holds = breakHolds(noon("2026-12-22"));
  assert.equal(holds.pausedUntil, "2027-01-04");
  assert.equal(holds.pausedFrom, "2026-12-18");
  assert.equal(isSendDay("2026-12-18", holds), true, "the last day before the break sent");
  for (const d of ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-28", "2026-12-31", "2027-01-01"]) assert.equal(isSendDay(d, holds), false, d);
  assert.equal(isSendDay("2027-01-04", holds), true);
  assert.equal(sendingDayFrom("2026-12-22", holds), "2027-01-04");
  // 13 Send Days from Dec 2 to Dec 18: the 14th is the day back.
  assert.equal(sendingDayNumber("2026-12-02", "2026-12-18", holds), 13);
  assert.equal(nthSendingDay("2026-12-02", 14, holds), "2027-01-04");
});

test("a break: without a return day, or once it is reached, days are forecast as before", () => {
  const noDate = breakHolds(noon("2026-12-22"), null);
  assert.equal(noDate.pausedUntil, null);
  assert.equal(isSendDay("2026-12-22", noDate), false, "today is held by the pause");
  assert.equal(isSendDay("2026-12-23", noDate), true, "no date: forecast as a Send Day");
  const reached = breakHolds(noon("2027-01-04"));
  assert.equal(reached.pausedUntil, null, "the return day has come: the pause is an ordinary one (still held today until resumed)");
  assert.equal(isSendDay("2027-01-05", reached), true);
  const running = sendDayHolds({ now: noon("2026-12-22"), settings: HELD, backDay: "2027-01-04", sentAt: sentEvery("2026-12-02", "2026-12-21"), complete: true });
  assert.equal(running.pausedUntil, null, "not paused: a return day means nothing");
  assert.equal(isSendDay("2026-12-23", running), true);
});

test("a break: the sending plan has no week inside it and picks up on the return day", () => {
  const holds = breakHolds(noon("2026-12-22"));
  const plan = sendingPlan({ total: 400, settings: { ...HELD, full_pace_from: "2026-12-16" }, launchDay: "2026-12-02", today: "2026-12-22", followups: 2, holds });
  const inBreak = (d: string) => d > "2026-12-18" && d < "2027-01-04";
  for (const w of plan) assert.ok(!inBreak(w.start) && !inBreak(w.end), `week ${w.week} ${w.start} to ${w.end}`);
  // Dec 2 to 18 is 13 Send Days: week 3 has 3 before the break and 2 after it.
  assert.equal(plan[2].start, "2026-12-16");
  assert.equal(plan[2].end, "2027-01-05");
  assert.equal(plan[2].status, "current");
  assert.equal(plan[3].start, "2027-01-06");
  // Without the return day the same plan runs straight through the holidays (the bug).
  const before = sendingPlan({ total: 400, settings: { ...HELD, full_pace_from: "2026-12-16" }, launchDay: "2026-12-02", today: "2026-12-22", followups: 2, holds: breakHolds(noon("2026-12-22"), null) });
  assert.ok(before.some((w) => inBreak(w.end)));
});
