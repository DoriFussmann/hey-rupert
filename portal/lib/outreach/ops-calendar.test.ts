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
  // A planned day takes the pace from its cap.
  const jan = clientCells({ days: monthWeeks("2027-01").flat(), holds, startDay: "2026-12-02", sent, forecast, pace });
  assert.equal(jan.find((c) => c.day === "2027-01-04")!.pace, "soft");

  const slow = clientCells({ days, holds, startDay: "2026-12-02", sent, forecast, pace: { capOf: () => 15, full: 30 } });
  const totals = new Map(dayTotals(days, [{ id: "a", company: "A", href: "", cells }, { id: "b", company: "B", href: "", cells: slow }]).map((t) => [t.day, t.pace]));
  assert.deepEqual([totals.get("2026-12-10"), totals.get("2026-12-17"), totals.get("2026-12-25")], ["soft", "mixed", null]);
  assert.equal(dayTotals(days, [{ id: "a", company: "A", href: "", cells }]).find((t) => t.day === "2026-12-17")!.pace, "full");
});
