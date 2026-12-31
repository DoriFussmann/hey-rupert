// Step 9: the month-by-month sending plan (Build Brief, section 4, step 9).
// Pure module. The plan is a forecast: live sending stays with outreach
// (Instantly, the Soft Launch gate, Send Days). Its rules mirror live ones so
// the forecast matches what will be sent:
// - capacity counts every email, first emails and follow-ups (live.ts);
// - 15 a day for the first 10 sending days (the Soft Launch), then 30, assumed
//   from day 11 until Rupert approves Go Live (as sendingPlan does);
// - one follow-up, `followUpDays` calendar days after the first email (live:
//   7 = 5 business days), sent on the first sending day on or after that;
// - each day, due follow-ups first, then new first emails in send order;
// - send order: the Soft Launch starts at the top of Wave 2, then the plan
//   goes back to the top of the list (CEO-approved proposal, 18 Dec 2026).
// - a fund with no contact yet is planned like any other (CEO, 2026-12-28 and
//   2026-12-30): contacts are found when a match makes it worth it, before the
//   fund's sending day, so the plan assumes one will be found. `toFind` lists
//   them; `contactsOnly` gives the same plan without them.

export type Wave = 1 | 2 | 3 | 4;

/** `late`: on the list with no link to a comparable (a stated specialist): never ahead of Wave 1 in the Soft Launch. */
export type PlanFund = { firmId: string; contactId: string | null; wave: Wave; rank: number; late?: boolean };

export type PlanSettings = {
  start: string; // YYYY-MM-DD, the first possible sending day
  softLaunchDays: number; // 10
  softLaunchCap: number; // 15
  fullCap: number; // 30
  followUpDays: number; // 7 calendar days
  /** Live Send Days: weekdays, no federal holidays, This Week choices. */
  isSendingDay(day: string): boolean;
};

export const DEFAULT_PLAN = { softLaunchDays: 10, softLaunchCap: 15, fullCap: 30, followUpDays: 7 } as const;

export type PlannedEmail = { firmId: string; contactId: string | null; kind: "first" | "follow_up"; day: string; month: number; wave: Wave };

export type MonthRow = { month: number; label: string; from: string; to: string; firstEmails: number; followUps: number; funds: { wave1: number; wave2: number; wave3: number; wave4: number } };

export type Plan = {
  emails: PlannedEmail[];
  months: MonthRow[];
  lastDay: string | null;
  sendingDays: number;
  /** Funds planned with no contact yet: one has to be found before their sending day. */
  toFind: string[];
};

/** How long a plan keeps a client live, in the units the service is run in. */
export type PlanSize = { funds: number; emails: number; sendingDays: number; weeks: number; months: number; lastDay: string | null };

export const DAYS_PER_WEEK = 5;
export const WEEKS_PER_MONTH = 4.3;

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Sending days → weeks (5 sending days) and months (4.3 weeks), to one decimal. */
export function planSize(plan: Plan): PlanSize {
  const weeks = plan.sendingDays / DAYS_PER_WEEK;
  return { funds: plan.emails.filter((e) => e.kind === "first").length, emails: plan.emails.length, sendingDays: plan.sendingDays, weeks: round1(weeks), months: round1(weeks / WEEKS_PER_MONTH), lastDay: plan.lastDay };
}

function addDays(day: string, n: number) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * Month of the service, counted in sending days: 5 a week, 4.3 weeks a month
 * (21.5 sending days), so "Month 1" is the first month the client is live,
 * whatever day of the calendar month sending starts on.
 */
export function monthOfSendingDay(sendingDay: number) {
  return Math.floor((sendingDay - 1) / (DAYS_PER_WEEK * WEEKS_PER_MONTH)) + 1;
}

/**
 * The send order: Soft Launch from the top of Wave 2, then Wave 3, then Wave 1;
 * then from the top. Wave 4 (profile matches) is always last, in the Soft
 * Launch too: a short list must not send it ahead of Wave 1. The same holds
 * for the stated specialists in Wave 3 (`late`): they have no link to a
 * comparable either, so they wait for Wave 1.
 */
export function softLaunchOrder(funds: PlanFund[]) {
  const byRank = [...funds].sort((a, b) => a.rank - b.rank);
  const early = (f: PlanFund) => (f.wave === 2 || f.wave === 3) && !f.late;
  return [...byRank.filter(early), ...byRank.filter((f) => f.wave === 1), ...byRank.filter((f) => (f.wave === 2 || f.wave === 3) && f.late), ...byRank.filter((f) => f.wave === 4)];
}

export function buildPlan(fundsIn: PlanFund[], s: PlanSettings, options: { contactsOnly?: boolean } = {}): Plan {
  const funds = options.contactsOnly ? fundsIn.filter((f) => f.contactId) : fundsIn;
  const toFind = funds.filter((f) => !f.contactId).map((f) => f.firmId);
  const byRank = [...funds].sort((a, b) => a.rank - b.rank);
  const soft = softLaunchOrder(funds);
  const sent = new Set<string>();
  const dueFollow: { firmId: string; contactId: string | null; wave: Wave; due: string }[] = [];
  const emails: PlannedEmail[] = [];
  let day = s.start;
  let sendingDay = 0;
  let lastDay: string | null = null;
  let lastSendingDay = 0;
  // Stops when every fund has both emails; guard against an empty calendar.
  for (let guard = 0; guard < 365 * 5 && (sent.size < funds.length || dueFollow.length > 0); guard += 1, day = addDays(day, 1)) {
    if (!s.isSendingDay(day)) continue;
    sendingDay += 1;
    let room = sendingDay <= s.softLaunchDays ? s.softLaunchCap : s.fullCap;
    const month = monthOfSendingDay(sendingDay);
    // Follow-ups due today first.
    dueFollow.sort((a, b) => a.due.localeCompare(b.due));
    while (room > 0 && dueFollow.length > 0 && dueFollow[0].due <= day) {
      const f = dueFollow.shift()!;
      emails.push({ firmId: f.firmId, contactId: f.contactId, kind: "follow_up", day, month, wave: f.wave });
      room -= 1;
    }
    // Then new first emails, in send order.
    const order = sendingDay <= s.softLaunchDays ? soft : byRank;
    for (const f of order) {
      if (room <= 0) break;
      if (sent.has(f.firmId)) continue;
      sent.add(f.firmId);
      emails.push({ firmId: f.firmId, contactId: f.contactId, kind: "first", day, month, wave: f.wave });
      dueFollow.push({ firmId: f.firmId, contactId: f.contactId, wave: f.wave, due: addDays(day, s.followUpDays) });
      room -= 1;
    }
    if (emails.length && emails[emails.length - 1].day === day) {
      lastDay = day;
      lastSendingDay = sendingDay;
    }
  }

  const months = new Map<number, MonthRow>();
  for (const e of emails) {
    const row =
      months.get(e.month) ??
      (() => {
        const r: MonthRow = { month: e.month, label: `Month ${e.month}`, from: e.day, to: e.day, firstEmails: 0, followUps: 0, funds: { wave1: 0, wave2: 0, wave3: 0, wave4: 0 } };
        months.set(e.month, r);
        return r;
      })();
    if (e.day < row.from) row.from = e.day;
    if (e.day > row.to) row.to = e.day;
    if (e.kind === "first") {
      row.firstEmails += 1;
      row.funds[`wave${e.wave}` as "wave1" | "wave2" | "wave3" | "wave4"] += 1;
    } else row.followUps += 1;
  }
  return { emails, months: Array.from(months.values()).sort((a, b) => a.month - b.month), lastDay, sendingDays: lastSendingDay, toFind };
}

/**
 * How long a list of `funds` funds keeps a client live (every fund with a
 * contact): the planner's estimate for a setting it has not built yet.
 */
export function sizeForFunds(funds: number, start: string, settings: Omit<PlanSettings, "start" | "isSendingDay"> = DEFAULT_PLAN): PlanSize {
  const list = Array.from({ length: Math.max(0, Math.round(funds)) }, (_, i) => ({ firmId: String(i), contactId: "x", wave: 3 as Wave, rank: i + 1 }));
  return planSize(buildPlan(list, { start, ...settings, isSendingDay: weekdays }));
}

/** Weekdays only: the default when the live Send Days are not loaded (tests, backtest). */
export function weekdays(day: string) {
  const dow = new Date(`${day}T12:00:00Z`).getUTCDay();
  return dow !== 0 && dow !== 6;
}
