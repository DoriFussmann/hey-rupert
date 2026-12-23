import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_LIVE_SETTINGS, addDays, isPaceDay, sendDayHolds, type LiveSettings, type PacedContact } from "./live.ts";
import { addMonths, clientCells, dayTotals, monthLabel, monthSummary, monthWeeks, pickMonth, type DayCount } from "./ops-calendar.ts";
import { forecastDays } from "./war-room.ts";

// The operations calendar (CEO, 2026-12-22): a month, in total and per client. Past days are what
// went out, today and later what is set to go, and a day that doesn't send says why, by the one
// calendar rule (live.ts dayStatus).

const S: LiveSettings = { ...DEFAULT_LIVE_SETTINGS };
const noon = (day: string) => Date.parse(`${day}T17:00:00Z`);
const at = (day: string) => `${day}T15:00:00Z`;
const paced = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) if (isPaceDay(d)) out.push(d);
  return out;
};

test("the month as weeks of Monday to Friday", () => {
  const dec = monthWeeks("2026-12");
  assert.deepEqual(dec[0], ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]);
  assert.deepEqual(dec[dec.length - 1], ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01"]);
  assert.equal(dec.length, 5);
  // A month that starts at a weekend begins on its first Monday; one that ends at a weekend stops at its last Friday.
  assert.equal(monthWeeks("2026-08")[0][0], "2026-08-03");
  const jan = monthWeeks("2027-01");
  assert.deepEqual([jan[0][0], jan[0][4], jan[jan.length - 1][4]], ["2026-12-28", "2027-01-01", "2027-01-29"]);
  assert.equal(monthWeeks("2027-02").length, 4);
  for (const w of [...dec, ...jan]) assert.equal(w.length, 5);
});

test("which month to show: today's unless a real month in range is asked for", () => {
  assert.equal(pickMonth(undefined, "2026-12-22"), "2026-12");
  assert.equal(pickMonth("2027-01", "2026-12-22"), "2027-01");
  assert.equal(pickMonth("2027-02", "2026-12-22"), "2027-02");
  assert.equal(pickMonth("2027-03", "2026-12-22"), "2026-12");
  assert.equal(pickMonth("2026-11", "2026-12-22", "2026-12-02"), "2026-12");
  assert.equal(pickMonth("2026-11", "2026-12-22", "2026-11-27"), "2026-11");
  for (const bad of ["2027-13", "2027-1", "next", "2027-01-04", ""]) assert.equal(pickMonth(bad, "2026-12-22"), "2026-12");
  assert.equal(addMonths("2026-12", 1), "2027-01");
  assert.equal(addMonths("2027-01", -1), "2026-12");
  assert.equal(addMonths("2026-12", 2), "2027-02");
  assert.equal(monthLabel("2027-01"), "January 2027");
});

/** A client on the holiday break: started Dec 2, paused Fri Dec 18, back Mon Jan 4; seen on Tue Dec 22. */
function breakClient(now = noon("2026-12-22")) {
  const sentDays = paced("2026-12-02", "2026-12-17").filter((d) => d !== "2026-12-08");
  const holds = sendDayHolds({ now, settings: S, pausedAt: "2026-12-18T14:00:00Z", backDay: "2027-01-04", sentAt: sentDays.map(at), complete: true });
  const sent = new Map<string, DayCount>(sentDays.map((d) => [d, { firsts: 10, followups: d >= "2026-12-09" ? 5 : 0 }]));
  const contacts: PacedContact[] = [];
  // 12 emailed Dec 15: their follow-up came due Dec 22, inside the break. 4 loaded for Dec 18 and never emailed.
  for (let i = 0; i < 12; i += 1) contacts.push({ slot: "active", pushed_at: "2026-12-14T01:00:00Z", first_sent_at: at("2026-12-15"), sent_at: at("2026-12-15"), last_step: 1 });
  for (let i = 0; i < 4; i += 1) contacts.push({ slot: "active", pushed_at: "2026-12-17T01:00:00Z", planned_send_day: "2026-12-18" });
  const forecast = forecastDays({ today: holds.today, launchDay: "2026-12-02", paceStart: "2026-12-02", sendStartDay: "2026-12-02", settings: S, followups: 1, contacts, queued: 100, nextPushDay: "2026-12-23", holds, count: 45, followNew: true });
  return { holds, sent, forecast };
}

test("a client's month: what went out, why a day didn't send, the break, and the first days back", () => {
  const { holds, sent, forecast } = breakClient();
  const days = [...monthWeeks("2026-12"), ...monthWeeks("2027-01").slice(1)].flat();
  const cells = clientCells({ days, holds, startDay: "2026-12-02", sent, forecast });
  const by = new Map(cells.map((c) => [c.day, c]));
  const show = (day: string) => {
    const c = by.get(day)!;
    return [c.kind, c.reason, c.why, c.total];
  };
  assert.deepEqual(show("2026-12-01"), ["off", "before-start", "Before the start", 0]);
  assert.deepEqual(show("2026-12-03"), ["sent", null, null, 10]);
  assert.deepEqual(show("2026-12-10"), ["sent", null, null, 15]);
  // A day the client meant to send and nothing went out.
  assert.deepEqual(show("2026-12-08"), ["off", "no-sends", "Nothing was sent", 0]);
  // Paused Dec 18: the days since, and from today on, are the break, by name.
  assert.deepEqual(show("2026-12-18"), ["off", "break", "On a break until Mon, Jan 4", 0]);
  assert.deepEqual(show("2026-12-21"), ["off", "break", "On a break until Mon, Jan 4", 0]);
  assert.deepEqual(show("2026-12-22"), ["off", "break", "On a break until Mon, Jan 4", 0]);
  assert.deepEqual(show("2026-12-25"), ["off", "holiday", "Christmas Day", 0]);
  assert.deepEqual(show("2026-12-31"), ["off", "break", "On a break until Mon, Jan 4", 0]);
  assert.deepEqual(show("2027-01-01"), ["off", "holiday", "New Year's Day", 0]);
  // Mon Jan 4, cap 15: the 12 held follow-ups, then 3 of the 4 leads never emailed; the fourth goes Tuesday with 14 new.
  const back = by.get("2027-01-04")!;
  assert.deepEqual([back.kind, back.followups, back.firsts, back.total, back.cap], ["planned", 12, 3, 15, 15]);
  const tue = by.get("2027-01-05")!;
  assert.deepEqual([tue.followups, tue.firsts, tue.total], [0, 15, 15]);
  // Their follow-ups a week on take the places first.
  assert.equal(by.get("2027-01-11")!.followups, 3);
  assert.equal(by.get("2027-01-12")!.followups, 15);
  assert.deepEqual(show("2027-01-18"), ["off", "holiday", "Martin Luther King Jr. Day", 0]);

  const dec = monthSummary("2026-12", cells, holds.today);
  assert.deepEqual(dec, { sent: 10 * 11 + 5 * 7, planned: 0, sendingDays: 11 });
  const jan = monthSummary("2027-01", cells, holds.today);
  assert.equal(jan.sent, 0);
  // 19 weekdays that aren't holidays; the list of 100 runs out, and 3 of them have nothing due.
  assert.equal(jan.sendingDays, 16);
  assert.equal(jan.planned, cells.filter((c) => c.day.startsWith("2027-01")).reduce((n, c) => n + c.total, 0));
});

test("today: the plan beside what has gone so far; a pause with no return day has no calendar after today", () => {
  const sentDays = paced("2026-12-02", "2026-12-10");
  const sent = new Map<string, DayCount>(sentDays.map((d) => [d, { firsts: 6, followups: 0 }]));
  const days = monthWeeks("2026-12").flat();
  const contacts: PacedContact[] = Array.from({ length: 10 }, () => ({ slot: "active", pushed_at: "2026-12-09T01:00:00Z", planned_send_day: "2026-12-10" }));
  const live = sendDayHolds({ now: noon("2026-12-10"), settings: S, sentAt: sentDays.map(at), complete: true });
  const plan = forecastDays({ today: "2026-12-10", launchDay: "2026-12-02", paceStart: "2026-12-02", sendStartDay: "2026-12-02", settings: S, followups: 1, contacts, queued: 50, nextPushDay: "2026-12-11", holds: live, count: 22, followNew: true });
  const today = clientCells({ days, holds: live, startDay: "2026-12-02", sent, forecast: plan }).find((c) => c.day === "2026-12-10")!;
  assert.deepEqual([today.kind, today.firsts, today.total, today.sentSoFar], ["planned", 10, 10, 6]);
  assert.deepEqual(monthSummary("2026-12", clientCells({ days, holds: live, startDay: "2026-12-02", sent, forecast: plan }), "2026-12-10").sent, 6 * 7);

  const paused = sendDayHolds({ now: noon("2026-12-10"), settings: S, pausedAt: "2026-12-10T13:00:00Z", sentAt: sentDays.slice(0, -1).map(at), complete: true });
  const cells = clientCells({ days, holds: paused, startDay: "2026-12-02", sent: new Map(), forecast: forecastDays({ today: "2026-12-10", launchDay: "2026-12-02", paceStart: "2026-12-02", sendStartDay: "2026-12-02", settings: S, followups: 1, contacts, queued: 50, nextPushDay: "2026-12-11", holds: paused, count: 22 }) });
  const by = new Map(cells.map((c) => [c.day, c]));
  assert.deepEqual([by.get("2026-12-10")!.kind, by.get("2026-12-10")!.reason], ["off", "paused"]);
  assert.deepEqual([by.get("2026-12-11")!.kind, by.get("2026-12-11")!.why], ["off", "Paused, no return day"]);
  assert.deepEqual([by.get("2026-12-25")!.why], ["Christmas Day"]);
  // A return day that has come and nobody resumed: said so.
  const overdue = sendDayHolds({ now: noon("2026-12-15"), settings: S, pausedAt: "2026-12-10T13:00:00Z", backDay: "2026-12-14", sentAt: [], complete: true });
  assert.equal(clientCells({ days, holds: overdue, startDay: "2026-12-02", sent: new Map(), forecast: [] }).find((c) => c.day === "2026-12-16")!.why, "Paused: was due back Mon, Dec 14");
});

test("all clients: each day's sum, and the shared reason once when nobody sends", () => {
  const { holds, sent, forecast } = breakClient();
  const days = monthWeeks("2027-01").flat();
  const a = { id: "a", company: "A", href: "", cells: clientCells({ days, holds, startDay: "2026-12-02", sent, forecast }) };
  const b = { id: "b", company: "B", href: "", cells: clientCells({ days, holds, startDay: "2026-12-02", sent, forecast }) };
  const totals = new Map(dayTotals(days, [a, b]).map((t) => [t.day, t]));
  assert.deepEqual([totals.get("2026-12-29")!.total, totals.get("2026-12-29")!.sending, totals.get("2026-12-29")!.why], [0, 0, "On a break until Mon, Jan 4"]);
  assert.equal(totals.get("2027-01-01")!.why, "New Year's Day");
  assert.deepEqual([totals.get("2027-01-04")!.total, totals.get("2027-01-04")!.sending, totals.get("2027-01-04")!.followups, totals.get("2027-01-04")!.why], [30, 2, 24, null]);
  // Different reasons: no shared line.
  const other = sendDayHolds({ now: noon("2026-12-22"), settings: S, sentAt: [], complete: true, choices: new Map([["2026-12-29", false]]) });
  const c = { id: "c", company: "C", href: "", cells: clientCells({ days, holds: other, startDay: "2026-12-02", sent: new Map(), forecast: [] }) };
  assert.equal(dayTotals(days, [a, c])[1].why, null);
});

test("today after the window has closed: what went, or nothing was sent; a day with no emails is not a sending day", () => {
  const sentDays = paced("2026-12-02", "2026-12-09");
  const days = monthWeeks("2026-12").flat();
  const contacts: PacedContact[] = Array.from({ length: 8 }, () => ({ slot: "active", pushed_at: "2026-12-09T01:00:00Z", planned_send_day: "2026-12-10" }));
  const closed = sendDayHolds({ now: Date.parse("2026-12-10T23:30:00Z"), settings: S, sentAt: sentDays.map(at), complete: true });
  const forecast = forecastDays({ today: "2026-12-10", launchDay: "2026-12-02", paceStart: "2026-12-02", sendStartDay: "2026-12-02", settings: S, followups: 1, contacts, queued: 0, nextPushDay: "2026-12-11", holds: closed, count: 22, followNew: true });
  const cells = clientCells({ days, holds: closed, startDay: "2026-12-02", sent: new Map(), forecast });
  const by = new Map(cells.map((c) => [c.day, c]));
  assert.deepEqual([by.get("2026-12-10")!.kind, by.get("2026-12-10")!.why], ["off", "Nothing was sent"]);
  // The 8 wait for tomorrow; after that nothing is due, and those days are not sending days.
  assert.equal(by.get("2026-12-11")!.total, 8);
  assert.deepEqual([by.get("2026-12-15")!.kind, by.get("2026-12-15")!.total], ["planned", 0]);
  assert.equal(monthSummary("2026-12", cells, "2026-12-10").sendingDays, 2);
  assert.equal(dayTotals(days, [{ id: "a", company: "A", href: "", cells }]).find((t) => t.day === "2026-12-15")!.sending, 0);
  // More went today than the plan knew of: never less than what went.
  const open = sendDayHolds({ now: noon("2026-12-10"), settings: S, sentAt: sentDays.map(at), complete: true });
  const today = clientCells({ days, holds: open, startDay: "2026-12-02", sent: new Map([["2026-12-10", { firsts: 12, followups: 3 }]]), forecast: forecastDays({ today: "2026-12-10", launchDay: "2026-12-02", paceStart: "2026-12-02", sendStartDay: "2026-12-02", settings: S, followups: 1, contacts, queued: 0, nextPushDay: "2026-12-11", holds: open, count: 2 }) }).find((c) => c.day === "2026-12-10")!;
  assert.deepEqual([today.firsts, today.followups, today.sentSoFar], [12, 3, 15]);
});

test("the pace colours a sending day: Soft Launch or full pace per client, shared or mixed for the day", () => {
  const { holds, sent, forecast } = breakClient();
  const days = monthWeeks("2026-12").flat();
  // Soft Launch (15) through Dec 15, full pace (30) from Dec 16.
  const pace = { capOf: (day: string) => (day < "2026-12-16" ? 15 : 30), full: 30 };
  const cells = clientCells({ days, holds, startDay: "2026-12-02", sent, forecast, pace });
  const by = new Map(cells.map((c) => [c.day, c]));
  assert.deepEqual([by.get("2026-12-10")!.pace, by.get("2026-12-10")!.cap], ["soft", 15]);
  assert.deepEqual([by.get("2026-12-17")!.pace, by.get("2026-12-17")!.cap], ["full", 30]);
  // A day that doesn't send has no pace; without the pace given, no cell has one.
  assert.equal(by.get("2026-12-25")!.pace, null);
  assert.equal(clientCells({ days, holds, startDay: "2026-12-02", sent, forecast }).every((c) => c.pace === null), true);
  // A planned day takes its colour from the pace given, not from a day's own lower cap.
  const jan = clientCells({ days: monthWeeks("2027-01").flat(), holds: { ...holds, caps: new Map([["2027-01-04", 5]]) }, startDay: "2026-12-02", sent, forecast, pace });
  assert.equal(jan.find((c) => c.day === "2027-01-04")!.pace, "full");

  const slow = clientCells({ days, holds, startDay: "2026-12-02", sent, forecast, pace: { capOf: () => 15, full: 30 } });
  const totals = new Map(dayTotals(days, [{ id: "a", company: "A", href: "", cells }, { id: "b", company: "B", href: "", cells: slow }]).map((t) => [t.day, t.pace]));
  assert.deepEqual([totals.get("2026-12-10"), totals.get("2026-12-17"), totals.get("2026-12-25")], ["soft", "mixed", null]);
  assert.equal(dayTotals(days, [{ id: "a", company: "A", href: "", cells }]).find((t) => t.day === "2026-12-17")!.pace, "full");
});

// The Calendar's controls (CEO, 2026-12-23): a day on or off and a day's own email cap, per client.

import { checkCalendarEdits, calChangeLines, lastCalendarDay } from "./ops-calendar.ts";
import { dayCap, paceCap } from "./live.ts";
import { weekAhead } from "./war-room.ts";

test("a day's own cap only ever lowers the pace, everywhere the cap is read", () => {
  const caps = new Map([["2026-12-10", 5], ["2026-12-11", 40]]);
  const holds = { ...sendDayHolds({ now: noon("2026-12-09"), settings: S, sentAt: paced("2026-12-02", "2026-12-08").map(at), complete: true, caps }) };
  assert.equal(dayCap(15, "2026-12-10", holds), 5);
  assert.equal(dayCap(15, "2026-12-11", holds), 15);
  assert.equal(dayCap(15, "2026-12-14", holds), 15);
  assert.equal(dayCap(15, "2026-12-10", null), 15);
  assert.equal(paceCap(S, "2026-12-02", "2026-12-10", holds), 5);
  assert.equal(paceCap(S, "2026-12-02", "2026-12-14", holds), 15);
  // No caps: the holds carry none, and nothing changes.
  assert.equal(sendDayHolds({ now: noon("2026-12-09"), settings: S, sentAt: [], complete: true }).caps, undefined);
});

test("a capped day in the forecast: no more than the cap goes, follow-ups first; the rest waits for the next day; new investors fill only the cap", () => {
  const sentDays = paced("2026-12-02", "2026-12-09");
  // 8 follow-ups due Thu Dec 10 and 6 leads loaded for it; the day is capped at 5.
  const contacts: PacedContact[] = [
    ...Array.from({ length: 8 }, () => ({ slot: "active", pushed_at: "2026-12-02T01:00:00Z", first_sent_at: at("2026-12-03"), sent_at: at("2026-12-03"), last_step: 1 }) as PacedContact),
    ...Array.from({ length: 6 }, () => ({ slot: "active", pushed_at: "2026-12-09T01:00:00Z", planned_send_day: "2026-12-10" }) as PacedContact),
  ];
  const base = { today: "2026-12-10", launchDay: "2026-12-02", paceStart: "2026-12-02", sendStartDay: "2026-12-02", settings: S, followups: 1, contacts, queued: 50, nextPushDay: "2026-12-11" };
  const capped = sendDayHolds({ now: noon("2026-12-10"), settings: S, sentAt: sentDays.map(at), complete: true, caps: new Map([["2026-12-10", 5], ["2026-12-14", 4]]) });
  const week = weekAhead({ ...base, holds: capped });
  assert.deepEqual([week[0].cap, week[0].followups, week[0].loaded], [5, 5, 0]);
  // Fri Dec 11 at the pace (15): the other 3 follow-ups and the 6 leads, then 6 new.
  assert.deepEqual([week[1].cap, week[1].followups, week[1].loaded, week[1].firsts], [15, 3, 6, 12]);
  // Mon Dec 14 capped at 4: 4 new investors, no more.
  assert.deepEqual([week[4].day, week[4].cap, week[4].firsts], ["2026-12-14", 4, 4]);
  // Without the cap: all 14 on the day.
  const plain = weekAhead({ ...base, holds: sendDayHolds({ now: noon("2026-12-10"), settings: S, sentAt: sentDays.map(at), complete: true }) });
  assert.deepEqual([plain[0].cap, plain[0].followups, plain[0].loaded], [15, 8, 6]);
});

test("the controls a cell carries: the choice, the day's own cap, the pace, and why it can't be changed", () => {
  const { holds, sent, forecast } = breakClient();
  const days = [...monthWeeks("2026-12"), ...monthWeeks("2027-01").slice(1)].flat();
  const withCap = { ...holds, caps: new Map([["2027-01-05", 8]]), choices: new Map([["2027-01-06", false]]) };
  const cells = clientCells({ days, holds: withCap, startDay: "2026-12-02", sent, forecast, pace: { capOf: () => 15, full: 30 }, now: noon("2026-12-22") });
  const by = new Map(cells.map((c) => [c.day, c]));
  // Past days carry none.
  assert.equal(by.get("2026-12-10")!.edit, undefined);
  // Inside the break: shown, locked, with the reason.
  assert.match(by.get("2026-12-23")!.edit!.lock ?? "", /On a break until Mon, Jan 4/);
  // The return day on: open.
  assert.deepEqual(by.get("2027-01-04")!.edit, { on: true, own: null, pace: 15, lock: null });
  assert.deepEqual(by.get("2027-01-05")!.edit, { on: true, own: 8, pace: 15, lock: null });
  assert.deepEqual(by.get("2027-01-06")!.edit, { on: false, own: null, pace: 15, lock: null });
  // A holiday is off until turned on, and can be.
  assert.deepEqual(by.get("2027-01-18")!.edit, { on: false, own: null, pace: 15, lock: null });
  // Past the last day the Calendar can change (the end of the second month ahead): shown, no controls.
  const far = clientCells({ days: ["2027-02-26", "2027-03-01"], holds: withCap, startDay: "2026-12-02", sent, forecast: [], pace: { capOf: () => 15, full: 30 }, now: noon("2026-12-22") });
  assert.deepEqual(far.map((c) => Boolean(c.edit)), [true, false]);
  // Without the clock: no controls.
  assert.equal(clientCells({ days, holds, startDay: "2026-12-02", sent, forecast, pace: { capOf: () => 15, full: 30 } }).every((c) => c.edit === undefined), true);
});

test("saving from the Calendar: real changes only, within the rules, or nothing at all", () => {
  const now = noon("2026-12-22");
  const state = { on: new Map<string, boolean>([["2027-01-18", false]]), own: new Map<string, number>([["2027-01-05", 8]]) };
  const client = {
    startDay: "2026-12-02",
    today: "2026-12-22",
    on: (day: string) => state.on.get(day) ?? true,
    own: (day: string) => state.own.get(day) ?? null,
    held: (day: string) => (day < "2027-01-04" ? "On a break until Mon, Jan 4: resume the campaign to send before then." : null),
  };
  const check = (edits: Parameters<typeof checkCalendarEdits>[0]["edits"]) => checkCalendarEdits({ edits, now, clients: new Map([["a", client]]) });
  assert.equal(lastCalendarDay("2026-12-22"), "2027-02-28");
  // A day off, a cap set, a cap cleared, a holiday turned on with a cap.
  const ok = check([
    { clientId: "a", day: "2027-01-04", sending: false },
    { clientId: "a", day: "2027-01-06", cap: 10 },
    { clientId: "a", day: "2027-01-05", cap: null },
    { clientId: "a", day: "2027-01-18", sending: true, cap: 5 },
  ]);
  assert.deepEqual(ok.refused, []);
  assert.deepEqual(ok.save.map((c) => [c.day, c.sending, c.cap]), [["2027-01-04", false, null], ["2027-01-06", true, 10], ["2027-01-05", true, null], ["2027-01-18", true, 5]]);
  // Turning a capped day off clears its cap.
  assert.deepEqual(check([{ clientId: "a", day: "2027-01-05", sending: false }]).save.map((c) => [c.sending, c.cap, c.was.cap]), [[false, null, 8]]);
  // A cap on a day that stays off does nothing; the same state again is no change.
  assert.deepEqual(check([{ clientId: "a", day: "2027-01-18", cap: 5 }, { clientId: "a", day: "2027-01-05", cap: 8 }, { clientId: "a", day: "2027-01-07", sending: true }]), { save: [], refused: [] });
  // Refused: a break day, a weekend, a past day, a day beyond the Calendar, a bad number, an unknown client.
  const reason = (edit: Parameters<typeof checkCalendarEdits>[0]["edits"][number]) => check([edit]).refused[0]?.reason ?? "";
  assert.match(reason({ clientId: "a", day: "2026-12-29", sending: false }), /On a break/);
  assert.match(reason({ clientId: "a", day: "2027-01-09", sending: false }), /Not a weekday/);
  assert.match(reason({ clientId: "a", day: "2026-12-21", sending: false }), /Not a weekday/);
  assert.match(reason({ clientId: "a", day: "2027-03-01", sending: false }), /Not a weekday/);
  for (const cap of [0, 31, 2.5, -1, Number.NaN]) assert.match(reason({ clientId: "a", day: "2027-01-06", cap }), /whole number from 1 to 30/);
  assert.match(reason({ clientId: "b", day: "2027-01-06", cap: 5 }), /Not a live client/);
  // Today after 09:55 UTC is closed.
  const late = checkCalendarEdits({ edits: [{ clientId: "a", day: "2027-01-05", sending: false }], now: Date.parse("2027-01-05T10:30:00Z"), clients: new Map([["a", { ...client, today: "2027-01-05", held: () => null }]]) });
  assert.match(late.refused[0].reason, /closed at 09:55 UTC/);

  assert.deepEqual(calChangeLines("Argentl", ok.save[0]), ["Argentl off Mon Jan 4"]);
  assert.deepEqual(calChangeLines("Argentl", ok.save[1]), ["Argentl Wed Jan 6: up to 10 emails (was the pace)"]);
  assert.deepEqual(calChangeLines("Argentl", ok.save[2]), ["Argentl Tue Jan 5: back to the pace (was 8)"]);
  assert.deepEqual(calChangeLines("Argentl", ok.save[3]), ["Argentl on Mon Jan 18", "Argentl Mon Jan 18: up to 5 emails (was the pace)"]);
});

import { newInvestorRoom, roomCarry } from "./live.ts";

test("the day after a capped day: the follow-ups the cap held still wait, for the push's room and for the forecast", () => {
  // 12 follow-ups came due Tue Jan 12, capped at 5: 5 went.
  const sentDays = paced("2027-01-04", "2027-01-12");
  const contacts: PacedContact[] = Array.from({ length: 12 }, (_, i) =>
    i < 5
      ? ({ slot: "active", pushed_at: "2027-01-04T01:00:00Z", first_sent_at: at("2027-01-05"), sent_at: at("2027-01-12"), last_step: 2 } as PacedContact)
      : ({ slot: "active", pushed_at: "2027-01-04T01:00:00Z", first_sent_at: at("2027-01-05"), sent_at: at("2027-01-05"), last_step: 1 } as PacedContact),
  );
  const caps = new Map([["2027-01-12", 5]]);
  const evening = sendDayHolds({ now: Date.parse("2027-01-13T01:00:00Z"), settings: S, sentAt: sentDays.map(at), complete: true, caps });
  assert.equal(newInvestorRoom(contacts, "2027-01-13", S, 15, 1, "2027-01-04", false, roomCarry(evening, "2027-01-13")), 8);
  // Without the cap on record the 7 would be taken for a missed record, and the room for 15.
  const uncapped = sendDayHolds({ now: Date.parse("2027-01-13T01:00:00Z"), settings: S, sentAt: sentDays.map(at), complete: true });
  assert.equal(newInvestorRoom(contacts, "2027-01-13", S, 15, 1, "2027-01-04", false, roomCarry(uncapped, "2027-01-13")), 15);
  // The next morning's forecast still shows them.
  const morning = sendDayHolds({ now: noon("2027-01-13"), settings: S, sentAt: sentDays.map(at), complete: true, caps });
  const week = weekAhead({ today: "2027-01-13", launchDay: "2027-01-04", paceStart: "2027-01-04", sendStartDay: "2027-01-04", settings: S, followups: 1, contacts, queued: 0, nextPushDay: "2027-01-14", holds: morning });
  assert.equal(week[0].followups, 7);
  // Caps that couldn't be read are said so, never taken for "no cap".
  assert.equal(sendDayHolds({ now: noon("2027-01-13"), settings: S, sentAt: [], complete: true, caps: null, capsUnread: true }).capsUnread, true);
});
