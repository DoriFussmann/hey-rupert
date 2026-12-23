import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_LIVE_SETTINGS,
  asLiveSettings,
  campaignWeek,
  capForWeek,
  newInvestorRoom,
  sendingPlan,
  weekLabel,
  weekRange,
  campaignBody,
  clientTotals,
  deliveryPatch,
  fundStage,
  goLiveGaps,
  inboxHealthy,
  isWave2Due,
  leadFor,
  leadsForWave,
  replyText,
  suggestsRelease,
  toInstantlyHtml,
  toInstantlySequenceHtml,
  firstEmailDay,
} from "./live.ts";
import { emailsHash } from "./core.ts";

const emails = [
  { subject: "Ledgerline, seed", body: "Hi Ana,\n\nThree <lines>.\n\nDana" },
  { subject: "Ignored subject", body: "One more.\n\nDana" },
  { subject: "", body: "Last.\n\nDana" },
];

function message(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    person: { fid: "F1", name: "Ana Lopez", first_name: "Ana", title: "Partner", email: `${id}@north.vc`, seq: "Primary" },
    fund_name: "North Fund",
    emails,
    slot: "active" as const,
    status: "approved" as const,
    approved_hash: emailsHash(emails),
    position: 0,
    pushed_at: null as string | null,
    ...extra,
  };
}

test("settings are cleaned and fall back to safe defaults", () => {
  const s = asLiveSettings({ daily_limit: 999, timezone: "bad tz!", from: "18:00", to: "09:00", followup_days: [0, 3], track_opens: false });
  assert.equal(s.daily_limit, 30, "never more than 30 emails a day");
  assert.equal(s.timezone, "America/Detroit");
  assert.deepEqual([s.from, s.to], ["09:00", "17:00"]);
  assert.deepEqual(s.followup_days, [1, 3]);
  assert.equal(s.track_opens, false);
});

test("the campaign: three variable steps, follow-ups in the same thread, stop for company on reply", () => {
  const body = campaignBody("Acme · Hey Rupert", "dana@acme.com", asLiveSettings(null));
  const steps = body.sequences[0].steps;
  assert.equal(steps.length, 3);
  assert.deepEqual(steps.map((s) => s.variants[0].subject), ["{{subject_1}}", "", ""]);
  assert.deepEqual(steps.map((s) => s.delay), [7, 7, 0]);
  assert.equal(body.stop_for_company, true);
  assert.deepEqual(body.email_list, ["dana@acme.com"]);
  assert.deepEqual(Object.entries(body.campaign_schedule.schedules[0].days).filter(([, on]) => on).map(([d]) => d), ["1", "2", "3", "4", "5"]);
  const test = campaignBody("t", "dana@acme.com", asLiveSettings(null), { test: true });
  assert.equal(test.sequences[0].steps[0].delay_unit, "minutes");
});

test("a lead carries its own emails as HTML variables, opt-out and address on every email", () => {
  const lead = leadFor(message("a"), "Not relevant? Tell me.");
  assert.equal(lead.custom_variables.body_1, "Hi Ana,<br/><br/>Three &lt;lines&gt;.<br/><br/>Dana<br/><br/>Not relevant? Tell me.");
  assert.equal(lead.custom_variables.body_2, "One more.<br/><br/>Dana<br/><br/>Not relevant? Tell me.");
  assert.equal(lead.last_name, "Lopez");
  const withAddress = leadFor(message("a"), "Not relevant? Tell me.", undefined, "12 Main St, Austin, TX 78701");
  assert.ok(withAddress.custom_variables.body_1.endsWith("Not relevant? Tell me.<br/>12 Main St, Austin, TX 78701"));
  assert.ok(withAddress.custom_variables.body_2.endsWith("Not relevant? Tell me.<br/>12 Main St, Austin, TX 78701"));
  assert.equal(leadFor(message("a"), "", "dori@test.com").email, "dori@test.com");
  assert.equal(toInstantlyHtml("a & b\r\nc"), "a &amp; b<br/>c");
  assert.equal(toInstantlySequenceHtml("Hi {{firstName}},\n\na & b\r\nc"), "<div>Hi {{firstName}},</div><div><br /></div><div>a &amp; b</div><div>c</div>");
});

test("waves push approved, unpushed, active contacts once each", () => {
  const edited = message("c");
  edited.emails = [{ subject: "x", body: "changed" }, emails[1], emails[2]];
  const all = [message("a"), message("b", { position: 1 }), edited, message("d", { pushed_at: "2026-10-26" }), message("e", { slot: "reserve" })];
  assert.deepEqual(leadsForWave(all, 1).map((m) => m.id), ["a"]);
  assert.deepEqual(leadsForWave(all, 2).map((m) => m.id), ["b"]);
  const now = Date.parse("2026-10-30T00:00:00Z");
  assert.ok(isWave2Due("2026-10-26T00:00:00Z", 3, now));
  assert.ok(!isWave2Due("2026-10-28T00:00:00Z", 3, now));
  assert.ok(!isWave2Due(null, 3, now));
});

test("Go Live gates, in the client's words", () => {
  assert.deepEqual(goLiveGaps({ campaignReady: true, inboxConnected: true, inboxHealthy: true, invoicePaid: true, alreadyLive: false }), []);
  const gaps = goLiveGaps({ campaignReady: false, inboxConnected: true, inboxHealthy: false, invoicePaid: false, alreadyLive: false });
  assert.equal(gaps.length, 3);
  assert.ok(inboxHealthy(1) && !inboxHealthy(2) && !inboxHealthy(-1) && !inboxHealthy(null));
});

test("events update delivery; unknown events change nothing", () => {
  assert.deepEqual(deliveryPatch("email_sent", "t", 2), { sent_at: "t", last_step: 2 });
  assert.deepEqual(deliveryPatch("lead_meeting_booked", "t", null), { meeting_at: "t" });
  assert.equal(deliveryPatch("link_clicked", "t", null), null);
});

test("reply text drops quoted history; labels suggest, Rupert decides", () => {
  assert.equal(replyText("Sounds good, Thursday?\n\nOn Mon, Oct 26, 2026 Dana wrote:\n> Hi", null), "Sounds good, Thursday?");
  assert.equal(replyText("", "<p>Yes&nbsp;please</p><p>Best</p>"), "Yes please\n\nBest");
  assert.ok(suggestsRelease("interested") && !suggestsRelease("out_of_office") && !suggestsRelease(null));
});

test("the client's pipeline counts released replies only", () => {
  const rows = [
    { firm_id: "A", fund_name: "A", pushed_at: "t", sent_at: "t", opened_at: "t", meeting_at: null, bounced_at: null },
    { firm_id: "A", fund_name: "A", pushed_at: "t", sent_at: null, opened_at: null, meeting_at: null, bounced_at: null },
  ];
  assert.equal(fundStage(rows, []), "contacted");
  assert.equal(fundStage(rows, [{ firm_id: "A", label: "pass" }]), "passed");
  assert.equal(fundStage(rows, [{ firm_id: "A", label: "pass" }, { firm_id: "A", label: "interested" }]), "replied");
  assert.equal(fundStage([{ ...rows[0], meeting_at: "t" }], []), "meeting");
  assert.equal(fundStage([{ ...rows[1], pushed_at: null }], []), null);
  assert.deepEqual(clientTotals(rows, [{ firm_id: "A", label: "interested" }]), { funds: 1, contacted: 1, opened: 1, replied: 1, meetings: 0 });
});

import { dripQueue, interleaveByTier, testAddress, testAddressId } from "./live.ts";

test("interleave: every stretch holds the tiers in proportion, order within a tier kept", () => {
  const items = [
    ...Array.from({ length: 2 }, (_, i) => ({ tier: 1, n: `c${i}` })),
    ...Array.from({ length: 6 }, (_, i) => ({ tier: 2, n: `s${i}` })),
    ...Array.from({ length: 4 }, (_, i) => ({ tier: 3, n: `t${i}` })),
  ];
  const out = interleaveByTier(items);
  assert.equal(out.length, 12);
  // The first 6 already hold every tier, roughly 1 : 3 : 2.
  const first = out.slice(0, 6).map((x) => x.tier);
  assert.deepEqual([1, 2, 3].map((t) => first.filter((x) => x === t).length), [1, 3, 2]);
  assert.deepEqual(out.filter((x) => x.tier === 2).map((x) => x.n), ["s0", "s1", "s2", "s3", "s4", "s5"]);
});

function qm(id: string, firm: string, tier: number, position: number, extra: Record<string, unknown> = {}) {
  const m = message(id, { position, ...extra }) as ReturnType<typeof message> & { tier: number; firm_id: string };
  return { ...m, tier, firm_id: firm };
}

test("drip: a daily batch, second contacts only after their fund's first plus the delay", () => {
  const day = 86_400_000;
  const now = Date.parse("2026-11-10T12:00:00Z");
  const sentFiveDaysAgo = new Date(now - 5 * day).toISOString();
  const sentYesterday = new Date(now - day).toISOString();
  const all = [
    qm("a1", "A", 1, 0, { pushed_at: sentFiveDaysAgo }),
    qm("a2", "A", 1, 1),
    qm("b1", "B", 2, 0, { pushed_at: sentYesterday }),
    qm("b2", "B", 2, 1),
    qm("c1", "C", 2, 0),
    qm("d1", "D", 3, 0),
    qm("e2", "E", 4, 1),
  ];
  const queue = dripQueue(all, { delayDays: 3, releasedEarly: false, limit: 0, now });
  // a2 is due (A went out 5 days ago); b2 is not yet; E has no first contact, so e2 counts as a first.
  assert.deepEqual(queue.map((m) => m.id), ["a2", ...interleaveByTier([all[4], all[5], all[6]]).map((m) => m.id)]);
  assert.equal(dripQueue(all, { delayDays: 3, releasedEarly: false, limit: 2, now }).length, 2);
  assert.ok(dripQueue(all, { delayDays: 3, releasedEarly: true, limit: 0, now }).some((m) => m.id === "b2"));
});

test("test addresses go to the test inbox and map back to the contact", () => {
  const address = testAddress("dori@heyrupert.com", { id: "1a2b3c4d-0000-0000-0000-000000000000", fund_name: "Acre Venture Partners", person: { first_name: "Lucas" } });
  assert.equal(address, "dori+acre-venture-partner-lucas-1a2b3c4d@heyrupert.com");
  assert.equal(testAddressId(address), "1a2b3c4d");
  assert.equal(testAddressId("lucas@acre.vc"), null);
});

test("test mode campaigns run in minutes, every day, without stop-for-company", () => {
  const body = campaignBody("t", "dori@x.com", asLiveSettings(null), { testMode: true });
  assert.equal(body.sequences[0].steps[0].delay_unit, "minutes");
  assert.equal(body.stop_for_company, false);
  assert.equal(campaignBody("t", "dori@x.com", asLiveSettings(null)).stop_for_company, true);
});

test("Eastern by default; America/New_York becomes Instantly's America/Detroit", () => {
  assert.equal(asLiveSettings(null).timezone, "America/Detroit");
  assert.equal(asLiveSettings({ timezone: "America/New_York" }).timezone, "America/Detroit");
  assert.deepEqual(asLiveSettings({ ramp: [5, "x", 80] }).ramp, [5, 30]);
});

test("the email cap: 15 a day in weeks 1 and 2, then 30, never more", () => {
  const s = asLiveSettings(null);
  assert.deepEqual([1, 2, 3, 9].map((w) => capForWeek(s, w)), [15, 15, 30, 30]);
  assert.equal(capForWeek({ ramp: [], daily_limit: 99 }, 1), 30);
});

test("new investors fill the room the day's follow-ups and first emails leave", () => {
  const s = asLiveSettings({ followup_days: [4, 5] });
  const at = (day: string) => `${day}T15:00:00Z`;
  const contacts = [
    // First email Mon Nov 2: follow-ups Fri Nov 6 and Wed Nov 11.
    { slot: "active", pushed_at: at("2026-11-02") },
    { slot: "active", pushed_at: at("2026-11-02") },
    { slot: "active", pushed_at: at("2026-11-02"), replied_at: at("2026-11-03") },
    { slot: "active", pushed_at: at("2026-11-06") },
    { slot: "reserve", pushed_at: null },
  ];
  assert.equal(newInvestorRoom(contacts, "2026-11-06", s, 10), 7, "2 follow-ups and 1 first email already today");
  assert.equal(newInvestorRoom(contacts, "2026-11-11", s, 20), 18);
  assert.equal(newInvestorRoom(contacts, "2026-11-11", s, 1), 0);
});

test("campaign weeks are 5 weekdays from the launch day", () => {
  assert.equal(campaignWeek("2026-11-04", "2026-11-04"), 1);
  assert.equal(campaignWeek("2026-11-04", "2026-11-10"), 1);
  assert.equal(campaignWeek("2026-11-04", "2026-11-11"), 2);
  assert.deepEqual(weekRange("2026-11-02", 2), { start: "2026-11-09", end: "2026-11-13" });
  assert.equal(weekLabel("2026-11-30", "2026-12-04"), "Nov 30 – Dec 4");
  assert.equal(weekLabel("2027-01-14", "2027-01-14"), "Jan 14");
});

test("the sending plan reaches everyone, marks the current week, then follow-ups only", () => {
  // Go Live approved for sending day 11 (Mon 16 Nov).
  const plan = sendingPlan({ total: 300, settings: { ...DEFAULT_LIVE_SETTINGS, full_pace_from: "2026-11-16" }, launchDay: "2026-11-02", today: "2026-11-17" });
  assert.equal(plan.reduce((n, w) => n + w.newInvestors, 0), 300);
  assert.deepEqual(plan.slice(0, 3).map((w) => [w.phase, w.cap, w.status]), [
    // "Soft Launch" (CEO 2026-12-10; renamed from its first name), never "Warm-up": the 15/day phase is not Instantly's warm-up.
    ["Soft Launch", 15, "done"],
    // Follow-ups go 7 calendar days (5 business days) after the first email and
    // come first, so week 2 is week 1's follow-ups.
    ["Follow-ups only", 15, "done"],
    ["Full pace", 30, "current"],
  ]);
  assert.equal(plan[plan.length - 1].phase, "Follow-ups only");
  assert.ok(plan.every((w) => w.emails <= w.cap * 5), "never above the day's cap");
  const before = sendingPlan({ total: 40, settings: DEFAULT_LIVE_SETTINGS, launchDay: "2026-11-02", today: null });
  assert.equal(before[0].status, "next");
});

test("each week's new investors split across tiers in proportion, adding up exactly", () => {
  const tiers = [
    { label: "Core", count: 20 },
    { label: "Sphere", count: 112 },
    { label: "Tier 3", count: 98 },
    { label: "Tier 4", count: 70 },
  ];
  const plan = sendingPlan({ total: 300, settings: DEFAULT_LIVE_SETTINGS, launchDay: "2026-11-02", today: null, tiers });
  for (const week of plan) assert.equal(week.byTier.reduce((n, t) => n + t.count, 0), week.newInvestors);
  for (const tier of tiers) {
    const sent = plan.reduce((n, w) => n + (w.byTier.find((t) => t.label === tier.label)?.count ?? 0), 0);
    assert.equal(sent, tier.count, tier.label);
  }
  assert.deepEqual(plan[0].byTier.map((t) => t.label), ["Core", "Sphere", "Tier 3", "Tier 4"]);
});

test("copy by source: two steps, no third email, the follow-up last with no delay after it", () => {
  const body = campaignBody("Argentl · investor outreach", "nabil@argentl.com", DEFAULT_LIVE_SETTINGS, { steps: 2 });
  const steps = body.sequences[0].steps;
  assert.equal(steps.length, 2);
  assert.deepEqual(steps.map((s) => [s.variants[0].subject, s.variants[0].body, s.delay]), [
    ["{{subject_1}}", "{{body_1}}", 7],
    ["", "{{body_2}}", 0],
  ]);
  assert.equal(body.stop_for_company, true);
  assert.equal(campaignBody("x", "a@b.co", DEFAULT_LIVE_SETTINGS).sequences[0].steps.length, 3, "copy by fund type keeps three");
});

test("a lead never carries an empty email", () => {
  const two = [emails[0], emails[1], { subject: "", body: "  " }];
  const lead = leadFor({ ...message("m1"), emails: two }, "Not relevant? Tell me.", undefined, "1 Main St, Austin, TX");
  assert.deepEqual(Object.keys(lead.custom_variables).sort(), ["body_1", "body_2", "subject_1", "subject_2"]);
  assert.match(lead.custom_variables.body_1, /Not relevant\? Tell me\.<br\/>1 Main St, Austin, TX$/);
  assert.match(lead.custom_variables.body_2, /Not relevant\? Tell me\.<br\/>1 Main St, Austin, TX$/);
});

test("one follow-up: only that day is held back, and the plan is shorter than with two", () => {
  const s = asLiveSettings(null);
  const contacts = [{ slot: "active", pushed_at: "2026-11-02T15:00:00Z" }];
  // First email Mon Nov 2; follow-up Mon Nov 9; a second follow-up would be Mon Nov 16.
  assert.equal(newInvestorRoom(contacts, "2026-11-09", s, 15, 1), 14);
  assert.equal(newInvestorRoom(contacts, "2026-11-16", s, 15, 1), 15, "no second follow-up");
  assert.equal(newInvestorRoom(contacts, "2026-11-16", s, 15, 2), 14);
  const one = sendingPlan({ total: 525, settings: s, launchDay: "2026-11-30", today: null, followups: 1 });
  const two = sendingPlan({ total: 525, settings: s, launchDay: "2026-11-30", today: null, followups: 2 });
  assert.equal(one.reduce((n, w) => n + w.newInvestors, 0), 525);
  assert.ok(one.length < two.length, "fewer weeks with one follow-up");
  assert.deepEqual(one.slice(0, 3).map((w) => [w.cap, w.newInvestors]), [
    [15, 75],
    // Week 2 is week 1's follow-ups; week 3 has the room of full pace.
    [15, 0],
    [30, 150],
  ]);
});

test("a test run for a real client: redirect and contact limit are kept, off by default", () => {
  assert.equal(DEFAULT_LIVE_SETTINGS.redirect_to_test_inbox, false);
  assert.equal(DEFAULT_LIVE_SETTINGS.contact_limit, 0);
  const s = asLiveSettings({ redirect_to_test_inbox: true, contact_limit: 20, test_recipient: "DoriFussmann@gmail.com" });
  assert.deepEqual([s.redirect_to_test_inbox, s.contact_limit, s.test_recipient], [true, 20, "dorifussmann@gmail.com"]);
  assert.equal(asLiveSettings({ redirect_to_test_inbox: "yes", contact_limit: -5 }).redirect_to_test_inbox, false);
  assert.equal(asLiveSettings({ contact_limit: -5 }).contact_limit, 0);
  const body = campaignBody("TEST · Acme", "a@b.co", s, { redirected: true, steps: 2 });
  assert.equal(body.stop_for_company, false, "every test address shares one domain");
  assert.equal(body.campaign_schedule.schedules[0].days["0"], false, "real pace: weekdays only");
  assert.equal(body.sequences[0].steps[0].delay_unit, "days");
});

import { upcomingDays } from "./presend.ts";

test("upcomingDays: today's added contacts, then the cap's room each Business Day, follow-ups a week later", () => {
  const settings = { ...asLiveSettings({}), ramp: [15, 15], followup_days: [7, 7] as [number, number] };
  const today = "2026-11-27"; // Friday
  const pushedToday = Array.from({ length: 15 }, (_, i) => ({ ...qm(`t${i}`, `T${i}`, 1, 0, { pushed_at: "2026-11-27T19:41:00Z" }), fund_name: `Fund T${i}` }));
  const waiting = Array.from({ length: 60 }, (_, i) => ({ ...qm(`w${i}`, `W${i}`, 1, 0), fund_name: `Fund W${i}` }));
  const days = upcomingDays([...pushedToday, ...waiting], { settings, today, liveDay: today, wave2Released: false, followupsPerContact: 1 });
  assert.deepEqual(days.map((d) => d.day), ["2026-11-27", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"]);
  assert.deepEqual(days.map((d) => d.firsts), [15, 15, 15, 15, 15]);
  assert.ok(days.every((d) => d.followups === 0), "follow-ups start a week after the first email");
  assert.equal(days[1].funds.length, 4);
  assert.equal(days[1].fundCount, 15);
  // A week on, Friday's follow-ups take the room: no new investors that day.
  const later = upcomingDays([...pushedToday, ...waiting], { settings, today, liveDay: today, wave2Released: false, followupsPerContact: 1, count: 6 });
  assert.equal(later[5].day, "2026-12-04");
  assert.equal(later[5].followups, 15);
  assert.equal(later[5].firsts, 0);
});

test("upcomingDays: a day already full takes no one from the line (not the whole line)", () => {
  const settings = { ...asLiveSettings({}), ramp: [15, 15], followup_days: [7, 7] as [number, number] };
  const today = "2026-12-14"; // Monday
  // Thursday is full: 13 first emails planned for it and 2 follow-ups due (first emails a week earlier).
  const planned = Array.from({ length: 13 }, (_, i) => ({ ...qm(`p${i}`, `P${i}`, 1, 0, { pushed_at: "2026-12-11T22:00:00Z" }), fund_name: `Fund P${i}`, planned_send_day: "2026-12-17" }));
  const earlier = Array.from({ length: 2 }, (_, i) => ({ ...qm(`e${i}`, `E${i}`, 1, 0, { pushed_at: "2026-12-10T15:00:00Z" }), fund_name: `Fund E${i}` }));
  const waiting = Array.from({ length: 200 }, (_, i) => ({ ...qm(`w${i}`, `W${i}`, 1, 0), fund_name: `Fund W${i}` }));
  const days = upcomingDays([...planned, ...earlier, ...waiting], { settings, today, liveDay: "2026-12-02", wave2Released: false, followupsPerContact: 1 });
  const thursday = days.find((d) => d.day === "2026-12-17")!;
  assert.deepEqual([thursday.firsts, thursday.followups], [13, 2]);
  assert.ok(days.every((d) => d.firsts + d.followups <= 15), "no day goes over the cap");
});

test("dripQueue: a contact back in line with a new address after a bounce goes first", () => {
  const a = qm("a", "A", 1, 0);
  const b = qm("b", "B", 1, 0);
  const back = { ...qm("c", "C", 1, 0), bounce: { action: "new_address" } };
  const queue = dripQueue([a, b, back], { delayDays: 7, releasedEarly: false, limit: 0 });
  assert.equal(queue[0].id, back.id);
});

test("firstEmailDay and the room: an evening push counts for the next weekday; a stopped sequence has no follow-ups", () => {
  const s = { timezone: "America/Detroit", to: "17:00", followup_days: [7, 7] as [number, number] };
  assert.equal(firstEmailDay("2026-11-30T15:00:00Z", s), "2026-11-30", "10am Eastern: today");
  assert.equal(firstEmailDay("2026-12-01T01:00:00Z", s), "2026-12-01", "8pm Eastern Monday: Tuesday");
  assert.equal(firstEmailDay("2026-11-28T01:00:00Z", s), "2026-11-30", "8pm Eastern Friday: Monday");
  const evening = Array.from({ length: 5 }, () => ({ slot: "active", pushed_at: "2026-12-01T01:00:00Z" }));
  assert.equal(newInvestorRoom(evening, "2026-12-01", s, 15, 1), 10, "Monday evening's 5 take Tuesday's room");
  assert.equal(newInvestorRoom(evening, "2026-11-30", s, 15, 1), 15);
  const stopped = [{ slot: "active", pushed_at: "2026-11-27T19:41:00Z", sequence_stopped_at: "2026-12-01T00:30:00Z" }];
  assert.equal(newInvestorRoom(stopped, "2026-12-04", s, 15, 1), 15, "no follow-up is coming");
  assert.equal(newInvestorRoom([{ slot: "active", pushed_at: "2026-11-27T19:41:00Z" }], "2026-12-04", s, 15, 1), 14);
});

test("newInvestorRoom: contacts added before the campaign's start date count for the start date", () => {
  const s = { timezone: "America/Detroit", to: "17:00", followup_days: [7, 7] as [number, number] };
  // Added Monday evening (Tuesday's room), activated Tuesday 10am: Instantly starts them Wednesday.
  const added = Array.from({ length: 15 }, () => ({ slot: "active", pushed_at: "2026-12-01T00:31:00Z" }));
  assert.equal(newInvestorRoom(added, "2026-12-02", s, 15, 1, "2026-12-02"), 0, "Wednesday is full");
  assert.equal(newInvestorRoom(added, "2026-12-01", s, 15, 1, "2026-12-02"), 15);
  assert.equal(newInvestorRoom(added, "2026-12-02", s, 15, 1), 15, "without a start date: Tuesday's");
});

import { sameDaySwapOpen } from "./live.ts";

test("drip: a Swapped-in contact goes first, as the fund's first contact", () => {
  const now = Date.parse("2026-12-02T20:00:00Z");
  const all = [
    // The bounced contact: sent, moved to the Swap's old place (wave 2).
    qm("x0", "X", 1, 3, { pushed_at: "2026-12-01T00:30:00Z" }),
    qm("x1", "X", 1, 1),
    // The Swap took place 0.
    qm("x3", "X", 1, 0, { replaces_message_id: "x0" }),
    qm("y0", "Y", 1, 0),
    qm("z0", "Z", 2, 0),
  ];
  const queue = dripQueue(all, { delayDays: 3, releasedEarly: false, limit: 0, now });
  assert.equal(queue[0].id, "x3");
  assert.ok(!queue.some((m) => m.id === "x1"), "the fund's Backup still waits for its first contact plus the delay");
});

test("newInvestorRoom: a first email that bounced the same day frees its place only when asked", () => {
  const s = { followup_days: [5, 5] as [number, number], timezone: "America/New_York", to: "17:00" };
  const contacts = [
    { slot: "active", pushed_at: "2026-12-02T14:00:00Z" },
    { slot: "active", pushed_at: "2026-12-02T14:00:00Z", bounced_at: "2026-12-02T15:50:33Z" },
  ];
  assert.equal(newInvestorRoom(contacts, "2026-12-02", s, 2), 0);
  assert.equal(newInvestorRoom(contacts, "2026-12-02", s, 2, 2, null, true), 1);
});

test("sameDaySwapOpen: a weekday, inside the window, an hour before it closes", () => {
  const s = { timezone: "America/New_York", from: "09:00", to: "17:00" };
  assert.equal(sameDaySwapOpen(Date.parse("2026-12-02T15:51:00Z"), s), true, "10:51am Eastern, Wednesday");
  assert.equal(sameDaySwapOpen(Date.parse("2026-12-02T21:10:00Z"), s), false, "4:10pm: past the cutoff");
  assert.equal(sameDaySwapOpen(Date.parse("2026-12-02T13:00:00Z"), s), false, "8am: before the window");
  assert.equal(sameDaySwapOpen(Date.parse("2026-12-05T16:00:00Z"), s), false, "Saturday");
});

test("newInvestorRoom: a bounce sent back in line with a new address still used its day's place", () => {
  const s = { followup_days: [5, 5] as [number, number], timezone: "America/New_York", to: "17:00" };
  const contacts = [
    { slot: "active", pushed_at: "2026-12-02T14:00:00Z" },
    { slot: "active", pushed_at: null, bounce: { action: "new_address", at: "2026-12-02T15:00:00Z" } },
  ];
  assert.equal(newInvestorRoom(contacts, "2026-12-02", s, 2), 0);
  assert.equal(newInvestorRoom(contacts, "2026-12-03", s, 2), 2);
});

import { isReactionEmail, replyFromElsewhere } from "./live.ts";

test("an emoji reaction email is not a reply", () => {
  assert.equal(isReactionEmail("😞\n\nPrathna Ramesh reacted via Gmail\n<https://www.google.com/gmail/about/>"), true);
  assert.equal(isReactionEmail("Sounds good, Thursday?"), false);
  assert.equal(isReactionEmail(""), false);
});

test("a reply counts as the investor's unless its known sender is at another domain", () => {
  assert.equal(replyFromElsewhere("ma@a16z.com", "prathna@futuresightventures.com"), true);
  assert.equal(replyFromElsewhere("ma@a16z.com", "MA@a16z.com"), false);
  // A colleague or assistant at the fund is the fund replying.
  assert.equal(replyFromElsewhere("ma@a16z.com", "arsho@a16z.com"), false);
  // Sender unknown (lookup failed): treated as the investor, as before.
  assert.equal(replyFromElsewhere("ma@a16z.com", ""), false);
  assert.equal(replyFromElsewhere("ma@a16z.com", null), false);
});

import { replyInAnotherInbox } from "./live.ts";

test("a reply counts only in the client's own sending inbox", () => {
  assert.equal(replyInAnotherInbox("nabil@argentl.com", "dori@thenightventures.com"), true);
  assert.equal(replyInAnotherInbox("nabil@argentl.com", "Nabil@Argentl.com "), false);
  // Unknown on either side: counted, as before.
  assert.equal(replyInAnotherInbox("", "dori@thenightventures.com"), false);
  assert.equal(replyInAnotherInbox("nabil@argentl.com", null), false);
});

import { asReplyVisibility, emailSender, emailsSentSoFar } from "./live.ts";

test("who wrote a reply is read from Instantly's email record, defensively", () => {
  assert.deepEqual(emailSender({ from_address_email: "Chris@Active.vc ", from_address_json: [{ address: "chris@active.vc", name: "Chris Saum" }] }), { email: "chris@active.vc", name: "Chris Saum" });
  assert.deepEqual(emailSender({ from_address_email: "chris@active.vc" }), { email: "chris@active.vc", name: "" });
  assert.deepEqual(emailSender({ from_address_json: [{ address: "chris@active.vc", name: "chris@active.vc" }] }), { email: "chris@active.vc", name: "" });
  assert.deepEqual(emailSender({ from_address_email: "not an address" }), { email: "", name: "" });
  assert.deepEqual(emailSender(null), { email: "", name: "" });
});

test("what a contact received so far: the sent steps that have a body, at least the first", () => {
  const emails = [{ subject: "a", body: "one" }, { subject: "", body: "two" }, { subject: "", body: "" }];
  assert.equal(emailsSentSoFar(emails, 1).length, 1);
  assert.equal(emailsSentSoFar(emails, 2).length, 2);
  assert.equal(emailsSentSoFar(emails, 3).length, 2);
  assert.equal(emailsSentSoFar(emails, null).length, 1);
});

test("an unknown visibility reads as pending; other is the client's lower list", () => {
  assert.equal(asReplyVisibility("other"), "other");
  assert.equal(asReplyVisibility("nonsense"), "pending");
});

import { isRupertAdminEmail } from "./live.ts";

test("Rupert's own admin email in a thread is never a reply, whoever Instantly says sent it", () => {
  assert.equal(isRupertAdminEmail("Client: Dex World\nReview it and pass it to the client: https://www.heyrupert.com/admin/replies?reply=abc"), true);
  assert.equal(isRupertAdminEmail("<a href=\"https://www.HeyRupert.com/admin/clients/1/analytics\">Analytics</a>"), true);
  assert.equal(isRupertAdminEmail("We huddled. We are going to have to pass though."), false);
  assert.equal(isRupertAdminEmail("Saw heyrupert.com, interesting."), false);
  assert.equal(isRupertAdminEmail("Review them: https://hey-rupert-portal.vercel.app/admin/replies"), true);
  assert.equal(isRupertAdminEmail(null), false);
});

import { dripQueue as queueOf, stopsFund } from "./live.ts";
import { emailsHash as hashOf } from "./core.ts";

test("a fund that has replied is done: its other contacts are never added, unless the reply says nothing about the fund", () => {
  assert.equal(stopsFund("pass"), true);
  assert.equal(stopsFund("interested"), true);
  assert.equal(stopsFund("opt_out"), true);
  assert.equal(stopsFund(null), true);
  assert.equal(stopsFund("wrong_person"), false);
  assert.equal(stopsFund("out_of_office"), false);
  const contact = (id: string, firm: string, extra: Record<string, unknown> = {}) =>
    ({ id, firm_id: firm, tier: 1, slot: "active", status: "approved", emails: [], approved_hash: hashOf([]), person: { email: `${id}@x.com`, seq: "Primary" }, pushed_at: null, ...extra }) as never;
  // Without the stop both are queued; with it, only the other fund's contact.
  assert.equal(queueOf([contact("a", "F1"), contact("b", "F2")], { delayDays: 3, releasedEarly: true, limit: 0 }).length, 2);
  const queue = queueOf([contact("a", "F1", { fund_stopped_at: "2026-12-07T15:33:00Z" }), contact("b", "F2")], { delayDays: 3, releasedEarly: true, limit: 0 });
  assert.deepEqual(queue.map((m: { id: string }) => m.id), ["b"]);
});

import { replyText as textOf } from "./live.ts";

test("a reply written above a forwarded email keeps only the reply", () => {
  assert.equal(textOf("We huddled. We are going to have to pass.\n\n---------- Forwarded message ---------\nFrom: Liron\nHi Pat,", ""), "We huddled. We are going to have to pass.");
});

import { addDays as plusDays, sendDayHolds, isPaceDay as paceDay, planPauseNote } from "./live.ts";

test("upcomingDays: on a break the days start on the return day, and follow-ups held by the break go first", () => {
  const settings = { ...asLiveSettings({}), ramp: [15, 15], followup_days: [7, 7] as [number, number], full_pace_from: "2026-12-16" };
  const sentAt: string[] = [];
  for (let d = "2026-12-02"; d <= "2026-12-18"; d = plusDays(d, 1)) if (paceDay(d)) sentAt.push(`${d}T15:00:00Z`);
  const holds = sendDayHolds({ now: Date.parse("2026-12-22T17:00:00Z"), settings, pausedAt: "2026-12-18T23:56:00Z", backDay: "2027-01-04", sentAt, complete: true });
  // 40 first emails went Dec 15 (follow-ups due Dec 22 and 29, both in the break), 10 went Dec 18 (due Dec 25 and Jan 1).
  const dec15 = Array.from({ length: 40 }, (_, i) => ({ ...qm(`a${i}`, `A${i}`, 1, 0, { pushed_at: "2026-12-15T15:00:00Z", first_sent_at: "2026-12-15T16:00:00Z" }), fund_name: `Fund A${i}` }));
  const dec18 = Array.from({ length: 10 }, (_, i) => ({ ...qm(`b${i}`, `B${i}`, 1, 0, { pushed_at: "2026-12-18T15:00:00Z", first_sent_at: "2026-12-18T16:00:00Z" }), fund_name: `Fund B${i}` }));
  // 5 were loaded on the last evening and never emailed: they wait in Instantly.
  const loaded = Array.from({ length: 5 }, (_, i) => ({ ...qm(`l${i}`, `L${i}`, 1, 0, { pushed_at: "2026-12-18T01:02:00Z" }), fund_name: `Fund L${i}` }));
  const waiting = Array.from({ length: 200 }, (_, i) => ({ ...qm(`w${i}`, `W${i}`, 1, 0), fund_name: `Fund W${i}` }));
  const all = [...dec15, ...dec18, ...loaded, ...waiting];
  const days = upcomingDays(all, { settings, today: "2026-12-22", liveDay: "2026-12-02", paceStart: "2026-12-02", wave2Released: false, followupsPerContact: 2, holds, count: 6 });
  assert.deepEqual(days.map((d) => d.day), ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-11"]);
  // The 5 loaded leads get their first email on the day back. Each of the 50 contacts has ONE follow-up
  // waiting (not both): 25 fit beside the 5 first emails, the other 25 go the next day, and new investors
  // take what is left. The second follow-up comes a week after the first one went (Jan 4 + 7 = Jan 11).
  assert.deepEqual(days.map((d) => d.firsts), [5, 5, 30, 30, 30, 0]);
  assert.deepEqual(days.map((d) => d.followups), [25, 25, 0, 0, 0, 30]);
  assert.equal(days[0].funds[0], "Fund L0");
  assert.match(planPauseNote(holds) ?? "", /until Mon, Jan 4/);
  // The return day has come and nobody has resumed yet: the note says so, and what was held still goes first.
  const dueBack = sendDayHolds({ now: Date.parse("2027-01-04T14:00:00Z"), settings, pausedAt: "2026-12-18T23:56:00Z", backDay: "2027-01-04", sentAt, complete: true });
  assert.match(planPauseNote(dueBack) ?? "", /due to start again Mon, Jan 4/);
  const back = upcomingDays(all, { settings, today: "2027-01-04", liveDay: "2026-12-02", paceStart: "2026-12-02", wave2Released: false, followupsPerContact: 2, holds: dueBack });
  assert.deepEqual(back.slice(0, 2).map((d) => [d.day, d.firsts, d.followups]), [["2027-01-04", 5, 25], ["2027-01-05", 5, 25]]);
  // No return day: as before, from the next weekday.
  const noDate = sendDayHolds({ now: Date.parse("2026-12-22T17:00:00Z"), settings, pausedAt: "2026-12-18T23:56:00Z", sentAt, complete: true });
  const plain = upcomingDays(all, { settings, today: "2026-12-22", liveDay: "2026-12-02", paceStart: "2026-12-02", wave2Released: false, followupsPerContact: 2, holds: noDate });
  assert.equal(plain[0].day, "2026-12-22");
  assert.match(planPauseNote(noDate) ?? "", /no return day/);
  assert.equal(planPauseNote(null), null);
});
