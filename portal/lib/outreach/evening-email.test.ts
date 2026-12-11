import assert from "node:assert/strict";
import { test } from "node:test";
import { clientVerdict, eveningEmail, type EveningClient } from "./evening-email.ts";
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
  inbox: { state: "ok", value: "Connected", detail: "Fine." },
  running: okCell,
  check: { verdict: "ok", label: "All good", findings: [] },
  softLaunch: null,
  link: "https://x/admin/clients/c1/analytics",
  ...over,
});
const jobOk: JobStatus = { job: "presend", label: "Nightly Web & Hunter Check and push", when: "daily 01:00 UTC", state: "ok", lastRun: "2026-12-14T01:00:00Z", text: "ok, Sun, Dec 13, 5:00 PM PT" };
const base = { day: "2026-12-14", errors: [], jobs: [jobOk], warRoomLink: "https://x/admin/war-room" };

test("all well: one email for every client, the subject says so", () => {
  const e = eveningEmail({ ...base, clients: [client(), client({ id: "c2", company: "Beta", sent: 14, planned: 14, softLaunch: "Soft Launch day 4 of 10" })] });
  assert.equal(e.subject, "Day done · Mon, Dec 14 · All well");
  assert.equal(e.needs, 0);
  assert.match(e.body, /^2 live clients: 29 of 29 sent\.\nAll well: every client, every job\./);
  assert.match(e.body, /Beta · Soft Launch day 4 of 10 · All well\nSent 14 of 14 · 0 bounces\nInbox: Connected · Campaign: Running\nDaily Check: All good/);
  assert.match(e.body, /Jobs · all ran\n- Nightly Web & Hunter Check and push \(daily 01:00 UTC\): ok, Sun, Dec 13, 5:00 PM PT/);
  assert.match(e.body, /War Room: https:\/\/x\/admin\/war-room$/);
});

test("needs a look: counted per client and per job; worst first; the Daily Check's findings with the fix now", () => {
  const behind = client({
    id: "c2",
    company: "Zeta",
    sent: 12,
    planned: 15,
    bounced: 1,
    bounces: [{ fund: "Accel", swap: "pushed", replacement: "Dana Lee" }],
    stopped: [{ person: "Pat", fund: "Initialized" }],
    check: { verdict: "watch", label: "Watch", findings: [{ level: "watch", what: "3 of 15 planned first emails not loaded.", fix: "Push the missing 3 now from the client's Live Campaign page." }] },
  });
  const failed: JobStatus = { ...jobOk, job: "holidays", label: "Send Day Guard", when: "daily 10:00 UTC", state: "missed", text: "didn't run when expected (Mon, Dec 14, 2:00 AM PT); last ran Sat, Dec 12, 2:00 AM PT" };
  const e = eveningEmail({ ...base, clients: [client(), behind], jobs: [jobOk, failed] });
  assert.equal(e.subject, "Day done · Mon, Dec 14 · Needs a look (2)");
  assert.match(e.body, /Needs a look: Zeta, 1 job\./);
  // Zeta first, though Acme comes first by name.
  assert.ok(e.body.indexOf("Zeta ·") < e.body.indexOf("Acme ·"));
  assert.match(e.body, /Zeta · Needs a look\nSent 12 of 15 · 1 bounce · 1 follow-up stopped by Instantly\n- Bounce at Accel: Swapped, sent today \(Dana Lee\)\.\n- Not sent, Instantly stopped the sequence on a reply Rupert didn't count: Pat \(Initialized\)\./);
  assert.match(e.body, /Daily Check: Watch\n- 3 of 15 planned first emails not loaded\. Fix now: Push the missing 3 now from the client's Live Campaign page\./);
  assert.match(e.body, /Needs a look: 1 follow-up stopped by Instantly, 11 of 15 delivered, Daily Check: Watch\./);
  assert.match(e.body, /Jobs · 1 needs a look\n- Send Day Guard \(daily 10:00 UTC\): didn't run when expected/);
  // A run whose result listed errors counts too.
  const errs: JobStatus = { ...jobOk, state: "errors", text: "had errors, Sun, Dec 13, 5:00 PM PT" };
  const withErrors = eveningEmail({ ...base, clients: [client()], jobs: [errs] });
  assert.equal(withErrors.subject, "Day done · Mon, Dec 14 · Needs a look (1)");
  assert.match(withErrors.body, /Jobs · 1 needs a look\n- Nightly Web & Hunter Check and push \(daily 01:00 UTC\): had errors/);
});

test("Test Pilots come last, marked, and never count in the subject", () => {
  const pilot = client({ id: "p", company: "Rupert Test", testPilot: true, sent: 0, planned: 15 });
  const e = eveningEmail({ ...base, clients: [pilot, client()] });
  assert.equal(e.subject, "Day done · Mon, Dec 14 · All well");
  assert.match(e.body, /^1 live client: 15 of 15 sent\./);
  assert.match(e.body, /Test Pilots \(not counted above\)\n\nRupert Test \(Test Pilot\) · Needs a look\nSent 0 of 15/);
  assert.ok(e.body.indexOf("Acme ·") < e.body.indexOf("Rupert Test"));
});

test("a client: off today, couldn't load, paused, inbox, replies to review, unhandled bounce", () => {
  assert.equal(clientVerdict(client({ off: "Off today (Weekly Readiness)", sent: 0, planned: 0 })).allWell, true);
  assert.match(eveningEmail({ ...base, clients: [client({ off: "Off today (Weekly Readiness)", sent: 0, planned: 0 })] }).body, /Off today \(Weekly Readiness\): nothing planned\./);
  assert.deepEqual(clientVerdict(client({ paused: true })).issues, ["campaign paused"]);
  assert.deepEqual(clientVerdict(client({ inbox: { state: "watch", value: "Stale", detail: "Not checked today." } })).issues, ["inbox needs a look"]);
  assert.deepEqual(clientVerdict(client({ pendingReplies: 2 })).issues, ["2 replies to review"]);
  assert.deepEqual(clientVerdict(client({ bounced: 1, sent: 16, unhandledBounces: 1 })).issues, ["1 bounce not handled"]);
  assert.deepEqual(clientVerdict(client({ check: null })).issues, ["Daily Check couldn't run"]);
  const broken = eveningEmail({ ...base, clients: [client()], errors: ["Beta: timed out"] });
  assert.equal(broken.subject, "Day done · Mon, Dec 14 · Needs a look (1)");
  assert.match(broken.body, /Couldn't load:\n- Beta: timed out/);
  assert.match(eveningEmail({ ...base, clients: [client({ inbox: { state: "problem", value: "Disconnected", detail: "Reconnect it in Instantly." } })] }).body, /Inbox: Disconnected \(Reconnect it in Instantly\.\)/);
});
