import { test } from "node:test";
import assert from "node:assert/strict";
import { batchComplete, firstSendText, firstSendWindow, heldPassFailure, launchProgressText, presendVerdict, spareFor, stepsVerdict, targetSendDay, walkQueue } from "./presend.ts";

const NOW = Date.parse("2026-11-24T04:00:00Z");
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
const role = (result: string, extra = {}) =>
  ({ result, currentTitle: "", newFirm: "", newFirmWebsite: "", newTitle: "", summary: "", evidence: [], ...extra }) as never;
const mailbox = (result: string) => ({ result, score: null, summary: "", suggestedEmail: "" }) as never;
const found = { result: "found", summary: "", evidence: [] } as never;
const notFound = { result: "not_found", summary: "", evidence: [] } as never;
const check = (steps: object, at = daysAgo(10), had_error = false) => ({ status: null, steps, checked_at: at, had_error });
const v = (input: Partial<Parameters<typeof presendVerdict>[0]>) =>
  presendVerdict({ delivery: null, check: null, decision: null, now: NOW, ...input });

test("no proof, no check: run the web search", () => {
  assert.deepEqual(v({}), { kind: "check", reuseMailbox: false });
});

test("our own sends: a reply or delivery in 180 days passes; a bounce fails", () => {
  const base = { last_sent_at: null, delivered_at: null, replied_at: null, bounced_at: null };
  assert.equal(v({ delivery: { ...base, delivered_at: daysAgo(30) } }).kind, "pass");
  assert.equal(v({ delivery: { ...base, replied_at: daysAgo(170) } }).kind, "pass");
  assert.equal(v({ delivery: { ...base, delivered_at: daysAgo(200) } }).kind, "check", "delivery older than 180 days");
  assert.equal(v({ delivery: { ...base, delivered_at: daysAgo(30), bounced_at: daysAgo(5) } }).kind, "fail");
  assert.equal(v({ delivery: { ...base, bounced_at: daysAgo(60), delivered_at: daysAgo(5) } }).kind, "pass", "delivered after the bounce");
});

test("Rupert's decision: remove fails, keep passes, a bounce still beats keep", () => {
  assert.equal(v({ decision: "remove", delivery: { last_sent_at: null, delivered_at: daysAgo(1), replied_at: null, bounced_at: null } }).kind, "fail");
  assert.equal(v({ decision: "keep" }).kind, "pass");
  assert.equal(v({ decision: "keep", delivery: { last_sent_at: null, delivered_at: null, replied_at: null, bounced_at: daysAgo(3) } }).kind, "fail");
});

test("a check under 180 days is reused; older or errored is not", () => {
  assert.equal(v({ check: check({ role: role("confirmed"), public: found }) }).kind, "pass");
  assert.equal(v({ check: check({ role: role("confirmed"), public: found }, daysAgo(181)) }).kind, "check");
  assert.equal(v({ check: check({ role: role("confirmed"), public: found }, daysAgo(1), true) }).kind, "check");
});

test("a fresh Verify Emails check without the address search gets it, reusing Hunter", () => {
  assert.deepEqual(v({ check: check({ role: role("confirmed"), mailbox: mailbox("accept_all") }) }), { kind: "check", reuseMailbox: true });
  assert.equal(v({ check: check({ role: role("confirmed"), mailbox: mailbox("valid") }) }).kind, "pass");
  assert.equal(v({ check: check({ role: role("left_firm"), mailbox: mailbox("valid") }) }).kind, "fail");
  assert.equal(v({ check: check({ role: role("confirmed"), mailbox: mailbox("invalid") }) }).kind, "fail");
});

test("steps: exact address found passes without Hunter; left the fund fails whatever else", () => {
  assert.equal(stepsVerdict({ role: role("not_found"), public: found })?.pass, true);
  assert.equal(stepsVerdict({ role: role("left_firm", { newFirm: "Acme" }), public: found })?.pass, false);
  assert.match(stepsVerdict({ role: role("left_firm", { newFirm: "Acme" }) })!.reason, /Acme/);
  assert.equal(stepsVerdict({ role: role("role_changed") })?.pass, false);
});

test("steps: catch-all servers pass only when the firm's format matches", () => {
  const p = (result: string) => ({ result, pattern: "first.last@" }) as never;
  assert.equal(stepsVerdict({ role: role("confirmed"), public: notFound, mailbox: mailbox("accept_all"), pattern: p("matches") })?.pass, true);
  assert.equal(stepsVerdict({ role: role("confirmed"), public: notFound, mailbox: mailbox("accept_all"), pattern: p("differs") })?.pass, false);
  assert.equal(stepsVerdict({ role: role("confirmed"), public: notFound, mailbox: mailbox("accept_all"), pattern: p("unknown") })?.pass, false);
  assert.equal(stepsVerdict({ role: role("confirmed"), public: notFound, mailbox: mailbox("unknown") })?.pass, false);
  assert.equal(stepsVerdict({ role: role("confirmed"), public: notFound }), null, "Hunter still to run");
});

test("the send day: the evening run (5pm PT, 01:00 UTC) checks and pushes for the next Business Day", () => {
  const tz = "America/Los_Angeles";
  // Mon Nov 30, 5pm PT (Tue 01:00 UTC): Tuesday.
  assert.equal(targetSendDay(Date.parse("2026-12-01T01:00:00Z"), tz), "2026-12-01");
  // Still the same run 40 minutes in: Tuesday.
  assert.equal(targetSendDay(Date.parse("2026-12-01T01:40:00Z"), tz), "2026-12-01");
  // Tue 5am PT (13:00 UTC): the next run is Tuesday evening, for Wednesday.
  assert.equal(targetSendDay(Date.parse("2026-12-01T13:00:00Z"), tz), "2026-12-02");
  // Wed Nov 25, 5pm PT: Thursday is Thanksgiving, so Friday.
  assert.equal(targetSendDay(Date.parse("2026-11-26T01:00:00Z"), tz), "2026-11-27");
  // Fri Nov 27, 5pm PT: Monday.
  assert.equal(targetSendDay(Date.parse("2026-11-28T01:00:00Z"), tz), "2026-11-30");
  assert.equal(targetSendDay(Date.parse("2026-12-01T01:00:00Z"), "America/Detroit"), "2026-12-01");
});

test("spares: about 30% more than the day's room, at least 3", () => {
  assert.equal(spareFor(0), 0);
  assert.equal(spareFor(5), 3);
  assert.equal(spareFor(15), 5);
  assert.equal(spareFor(30), 9);
});

test("batchComplete: Add Leads opens when the batch is full, or as full as the list allows", () => {
  assert.equal(batchComplete({ room: 15, ready: 15, unchecked: 400 }), true);
  assert.equal(batchComplete({ room: 15, ready: 12, unchecked: 400 }), false);
  assert.equal(batchComplete({ room: 15, ready: 12, unchecked: 0 }), true);
  assert.equal(batchComplete({ room: 15, ready: 0, unchecked: 0 }), false);
  assert.equal(batchComplete({ room: 0, ready: 0, unchecked: 10 }), false);
});

test("firstSendWindow: never at once; today only before the window opens, else the next Business Day", () => {
  const w = { timezone: "America/Detroit", from: "09:00", to: "17:00" };
  // Fri Nov 27 2026, 2:48pm Eastern: the window has opened, so Monday.
  assert.deepEqual(firstSendWindow(Date.parse("2026-11-27T19:48:00Z"), w), { day: "2026-11-30", today: false, startsNow: false, from: "09:00", to: "17:00" });
  // 9:05am Eastern: just opened, so the next Business Day.
  assert.equal(firstSendWindow(Date.parse("2026-12-01T14:05:00Z"), w).day, "2026-12-02");
  // 7am Eastern: today, from 9.
  assert.equal(firstSendWindow(Date.parse("2026-11-27T12:00:00Z"), w).today, true);
  assert.equal(firstSendWindow(Date.parse("2026-11-27T12:00:00Z"), w).day, "2026-11-27");
  // 6pm Eastern Friday: Monday.
  assert.equal(firstSendWindow(Date.parse("2026-11-27T23:00:00Z"), w).day, "2026-11-30");
  // Thanksgiving (a federal holiday), before 9: the next Business Day.
  assert.equal(firstSendWindow(Date.parse("2026-11-26T12:00:00Z"), w).day, "2026-11-27");
});

test("the first send in words, on the campaign's clock", () => {
  const settings = { timezone: "America/New_York", from: "09:00", to: "17:00" };
  // Monday Nov 30, 2026, 4:40pm Pacific (7:40pm Eastern): Tuesday.
  assert.equal(firstSendText(settings, Date.parse("2026-12-01T00:40:00Z")), "Tuesday, Dec 1, from 9am Eastern");
  // Tuesday 10:30 Eastern: the window is open, so Wednesday.
  assert.equal(firstSendText(settings, Date.parse("2026-12-01T15:30:00Z")), "Wednesday, Dec 2, from 9am Eastern");
  // Monday 07:00 Eastern: later today.
  assert.equal(firstSendText(settings, Date.parse("2026-11-30T12:00:00Z")), "today, from 9am Eastern");
  // Saturday: Monday.
  assert.equal(firstSendText(settings, Date.parse("2026-11-28T15:30:00Z")), "Monday, Nov 30, from 9am Eastern");
  // Friday after the window closed: Monday.
  assert.equal(firstSendText(settings, Date.parse("2026-12-04T23:00:00Z")), "Monday, Dec 7, from 9am Eastern");
});

test("Go Live progress for Rupert's emails: what is done, what is left, whose move", () => {
  assert.equal(
    launchProgressText({ inbox: "liron@wearedex.com", invoicePaid: true, approved: false }),
    "Go Live steps done: 2 of 3: inbox connected (liron@wearedex.com), first monthly invoice paid.\nStill with the client: approve the launch.",
  );
  assert.equal(
    launchProgressText({ inbox: null, invoicePaid: false, approved: false }),
    "Go Live steps done: 0 of 3.\nStill with the client: connect the inbox, pay the first monthly invoice, approve the launch.",
  );
  const all = launchProgressText({ inbox: "a@b.co", invoicePaid: true, approved: true });
  assert.match(all, /^Go Live steps done: 3 of 3: inbox connected \(a@b\.co\), first monthly invoice paid, launch approved\.\nAll three are in\. Activation is manual/);
  assert.match(all, /Nothing is sent until you activate\.$/);
});

test("Web & Hunter Check: Hunter valid but the firm's format differs is not a pass; a fresh one gets Hunter's lookup", () => {
  const p = (result: string) => ({ result, pattern: "" }) as never;
  const differs = { role: role("confirmed"), public: notFound, mailbox: mailbox("valid"), pattern: p("differs") };
  assert.equal(stepsVerdict(differs)?.pass, false);
  assert.match(stepsVerdict(differs)!.reason, /different format/);
  assert.equal(stepsVerdict({ ...differs, pattern: p("matches") })?.pass, true);
  assert.equal(stepsVerdict({ ...differs, pattern: p("unknown") })?.pass, true);
  assert.equal(stepsVerdict({ ...differs, public: found })?.pass, true, "a page with the exact address still passes");
  assert.deepEqual(v({ check: check(differs) }), { kind: "lookup" });
});

test("nightly walk: a held pass whose address bounced since is failed; one with no new proof stands and costs no check", () => {
  const now = Date.parse("2026-12-09T01:00:00Z");
  // Passed on Saturday (Weekly Readiness), not pushed; then unchecked contacts behind it.
  const queue = [
    { id: "held-bounced", send_check: "pass" as const },
    { id: "held-fine", send_check: "pass" as const },
    { id: "failed", send_check: "fail" as const },
    { id: "new-1", send_check: null },
    { id: "new-2", send_check: null },
  ];
  const walk = walkQueue(queue, 3, new Set());
  assert.deepEqual(walk.window.map((m) => m.id), ["held-bounced", "held-fine", "new-1"]);
  assert.deepEqual(walk.toCheck.map((m) => m.id), ["new-1"], "only unchecked contacts get the Web & Hunter Check");
  assert.deepEqual(walk.passed.map((m) => m.id), ["held-bounced", "held-fine"]);
  // (a) The address bounced at another client on Monday: the pass no longer stands.
  const bounced = { last_sent_at: "2026-12-07T15:00:00Z", delivered_at: null, replied_at: null, bounced_at: "2026-12-07T15:02:00Z" };
  assert.equal(heldPassFailure({ delivery: bounced, decision: null, now }), "An earlier email to this address bounced.");
  // Rupert removed it for this client.
  assert.equal(heldPassFailure({ delivery: null, decision: "remove", now }), "Removed by Rupert.");
  // (b) No new proof: the pass stands (no search, nothing to check).
  assert.equal(heldPassFailure({ delivery: null, decision: null, now }), null);
  assert.equal(heldPassFailure({ delivery: { last_sent_at: "2026-11-01T15:00:00Z", delivered_at: "2026-11-01T15:00:00Z", replied_at: null, bounced_at: null }, decision: null, now }), null);
  assert.equal(heldPassFailure({ delivery: null, decision: "keep", now }), null);
  // A skipped contact doesn't count toward the window.
  assert.deepEqual(walkQueue(queue, 2, new Set(["held-bounced"])).window.map((m) => m.id), ["held-fine", "new-1"]);
});
