// The scheduled jobs Rupert expects to run (CEO, 2026-12-11), with their schedules in UTC, and each
// job's state from its last run in cron_runs: ok, failed, running, or didn't run when expected. The
// one list: the evening email's Jobs section reads it. The schedules themselves are set in
// portal/vercel.json (by hand): change both together. Pure module.

export type JobSchedule = {
  /** cron_runs.job */
  job: string;
  label: string;
  /** UTC time of day, "HH:MM". */
  at: string;
  /** UTC weekdays it runs on (0 Sunday … 6 Saturday). */
  days: number[];
  /** In words, for the email. */
  when: string;
};

const DAILY = [0, 1, 2, 3, 4, 5, 6];

export const SCHEDULED_JOBS: JobSchedule[] = [
  { job: "presend", label: "Nightly Web & Hunter Check and push", at: "01:00", days: DAILY, when: "daily 01:00 UTC" },
  { job: "daily-summary", label: "Evening email", at: "00:45", days: [2, 3, 4, 5, 6], when: "Tue–Sat 00:45 UTC" },
  { job: "soft-launch", label: "Soft Launch run", at: "22:15", days: [1, 2, 3, 4, 5], when: "Mon–Fri 22:15 UTC" },
  { job: "holidays", label: "Send Day Guard", at: "10:00", days: DAILY, when: "daily 10:00 UTC" },
  { job: "inbox-check", label: "Inbox check", at: "12:30", days: DAILY, when: "daily 12:30 UTC" },
  { job: "prospects", label: "Prospects sweep", at: "17:00", days: DAILY, when: "daily 17:00 UTC" },
  { job: "reminders", label: "Client reminders", at: "16:00", days: DAILY, when: "daily 16:00 UTC" },
  { job: "reply-reminder", label: "Replies-waiting reminder", at: "23:00", days: DAILY, when: "daily 23:00 UTC" },
  { job: "reply-digest", label: "Client reply emails", at: "01:00", days: DAILY, when: "daily 01:00 UTC" },
  { job: "linkedin-lookup", label: "LinkedIn lookup", at: "02:00", days: DAILY, when: "daily 02:00 UTC" },
];

/** A run past its schedule by more than this, with no run since: "didn't run". */
export const JOB_GRACE_MS = 2 * 60 * 60 * 1000;
/** A run started this long ago and never finished: failed. */
export const JOB_UNFINISHED_MS = 60 * 60 * 1000;
/** How far back an earlier run that never finished is still reported. */
export const JOB_LOOKBACK_MS = 48 * 60 * 60 * 1000;

/** The latest scheduled time at or before `at` (ms), or null if none in the past 8 days. */
export function lastScheduled(schedule: Pick<JobSchedule, "at" | "days">, at: number): number | null {
  const [h, m] = schedule.at.split(":").map(Number);
  const base = new Date(at);
  for (let back = 0; back <= 8; back += 1) {
    const d = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() - back, h, m));
    if (d.getTime() <= at && schedule.days.includes(d.getUTCDay())) return d.getTime();
  }
  return null;
}

/** `hadErrors`: the run finished but its result listed errors (a non-empty `errors`). */
export type JobRunRow = { startedAt: string; finishedAt?: string | null; ok: boolean | null; hadErrors?: boolean };
export type JobState = "ok" | "failed" | "errors" | "missed" | "running";
export type JobStatus = { job: string; label: string; when: string; state: JobState; lastRun: string | null; text: string };

const PT = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
export const ptText = (at: string | number) => `${PT.format(new Date(at))} PT`;

/**
 * One job's state at `now` from its recent runs, newest first (empty: none recorded). The run that
 * should have happened by now is the latest schedule at or before now − JOB_GRACE_MS; no run started
 * since then: didn't run. An earlier run in the last 48 h that started over an hour ago and never
 * finished: failed, whatever ran after it. Otherwise the latest run says it: failed (ok false, or
 * never finished), had errors, running, or ok.
 */
export function jobStatus(schedule: JobSchedule, runs: JobRunRow[], now: number): JobStatus {
  const latest = runs[0] ?? null;
  const base = { job: schedule.job, label: schedule.label, when: schedule.when, lastRun: latest?.startedAt ?? null };
  const due = lastScheduled(schedule, now - JOB_GRACE_MS);
  const started = latest ? Date.parse(latest.startedAt) : NaN;
  if (due != null && (!latest || !(started >= due))) {
    const last = latest ? `last ran ${ptText(latest.startedAt)}` : "no run recorded";
    return { ...base, state: "missed", text: `didn't run when expected (${ptText(due)}); ${last}` };
  }
  if (!latest) return { ...base, state: "ok", text: "not due yet" };
  const stuck = runs.slice(1).find((r) => r.ok == null && !r.finishedAt && now - Date.parse(r.startedAt) > JOB_UNFINISHED_MS && now - Date.parse(r.startedAt) <= JOB_LOOKBACK_MS);
  if (stuck) return { ...base, state: "failed", text: `a run started ${ptText(stuck.startedAt)} never finished; last ran ${ptText(latest.startedAt)}` };
  if (latest.ok === false) return { ...base, state: "failed", text: `failed, ${ptText(latest.startedAt)}` };
  if (latest.ok == null) {
    if (now - started > JOB_UNFINISHED_MS) return { ...base, state: "failed", text: `started ${ptText(latest.startedAt)} and never finished` };
    return { ...base, state: "running", text: `running since ${ptText(latest.startedAt)}` };
  }
  if (latest.hadErrors) return { ...base, state: "errors", text: `had errors, ${ptText(latest.startedAt)}` };
  return { ...base, state: "ok", text: `ok, ${ptText(latest.startedAt)}` };
}

/** Whether a run's logged result (cron_runs.detail) lists errors: a non-empty `errors`, also in a clipped result. */
export function resultHadErrors(detail: unknown): boolean {
  if (!detail || typeof detail !== "object") return false;
  const d = detail as { errors?: unknown; clipped?: unknown };
  if (Array.isArray(d.errors)) return d.errors.length > 0;
  return typeof d.clipped === "string" && /"errors":\[\s*[^\]\s]/.test(d.clipped);
}

/** Every expected job's state, from its recent runs (`runs`: by job name, newest first). */
export function jobStatuses(runs: Map<string, JobRunRow[]>, now: number, jobs: JobSchedule[] = SCHEDULED_JOBS): JobStatus[] {
  return jobs.map((j) => jobStatus(j, runs.get(j.job) ?? [], now));
}

/** Jobs that need a look: failed, had errors, or didn't run. */
export const jobProblems = (statuses: JobStatus[]) => statuses.filter((s) => s.state === "failed" || s.state === "errors" || s.state === "missed");
