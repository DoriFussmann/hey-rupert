import assert from "node:assert/strict";
import { test } from "node:test";
import { jobProblems, jobStatus, jobStatuses, lastScheduled, SCHEDULED_JOBS, type JobSchedule } from "./scheduled-jobs.ts";

const job = (name: string) => SCHEDULED_JOBS.find((j) => j.job === name)!;
const utc = (s: string) => Date.parse(`${s}Z`);

test("the expected jobs and their schedules (CEO, 2026-12-11)", () => {
  assert.deepEqual(
    SCHEDULED_JOBS.map((j) => [j.job, j.at, j.days.join("")]),
    [
      ["presend", "01:00", "0123456"],
      ["daily-summary", "00:45", "23456"],
      ["soft-launch", "22:00", "12345"],
      ["holidays", "10:00", "0123456"],
      ["inbox-check", "12:30", "0123456"],
      ["prospects", "17:00", "0123456"],
      ["reminders", "16:00", "0123456"],
      ["reply-reminder", "23:00", "0123456"],
      ["reply-digest", "01:00", "0123456"],
    ],
  );
  assert.equal(job("holidays").label, "Send Day Guard");
});

test("last scheduled: the latest run time at or before a moment, on the job's weekdays", () => {
  // Fri 11 Dec 2026, 23:00 UTC. Soft Launch (Mon–Fri 22:00): today. Evening email (Tue–Sat 00:45): today 00:45.
  assert.equal(lastScheduled(job("soft-launch"), utc("2026-12-11T23:00:00")), utc("2026-12-11T22:00:00"));
  assert.equal(lastScheduled(job("daily-summary"), utc("2026-12-11T23:00:00")), utc("2026-12-11T00:45:00"));
  // Mon 14 Dec 2026, 05:00 UTC: the evening email last ran Saturday 00:45 (none Sunday or Monday).
  assert.equal(lastScheduled(job("daily-summary"), utc("2026-12-14T05:00:00")), utc("2026-12-12T00:45:00"));
  // Mon 14 Dec 2026, 21:00 UTC: the Soft Launch run last ran Friday.
  assert.equal(lastScheduled(job("soft-launch"), utc("2026-12-14T21:00:00")), utc("2026-12-11T22:00:00"));
  assert.equal(lastScheduled(job("presend"), utc("2026-12-14T01:00:00")), utc("2026-12-14T01:00:00"), "at its own minute");
});

test("job state: ok, failed, running, never finished, didn't run when expected (over 2 h late)", () => {
  // Evening email time, Tue 15 Dec 2026 00:45 UTC (Mon 4:45 pm PT).
  const now = utc("2026-12-15T00:45:30");
  const presend = job("presend");
  assert.equal(jobStatus(presend, { startedAt: "2026-12-14T01:00:05Z", finishedAt: "2026-12-14T01:04:00Z", ok: true }, now).state, "ok");
  assert.match(jobStatus(presend, { startedAt: "2026-12-14T01:00:05Z", ok: true }, now).text, /^ok, Sun, Dec 13, 5:00 PM PT$/);
  assert.equal(jobStatus(presend, { startedAt: "2026-12-14T01:00:05Z", ok: false }, now).state, "failed");
  assert.match(jobStatus(presend, { startedAt: "2026-12-14T01:00:05Z", ok: null }, now).text, /never finished/);
  // Yesterday's presend missing: last run two days ago.
  const missed = jobStatus(presend, { startedAt: "2026-12-13T01:00:05Z", ok: true }, now);
  assert.equal(missed.state, "missed");
  assert.match(missed.text, /^didn't run when expected \(Sun, Dec 13, 5:00 PM PT\); last ran Sat, Dec 12, 5:00 PM PT$/);
  assert.equal(jobStatus(presend, null, now).state, "missed");
  // The Soft Launch run at 22:00 UTC Mon: under 2 h late at 23:30 is not yet "didn't run"; at 00:45 it is.
  const soft = job("soft-launch");
  const friday = { startedAt: "2026-12-11T22:00:03Z", ok: true };
  assert.equal(jobStatus(soft, friday, utc("2026-12-14T23:30:00")).state, "ok");
  assert.equal(jobStatus(soft, friday, now).state, "missed");
  // This run of the evening email, still running: not a problem.
  const self = jobStatus(job("daily-summary"), { startedAt: "2026-12-15T00:45:01Z", ok: null }, now);
  assert.equal(self.state, "running");
  // The weekend is not a missed evening email: Mon 14 Dec 12:00 UTC, last ran Sat 00:45.
  assert.equal(jobStatus(job("daily-summary"), { startedAt: "2026-12-12T00:45:02Z", ok: true }, utc("2026-12-14T12:00:00")).state, "ok");
});

test("job problems: failed and didn't run", () => {
  const now = utc("2026-12-15T00:45:30");
  const list: JobSchedule[] = [job("presend"), job("holidays"), job("reminders")];
  const statuses = jobStatuses(new Map([["presend", { startedAt: "2026-12-14T01:00:05Z", ok: true }], ["holidays", { startedAt: "2026-12-14T10:00:05Z", ok: false }]]), now, list);
  assert.deepEqual(jobProblems(statuses).map((s) => [s.job, s.state]), [["holidays", "failed"], ["reminders", "missed"]]);
});
