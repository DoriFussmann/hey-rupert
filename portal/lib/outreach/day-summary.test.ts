import assert from "node:assert/strict";
import { test } from "node:test";
import { bounceLine, daySummary, passKind, rangeFrom } from "./day-summary.ts";

const TODAY = "2026-12-02"; // a Wednesday
const LAUNCH = "2026-11-24";

test("rangeFrom: the six presets, clamped to launch and today", () => {
  assert.deepEqual(rangeFrom({ range: "day" }, TODAY, LAUNCH), { preset: "day", from: TODAY, to: TODAY, label: "Today" });
  assert.equal(rangeFrom({ range: "day" }, "2026-12-06", LAUNCH)?.from, "2026-12-04", "Sunday: Friday's summary");
  // Seven sending days back from Wed Dec 2, the weekend skipped: Tue Nov 24.
  assert.deepEqual(rangeFrom({ range: "7d" }, TODAY, "2026-11-02"), { preset: "7d", from: "2026-11-24", to: TODAY, label: "Last 7 sending days" });
  assert.equal(rangeFrom({ range: "7d" }, "2026-12-14", "2026-12-02")?.from, "2026-12-04", "Mon Dec 14: back to Fri Dec 4, seven weekdays");
  assert.equal(rangeFrom({ range: "7d" }, "2026-12-13", "2026-12-02")?.from, "2026-12-03", "a Sunday counts back from Friday");
  assert.equal(rangeFrom({ range: "30d" }, "2026-12-14", "2026-11-02")?.from, "2026-11-03", "thirty weekdays");
  assert.equal(rangeFrom({ range: "30d" }, "2026-12-14", "2026-12-02")?.from, "2026-12-02", "never before the first sending day");
  assert.equal(rangeFrom({ range: "30d" }, TODAY, LAUNCH)?.from, LAUNCH, "never before launch");
  assert.equal(rangeFrom({ range: "wtd" }, TODAY, LAUNCH)?.from, "2026-11-30", "from Monday");
  assert.equal(rangeFrom({ range: "mtd" }, TODAY, LAUNCH)?.from, "2026-12-01");
  assert.equal(rangeFrom({}, TODAY, LAUNCH), null);
  assert.equal(rangeFrom({ range: "nope" }, TODAY, LAUNCH, "day")?.preset, "day");
});

test("passKind reads the verdict note", () => {
  assert.equal(passKind("A page shows this exact address for this person."), "web");
  assert.equal(passKind("Hunter: the mailbox accepts mail."), "hunter");
  assert.equal(passKind("An earlier email was delivered."), "earlier");
});

test("daySummary: sends, delivery, the check at work, bounces handled", () => {
  const at = "2026-12-02T16:00:00Z";
  const messages = [
    { id: "a", email: "a@x.vc", fund_name: "X", send_check: "pass" as const, send_check_at: "2026-12-02T01:00:00Z", send_check_note: "A page shows this exact address for this person." },
    { id: "b", email: "b@accel.com", fund_name: "Accel", send_check: "pass" as const, send_check_at: "2026-12-02T01:00:00Z", send_check_note: "Hunter: the mailbox accepts mail.", bounced_at: at, bounce: { action: "removed", at, replaced_by: "Miles" } },
    { id: "c", email: "c@y.vc", fund_name: "Y", send_check: "fail" as const, send_check_at: "2026-12-02T01:00:00Z", send_check_note: "Left the fund." },
    { id: "d", email: "d@y.vc", fund_name: "Y", send_check: "pass" as const, send_check_at: "2026-12-02T01:00:00Z", send_check_note: "Replied to an earlier email.", replaces_message_id: "c" },
    { id: "e", email: "e@z.vc", fund_name: "Z", send_check: "fail" as const, send_check_at: "2026-12-02T01:00:00Z", send_check_note: "Removed by Rupert." },
  ];
  const ev = (event_type: string, lead_email: string, step: number) => ({ event_type, lead_email, step, at });
  const events = [ev("email_sent", "a@x.vc", 1), ev("email_sent", "b@accel.com", 1), ev("email_bounced", "b@accel.com", 1), ev("email_sent", "q@q.vc", 2), ev("email_opened", "a@x.vc", 1), ev("email_opened", "a@x.vc", 1)];
  const s = daySummary({ messages, events, replies: [], timeZone: "America/New_York", period: { from: TODAY, to: TODAY } });
  assert.deepEqual([s.firsts, s.followups, s.sent, s.delivered, s.bounced, s.opened], [2, 1, 3, 2, 1, 1]);
  assert.deepEqual(s.checks, { passedWeb: 1, passedHunter: 1, passedEarlier: 1, caught: 1 });
  assert.deepEqual(s.bounces, { total: 1, swapped: 1, corrected: 0, inHand: 0, funds: ["Accel"] });
  assert.deepEqual(s.swappedFunds, ["Y"]);
  assert.match(bounceLine(s.bounces), /^1 bounced \(Accel\): 1 Swapped with another partner at the same fund\./);
  assert.equal(bounceLine({ total: 0, swapped: 0, corrected: 0, inHand: 0, funds: [] }), "No bounces.");
});

import { dayFinished, dayVerdict } from "./day-summary.ts";

test("dayVerdict and dayFinished: delivered against plan, and what needs a look", () => {
  const base = { planned: 15, sent: 16, bounced: 1, unhandledBounces: 0, pendingReplies: 0, inboxOk: true, paused: false };
  assert.deepEqual(dayVerdict(base), { delivered: 15, allWell: true, issues: [], label: "All well" });
  assert.equal(dayVerdict({ ...base, sent: 15 }).label, "Needs a look: 14 of 15 delivered");
  assert.match(dayVerdict({ ...base, pendingReplies: 2, inboxOk: false }).label, /inbox needs a look.*2 replies to review/);
  assert.equal(dayFinished(base), true);
  assert.equal(dayFinished({ planned: 15, sent: 15, bounced: 1 }), false, "a Swap is still to go");
  assert.equal(dayFinished({ planned: 14, sent: 15, bounced: 1, pendingSwaps: 1 }), false, "a Swap is being checked");
  assert.equal(dayFinished({ planned: 0, sent: 0, bounced: 0 }), false);
});

test("daySummary: a pass counts on the day its first email goes out once pushed, not the day it was checked", () => {
  const web = "A page shows this exact address for this person.";
  const tz = "America/New_York";
  // Today's evening run: checked and pushed the same evening (Tue Dec 1, ET) for Wed Dec 2. Unchanged.
  const evening = [
    { id: "a", email: "a@x.vc", fund_name: "X", send_check: "pass" as const, send_check_at: "2026-12-02T01:00:00Z", pushed_at: "2026-12-02T01:04:00Z", send_check_note: web },
  ];
  const wed = { from: "2026-12-02", to: "2026-12-02" };
  assert.equal(daySummary({ messages: evening, events: [], replies: [], timeZone: tz, period: wed }).checks.passedWeb, 1);
  assert.equal(daySummary({ messages: evening.map((m) => ({ ...m, pushed_at: null })), events: [], replies: [], timeZone: tz, period: wed }).checks.passedWeb, 1);
  // Checked Saturday Dec 5 (Weekly Readiness), pushed Wednesday evening for Thu Dec 10: counts on Thursday, not Monday.
  const saturday = [{ id: "b", email: "b@y.vc", fund_name: "Y", send_check: "pass" as const, send_check_at: "2026-12-05T20:30:00Z", pushed_at: "2026-12-10T01:02:00Z", send_check_note: web }];
  assert.equal(daySummary({ messages: saturday, events: [], replies: [], timeZone: tz, period: { from: "2026-12-07", to: "2026-12-07" } }).checks.passedWeb, 0);
  assert.equal(daySummary({ messages: saturday, events: [], replies: [], timeZone: tz, period: { from: "2026-12-10", to: "2026-12-10" } }).checks.passedWeb, 1);
  // A fail is still dated by its check.
  const fail = [{ id: "c", email: "c@z.vc", fund_name: "Z", send_check: "fail" as const, send_check_at: "2026-12-02T01:00:00Z", send_check_note: "Left the fund." }];
  assert.equal(daySummary({ messages: fail, events: [], replies: [], timeZone: tz, period: wed }).checks.caught, 1);
});

import { stoppedFollowups, withCountedReplies } from "./day-summary.ts";

test("stoppedFollowups: a follow-up due today that Instantly stopped on a reply Rupert didn't count", () => {
  // Dex, Dec 10, 2026: 15 first emails on Thu Dec 3, follow-up 7 days later; two leads got a "reply"
  // in Instantly on Dec 5 (Rupert's own report in a connected inbox), so their follow-ups never went.
  const settings = { timezone: "America/New_York", to: "17:00", followup_days: [7, 7] as [number, number] };
  const lead = (email: string, extra: Record<string, unknown> = {}) => ({
    email,
    slot: "active",
    pushed_at: "2026-12-03T12:00:00Z",
    planned_send_day: null,
    replied_at: null,
    bounced_at: null,
    unsubscribed_at: null,
    ...extra,
  });
  const messages = [
    lead("florian@468cap.com"),
    lead("Steven@25madison.com"),
    lead("sent@fund.com"),
    lead("quiet@fund.com"),
    lead("real@fund.com", { replied_at: "2026-12-05T18:00:00Z" }),
    lead("later@fund.com", { pushed_at: "2026-12-04T12:00:00Z" }),
  ];
  const stopped = stoppedFollowups({
    messages,
    day: "2026-12-10",
    settings,
    followups: 1,
    instantlyReplied: ["florian@468cap.com", "steven@25madison.com", "real@fund.com", "later@fund.com", "sent@fund.com"],
    sentOnDay: ["sent@fund.com"],
  });
  assert.deepEqual(stopped.map((m) => m.email), ["florian@468cap.com", "Steven@25madison.com"]);
  assert.deepEqual(stoppedFollowups({ messages, day: "2026-12-10", settings, followups: 1, instantlyReplied: [], sentOnDay: [] }), []);
});

test("dayVerdict: stopped follow-ups are named, not counted as missing", () => {
  const v = dayVerdict({ planned: 13, sent: 13, bounced: 0, unhandledBounces: 0, pendingReplies: 0, inboxOk: true, paused: false, stopped: 2 });
  assert.equal(v.label, "Needs a look: 2 follow-ups stopped by Instantly");
  assert.equal(dayFinished({ planned: 13, sent: 13, bounced: 0 }), true);
});

import { deliveryPatch, firstDayOf, sentSincePush } from "./live.ts";

test("firstDayOf: the real first send beats the weekly push's planned day", () => {
  const settings = { timezone: "America/New_York", to: "17:00" };
  // Argentl, Born Capital: pushed Sat Dec 6, planned for Wed Dec 10, Instantly sent it Mon Dec 7.
  const born = { pushed_at: "2026-12-06T18:18:32Z", planned_send_day: "2026-12-10" };
  assert.equal(firstDayOf(born, settings), "2026-12-10", "before it goes: the plan");
  assert.equal(firstDayOf({ ...born, first_sent_at: "2026-12-07T14:51:31Z" }, settings), "2026-12-07");
  // Late: BonAngels, planned Dec 9, sent Dec 10.
  assert.equal(firstDayOf({ pushed_at: "2026-12-06T19:14:52Z", planned_send_day: "2026-12-09", first_sent_at: "2026-12-10T17:04:24Z" }, settings), "2026-12-10");
  // Re-pushed after a bounce: the old send is the old sequence's.
  const repushed = { pushed_at: "2026-12-08T22:00:00Z", planned_send_day: null, first_sent_at: "2026-12-03T15:00:00Z" };
  assert.equal(sentSincePush(repushed), null);
  assert.equal(firstDayOf(repushed, settings), "2026-12-09");
});

test("deliveryPatch: a step-1 send records the first send", () => {
  assert.deepEqual(deliveryPatch("email_sent", "t", 1), { sent_at: "t", last_step: 1, first_sent_at: "t" });
  assert.deepEqual(deliveryPatch("email_sent", "t", 2), { sent_at: "t", last_step: 2 });
});

test("withCountedReplies: a reply from another address counts; the first one, never an automatic one", () => {
  const messages = [{ id: "m1", replied_at: null }, { id: "m2", replied_at: "2026-12-01T00:00:00Z" }, { id: "m3", replied_at: null }];
  const at = (message_id: string | null, day: string, auto = false) => ({ message_id, at: `${day}T12:00:00Z`, auto });
  const out = withCountedReplies(messages, [at("m1", "2026-12-12"), at("m1", "2026-12-11"), at("m2", "2026-12-12"), at("m3", "2026-12-12", true), at(null, "2026-12-12")]);
  assert.deepEqual(out.map((m) => m.replied_at), ["2026-12-11T12:00:00Z", "2026-12-01T00:00:00Z", null]);
});
