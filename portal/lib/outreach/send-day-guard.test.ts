import { test } from "node:test";
import assert from "node:assert/strict";
import { offDayFor } from "./holidays.ts";
import { paceTotals, type PaceCell } from "./readiness-flow.ts";
import {
  baseWeekStart,
  cellLock,
  changeEmail,
  changeLine,
  checkEdits,
  dayOpen,
  dayReason,
  guardRunsAt,
  knockOn,
  mergeClientChoices,
  mergeDayChoices,
  nextSendingDay,
  sendsOn,
  turnOnNote,
  weekdaysOf,
} from "./send-day-guard.ts";

// The Send Day Guard and War Room → This Week (CEO 2026-12-11): a day can be changed until the guard
// runs on it (10:00 UTC), even after its leads were loaded; This Week's choices win over step 3's.

const at = (iso: string) => Date.parse(iso);
// Week of Mon Dec 14 2026; Fri Dec 25 2026 is Christmas Day.
const MON = "2026-12-14";
const THU = "2026-12-17";
const FRI = "2026-12-18";

test("a day is open until 09:55 UTC, five minutes before the guard runs on it at 10:00 UTC", () => {
  assert.equal(guardRunsAt(THU), at("2026-12-17T10:00:00Z"));
  assert.equal(dayOpen(THU, at("2026-12-17T09:54:59Z")), true);
  assert.equal(dayOpen(THU, at("2026-12-17T09:55:00Z")), false);
  assert.equal(dayOpen(THU, at("2026-12-17T10:00:00Z")), false);
  // The evening before, after its push loaded the day: still open (the old "too late" lock is lifted here).
  assert.equal(dayOpen(THU, at("2026-12-17T01:30:00Z")), true);
  assert.equal(dayOpen(THU, at("2026-12-16T22:00:00Z")), true);
});

test("what can be changed when", () => {
  const base = { startDay: "2026-12-01", offToday: false };
  // Monday morning before the guard: Monday and the rest of the week are open.
  const monEarly = at("2026-12-14T09:00:00Z");
  assert.equal(cellLock({ ...base, day: MON, now: monEarly, today: MON }), null);
  assert.equal(cellLock({ ...base, day: THU, now: monEarly, today: MON }), null);
  // Monday after the guard: today is set; a past day has passed.
  const monLate = at("2026-12-14T15:00:00Z");
  assert.match(cellLock({ ...base, day: MON, now: monLate, today: MON }) ?? "", /today is set/);
  assert.match(cellLock({ ...base, day: "2026-12-11", now: monLate, today: MON }) ?? "", /passed/);
  // Today off (paused this morning, or kept paused from an off day before): can't be turned back on today.
  assert.match(cellLock({ ...base, day: MON, now: monLate, today: MON, offToday: true }) ?? "", /keeps the campaign paused today/);
  // The margin: 09:56 UTC is already closed.
  assert.match(cellLock({ ...base, day: MON, now: at("2026-12-14T09:56:00Z"), today: MON }) ?? "", /closed at 09:55 UTC/);
  // Before the client's start: can't be turned on, whatever the time.
  assert.match(cellLock({ ...base, startDay: FRI, day: THU, now: monEarly, today: MON }) ?? "", /Before the campaign starts/);
  assert.equal(cellLock({ ...base, startDay: FRI, day: FRI, now: monEarly, today: MON }), null);
});

test("This Week's choices win over step 3's; neither input changes", () => {
  const stepThree = new Map([["a", new Map([[THU, false], [FRI, false]])]]);
  const thisWeek = new Map([
    ["a", new Map([[THU, true]])],
    ["b", new Map([[MON, false]])],
  ]);
  const merged = mergeDayChoices(stepThree, thisWeek);
  assert.equal(merged.get("a")?.get(THU), true, "This Week turned step 3's off day back on");
  assert.equal(merged.get("a")?.get(FRI), false, "step 3's other choice still counts");
  assert.equal(merged.get("b")?.get(MON), false, "a This Week choice counts without any step 3");
  assert.equal(stepThree.get("a")?.get(THU), false, "inputs untouched");
  assert.equal(mergeDayChoices(new Map(), new Map()).size, 0);
  // The plan's merge of plain records.
  assert.deepEqual(mergeClientChoices({ [THU]: false, [FRI]: false }, { [THU]: true }), { [THU]: true, [FRI]: false });
  assert.deepEqual(mergeClientChoices({ [THU]: false }, undefined), { [THU]: false });
  assert.deepEqual(mergeClientChoices(undefined, { [MON]: false }), { [MON]: false });
  assert.equal(mergeClientChoices(undefined, {}), undefined);
});

test("the guard's rule over the merged choice: off pauses, on sends even on a holiday", () => {
  const merged = mergeDayChoices(new Map(), new Map([["a", new Map([[THU, false], ["2026-12-25", true]])]]));
  assert.ok(offDayFor(THU, merged.get("a")?.get(THU)), "turned off: the guard pauses");
  assert.equal(offDayFor("2026-12-25", merged.get("a")?.get("2026-12-25")), null, "Christmas turned on: no pause");
  assert.equal(offDayFor("2026-12-25", merged.get("b")?.get("2026-12-25")), "Christmas Day", "no choice: the holiday rule");
});

test("sendsOn: weekends, the start, holidays and choices", () => {
  assert.equal(sendsOn("2026-12-19", true, null), false, "Saturday never");
  assert.equal(sendsOn(THU, undefined, FRI), false, "before the start");
  assert.equal(sendsOn(THU, true, FRI), false, "before the start, even turned on");
  assert.equal(sendsOn("2026-12-25", undefined, null), false);
  assert.equal(sendsOn("2026-12-25", true, null), true);
  assert.equal(sendsOn(THU, false, null), false);
  assert.equal(sendsOn(THU, undefined, null), true);
});

test("the knock-on in plain words", () => {
  assert.equal(knockOn({ day: THU, loaded: 12, followups: 0, next: FRI, weekStart: MON }), "12 loaded for Thu move to Fri and after, within each day's limit.");
  assert.equal(knockOn({ day: THU, loaded: 12, followups: 3, next: FRI, weekStart: MON }), "12 loaded and 3 follow-ups for Thu move to Fri and after, within each day's limit.");
  assert.equal(knockOn({ day: FRI, loaded: 0, followups: 1, next: "2026-12-21", weekStart: MON }), "1 follow-up for Fri move to Mon Dec 21 and after, within each day's limit.");
  assert.equal(knockOn({ day: FRI, loaded: 2, followups: 0, next: null, weekStart: MON }), "2 loaded for Fri move to the next sending day and after, within each day's limit.");
  assert.equal(knockOn({ day: THU, loaded: 0, followups: 0, next: FRI, weekStart: MON }), null);
});

test("turning a day back on after its push ran while it was off", () => {
  assert.match(turnOnNote({ day: THU, wasSending: false, pushRan: true }) ?? "", /no new leads were added/);
  assert.equal(turnOnNote({ day: THU, wasSending: false, pushRan: false }), null);
  assert.equal(turnOnNote({ day: THU, wasSending: true, pushRan: true }), null);
});

test("the cell's reason", () => {
  assert.equal(dayReason({ day: "2026-12-25", sending: false, source: "default", startDay: null }), "Christmas Day");
  assert.equal(dayReason({ day: "2026-12-25", sending: true, source: "this-week", startDay: null }), "Christmas Day: sending anyway");
  assert.equal(dayReason({ day: THU, sending: false, source: "this-week", startDay: null }), "Off (This Week)");
  assert.equal(dayReason({ day: THU, sending: false, source: "readiness", startDay: null }), "Off (Weekly Readiness)");
  assert.equal(dayReason({ day: THU, sending: false, source: "default", startDay: FRI }), "Before the start");
  assert.equal(dayReason({ day: THU, sending: true, source: "default", startDay: null }), null);
});

test("Submit: only open, real changes are saved; a locked day refuses", () => {
  const days = weekdaysOf(MON);
  const clients = new Map([
    ["a", { startDay: null, current: (d: string) => d !== FRI }],
    ["b", { startDay: THU, current: () => true }],
  ]);
  const now = at("2026-12-15T12:00:00Z"); // Tuesday after the guard
  const today = () => "2026-12-15";
  const ok = checkEdits({
    now,
    days,
    today,
    clients,
    edits: [
      { clientId: "a", day: THU, sending: false },
      { clientId: "a", day: THU, sending: true }, // duplicate: the first wins
      { clientId: "a", day: "2026-12-16", sending: true }, // already sending: no change
    ],
  });
  assert.deepEqual(ok.save, [{ clientId: "a", day: THU, sending: false, was: true }]);
  assert.deepEqual(ok.refused, []);
  const bad = checkEdits({
    now,
    days,
    today,
    clients,
    edits: [
      { clientId: "a", day: "2026-12-15", sending: false }, // today after the guard
      { clientId: "a", day: MON, sending: false }, // past
      { clientId: "b", day: "2026-12-16", sending: true }, // before b's start
      { clientId: "c", day: THU, sending: false }, // not a live client
      { clientId: "a", day: "2026-12-19", sending: true }, // Saturday
      { clientId: "a", day: "2026-12-28", sending: false }, // not this week
    ],
  });
  assert.equal(bad.save.length, 0);
  assert.deepEqual(
    bad.refused.map((r) => r.day),
    ["2026-12-15", MON, "2026-12-16", THU, "2026-12-19", "2026-12-28"],
  );
});

test("the admin email: a short list", () => {
  const lines = [changeLine("Acme", { day: THU, sending: false }), changeLine("Beta", { day: "2026-12-25", sending: true }), changeLine("Cora", { day: FRI, sending: false })];
  assert.deepEqual(lines, ["Acme off Thu Dec 17", "Beta on Fri Dec 25", "Cora off Fri Dec 18"]);
  const mail = changeEmail(lines);
  assert.equal(mail.subject, "Send days changed: Acme off Thu Dec 17, Beta on Fri Dec 25 and 1 more");
  assert.match(mail.text, /- Acme off Thu Dec 17\n- Beta on Fri Dec 25\n- Cora off Fri Dec 18/);
  assert.equal(changeEmail([lines[0]]).subject, "Send days changed: Acme off Thu Dec 17");
});

test("the weeks: this week, or the coming one at the weekend; next sending day", () => {
  assert.equal(baseWeekStart("2026-12-17"), MON);
  assert.equal(baseWeekStart(MON), MON);
  assert.equal(baseWeekStart("2026-12-19"), "2026-12-21");
  assert.equal(baseWeekStart("2026-12-20"), "2026-12-21");
  assert.deepEqual(weekdaysOf(MON), [MON, "2026-12-15", "2026-12-16", THU, FRI]);
  assert.equal(nextSendingDay(THU, (d) => sendsOn(d, undefined, null)), FRI);
  assert.equal(nextSendingDay(FRI, (d) => sendsOn(d, undefined, null)), "2026-12-21");
  // Christmas week: Thu Dec 24 → Mon Dec 28 (Fri is the holiday).
  assert.equal(nextSendingDay("2026-12-24", (d) => sendsOn(d, undefined, null)), "2026-12-28");
  assert.equal(nextSendingDay(THU, () => false), null);
});

test("Weekly Readiness step 3's totals show This Week's choices", () => {
  const cell = (day: string, over: Partial<PaceCell> = {}): PaceCell => ({ day, cap: 15, warmup: false, defaultSending: true, offReason: null, locked: false, ...over });
  const rows = [{ clientId: "a", cells: [cell(MON), cell(THU), cell(FRI, { locked: true, defaultSending: false })] }];
  assert.equal(paceTotals(rows, {}).total, 30);
  // This Week turned Thursday off; a This Week "on" for a day before the start still can't send.
  assert.equal(paceTotals(rows, {}, false, { a: { [THU]: false, [FRI]: true } }).total, 15);
  // It wins over step 3's choice.
  assert.equal(paceTotals(rows, { a: { [THU]: false } }, true, { a: { [THU]: true } }).total, 30);
});

test("a day turned off after its leads were loaded: they take the next Send Day's places (no backlog)", async () => {
  const { DEFAULT_LIVE_SETTINGS, newInvestorRoom, roomCarry, sendDayHolds } = await import("./live.ts");
  const settings = { ...DEFAULT_LIVE_SETTINGS }; // Eastern, window to 17:00
  // Wednesday Dec 16's evening push (8 pm ET) loads 30 for Thursday.
  const loaded = Array.from({ length: 30 }, () => ({ slot: "active", pushed_at: "2026-12-17T01:00:00Z" }));
  const thuEvening = at("2026-12-18T01:00:00Z"); // Thu 8 pm ET: the push for Friday
  const holds = (choices: Map<string, boolean>) => sendDayHolds({ now: thuEvening, settings, pausedAt: null, choices, sentAt: [], complete: true });
  const off = holds(new Map([[THU, false]]));
  // Thursday unticked after the load: its 30 still wait in Instantly, so Friday's push adds nothing at cap 30.
  assert.equal(newInvestorRoom(loaded, FRI, settings, 30, 2, null, false, roomCarry(off, FRI)), 0);
  // Without the carry (as before): a full day on top.
  assert.equal(newInvestorRoom(loaded, FRI, settings, 30, 2, null, false), 30);
  // Still waiting on Friday evening: they count against Monday instead (carried until they send).
  assert.equal(newInvestorRoom(loaded, "2026-12-21", settings, 30, 2, null, false, roomCarry(off, "2026-12-21")), 0);
  // Some went on Friday: only the rest carry.
  const half = loaded.map((c, i) => (i < 20 ? { ...c, first_sent_at: "2026-12-18T15:00:00Z" } : c));
  assert.equal(newInvestorRoom(half, "2026-12-21", settings, 30, 2, null, false, roomCarry(off, "2026-12-21")), 20);
  // No day turned off and every loaded lead emailed on its day: identical to no carry, for every day of the fortnight.
  const none = holds(new Map());
  const went = [
    ...loaded.map((c) => ({ ...c, first_sent_at: "2026-12-17T15:00:00Z" })),
    { slot: "active", pushed_at: "2026-12-10T01:00:00Z", first_sent_at: "2026-12-10T15:00:00Z" },
    { slot: "active", pushed_at: "2026-12-11T15:00:00Z", first_sent_at: "2026-12-11T16:00:00Z" },
  ];
  for (let i = 0; i < 14; i += 1) {
    const d = new Date(Date.parse("2026-12-14T12:00:00Z") + i * 86_400_000).toISOString().slice(0, 10);
    assert.equal(newInvestorRoom(went, d, settings, 30, 2, null, false, roomCarry(none, d)), newInvestorRoom(went, d, settings, 30, 2, null, false), d);
    assert.equal(newInvestorRoom(went, d, settings, 30, 2, null, false, roomCarry(null, d)), newInvestorRoom(went, d, settings, 30, 2, null, false), `${d} no holds`);
  }
});

test("what still waits in Instantly takes places first: unsent leads and follow-ups held by a break (CEO, 2026-12-22)", async () => {
  const { DEFAULT_LIVE_SETTINGS, newInvestorRoom, roomCarry, sendDayHolds } = await import("./live.ts");
  const settings = { ...DEFAULT_LIVE_SETTINGS }; // follow-ups 7 and 7 days
  const sentDays = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"].map((d) => `${d}T15:00:00Z`);
  const holdsAt = (now: string, extra: string[] = []) => sendDayHolds({ now: at(now), settings, pausedAt: null, sentAt: [...sentDays, ...extra], complete: true });
  const sent = (day: string, n: number, more: Record<string, unknown> = {}) =>
    Array.from({ length: n }, () => ({ slot: "active", pushed_at: `${day}T01:00:00Z`, first_sent_at: `${day}T15:00:00Z`, sent_at: `${day}T15:00:00Z`, last_step: 1, ...more }));
  const straggler6 = () => sent("2026-12-08", 6);
  // No break. Thursday Dec 17's evening push loaded 30 for Friday; Instantly sent 20 of them. The 10
  // left were not counted before, so Friday evening's push loaded a full Monday on top of them.
  const friday = [...sent("2026-12-18", 20), ...Array.from({ length: 10 }, () => ({ slot: "active", pushed_at: "2026-12-18T01:00:00Z" }))];
  const friEvening = holdsAt("2026-12-19T01:00:00Z");
  assert.equal(newInvestorRoom(friday, "2026-12-21", settings, 30, 2, null, false), 30, "before: nothing counted");
  assert.equal(newInvestorRoom(friday, "2026-12-21", settings, 30, 2, null, false, roomCarry(friEvening, "2026-12-21")), 20);
  // A lead that bounced, or whose fund replied, waits for nothing.
  const gone = friday.map((c, i) => (i === 20 ? { ...c, bounced_at: "2026-12-18T16:00:00Z" } : i === 21 ? { ...c, fund_stopped_at: "2026-12-18T16:00:00Z" } : c));
  assert.equal(newInvestorRoom(gone, "2026-12-21", settings, 30, 2, null, false, roomCarry(friEvening, "2026-12-21")), 22);

  // The break: nothing sent Dec 21 to Jan 1, resumed Monday Jan 4. Held: the first follow-up of the
  // Dec 15 first emails (due Dec 22) and of the Dec 18 ones (due Dec 25), and the second follow-up of
  // the Dec 11 ones (their first went Dec 18, so the second was due Dec 25).
  const contacts = [
    ...sent("2026-12-15", 12),
    ...sent("2026-12-18", 8),
    ...sent("2026-12-11", 5, { last_step: 2, sent_at: "2026-12-18T15:00:00Z" }),
    // Both follow-ups sent: nothing more to come.
    ...sent("2026-12-01", 4, { last_step: 3, sent_at: "2026-12-15T15:00:00Z" }),
    // Replied: its follow-ups stopped.
    ...sent("2026-12-15", 3, { replied_at: "2026-12-16T15:00:00Z" }),
  ];
  // Monday Jan 4, 8 am: the push sizing today sees 25 follow-ups waiting.
  const monMorning = holdsAt("2027-01-04T13:00:00Z");
  assert.equal(newInvestorRoom(contacts, "2027-01-04", settings, 30, 2, null, false), 30, "before: a full day of new investors on top of the held follow-ups");
  assert.equal(newInvestorRoom(contacts, "2027-01-04", settings, 30, 2, null, false, roomCarry(monMorning, "2027-01-04")), 5);
  // Monday evening: 20 of them went today (their step and time moved on). The push for Tuesday sees the 5 left.
  const afterMonday = contacts.map((c, i) => (i < 20 ? { ...c, last_step: 2, sent_at: "2027-01-04T15:00:00Z" } : c));
  const monEvening = holdsAt("2027-01-05T01:00:00Z", ["2027-01-04T15:00:00Z"]);
  assert.equal(newInvestorRoom(afterMonday, "2027-01-05", settings, 30, 2, null, false, roomCarry(monEvening, "2027-01-05")), 25);
  // And they still used Monday's places: a same-day push on Monday afternoon gets 30 - 20 sent - 5 waiting.
  assert.equal(newInvestorRoom(afterMonday, "2027-01-04", settings, 30, 2, null, false, roomCarry(monEvening, "2027-01-04")), 5);
  // Their second follow-up is counted a week after the first one really went (Jan 11), not from the first email's day.
  const allWent = afterMonday.map((c, i) => (i >= 20 && i < 25 ? { ...c, last_step: 3, sent_at: "2027-01-05T15:00:00Z" } : c));
  const later = holdsAt("2027-01-09T01:00:00Z", ["2027-01-04T15:00:00Z", "2027-01-05T15:00:00Z", "2027-01-06T15:00:00Z", "2027-01-07T15:00:00Z", "2027-01-08T15:00:00Z"]);
  assert.equal(newInvestorRoom(allWent, "2027-01-11", settings, 30, 2, null, false, roomCarry(later, "2027-01-11")), 10);
  assert.equal(newInvestorRoom(allWent, "2027-01-08", settings, 30, 2, null, false, roomCarry(later, "2027-01-08")), 30);
  // Asked on Monday morning about TUESDAY (the next-batch card): Monday's own emails are going out, not
  // waiting, so only what was due before Monday counts. (The 25 held follow-ups are from before Monday.)
  const todays = [...contacts, ...Array.from({ length: 6 }, () => ({ slot: "active", pushed_at: "2027-01-04T12:00:00Z" }))];
  assert.equal(newInvestorRoom(todays, "2027-01-05", settings, 30, 2, null, false, roomCarry(monMorning, "2027-01-05")), 5);
  assert.equal(newInvestorRoom(todays, "2027-01-05", settings, 30, 2, null, false, roomCarry(monEvening, "2027-01-05")), 0, "once Monday's window has closed, Monday's unsent leads wait too");
  // A follow-up that went today and bounced frees its place for the same-day Swap, as on main.
  const bouncedFollowup = afterMonday.map((c, i) => (i === 0 ? { ...c, bounced_at: "2027-01-04T16:00:00Z" } : c));
  assert.equal(newInvestorRoom(bouncedFollowup, "2027-01-04", settings, 30, 2, null, false, roomCarry(monEvening, "2027-01-04")), 5);
  assert.equal(newInvestorRoom(bouncedFollowup, "2027-01-04", settings, 30, 2, null, true, roomCarry(monEvening, "2027-01-04")), 6);
  // Nothing older than 45 days is believed to be waiting.
  const old = Array.from({ length: 9 }, () => ({ slot: "active", pushed_at: "2026-11-02T01:00:00Z" }));
  assert.equal(newInvestorRoom(old, "2027-01-04", settings, 30, 2, null, false, roomCarry(monMorning, "2027-01-04")), 30);
  // The sent days unreadable: every overdue follow-up counts (less room, never more).
  assert.equal(newInvestorRoom(straggler6(), "2026-12-21", settings, 30, 2, null, false, { sends: () => true, from: "2026-12-21", waiting: { sentDays: null } }), 24);
  // A follow-up overdue from a day the campaign DID send (a missed record, a fund Instantly stopped) is not a queue.
  const straggler = straggler6();
  assert.equal(newInvestorRoom(straggler, "2026-12-21", settings, 30, 2, null, false, roomCarry(friEvening, "2026-12-21")), 30);
});
