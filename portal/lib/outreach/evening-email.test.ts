import assert from "node:assert/strict";
import { test } from "node:test";
import { bounceTrend, clientDecisions, clientFixes, eveningEmail, investorsReached, pctText, quietReason, returnDate, type EveningClient, type EveningInput, type EveningPause } from "./evening-email.ts";
import type { JobStatus } from "./scheduled-jobs.ts";

const FRI = "2026-12-18";
const client = (over: Partial<EveningClient> = {}): EveningClient => ({
  id: "c1",
  company: "Acme",
  testPilot: false,
  pause: null,
  off: null,
  firsts: 10,
  followups: 5,
  planned: 15,
  swapsSent: 0,
  bounced: 0,
  bounceKinds: { address: 0, firm: 0, unknown: 0 },
  trend: null,
  stopped: [],
  pendingReplies: 0,
  replies: [],
  chase: [],
  toDate: { reached: 100, repliedBy: 4, interested: 1 },
  inbox: { state: "ok", value: "Connected", detail: "Fine." },
  running: { state: "ok", value: "Running", detail: "Fine." },
  check: { verdict: "ok", label: "All good", findings: [] },
  softLaunch: null,
  link: "https://x/admin/clients/c1/analytics",
  ...over,
});
const pause = (over: Partial<EveningPause> = {}): EveningPause => ({ by: "admin", reason: "other", note: "Holidays.", back: { day: "2027-01-15", exact: true }, isNew: false, ...over });
const paused = (over: Partial<EveningClient> = {}) => client({ pause: pause(), firsts: 0, followups: 0, planned: 0, ...over });
const jobOk: JobStatus = { job: "presend", label: "Nightly push", when: "daily 01:00 UTC", state: "ok", lastRun: "2026-12-14T01:00:00Z", text: "ok" };
const failed: JobStatus = { ...jobOk, label: "Send Day Guard", when: "daily 10:00 UTC", state: "missed", text: "didn't run when expected" };
const input = (clients: EveningClient[], over: Partial<EveningInput> = {}): EveningInput => ({ day: FRI, clients, errors: [], jobs: [jobOk], warRoomLink: "https://x/admin/war-room", ...over });

test("percent: #,##0.0%, a dash with nothing to divide by", () => {
  assert.equal(pctText(71, 79), "89.9%");
  assert.equal(pctText(0, 0), "–");
});

test("Dec 18, as it should have read: paused for the holidays that afternoon, one decision, one to chase", () => {
  const aegis = client({
    id: "g", company: "Aegis360", pause: pause(), firsts: 0, followups: 13, planned: 13, replies: [{ fund: "Backswing Ventures", label: "pass" }], softLaunch: "Soft Launch day 5 of 10",
    toDate: { reached: 33, repliedBy: 4, interested: 1 },
    // Paused: neither the paused campaign nor the Daily Check's advice is his to act on.
    running: { state: "problem", value: "Paused", detail: "The campaign is paused." },
    check: { verdict: "problem", label: "Problem", findings: [{ level: "problem", what: "2 of 2 planned first emails not loaded.", fix: "Approve more investors: nothing more can go today." }] },
  });
  const month = pause({ back: { day: "2027-01-01", exact: false } });
  const argentl = client({
    id: "a", company: "Argentl", pause: month, firsts: 30, followups: 0, planned: 30, bounced: 4, bounceKinds: { address: 1, firm: 1, unknown: 2 },
    trend: { days: 3, recent: { firsts: 89, bounced: 12 }, before: { firsts: 87, bounced: 7 } },
    replies: [{ fund: "Crane Venture Partners", label: "pass" }],
    chase: [{ fund: "Beta Boom", label: "other", day: "2026-12-15", summary: "Asks Nabil to fill out\ntheir intake form." }],
    toDate: { reached: 157, repliedBy: 10, interested: 3 },
    link: "https://x/admin/clients/a/analytics",
  });
  const dex = client({ id: "d", company: "Dex World", pause: month, firsts: 30, followups: 0, planned: 30, toDate: { reached: 136, repliedBy: 3, interested: 0 } });
  const e = eveningEmail(input([dex, argentl, aegis]));
  assert.equal(e.subject, "Day done · Fri, Dec 18 · 1 decision, 1 to chase");
  assert.equal(
    e.body,
    [
      "DECIDE",
      "- Argentl: 13.5% of first emails bounced in the last 3 sending days (12 of 89), 8.0% before. Which pace does it restart at?",
      "",
      "CHASE",
      "- Argentl · Beta Boom (other, Dec 15): not opened by the client. Asks Nabil to fill out their intake form.",
      "",
      "TODAY",
      "60 new investors · 13 follow-ups · 4 bounces",
      "- Aegis360: 13 follow-ups · Soft Launch day 5 of 10",
      "- Argentl: 30 new · 4 bounces (1 bad address, 1 blocked by the fund's mail policy, 2 with no reason given)",
      "- Dex World: 30 new",
      "",
      "REPLIES SINCE THE LAST EMAIL",
      "- Aegis360 · Backswing Ventures: pass",
      "- Argentl · Crane Venture Partners: pass",
      "",
      "TO DATE",
      "326 investors reached · 17 replied (5.2%) · 4 interested",
      "",
      "PAUSED",
      "- Aegis360: back Fri, Jan 15",
      "- Argentl: back in January 2027, no day set",
      "- Dex World: back in January 2027, no day set",
      "",
      "Argentl: https://x/admin/clients/a/analytics",
      "War Room: https://x/admin/war-room",
    ].join("\n"),
  );
});

test("all well: the subject and the body say so", () => {
  const e = eveningEmail(input([client()]));
  assert.equal(e.subject, "Day done · Fri, Dec 18 · All well");
  assert.match(e.body, /^Nothing needs you\.\n\nTODAY\n10 new investors · 5 follow-ups · 0 bounces\n- Acme: 10 new · 5 follow-ups\n/);
});

test("what broke, one sentence each; nothing for a paused client", () => {
  const over: Partial<EveningClient> = {
    firsts: 7, planned: 15,
    inbox: { state: "problem", value: "Disconnected", detail: "Reconnect it in Instantly." },
    stopped: [{ person: "Pat", fund: "Initialized" }],
    check: { verdict: "watch", label: "Watch", findings: [
      { level: "watch", what: "The daily limit is 17.", fix: "Raise it to 30." },
      { level: "watch", what: "1 Swap not pushed today.", fix: "Nothing to do today: it goes first tomorrow." },
      { level: "watch", what: "Same.", fix: "Same." },
    ] },
  };
  assert.deepEqual(clientFixes(client(over)), [
    "Inbox: Reconnect it in Instantly.",
    "12 of 15 planned emails went out.",
    "1 follow-up not sent: Instantly stopped on a reply Rupert has no record of (Pat, Initialized). Check the lead in Instantly.",
    "The daily limit is 17. Fix: Raise it to 30.",
  ]);
  assert.deepEqual(clientFixes(client({ ...over, pause: pause() })), []);
  // Swaps don't hide a shortfall; a day held on purpose isn't one.
  assert.deepEqual(clientFixes(client({ firsts: 30, followups: 0, planned: 30, bounced: 4, swapsSent: 4 })), ["26 of 30 planned emails went out."]);
  assert.deepEqual(clientFixes(client({ off: "Off today", firsts: 0, followups: 0, running: { state: "pending", value: "Holiday", detail: "Paused for a holiday." } })), []);
  assert.deepEqual(clientFixes(client({ check: null })), ["Daily Check couldn't run."]);
  assert.deepEqual(clientFixes(client({ check: null, off: "Not a sending day", firsts: 0, followups: 0 })), []);
});

test("bounces: a decision from 10% and 3 bounces, only on a day that sent first emails", () => {
  const trend = { days: 3, recent: { firsts: 30, bounced: 3 }, before: { firsts: 0, bounced: 0 } };
  assert.deepEqual(clientDecisions(client({ trend }), FRI), ["10.0% of first emails bounced in the last 3 sending days (3 of 30). Slow down or keep the pace?"]);
  assert.deepEqual(clientDecisions(client({ trend, firsts: 0 }), FRI), []);
  assert.deepEqual(clientDecisions(client({ trend: { ...trend, recent: { firsts: 31, bounced: 3 } } }), FRI), []);
  assert.deepEqual(clientDecisions(client({ bounced: 3, firsts: 20, followups: 0 }), FRI), ["15.0% of today's emails bounced (3 of 20). Slow down or keep the pace?"]);
  assert.deepEqual(clientDecisions(client({ pendingReplies: 2 }), FRI), ["2 replies waiting for your review."]);
});

test("a stop by the client is raised once, a planned pause never, a restart from 4 days before", () => {
  const p = (over: Partial<EveningPause>, day = FRI) => clientDecisions(paused({ pause: pause(over) }), day);
  assert.deepEqual(p({ isNew: true }), []);
  assert.deepEqual(p({ by: "client", reason: "reply_problem", note: "Wrong fund.", isNew: true }), ["stopped by the client. A problem with a reply or an investor: Wrong fund."]);
  assert.deepEqual(p({ by: "client" }), []);
  assert.deepEqual(p({}, "2027-01-08"), []);
  assert.deepEqual(p({}, "2027-01-11"), ["due back Fri, Jan 15. It stays paused until you resume it."]);
  assert.deepEqual(p({}, "2027-01-18"), ["was due back Fri, Jan 15. It stays paused until you resume it."]);
  const month = { back: { day: "2027-01-01", exact: false } };
  assert.deepEqual(p(month, "2026-12-31"), []);
  assert.match(p(month, "2027-01-04")[0], /^due back in January 2027, no day set\./);
  // No date at all: Mondays only.
  assert.deepEqual(p({ back: null }, "2026-12-22"), []);
  assert.match(p({ back: null }, "2026-12-21")[0], /^paused with no return date\./);
});

test("return date read from the notes", () => {
  const on = (note: string | null, ...more: string[]) => returnDate([note, ...more], "2026-12-18");
  assert.deepEqual(on("December wave of 39 funds; pause after Fri Dec 18, back Jan 15."), { day: "2027-01-15", exact: true });
  assert.deepEqual(on(null, "As agreed with Nabil, we pause for holiday season and back in January 2027."), { day: "2027-01-01", exact: false });
  assert.deepEqual(on("Resume on January 5th, 2027"), { day: "2027-01-05", exact: true });
  assert.deepEqual(on("back Dec 28"), { day: "2026-12-28", exact: true });
  assert.deepEqual(on("back in December"), { day: "2026-12-01", exact: false });
  assert.equal(on("Back when the deck is ready, we may restart marketing"), null);
  assert.equal(on("back Feb 31"), null);
  assert.equal(on("pause from Dec 18"), null);
  // Stale or loose notes: a past date never becomes next year's; a later mention or note still counts.
  assert.equal(returnDate(["back Jan 5"], "2027-01-20"), null);
  assert.equal(on("back Jan 5, 2026"), null);
  assert.equal(on("Resume once the Nov 30 batch is reviewed"), null);
  assert.deepEqual(on("Wave 2 resumes Dec 7, then holiday pause. Back Jan 5"), { day: "2027-01-05", exact: true });
  assert.deepEqual(on("back Dec 1", "back Jan 5"), { day: "2027-01-05", exact: true });
});

test("quiet: every client paused and nothing happened; anything new sends it", () => {
  const quiet = (c: Partial<EveningClient> = {}, over: Partial<EveningInput> = {}) => Boolean(quietReason(input([paused(), paused({ id: "b", company: "Beta", ...c })], { day: "2026-12-22", ...over })));
  assert.equal(quiet(), true);
  assert.equal(quiet({ chase: [{ fund: "F", label: "interested", day: "2026-12-14", summary: "" }] }), true);
  assert.equal(quiet({ pause: null }), false);
  assert.equal(quiet({ pause: pause({ isNew: true }) }), false);
  assert.equal(quiet({ replies: [{ fund: "F", label: null }] }), false);
  assert.equal(quiet({ pendingReplies: 1 }), false);
  assert.equal(quiet({ followups: 1 }), false);
  assert.equal(quiet({ bounced: 1 }), false);
  assert.equal(quiet({}, { day: "2027-01-11" }), false);
  assert.equal(quiet({}, { errors: ["Gamma: timed out"] }), false);
  assert.equal(quiet({}, { jobs: [failed] }), false);
  // A running Test Pilot doesn't break it; with no live client the email says so.
  assert.ok(quietReason(input([paused(), client({ testPilot: true })])));
  assert.equal(quietReason(input([])), null);
});

test("failed jobs and unreadable clients are to fix", () => {
  const e = eveningEmail(input([client()], { errors: ["Beta: timed out"], jobs: [jobOk, failed] }));
  assert.equal(e.subject, "Day done · Fri, Dec 18 · 2 to fix");
  assert.match(e.body, /^FIX\n- Couldn't load Beta: timed out\n- Job Send Day Guard \(daily 10:00 UTC\): didn't run when expected\n/);
});

test("Test Pilots come last and never count", () => {
  const e = eveningEmail(input([client({ company: "Rupert Test", testPilot: true, firsts: 0, followups: 0 }), client()]));
  assert.equal(e.subject, "Day done · Fri, Dec 18 · All well");
  assert.match(e.body, /TODAY\n10 new investors/);
  assert.match(e.body, /TEST PILOTS \(not counted above\)\n- Rupert Test: nothing sent · 0 of 15 planned emails went out\./);
});

test("per investor: follow-ups don't count, a bounce counts against the day of the first email", () => {
  const ev = (event_type: string, lead: string, day: string, step = 1) => ({ event_type, lead_email: lead, step, at: `${day}T15:00:00Z` });
  const day = (d: string, n: number, tag: string) => Array.from({ length: n }, (_, i) => ev("email_sent", `${tag}${i}@x.vc`, d));
  const events = [
    ...day("2026-12-07", 10, "a"), ...day("2026-12-14", 2, "s"), ...day("2026-12-16", 10, "b"), ...day("2026-12-17", 10, "c"), ...day("2026-12-18", 10, "d"),
    ev("email_sent", "a1@x.vc", "2026-12-18", 2),
    ev("email_bounced", "A0@x.vc", "2026-12-18"), ev("email_bounced", "b0@x.vc", "2026-12-16"), ev("email_bounced", "d0@x.vc", "2026-12-18"),
  ];
  assert.equal(investorsReached(events, "America/New_York"), 39);
  assert.deepEqual(bounceTrend(events, "America/New_York"), { days: 3, recent: { firsts: 30, bounced: 2 }, before: { firsts: 12, bounced: 1 } });
  assert.equal(bounceTrend(day("2026-12-07", 30, "a"), "America/New_York"), null);
});

test("welcome emails not seen: their own section and count; a new one breaks the quiet", () => {
  const unseen = [{ text: "Acme · a@acme.com: no click or sign-in since Dec 16.", isNew: true }];
  const e = eveningEmail(input([client()], { unseen, prospectsLink: "https://x/admin" }));
  assert.match(e.subject, /1 welcome not seen$/);
  assert.match(e.body, /WELCOME NOT SEEN\n- Acme · a@acme\.com/);
  assert.match(e.body, /Prospects: https:\/\/x\/admin\n/);
  assert.equal(quietReason(input([paused()], { day: "2026-12-22", unseen })), null);
  assert.ok(quietReason(input([paused()], { day: "2026-12-22", unseen: [{ ...unseen[0], isNew: false }] })));
});
