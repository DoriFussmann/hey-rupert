import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_LIVE_SETTINGS } from "./live.ts";
import { OFF_BY_READINESS, federalHolidayOn, offDayFor } from "./holidays.ts";
import { upcomingDays } from "./presend.ts";
import { weekPlan } from "./readiness.ts";
import { weekAhead } from "./war-room.ts";
import {
  STARTED_STEPS,
  allowedWeeks,
  isAutoStep,
  isChecked,
  loadedCell,
  overridesFrom,
  paceTotals,
  plannedDays,
  readLeadItems,
  reconcileLeads,
  requiredCell,
  stillLoaded,
  syncCandidates,
  type LoadedContact,
  requiredOf,
  scopeDays,
  sendingOnFrom,
  shouldAutoCompute,
  stepTitle,
  type PaceCell,
} from "./readiness-flow.ts";

// The guided page after the CEO's walk-through (2026-12-05 evening): auto-computed steps, the
// weeks offered, the step 2 and 3 tables, day choices in the plan and in sending, and step 5's math.

// Go Live approved long ago (the Soft Launch gate, 2026-12-10): full pace from sending day 11, as these tests were written for.
const settings = { ...DEFAULT_LIVE_SETTINGS, full_pace_from: "2000-01-01" };

test("only the steps that spend money or write have a start button; the rest compute by themselves, once", () => {
  // Replacements (20, 2026-12-06) spends money on checks too: its own "Replace all".
  assert.deepEqual(Object.keys(STARTED_STEPS).map(Number), [8, 17, 20]);
  assert.equal(STARTED_STEPS[17], "Push to Instantly");
  for (const n of [1, 2, 3, 4, 5, 6, 7, 11, 12, 13, 14, 15, 16, 18, 19]) assert.ok(isAutoStep(n), `step ${n} computes by itself`);
  for (const n of [8, 9, 10, 17, 20]) assert.equal(isAutoStep(n), false);
  const base = { n: 5, status: "ready" as const, tried: false, busy: false, locked: false };
  assert.ok(shouldAutoCompute(base));
  assert.equal(shouldAutoCompute({ ...base, tried: true }), false, "an error shows a Retry, no loop");
  assert.equal(shouldAutoCompute({ ...base, status: "locked" }), false, "server-side order respected");
  assert.equal(shouldAutoCompute({ ...base, status: "needs_you" }), false, "already computed");
  assert.equal(shouldAutoCompute({ ...base, busy: true }), false);
  assert.equal(shouldAutoCompute({ ...base, locked: true }), false);
  assert.equal(shouldAutoCompute({ ...base, n: 8 }), false, "never starts a paid check");
  assert.equal(stepTitle(5), "Already Loaded");
  assert.equal(stepTitle(6), "Leads to Add");
});

test("weeks offered: this week on a weekday, next week and the week after; nothing earlier", () => {
  assert.deepEqual(allowedWeeks("2026-12-09").choices.map((c) => c.weekStart), ["2026-12-07", "2026-12-14", "2026-12-21"]);
  assert.equal(allowedWeeks("2026-12-09").default, "2026-12-14");
  assert.deepEqual(allowedWeeks("2026-12-05").choices.map((c) => c.weekStart), ["2026-12-07", "2026-12-14"]);
});

test("step 2: off on a holiday or before the start, with the reason", () => {
  const days = scopeDays("2026-12-21", "2026-12-23");
  assert.deepEqual(days.map((d) => d.sending), [false, false, true, true, false]);
  assert.match(days[0].reason!, /Before the campaign starts \(Wed 23 Dec\)/);
  assert.equal(days[4].reason, "Christmas Day");
  assert.deepEqual(scopeDays("2026-12-07", null).map((d) => d.sending), [true, true, true, true, true]);
});

const cells = (caps: number[], defaults: boolean[], locked: boolean[] = [false, false, false, false, false]): PaceCell[] =>
  ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"].map((day, i) => ({ day, cap: caps[i], warmup: caps[i] === 15, defaultSending: defaults[i], offReason: defaults[i] ? null : "Christmas Day", locked: locked[i] }));

test("step 3 totals count checked days only: per client, per day and in all; a locked day never counts", () => {
  const rows = [
    { clientId: "a", cells: cells([30, 30, 30, 30, 30], [true, true, true, true, false]) },
    { clientId: "b", cells: cells([15, 15, 15, 15, 15], [true, true, true, true, false], [true, false, false, false, false]) },
  ];
  const none = paceTotals(rows, {});
  assert.deepEqual(none.perClient, { a: 120, b: 45 });
  assert.equal(none.perDay["2026-12-21"], 30);
  assert.equal(none.perDay["2026-12-25"] ?? 0, 0);
  assert.equal(none.total, 165);
  // a sends on Christmas, drops Tuesday; b tries to check its locked Monday (ignored).
  const choices = { a: { "2026-12-25": true, "2026-12-22": false }, b: { "2026-12-21": true } };
  const t = paceTotals(rows, choices);
  assert.deepEqual(t.perClient, { a: 120, b: 45 });
  assert.equal(t.perDay["2026-12-25"], 30);
  assert.equal(t.perDay["2026-12-22"], 15);
  assert.equal(isChecked(rows[1].cells[0], true), false);
  // Confirm stores only real changes.
  assert.deepEqual(overridesFrom(rows, choices), [
    { clientId: "a", day: "2026-12-22", sending: false },
    { clientId: "a", day: "2026-12-25", sending: true },
  ]);
  assert.deepEqual(overridesFrom(rows, { a: { "2026-12-21": true } }), [], "choosing the default changes nothing");
});

test("day choices in the plan: an unchecked day has no sends and no planned leads; a checked holiday counts at the client's pace", () => {
  const base = { weekStart: "2026-12-21", launchDay: "2026-10-01", sendStartDay: null, settings, followups: 2, contacts: [], waiting: 400, nextPushDay: "2026-12-21" };
  const plain = weekPlan(base);
  assert.equal(plain.sendingDays, 4);
  // No choices: identical to before.
  assert.deepEqual(weekPlan({ ...base, sendingOn: sendingOnFrom(undefined) }), plain);
  assert.deepEqual(weekPlan({ ...base, sendingOn: sendingOnFrom({}) }), plain);
  const choices = { "2026-12-22": false, "2026-12-25": true };
  const plan = weekPlan({ ...base, sendingOn: sendingOnFrom(choices) });
  assert.deepEqual(plan.days.map((d) => d.sending), [true, false, true, true, true]);
  assert.equal(plan.days[1].cap, 0);
  assert.equal(plan.days[4].cap, 30);
  const days = plannedDays(plan);
  assert.equal(days.filter((d) => d === "2026-12-22").length, 0, "nothing planned on the unchecked day");
  assert.equal(days.filter((d) => d === "2026-12-25").length, 30, "the checked holiday is planned at pace");
  assert.equal(plan.required, 120);
  // A day before the start can't be checked into sending (Instantly's start date holds it).
  const started = weekPlan({ ...base, sendStartDay: "2026-12-23", sendingOn: () => true });
  assert.deepEqual(started.days.map((d) => d.sending), [false, false, true, true, true]);
});

test("day choices in sending: the one rule, exactly the holiday rule with no choice", () => {
  for (const day of ["2026-12-25", "2026-12-22", "2026-11-26", "2026-07-03"]) assert.equal(offDayFor(day), federalHolidayOn(day));
  assert.equal(offDayFor("2026-12-22", null), null);
  assert.equal(offDayFor("2026-12-22", false), OFF_BY_READINESS);
  assert.equal(offDayFor("2026-12-25", true), null);
  assert.equal(offDayFor("2026-12-25", false), OFF_BY_READINESS);
});

test("the client's Next 5 Sending Days follow the day choices; without them, Business Days as before", () => {
  const opts = { settings, today: "2026-12-21", liveDay: "2026-10-01", wave2Released: false, followupsPerContact: 2 };
  assert.deepEqual(upcomingDays([], opts).map((d) => d.day), ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-28"]);
  const choices: Record<string, boolean> = { "2026-12-22": false, "2026-12-25": true };
  assert.deepEqual(upcomingDays([], { ...opts, sendingOn: (d) => choices[d] }).map((d) => d.day), ["2026-12-21", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-28"]);
});

test("the War Room's week reads choices only when given", () => {
  const base = { today: "2026-12-20", launchDay: "2026-10-01", sendStartDay: null, settings, followups: 2, contacts: [], queued: 400, nextPushDay: "2026-12-21" };
  const plain = weekAhead(base);
  assert.deepEqual(weekAhead({ ...base, sendingOn: () => undefined }), plain);
  assert.equal(plain[5].sending, false, "Christmas off by default");
  assert.equal(weekAhead({ ...base, sendingOn: (d) => (d === "2026-12-25" ? true : undefined) })[5].sending, true);
});

test("step 5: Instantly's leads read lead by lead; a lead counts as emailed on any sign of a send", () => {
  assert.equal(readLeadItems({ nope: 1 }), null);
  assert.equal(readLeadItems({ items: [{ email: "a@b.co" }] }), null);
  const page = readLeadItems({
    items: [
      { email: "New@Fund.vc", status: 1, timestamp_last_contact: null, status_summary: {} },
      { email: "sent@fund.vc", status: 1, timestamp_last_contact: "2026-12-04T15:00:00Z" },
      { email: "stepped@fund.vc", status: 1, last_step_timestamp_executed: "2026-12-04T15:00:00Z" },
      { email: "done@fund.vc", status: 3 },
      { email: "bounced@fund.vc", status: -1 },
    ],
    next_starting_after: "x",
  })!;
  assert.deepEqual(page.items.map((l) => [l.email, l.emailed]), [
    ["new@fund.vc", false],
    ["sent@fund.vc", true],
    ["stepped@fund.vc", true],
    ["done@fund.vc", true],
    ["bounced@fund.vc", true],
  ]);
  assert.equal(page.next, "x");
});

test("step 5: Rupert's record against Instantly by address; a mismatch is amber, never red", () => {
  const same = reconcileLeads({ instantly: ["A@x.vc", "b@x.vc", "old@x.vc"], rupert: ["a@x.vc", "b@x.vc", "b@x.vc", "old@x.vc"] });
  assert.equal(same.matches, true);
  assert.equal(same.rupertCount, 3, "two contacts with one address are one lead");
  const off = reconcileLeads({ instantly: ["a@x.vc", "manual@x.vc"], rupert: ["a@x.vc", "skipped@x.vc", "c@x.vc"], cap: 1 });
  assert.equal(off.matches, false);
  assert.deepEqual(off.onlyInstantly, { count: 1, sample: ["manual@x.vc"] });
  assert.deepEqual(off.onlyRupert, { count: 2, sample: ["c@x.vc"] });
  assert.equal(loadedCell({ loadedNotEmailed: 10, inInstantly: 2, reconcile: off }).state, "watch");
  assert.equal(loadedCell({ loadedNotEmailed: 10, inInstantly: 3, reconcile: same }).state, "ok");
  assert.equal(loadedCell({ loadedNotEmailed: 10, inInstantly: null, reconcile: null, error: "Instantly 500" }).state, "watch");
  assert.equal(loadedCell({ loadedNotEmailed: 10, inInstantly: 2, reconcile: off, testMode: true }).state, "ok");
});

const contact = (id: string, email: string, over: Partial<LoadedContact> = {}): LoadedContact => ({
  id,
  person: { name: id, email },
  pushed_at: "2026-12-06T22:00:00Z",
  sent_at: null,
  bounced_at: null,
  replied_at: null,
  sequence_stopped_at: null,
  fund_stopped_at: null,
  unsubscribed_at: null,
  ...over,
});

test("step 5: Already loaded counts only leads that will really still send", () => {
  const messages = [
    contact("waiting", "w@x.vc"),
    // Argentl, Israel Muñoz: pushed, never sent, his fund replied (stop_for_company).
    contact("fund-stopped", "israel@actoneventures.com", { fund_stopped_at: "2026-12-07T15:00:00Z" }),
    contact("replied", "r@x.vc", { replied_at: "2026-12-07T15:00:00Z" }),
    contact("stopped", "s@x.vc", { sequence_stopped_at: "2026-12-07T15:00:00Z" }),
    contact("unsub", "u@x.vc", { unsubscribed_at: "2026-12-07T15:00:00Z" }),
    contact("bounced", "b@x.vc", { bounced_at: "2026-12-07T15:00:00Z" }),
    contact("sent", "sent@x.vc", { sent_at: "2026-12-07T15:00:00Z" }),
    contact("not-pushed", "n@x.vc", { pushed_at: null }),
    // Dex World, Carlo Biggio: pushed, never sent, not in Instantly.
    contact("missing", "cbiggio@accel.com"),
  ];
  // Instantly not read: Rupert's record, minus the stopped ones.
  assert.deepEqual(stillLoaded(messages, null).map((m) => m.id), ["waiting", "missing"]);
  // Instantly read: present there too (addresses compared lower-cased).
  const inInstantly = new Set(["w@x.vc", "israel@actoneventures.com"]);
  assert.deepEqual(stillLoaded([...messages, contact("upper", "Up@X.vc")], new Set([...inInstantly, "up@x.vc"])).map((m) => m.id), ["waiting", "upper"]);
  assert.equal(stillLoaded(messages, inInstantly).length, 1);
});

test("step 5: an old address of a bounced contact is bookkeeping, not a mismatch", () => {
  // Argentl, Ping Li: Instantly still has ping.li@ (bounced); Rupert's row holds pli@ (bounced too).
  const r = reconcileLeads({ instantly: ["ping.li@accel.com", "pli@accel.com", "a@x.vc"], rupert: ["pli@accel.com", "a@x.vc"], oldAddresses: { "Ping.Li@accel.com": "Ping Li" } });
  assert.equal(r.matches, true);
  assert.deepEqual(r.oldAddresses, { count: 1, sample: [{ email: "ping.li@accel.com", person: "Ping Li" }] });
  assert.equal(r.onlyInstantly.count, 0);
  const c = loadedCell({ loadedNotEmailed: 0, inInstantly: 3, reconcile: r });
  assert.equal(c.state, "ok");
  assert.match(c.detail, /old address of bounced contacts: nothing to do/);
  // A real unknown stays amber.
  const unknown = reconcileLeads({ instantly: ["ping.li@accel.com", "manual@x.vc"], rupert: [], oldAddresses: { "ping.li@accel.com": "Ping Li" } });
  assert.equal(unknown.matches, false);
  assert.deepEqual(unknown.onlyInstantly.sample, ["manual@x.vc"]);
  assert.equal(loadedCell({ loadedNotEmailed: 0, inInstantly: 2, reconcile: unknown }).state, "watch");
});

test("step 5: Sync may reset only pushed, unsent, unstopped contacts missing from Instantly with no email_sent event", () => {
  const messages = [
    contact("biggio", "cbiggio@accel.com"),
    contact("in-instantly", "here@x.vc"),
    contact("sent-event", "gone@x.vc"),
    contact("sent", "s@x.vc", { sent_at: "2026-12-07T15:00:00Z" }),
    contact("fund-stopped", "f@x.vc", { fund_stopped_at: "2026-12-07T15:00:00Z" }),
    contact("bounced", "b@x.vc", { bounced_at: "2026-12-07T15:00:00Z" }),
    contact("replied", "r@x.vc", { replied_at: "2026-12-07T15:00:00Z" }),
    contact("not-pushed", "n@x.vc", { pushed_at: null }),
    contact("no-email", ""),
  ];
  const picked = syncCandidates(messages, new Set(["here@x.vc"]), new Set(["gone@x.vc"]));
  assert.deepEqual(picked.map((m) => m.id), ["biggio"]);
});

test("step 6 speaks in the flow's terms: To add, Approved and waiting, Short by", () => {
  const short = requiredCell(requiredOf({ slots: 60, unsent: 10, waiting: 80, available: 40 }));
  assert.match(short.detail, /^To add 50; approved and waiting 40/);
  assert.match(short.detail, /Short by 10/);
  assert.doesNotMatch(short.detail, /required|unsent|slots for new leads/i);
  assert.match(requiredCell(requiredOf({ slots: 5, unsent: 10, waiting: 0, available: 0 })).detail, /already full/);
});
