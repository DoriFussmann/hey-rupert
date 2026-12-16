import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MIN_SCORED,
  QUIET_DAYS,
  cleanPercent,
  clientOutcome,
  coverage,
  currentEstimate,
  estimatesByPerson,
  firstEstimate,
  isQuiet,
  peopleWithEstimates,
  prospectOutcome,
  score,
  scoreSentence,
  scorecard,
  type ClientFacts,
  type Estimate,
  type PersonEstimates,
  type ProspectFacts,
} from "./estimate.ts";

let n = 0;
const est = (over: Partial<Estimate>): Estimate => ({
  id: `e${++n}`,
  prospectId: null,
  clientId: null,
  percent: 50,
  createdBy: "admin@example.com",
  createdAt: "2026-12-01T10:00:00Z",
  ...over,
});

const prospect = (over: Partial<ProspectFacts>): ProspectFacts => ({ id: "p1", name: "Pat", status: "call_done", archived: false, clientId: null, ...over });
const client = (over: Partial<ClientFacts>): ClientFacts => ({ id: "c1", name: "Cam", archived: false, service_order_agreed_at: null, payment_received_at: null, ...over });
const signed = { service_order_agreed_at: "2026-12-02T00:00:00Z", payment_received_at: "2026-12-03T00:00:00Z" };

const person = (outcome: PersonEstimates["outcome"], percents: number[], key = `k${++n}`): PersonEstimates => ({
  key,
  name: key,
  outcome,
  estimates: percents
    .map((percent, i) => est({ prospectId: key, percent, createdAt: `2026-12-${String(i + 1).padStart(2, "0")}T10:00:00Z` }))
    .reverse(),
});

test("cleanPercent takes whole numbers 0 to 100 only", () => {
  assert.equal(cleanPercent(0), 0);
  assert.equal(cleanPercent(100), 100);
  assert.equal(cleanPercent("60"), 60);
  assert.equal(cleanPercent(60.5), null);
  assert.equal(cleanPercent(-1), null);
  assert.equal(cleanPercent(101), null);
  assert.equal(cleanPercent(""), null);
  assert.equal(cleanPercent("abc"), null);
  assert.equal(cleanPercent(null), null);
});

test("current is the newest estimate, first is the oldest", () => {
  const list = [
    est({ percent: 30, createdAt: "2026-12-01T10:00:00Z" }),
    est({ percent: 70, createdAt: "2026-12-05T10:00:00Z" }),
    est({ percent: 50, createdAt: "2026-12-03T10:00:00Z" }),
  ];
  assert.equal(currentEstimate(list)?.percent, 70);
  assert.equal(firstEstimate(list)?.percent, 30);
  assert.equal(currentEstimate([]), null);
  assert.equal(firstEstimate([]), null);
});

test("outcomes: signed and paid converts, archived or Not a Fit is lost", () => {
  assert.equal(clientOutcome(client(signed)), "converted");
  assert.equal(clientOutcome(client({ ...signed, archived: true })), "converted");
  assert.equal(clientOutcome(client({ service_order_agreed_at: "2026-12-02T00:00:00Z" })), "open");
  assert.equal(clientOutcome(client({ archived: true })), "lost");
  assert.equal(prospectOutcome(prospect({ status: "not_a_fit" })), "lost");
  assert.equal(prospectOutcome(prospect({ archived: true })), "lost");
  assert.equal(prospectOutcome(prospect({ status: "potential" })), "open");
});

test("a prospect who became a client is one person, estimates before and after together", () => {
  const estimates = [
    est({ prospectId: "p1", percent: 20, createdAt: "2026-12-01T10:00:00Z" }),
    est({ clientId: "c1", percent: 80, createdAt: "2026-12-09T10:00:00Z" }),
  ];
  const prospects = [prospect({ id: "p1", clientId: "c1" })];
  const map = estimatesByPerson(estimates, prospects);
  assert.deepEqual([...map.keys()], ["client:c1"]);
  assert.deepEqual(map.get("client:c1")!.map((e) => e.percent), [80, 20]);

  const people = peopleWithEstimates(estimates, prospects, [client({ id: "c1", ...signed })]);
  assert.equal(people.length, 1);
  assert.equal(people[0].key, "client:c1");
  assert.equal(people[0].outcome, "converted");
  assert.equal(firstEstimate(people[0].estimates)?.percent, 20);
});

test("estimates on a person with no facts are left out", () => {
  const people = peopleWithEstimates([est({ clientId: "test-pilot", percent: 90 })], [], []);
  assert.equal(people.length, 0);
});

test("no estimates: nothing scored, too few", () => {
  const people = peopleWithEstimates([], [prospect({ status: "not_a_fit" })], [client(signed)]);
  const s = score(people, "first");
  assert.equal(s.people, 0);
  assert.equal(s.averageEstimate, null);
  assert.equal(s.actualRate, null);
  assert.equal(s.brier, null);
  assert.equal(s.tooFew, true);
  assert.equal(scoreSentence(s), `Too few closed deals to judge yet (0 of ${MIN_SCORED}).`);
});

test("only open people: nothing scored, coverage counts them", () => {
  const people = [person("open", [40]), person("open", [60]), person("open", [])];
  const card = scorecard(people);
  assert.equal(card.first.people, 0);
  assert.equal(card.latest.people, 0);
  assert.deepEqual({ open: card.coverage.open, withEstimate: card.coverage.withEstimate }, { open: 3, withEstimate: 2 });
  assert.equal(card.coverage.missing.length, 1);
});

test("closed people without an estimate are not scored", () => {
  const s = score([person("converted", []), person("lost", [30])], "first");
  assert.equal(s.people, 1);
  assert.equal(s.converted, 0);
});

test("first vs latest: scored on the first by default, the latest on request", () => {
  const people = [person("converted", [30, 90]), person("lost", [70, 10])];
  const first = score(people, "first");
  const latest = score(people, "latest");
  assert.equal(first.averageEstimate, 50);
  assert.equal(latest.averageEstimate, 50);
  assert.equal(first.actualRate, 50);
  // First: (0.3-1)² + (0.7-0)² = 0.49 + 0.49; latest: (0.9-1)² + (0.1)² = 0.01 + 0.01.
  assert.ok(Math.abs(first.brier! - 0.49) < 1e-9);
  assert.ok(Math.abs(latest.brier! - 0.01) < 1e-9);
  assert.equal(first.buckets[1].people, 1); // 30
  assert.equal(first.buckets[3].people, 1); // 70
  assert.equal(latest.buckets[0].people, 1); // 10
  assert.equal(latest.buckets[4].people, 1); // 90
});

test("bucket edges: 20 is in 0–20, 21 in 21–40, 0 and 100 at the ends", () => {
  const s = score([person("lost", [20]), person("converted", [21]), person("lost", [0]), person("converted", [100]), person("lost", [80]), person("lost", [81])], "first");
  assert.deepEqual(
    s.buckets.map((b) => b.people),
    [2, 1, 0, 1, 2],
  );
  assert.equal(s.buckets[0].averageEstimate, 10);
  assert.equal(s.buckets[0].actualRate, 0);
  assert.equal(s.buckets[1].actualRate, 100);
  assert.equal(s.buckets[2].averageEstimate, null);
  assert.equal(s.buckets[2].actualRate, null);
});

test("overall: gap in points and the plain sentence once there are enough", () => {
  // 10 closed: all estimated 60%, 4 converted (40%) = 20 points too optimistic.
  const people = [
    ...Array.from({ length: 4 }, () => person("converted", [60])),
    ...Array.from({ length: 6 }, () => person("lost", [60])),
  ];
  const s = score(people, "first");
  assert.equal(s.tooFew, false);
  assert.equal(s.people, 10);
  assert.equal(s.converted, 4);
  assert.equal(s.gap, 20);
  assert.equal(scoreSentence(s), "Across 10 closed deals your first estimates averaged 60% and 40% became clients: you are 20 points too optimistic.");

  const pessimist = score([...Array.from({ length: 10 }, () => person("converted", [90]))], "latest");
  assert.equal(scoreSentence(pessimist), "Across 10 closed deals your latest estimates averaged 90% and 100% became clients: you are 10 points too pessimistic.");

  const exact = score([...Array.from({ length: 5 }, () => person("converted", [50])), ...Array.from({ length: 5 }, () => person("lost", [50]))], "first");
  assert.equal(scoreSentence(exact), "Across 10 closed deals your first estimates averaged 50% and 50% became clients: your estimates match the outcomes.");
  assert.equal(exact.brier, 0.25);
});

test("nine closed is still too few", () => {
  const s = score(Array.from({ length: 9 }, () => person("lost", [10])), "first");
  assert.equal(s.tooFew, true);
  assert.equal(scoreSentence(s), "Too few closed deals to judge yet (9 of 10).");
});

test("coverage lists the open people without an estimate by name", () => {
  const people = peopleWithEstimates(
    [est({ prospectId: "p1", percent: 40 })],
    [prospect({ id: "p1", name: "Ann" }), prospect({ id: "p2", name: "Ben" }), prospect({ id: "p3", name: "Out", status: "not_a_fit" })],
    [client({ id: "c9", name: "Cleo" })],
  );
  const c = coverage(people);
  assert.equal(c.open, 3);
  assert.equal(c.withEstimate, 1);
  assert.deepEqual(c.missing.sort(), ["Ben", "Cleo"]);
});

// Rules agreed with the CEO on 2026-12-16.

test("for a client, only estimates made before the onboarding link went out are scored", () => {
  const clients = [{ id: "c1", name: "Acme", archived: false, service_order_agreed_at: "2026-11-20T10:00:00Z", payment_received_at: "2026-11-21T10:00:00Z", linkSentAt: "2026-11-01T10:00:00.000Z" }];
  const before = est({ clientId: "c1", percent: 30, createdAt: "2026-10-20T10:00:00.000Z" });
  const after = est({ clientId: "c1", percent: 95, createdAt: "2026-11-10T10:00:00.000Z" });
  const both = peopleWithEstimates([before, after], [], clients);
  assert.equal(both[0].estimates.length, 2, "both stay in the history");
  assert.deepEqual(both[0].scoring?.map((e) => e.percent), [30]);
  assert.equal(score(both, "first").averageEstimate, 30);
  assert.equal(score(both, "latest").averageEstimate, 30, "the late 95% never counts");
  const onlyLate = peopleWithEstimates([after], [], clients);
  assert.equal(score(onlyLate, "first").people, 0, "an estimate made after the link is not scored at all");
});

test("an estimate made on the prospect counts for the client it became", () => {
  const clients = [{ id: "c1", name: "Acme", archived: true, linkSentAt: "2026-11-01T10:00:00.000Z" }];
  const prospects = [{ id: "p1", name: "Ana", status: "converted", archived: false, clientId: "c1" }];
  const people = peopleWithEstimates([est({ prospectId: "p1", percent: 70, createdAt: "2026-10-15T10:00:00.000Z" })], prospects, clients);
  assert.equal(people.length, 1);
  assert.equal(score(people, "first").averageEstimate, 70);
});

test("no movement for 45 days and no next step ahead counts as lost; movement or a next step keeps it open", () => {
  const now = "2026-12-16T20:00:00.000Z";
  const quietProspect = (lastMovementAt: string) => [{ id: "p1", name: "Ana", status: "booked", archived: false, clientId: null, lastMovementAt }];
  const outcome = (lastMovementAt: string, activity?: Record<string, { last?: string; nextStepOn?: string }>, at: string | undefined = now) =>
    peopleWithEstimates([est({ prospectId: "p1" })], quietProspect(lastMovementAt), [], { now: at, activity })[0];
  assert.equal(outcome("2026-10-20T10:00:00.000Z").outcome, "lost");
  assert.equal(outcome("2026-10-20T10:00:00.000Z").quiet, true);
  assert.equal(outcome("2026-11-10T10:00:00.000Z").outcome, "open", "36 days: not yet");
  assert.equal(outcome("2026-10-20T10:00:00.000Z", { "prospect:p1": { last: "2026-12-01T10:00:00.000Z" } }).outcome, "open", "a note is movement");
  assert.equal(outcome("2026-10-20T10:00:00.000Z", { "prospect:p1": { nextStepOn: "2026-12-16" } }).outcome, "open", "a follow-up due today is still ahead");
  assert.equal(outcome("2026-10-20T10:00:00.000Z", { "prospect:p1": { nextStepOn: "2026-12-01" } }).outcome, "lost", "an overdue follow-up is not a next step ahead");
  assert.equal(outcome("2026-10-20T10:00:00.000Z", undefined, "").outcome, "open", "without a clock nobody is judged quiet");
  assert.equal(isQuiet(null, undefined, now), false, "no date on file: not judged");
  assert.equal(QUIET_DAYS, 45);
});

test("a quiet client that later signs and pays is converted, not lost", () => {
  const clients = [{ id: "c1", name: "Acme", archived: false, service_order_agreed_at: "2026-12-10T10:00:00Z", payment_received_at: "2026-12-11T10:00:00Z", lastMovementAt: "2026-09-01T10:00:00.000Z" }];
  assert.equal(peopleWithEstimates([], [], clients, { now: "2026-12-16T20:00:00.000Z" })[0].outcome, "converted");
});
