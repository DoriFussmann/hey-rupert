import assert from "node:assert/strict";
import { test } from "node:test";
import { clientVerdict, eveningEmail, fundLines, pctText, type EveningClient } from "./evening-email.ts";
import type { JobStatus } from "./scheduled-jobs.ts";

const okCell = { state: "ok", value: "Running", detail: "Fine." };
const client = (over: Partial<EveningClient> = {}): EveningClient => ({
  id: "c1",
  company: "Acme",
  testPilot: false,
  paused: false,
  off: null,
  sent: 15,
  planned: 15,
  bounced: 0,
  bounces: [],
  unhandledBounces: 0,
  stopped: [],
  pendingReplies: 0,
  repliesToday: [],
  toDate: { sent: 100, bounced: 2, replies: 4 },
  inbox: { state: "ok", value: "Connected", detail: "Fine." },
  running: okCell,
  check: { verdict: "ok", label: "All good", findings: [] },
  softLaunch: null,
  link: "https://x/admin/clients/c1/analytics",
  ...over,
});
const jobOk: JobStatus = { job: "presend", label: "Nightly Web & Hunter Check and push", when: "daily 01:00 UTC", state: "ok", lastRun: "2026-12-14T01:00:00Z", text: "ok, Sun, Dec 13, 5:00 PM PT" };
const base = { day: "2026-12-17", errors: [], jobs: [jobOk, { ...jobOk, job: "holidays" }], warRoomLink: "https://x/admin/war-room" };

test("percent: #,##0.0%, a dash with nothing to divide by", () => {
  assert.equal(pctText(71, 79), "89.9%");
  assert.equal(pctText(16, 270), "5.9%");
  assert.equal(pctText(0, 0), "–");
});

test("Dec 17, as it should have read: numbers first, replies, one client to check, the rest one line each", () => {
  const argentl = client({
    id: "a",
    company: "Argentl",
    sent: 33,
    planned: 28,
    bounced: 6,
    toDate: { sent: 144, bounced: 13, replies: 10 },
    bounces: [
      { fund: "CRV", swap: "blocked", replacement: "Murat Bicer", domain: "crv.com" },
      { fund: "DN Capital", swap: "blocked", replacement: "Nenad Marovac", domain: "dncapital.com" },
      { fund: "DN Capital", swap: "blocked", replacement: null, domain: "dncapital.com" },
    ],
    // The War Room's "closed short" restates the sending cell (what === fix): not repeated; a waiting Swap is "nothing to do".
    check: {
      verdict: "watch",
      label: "Watch",
      findings: [
        { level: "watch", what: "The day closed short: 27 of 28 delivered.", fix: "The day closed short: 27 of 28 delivered." },
        { level: "watch", what: "1 Swap not pushed today.", fix: "Nothing to do today: the Swap goes first in the next morning's batch." },
      ],
    },
    link: "https://x/admin/clients/a/analytics",
  });
  const dex = client({
    id: "d",
    company: "Dex World",
    sent: 32,
    planned: 29,
    bounced: 2,
    toDate: { sent: 109, bounced: 3, replies: 3 },
    repliesToday: [{ fund: "AltaIR Capital", label: "pass" }],
    bounces: [
      { fund: "Accel", swap: "pushed", replacement: "Andrei Brasoveanu" },
      { fund: "Accel", swap: "none", replacement: null },
    ],
  });
  const aegis = client({ id: "g", company: "Aegis360", sent: 14, planned: 13, toDate: { sent: 36, bounced: 3, replies: 3 }, repliesToday: [{ fund: "Ecosystem Ventures", label: "interested" }], softLaunch: "Soft Launch day 4 of 10" });
  const e = eveningEmail({ ...base, clients: [dex, argentl, aegis] });
  assert.equal(e.subject, "Day done · Thu, Dec 17 · Check: Argentl");
  assert.equal(e.needs, 1);
  assert.equal(
    e.body,
    [
      "Today: 79 sent · 71 delivered (89.9%) · 2 replies (2.8%)",
      "To date: 289 sent · 270 delivered (93.4%) · 16 replies (5.9%)",
      "",
      "Replies today: 2",
      "- Aegis360 · Ecosystem Ventures: interested",
      "- Dex World · AltaIR Capital: pass",
      "",
      "CHECK",
      "",
      "Argentl · 27 delivered (target 28) · 6 bounces",
      "- 6 bounces of 33 sent: 18.2% today, 9.0% to date.",
      "- CRV: fund closed, crv.com rejects our inbox",
      "- DN Capital (2): fund closed, dncapital.com rejects our inbox",
      "Open: https://x/admin/clients/a/analytics",
      "",
      "FINE",
      "- Aegis360: 14 delivered (target 13) · 0 bounces · Soft Launch day 4 of 10",
      "- Dex World: 30 delivered (target 29) · 2 bounces · Accel (2): fund closed, no one left to try",
      "",
      "All 2 jobs ran · War Room: https://x/admin/war-room",
    ].join("\n"),
  );
});

test("all well: nothing to check, the subject says so", () => {
  const e = eveningEmail({ ...base, clients: [client()] });
  assert.equal(e.subject, "Day done · Thu, Dec 17 · All well");
  assert.match(e.body, /\n\nNothing to check\.\n\nFINE\n- Acme: 15 delivered \(target 15\) · 0 bounces\n\nAll 2 jobs ran/);
  assert.doesNotMatch(e.body, /Replies today/);
});

test("a job that failed or had errors goes under Check, and the subject names it", () => {
  const failed: JobStatus = { ...jobOk, job: "holidays", label: "Send Day Guard", when: "daily 10:00 UTC", state: "missed", text: "didn't run when expected" };
  const e = eveningEmail({ ...base, clients: [client()], jobs: [jobOk, failed] });
  assert.equal(e.subject, "Day done · Thu, Dec 17 · Check: 1 job");
  assert.match(e.body, /CHECK\n\nJobs:\n- Send Day Guard \(daily 10:00 UTC\): didn't run when expected/);
  assert.match(e.body, /\n\nWar Room: https:\/\/x\/admin\/war-room$/);
});

test("what needs a look, one sentence each", () => {
  const issues = (over: Partial<EveningClient>) => clientVerdict(client(over)).issues;
  assert.deepEqual(issues({}), []);
  assert.deepEqual(issues({ off: "Off today (day turned off)", sent: 0, planned: 0 }), []);
  assert.deepEqual(issues({ paused: true }), ["Campaign paused."]);
  assert.deepEqual(issues({ inbox: { state: "problem", value: "Disconnected", detail: "Reconnect it in Instantly." } }), ["Inbox: Reconnect it in Instantly."]);
  assert.deepEqual(issues({ sent: 12, planned: 15 }), ["12 of 15 planned emails went out."]);
  // Short only by bounces: not a check (the bounces line says it).
  assert.deepEqual(issues({ sent: 15, planned: 15, bounced: 1 }), []);
  // Two bounces in 30: under the line; 3 of 20 is over it.
  assert.deepEqual(issues({ sent: 30, planned: 30, bounced: 2 }), []);
  assert.deepEqual(issues({ sent: 20, planned: 20, bounced: 3, toDate: { sent: 100, bounced: 5, replies: 0 } }), ["3 bounces of 20 sent: 15.0% today, 5.0% to date."]);
  assert.deepEqual(issues({ pendingReplies: 2 }), ["2 replies waiting for review."]);
  assert.deepEqual(issues({ stopped: [{ person: "Pat", fund: "Initialized" }] }), ["1 follow-up not sent: Instantly stopped on a reply Rupert didn't count (Pat, Initialized). Check the lead in Instantly."]);
  assert.deepEqual(issues({ check: null }), ["Daily Check couldn't run."]);
  assert.deepEqual(issues({ check: { verdict: "watch", label: "Watch", findings: [{ level: "watch", what: "Instantly's daily limit is 17, under the day's cap of 30.", fix: "Raise the daily limit in Instantly to 30." }] } }), [
    "Instantly's daily limit is 17, under the day's cap of 30. Fix: Raise the daily limit in Instantly to 30.",
  ]);
});

test("couldn't load a client: under Check, counted in the subject", () => {
  const e = eveningEmail({ ...base, clients: [client()], errors: ["Beta: timed out"] });
  assert.equal(e.subject, "Day done · Thu, Dec 17 · Check: 1 client not loaded");
  assert.match(e.body, /CHECK\n\nCouldn't load:\n- Beta: timed out/);
});

test("Test Pilots come last, marked, and never count in the numbers or the subject", () => {
  const pilot = client({ id: "p", company: "Rupert Test", testPilot: true, sent: 0, planned: 15 });
  const e = eveningEmail({ ...base, clients: [pilot, client()] });
  assert.equal(e.subject, "Day done · Thu, Dec 17 · All well");
  assert.match(e.body, /^Today: 15 sent · 15 delivered \(100\.0%\)/);
  assert.match(e.body, /Test Pilots \(not counted above\)\n- Rupert Test \(Test Pilot\): 0 delivered \(target 15\) · 0 bounces · check: 0 of 15 planned emails went out\./);
});

test("fund lines: one per fund, the worst outcome wins", () => {
  assert.deepEqual(
    fundLines([
      { fund: "A", swap: "pushed", replacement: "X" },
      { fund: "B", swap: "waiting", replacement: "Y" },
      { fund: "C", swap: "corrected", replacement: null },
      { fund: "D", swap: "handling", replacement: null },
      { fund: "E", swap: "blocked", replacement: null },
    ]),
    ["A: Swapped, sent today", "B: Swap goes out the next send day", "C: resent to a corrected address", "D: being handled tonight", "E: fund closed, its domain rejects our inbox"],
  );
});
