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

export type PlanFund = { firmId: string; contactId: string | null; wave: 1 | 2 | 3; rank: number };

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

export type PlannedEmail = { firmId: string; contactId: string | null; kind: "first" | "follow_up"; day: string; month: number; wave: 1 | 2 | 3 };

export type MonthRow = { month: number; label: string; firstEmails: number; followUps: number; funds: { wave1: number; wave2: number; wave3: number } };

export type Plan = { emails: PlannedEmail[]; months: MonthRow[]; lastDay: string | null; sendingDays: number; leftOut: string[] };

function addDays(day: string, n: number) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Month number from the start: the start's calendar month is month 1. */
export function monthOf(day: string, start: string) {
  const [y1, m1] = start.split("-").map(Number);
  const [y2, m2] = day.split("-").map(Number);
  return (y2 - y1) * 12 + (m2 - m1) + 1;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The send order: Soft Launch from the top of Wave 2 (Wave 1 after the rest); then from the top. */
export function softLaunchOrder(funds: PlanFund[]) {
  const byRank = [...funds].sort((a, b) => a.rank - b.rank);
  return [...byRank.filter((f) => f.wave !== 1), ...byRank.filter((f) => f.wave === 1)];
}

export function buildPlan(fundsIn: PlanFund[], s: PlanSettings): Plan {
  const leftOut = fundsIn.filter((f) => !f.contactId).map((f) => f.firmId);
  const funds = fundsIn.filter((f) => f.contactId);
  const byRank = [...funds].sort((a, b) => a.rank - b.rank);
  const soft = softLaunchOrder(funds);
  const sent = new Set<string>();
  const dueFollow: { firmId: string; contactId: string | null; wave: 1 | 2 | 3; due: string }[] = [];
  const emails: PlannedEmail[] = [];
  let day = s.start;
  let sendingDay = 0;
  let lastDay: string | null = null;
  // Stops when every fund has both emails; guard against an empty calendar.
  for (let guard = 0; guard < 365 * 5 && (sent.size < funds.length || dueFollow.length > 0); guard += 1, day = addDays(day, 1)) {
    if (!s.isSendingDay(day)) continue;
    sendingDay += 1;
    let room = sendingDay <= s.softLaunchDays ? s.softLaunchCap : s.fullCap;
    const month = monthOf(day, s.start);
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
    if (emails.length && emails[emails.length - 1].day === day) lastDay = day;
  }

  const months = new Map<number, MonthRow>();
  for (const e of emails) {
    const row =
      months.get(e.month) ??
      (() => {
        const [y, m] = addMonths(s.start, e.month - 1);
        const r: MonthRow = { month: e.month, label: `Month ${e.month} · ${MONTHS[m - 1]} ${y}`, firstEmails: 0, followUps: 0, funds: { wave1: 0, wave2: 0, wave3: 0 } };
        months.set(e.month, r);
        return r;
      })();
    if (e.kind === "first") {
      row.firstEmails += 1;
      row.funds[`wave${e.wave}` as "wave1" | "wave2" | "wave3"] += 1;
    } else row.followUps += 1;
  }
  return { emails, months: Array.from(months.values()).sort((a, b) => a.month - b.month), lastDay, sendingDays: sendingDay, leftOut };
}

function addMonths(start: string, n: number): [number, number] {
  const [y, m] = start.split("-").map(Number);
  const total = y * 12 + (m - 1) + n;
  return [Math.floor(total / 12), (total % 12) + 1];
}

/** Weekdays only: the default when the live Send Days are not loaded (tests, backtest). */
export function weekdays(day: string) {
  const dow = new Date(`${day}T12:00:00Z`).getUTCDay();
  return dow !== 0 && dow !== 6;
}
