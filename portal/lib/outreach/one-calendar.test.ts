import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_LIVE_SETTINGS,
  addDays,
  dayReasonText,
  dayStatus,
  heldByBreak,
  isPaceDay,
  isSendDay,
  isWeekendDay,
  newInvestorRoom,
  paceCap,
  roomCarry,
  sendDayHolds,
  type LiveSettings,
  type PacedContact,
  type SendDayHolds,
} from "./live.ts";
import { offDayFor } from "./holidays.ts";
import { forecastDays, sendingCell, weekAhead } from "./war-room.ts";
import { heldOn, sendsOn } from "./send-day-guard.ts";
import { weekPlan } from "./readiness.ts";

// One calendar function every sending view reads (CEO, 2026-12-22): live.ts dayStatus. A day sends
// or it doesn't, for one reason, and the War Room's week strip, This Week, Weekly Readiness and the
// Next Batch cell all show the same answer. The week strip no longer shows emails going out during a
// break: what the break held goes on the first days back, follow-ups first, within each day's cap.

const S: LiveSettings = { ...DEFAULT_LIVE_SETTINGS };
/** Eastern noon / 6 pm (after the 5 pm window) on a winter day (EST, UTC-5). */
const noon = (day: string) => Date.parse(`${day}T17:00:00Z`);
const evening = (day: string) => Date.parse(`${day}T23:00:00Z`);
const at = (day: string) => `${day}T15:00:00Z`;

function holds(input: { now: number; sent?: string[]; pausedAt?: string | null; backDay?: string | null; holidayPausedAt?: string | null; choices?: Record<string, boolean> }): SendDayHolds {
  return sendDayHolds({
    now: input.now,
    settings: S,
    pausedAt: input.pausedAt ?? null,
    backDay: input.backDay ?? null,
    holidayPausedAt: input.holidayPausedAt ?? null,
    choices: new Map(Object.entries(input.choices ?? {})),
    sentAt: (input.sent ?? []).map(at),
    complete: true,
  });
}

/** The rule isSendDay had before it read dayStatus, kept here word for word as the reference. */
function isSendDayBefore(day: string, h?: SendDayHolds | null): boolean {
  if (!h) return isPaceDay(day);
  if (isWeekendDay(day) || offDayFor(day, h.choices.get(day))) return false;
  const past = day < h.today || (day === h.today && h.windowClosed);
  if (past) {
    if (!h.sent) return false;
    if (h.sentThrough && day <= h.sentThrough) return h.sent.has(day);
    return true;
  }
  if (heldByBreak(day, h)) return false;
  return !(day === h.today && h.heldToday);
}

const pacedDays = (from: string, to: string, skip: string[] = []) => {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) if (isPaceDay(d) && !skip.includes(d)) out.push(d);
  return out;
};

test("isSendDay is dayStatus: the same answer as the rule before, for every kind of holds and every day", () => {
  const sent = pacedDays("2026-12-02", "2026-12-17", ["2026-12-08"]);
  const cases: (SendDayHolds | null)[] = [
    null,
    holds({ now: noon("2026-12-10"), sent }),
    holds({ now: evening("2026-12-10"), sent }),
    holds({ now: noon("2026-12-22"), sent, pausedAt: "2026-12-18T14:00:00Z", backDay: "2027-01-04" }),
    holds({ now: evening("2026-12-22"), sent, pausedAt: "2026-12-18T14:00:00Z", backDay: "2027-01-04" }),
    holds({ now: noon("2026-12-22"), sent, pausedAt: "2026-12-18T14:00:00Z" }),
    holds({ now: noon("2027-01-05"), sent, pausedAt: "2026-12-18T14:00:00Z", backDay: "2027-01-04" }),
    holds({ now: noon("2026-12-14"), sent, holidayPausedAt: "2026-12-14T10:00:00Z", choices: { "2026-12-14": false, "2026-12-25": true } }),
    { ...holds({ now: noon("2026-12-22"), sent }), sent: null, sentThrough: null },
    { ...holds({ now: noon("2026-12-22"), sent }), sentThrough: "2026-12-10" },
  ];
  for (const h of cases) {
    for (let d = "2026-11-20"; d <= "2027-01-20"; d = addDays(d, 1)) {
      assert.equal(isSendDay(d, h), isSendDayBefore(d, h), `${d} ${JSON.stringify(h && { ...h, sent: undefined, choices: undefined })}`);
      assert.equal(dayStatus(d, h).sends, isSendDayBefore(d, h));
    }
  }
});

test("dayStatus: one reason for a day that doesn't send", () => {
  const sent = pacedDays("2026-12-02", "2026-12-17", ["2026-12-08"]);
  const h = holds({ now: noon("2026-12-22"), sent, pausedAt: "2026-12-18T14:00:00Z", backDay: "2027-01-04", choices: { "2026-12-14": false, "2026-11-26": true } });
  const why = (day: string, startDay?: string) => dayStatus(day, h, { startDay }).reason;
  assert.equal(why("2026-12-19"), "weekend");
  assert.equal(why("2026-12-25"), "holiday");
  assert.equal(dayReasonText(dayStatus("2026-12-25", h)), "Christmas Day");
  assert.equal(why("2026-12-14"), "off");
  assert.equal(why("2026-12-01", "2026-12-02"), "before-start");
  // Inside the break: today and every weekday up to the day before the return day.
  for (const d of ["2026-12-22", "2026-12-23", "2026-12-28", "2026-12-31"]) assert.equal(why(d), "break", d);
  assert.equal(dayStatus("2026-12-23", h).backDay, "2027-01-04");
  assert.equal(dayReasonText(dayStatus("2026-12-23", h)), "On a break until Mon, Jan 4");
  // New Year's Day is a holiday first (it would not send with no break either).
  assert.equal(why("2027-01-01"), "holiday");
  assert.equal(why("2027-01-04"), null);
  assert.equal(dayStatus("2027-01-04", h).planned, true);
  // A past day the client meant to send: planned; not a Send Day if nothing went out.
  const failed = dayStatus("2026-12-08", h);
  assert.deepEqual([failed.planned, failed.sends, failed.reason], [true, false, "no-sends"]);
  const fine = dayStatus("2026-12-09", h);
  assert.deepEqual([fine.planned, fine.sends, fine.reason], [true, true, null]);
  // A holiday the client turned on sends, and still carries the holiday's name.
  const on = dayStatus("2026-11-26", holds({ now: noon("2026-11-24"), choices: { "2026-11-26": true } }));
  assert.deepEqual([on.planned, on.reason, on.holiday], [true, null, "Thanksgiving Day"]);
  // Paused with no return day: only today is held; later days are forecast as sending.
  const open = holds({ now: noon("2026-12-22"), sent, pausedAt: "2026-12-18T14:00:00Z" });
  assert.equal(dayStatus("2026-12-22", open).reason, "paused");
  assert.equal(dayStatus("2026-12-23", open).reason, null);
  // A page's unsaved edit beats the saved choice.
  assert.equal(dayStatus("2026-12-14", holds({ now: noon("2026-12-10"), choices: { "2026-12-14": false } }), { choice: true }).planned, true);
  // No holds: the calendar alone.
  assert.equal(dayStatus("2026-12-23").planned, true);
  assert.equal(dayStatus("2026-12-25").reason, "holiday");
});

/** A contact whose emails went as the record says. */
const contact = (c: Partial<PacedContact> & { day: string }): PacedContact => ({ slot: "active", pushed_at: `${addDays(c.day, -1)}T01:00:00Z`, planned_send_day: c.day, ...c });

/** A client on the holiday break: paused Fri Dec 18, back Mon Jan 4. */
function onBreak() {
  const sent = pacedDays("2026-12-02", "2026-12-17");
  const contacts: PacedContact[] = [];
  // 6 loaded for Dec 18 the evening before and never emailed.
  for (let i = 0; i < 6; i += 1) contacts.push(contact({ day: "2026-12-18" }));
  // 20 emailed Dec 14: their first follow-up came due Mon Dec 21, inside the break.
  for (let i = 0; i < 20; i += 1) contacts.push(contact({ day: "2026-12-14", first_sent_at: at("2026-12-14"), sent_at: at("2026-12-14"), last_step: 1 }));
  // 4 emailed Dec 3, first follow-up went Dec 10: the second came due Dec 17 and went (a day that sent).
  for (let i = 0; i < 4; i += 1) contacts.push(contact({ day: "2026-12-03", first_sent_at: at("2026-12-03"), sent_at: at("2026-12-17"), last_step: 3 }));
  // 3 emailed Dec 15: follow-up due Tue Dec 22 (the break); one of them replied.
  for (let i = 0; i < 3; i += 1) contacts.push(contact({ day: "2026-12-15", first_sent_at: at("2026-12-15"), sent_at: at("2026-12-15"), last_step: 1, ...(i === 0 ? { replied_at: at("2026-12-16") } : {}) }));
  const base = { launchDay: "2026-12-02", paceStart: "2026-12-02", sendStartDay: "2026-12-02", settings: S, followups: 2, contacts, queued: 40 };
  const paused = { sent, pausedAt: "2026-12-18T14:00:00Z", backDay: "2027-01-04" };
  return { base, paused, contacts };
}

test("the week strip on a break: no day sends and nothing is shown as due until the return day", () => {
  const { base, paused } = onBreak();
  const h = holds({ now: noon("2026-12-22"), ...paused });
  const week = weekAhead({ ...base, today: "2026-12-22", nextPushDay: "2026-12-23", holds: h });
  assert.deepEqual(week.map((d) => d.sending), [false, false, false, false, false, false, false]);
  assert.deepEqual(week.map((d) => d.reason), ["break", "break", "break", "holiday", "weekend", "weekend", "break"]);
  assert.equal(week.reduce((n, d) => n + d.firsts + d.followups, 0), 0);
  // Before: the calendar alone showed the 22 follow-ups going out on Dec 22 and 23.
  const before = weekAhead({ ...base, today: "2026-12-22", nextPushDay: "2026-12-23" });
  assert.equal(before[0].followups + before[1].followups > 0, true);
});

test("the first days back: what the break held goes first, follow-ups before leads, within each day's cap; new investors only in the room left", () => {
  const { base, paused, contacts } = onBreak();
  const h = holds({ now: noon("2026-12-30"), ...paused });
  const days = forecastDays({ ...base, today: "2026-12-30", nextPushDay: "2026-12-31", holds: h, count: 9 });
  const by = new Map(days.map((d) => [d.day, d]));
  assert.equal(by.get("2026-12-31")!.reason, "break");
  assert.equal(by.get("2027-01-01")!.reason, "holiday");
  // Mon Jan 4, cap 15 (day 13 at Soft Launch pace until approved): the 22 held follow-ups first, 15 of them.
  const cap = paceCap(S, "2026-12-02", "2027-01-04", h);
  assert.equal(cap, 15);
  assert.deepEqual([by.get("2027-01-04")!.followups, by.get("2027-01-04")!.loaded, by.get("2027-01-04")!.firsts], [15, 0, 0]);
  // Tue Jan 5: the other 7 follow-ups, then the 6 leads never emailed, then 2 new investors.
  assert.deepEqual([by.get("2027-01-05")!.followups, by.get("2027-01-05")!.loaded, by.get("2027-01-05")!.firsts], [7, 6, 8]);
  // Wed Jan 6: nothing waits; a full day of new investors.
  assert.deepEqual([by.get("2027-01-06")!.followups, by.get("2027-01-06")!.loaded, by.get("2027-01-06")!.firsts], [0, 0, 15]);
  // The replied contact's follow-up never shows; the finished sequences neither.
  assert.equal(days.reduce((n, d) => n + d.followups, 0), 22);

  // The evening before the return day, the push finds no room for Jan 4: the strip says the same.
  const eve = holds({ now: evening("2027-01-03"), ...paused });
  const room = newInvestorRoom(contacts, "2027-01-04", S, 15, 2, "2026-12-02", false, roomCarry(eve, "2027-01-04"));
  assert.equal(room, 0);
  const strip = weekAhead({ ...base, today: "2027-01-03", nextPushDay: "2027-01-04", holds: eve });
  assert.equal(Math.max(0, strip[1].cap - strip[1].followups - strip[1].loaded), room);
});

test("the next follow-up is counted from the day the held one really goes", () => {
  const sent = pacedDays("2026-12-02", "2026-12-17");
  // Emailed Dec 14 (first follow-up due Dec 21, inside the break): it goes Jan 4, the second 7 days later, Jan 11.
  const contacts = [contact({ day: "2026-12-14", first_sent_at: at("2026-12-14"), sent_at: at("2026-12-14"), last_step: 1 })];
  const h = holds({ now: noon("2026-12-30"), sent, pausedAt: "2026-12-18T14:00:00Z", backDay: "2027-01-04" });
  const days = forecastDays({ today: "2026-12-30", launchDay: "2026-12-02", paceStart: "2026-12-02", sendStartDay: "2026-12-02", settings: S, followups: 2, contacts, queued: 0, nextPushDay: "2026-12-31", holds: h, count: 14 });
  assert.deepEqual(days.filter((d) => d.followups > 0).map((d) => d.day), ["2027-01-04", "2027-01-11"]);
});

test("a holiday's follow-ups go on the next Send Day (they wait in Instantly), and take new investors' places there", () => {
  // 15 emailed Fri Dec 18 with one follow-up each: due Fri Dec 25, Christmas Day.
  const sent = pacedDays("2026-12-02", "2026-12-23");
  const contacts = Array.from({ length: 15 }, () => contact({ day: "2026-12-18", first_sent_at: at("2026-12-18"), sent_at: at("2026-12-18"), last_step: 1 }));
  const base = { today: "2026-12-24", launchDay: "2026-12-02", paceStart: "2026-12-02", sendStartDay: "2026-12-02", settings: S, followups: 1, contacts, queued: 60, nextPushDay: "2026-12-25" };
  const week = weekAhead({ ...base, holds: holds({ now: noon("2026-12-24"), sent }) });
  assert.deepEqual([week[1].day, week[1].sending, week[1].reason, week[1].followups], ["2026-12-25", false, "holiday", 0]);
  assert.deepEqual([week[4].day, week[4].followups, week[4].firsts], ["2026-12-28", 15, 0]);
  // Without the client's holds (a plan before launch): the calendar alone, as it always was.
  const plain = weekAhead(base);
  assert.deepEqual([plain[4].followups, plain[4].firsts], [0, 15]);
});

test("a day turned off (This Week): the strip, Weekly Readiness and the War Room's today cell read the choice", () => {
  const sent = pacedDays("2026-12-02", "2026-12-11");
  // 5 loaded for Mon Dec 14, which was then turned off.
  const contacts = Array.from({ length: 5 }, () => contact({ day: "2026-12-14" }));
  const h = holds({ now: noon("2026-12-14"), sent, choices: { "2026-12-14": false }, holidayPausedAt: "2026-12-14T10:00:00Z" });
  const base = { launchDay: "2026-12-02", paceStart: "2026-12-02", sendStartDay: "2026-12-02", settings: S, followups: 2, contacts, queued: 30 };
  const week = weekAhead({ ...base, today: "2026-12-14", nextPushDay: "2026-12-15", holds: h });
  assert.deepEqual([week[0].sending, week[0].reason, week[0].loaded], [false, "off", 0]);
  // The 5 go on Tuesday, before anyone new.
  assert.deepEqual([week[1].loaded, week[1].firsts], [5, 15]);
  // Weekly Readiness's plan for the week is the same strip.
  const plan = weekPlan({ ...base, weekStart: "2026-12-14", waiting: 30, nextPushDay: "2026-12-15", holds: h });
  assert.deepEqual([plan.days[0].sending, plan.days[1].loaded], [false, 5]);
  assert.equal(sendingCell({ weekday: true, holiday: null, off: true, paused: false, planned: 0, sent: 0, bounced: 0, unhandledBounces: 0, clock: "12:00", from: "09:00", to: "17:00", remaining: 30 }).value, "Off");
});

test("This Week: the checkbox is the choice; a break holds the day on top and says so", () => {
  const sent = pacedDays("2026-12-02", "2026-12-17");
  const h = holds({ now: noon("2026-12-22"), sent, pausedAt: "2026-12-18T14:00:00Z", backDay: "2027-01-04" });
  assert.equal(sendsOn("2026-12-23", undefined, "2026-12-02"), true);
  assert.equal(heldOn("2026-12-23", undefined, "2026-12-02", h), "On a break until Mon, Jan 4");
  assert.equal(heldOn("2027-01-04", undefined, "2026-12-02", h), null);
  assert.equal(heldOn("2026-12-17", undefined, "2026-12-02", h), null);
  // The rule before, for the checkbox: weekends, the start day, the choice, a holiday unless turned on.
  assert.equal(sendsOn("2026-12-19", true, null), false);
  assert.equal(sendsOn("2026-12-01", undefined, "2026-12-02"), false);
  assert.equal(sendsOn("2026-12-25", undefined, null), false);
  assert.equal(sendsOn("2026-12-25", true, null), true);
  assert.equal(sendsOn("2026-12-23", false, null), false);
});

test("a month ahead (the calendar): the new investors the forecast adds get their follow-ups too", () => {
  const h = holds({ now: noon("2026-12-02"), sent: [] });
  const base = { today: "2026-12-02", launchDay: "2026-12-02", paceStart: "2026-12-02", sendStartDay: "2026-12-02", settings: S, followups: 2, contacts: [], queued: 30, nextPushDay: "2026-12-03", holds: h, count: 21 };
  const month = forecastDays({ ...base, followNew: true });
  const by = new Map(month.map((d) => [d.day, d]));
  // 15 new on Thu Dec 3 and Fri Dec 4; their first follow-ups 7 days on, their second 14 days on.
  assert.deepEqual([by.get("2026-12-03")!.firsts, by.get("2026-12-04")!.firsts, by.get("2026-12-07")!.firsts], [15, 15, 0]);
  assert.deepEqual([by.get("2026-12-10")!.followups, by.get("2026-12-11")!.followups, by.get("2026-12-17")!.followups, by.get("2026-12-18")!.followups], [15, 15, 15, 15]);
  // The week strip keeps its numbers: no follow-ups for the ones it adds.
  assert.equal(forecastDays(base).reduce((n, d) => n + d.followups, 0), 0);
});

// From the review of this change.

test("after the window has closed: what didn't go today waits for tomorrow, and the strip's room is the push's", () => {
  const sent = pacedDays("2026-12-02", "2026-12-10");
  // 15 loaded for Thu Dec 10; only 5 went.
  const contacts = Array.from({ length: 15 }, (_, i) => contact({ day: "2026-12-10", ...(i < 5 ? { first_sent_at: at("2026-12-10"), sent_at: at("2026-12-10"), last_step: 1 } : {}) }));
  const h = holds({ now: evening("2026-12-10"), sent });
  const week = weekAhead({ today: "2026-12-10", launchDay: "2026-12-02", paceStart: "2026-12-02", sendStartDay: "2026-12-02", settings: S, followups: 1, contacts, queued: 40, nextPushDay: "2026-12-11", holds: h });
  assert.deepEqual([week[0].loaded, week[0].followups], [5, 0]);
  assert.deepEqual([week[1].loaded, week[1].firsts], [10, 15]);
  const room = newInvestorRoom(contacts, "2026-12-11", S, 15, 1, "2026-12-02", false, roomCarry(h, "2026-12-11"));
  assert.equal(room, 5);
  assert.equal(week[1].cap - week[1].followups - week[1].loaded, room);
  // At noon the same 10 are still going out today.
  const midday = weekAhead({ today: "2026-12-10", launchDay: "2026-12-02", paceStart: "2026-12-02", sendStartDay: "2026-12-02", settings: S, followups: 1, contacts, queued: 40, nextPushDay: "2026-12-11", holds: holds({ now: noon("2026-12-10"), sent: sent.slice(0, -1) }) });
  assert.deepEqual([midday[0].loaded, midday[1].loaded], [15, 0]);
});

test("a past day that sent nothing is not counted twice: its emails show where they wait, not on the day as well", () => {
  // Paused Mon Dec 14 and Tue Dec 15, resumed Wed Dec 16. 10 follow-ups came due Monday; 5 leads were loaded for Monday.
  const sent = pacedDays("2026-12-02", "2026-12-11");
  const contacts = [
    ...Array.from({ length: 10 }, () => contact({ day: "2026-12-07", first_sent_at: at("2026-12-07"), sent_at: at("2026-12-07"), last_step: 1 })),
    ...Array.from({ length: 5 }, () => contact({ day: "2026-12-14" })),
  ];
  const h = holds({ now: noon("2026-12-16"), sent });
  const plan = weekPlan({ weekStart: "2026-12-14", launchDay: "2026-12-02", paceStart: "2026-12-02", sendStartDay: "2026-12-02", settings: S, followups: 1, contacts, waiting: 0, nextPushDay: "2026-12-17", holds: h });
  assert.deepEqual(plan.days.map((d) => [d.sending, d.followups, d.loaded]), [[false, 0, 0], [false, 0, 0], [true, 10, 5], [true, 0, 0], [true, 0, 0]]);
});

test("the first day back, resumed: today's plan counts what the break held (the War Room's and Day done's sum)", () => {
  const { contacts } = onBreak();
  const sent = pacedDays("2026-12-02", "2026-12-17");
  const h = holds({ now: noon("2027-01-04"), sent });
  // Without the carry the day looked empty (room 15 of 15); with it, full.
  assert.equal(newInvestorRoom(contacts, "2027-01-04", S, 15, 2, "2026-12-02"), 15);
  assert.equal(newInvestorRoom(contacts, "2027-01-04", S, 15, 2, "2026-12-02", false, roomCarry(h, "2027-01-04")), 0);
  const week = weekAhead({ today: "2027-01-04", launchDay: "2026-12-02", paceStart: "2026-12-02", sendStartDay: "2026-12-02", settings: S, followups: 2, contacts, queued: 40, nextPushDay: "2027-01-05", holds: h });
  assert.deepEqual([week[0].sending, week[0].followups, week[0].loaded], [true, 15, 0]);
});
