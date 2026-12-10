import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_LIVE_SETTINGS,
  addDays,
  capForWeek,
  followupDaysFor,
  PACE_BLOCK_DAYS,
  paceStartFromDay,
  paceWeek,
  planGate,
  proportional,
  sendingDayFrom,
  sendingPlan,
  type LiveSettings,
  type PlanPhase,
  type PlanWeek,
} from "./live.ts";

// sendingPlan counts sending days as it goes (one pass) instead of asking paceWeek for every day
// (quadratic: 30–440 ms a call on long lists). This pins its output to the per-day implementation it
// replaced, with the same gate (planGate), for an approved, a not-yet-day-10 and a held client.

function slowSendingPlan(input: { total: number; settings: LiveSettings; launchDay: string; today: string | null; followups?: number; tiers?: { label: string; count: number }[] }): PlanWeek[] {
  const { settings } = input;
  const tiers = (input.tiers ?? []).filter((t) => t.count > 0);
  let cumulative = 0;
  let cumulativeByTier = tiers.map(() => 0);
  const start = paceStartFromDay(input.launchDay);
  const gate = { ramp: settings.ramp, full_pace_from: planGate(start, settings, input.today).full_pace_from };
  const capOn = (d: string) => capForWeek(settings, paceWeek(start, d, gate));
  const due = new Map<string, number>();
  let remaining = Math.max(0, Math.floor(input.total));
  let backlog = 0;
  const weeks: PlanWeek[] = [];
  let day = start;
  let counted = addDays(start, -1);
  for (let w = 1; w <= 52; w += 1) {
    let cap = 0;
    let soft = true;
    let newInvestors = 0;
    let emails = 0;
    const weekStart = day;
    let weekEnd = day;
    for (let i = 0; i < PACE_BLOCK_DAYS; i += 1, day = sendingDayFrom(addDays(day, 1))) {
      const dayCap = capOn(day);
      cap = Math.max(cap, dayCap);
      soft = paceWeek(start, day, gate) <= settings.ramp.length;
      for (let d = addDays(counted, 1); d <= day; d = addDays(d, 1)) {
        backlog += due.get(d) ?? 0;
        due.delete(d);
      }
      counted = day;
      weekEnd = day;
      const fresh = Math.min(remaining, Math.max(0, dayCap - backlog));
      remaining -= fresh;
      newInvestors += fresh;
      if (fresh > 0) for (const d of followupDaysFor(day, settings.followup_days, input.followups ?? 2)) due.set(d, (due.get(d) ?? 0) + fresh);
      const sent = Math.min(dayCap, backlog + fresh);
      backlog = backlog + fresh - sent;
      emails += sent;
    }
    if (newInvestors === 0 && emails === 0) break;
    const phase: PlanPhase = newInvestors === 0 ? "Follow-ups only" : soft && settings.ramp.length > 0 ? (cap === capForWeek(settings, 1) ? "Soft Launch" : "Ramp-up") : "Full pace";
    cumulative += newInvestors;
    const nextByTier = proportional(cumulative, tiers.map((t) => t.count));
    const byTier = tiers.map((t, i) => ({ label: t.label, count: nextByTier[i] - cumulativeByTier[i] })).filter((t) => t.count > 0);
    cumulativeByTier = nextByTier;
    weeks.push({ week: w, start: weekStart, end: weekEnd, phase, cap, newInvestors, emails, byTier, status: !input.today ? (w === 1 ? "next" : "planned") : "planned" });
    if (remaining === 0 && due.size === 0 && backlog === 0) break;
  }
  if (input.today) {
    const today = input.today;
    const current = Math.max(1, weeks.filter((x) => x.start <= today).length);
    for (const x of weeks) x.status = x.week < current ? "done" : x.week === current ? "current" : "planned";
  }
  return weeks;
}

const strip = (weeks: PlanWeek[]) =>
  weeks.map((w) => {
    const copy = { ...w };
    delete copy.assumed;
    return copy;
  });
const S = DEFAULT_LIVE_SETTINGS;
const tiers = [{ label: "Core", count: 120 }, { label: "Sphere", count: 600 }, { label: "Tier 3", count: 400 }];

test("the one-pass plan equals the per-day plan: approved, not yet day 10, held", () => {
  const cases: { name: string; settings: LiveSettings; today: string | null }[] = [
    { name: "approved for a later day", settings: { ...S, full_pace_from: "2026-12-17" }, today: "2026-12-16" },
    { name: "before launch", settings: S, today: null },
    { name: "day 7, not approved", settings: S, today: "2026-12-10" },
    { name: "held after day 10", settings: S, today: "2026-12-18" },
    { name: "three ramp blocks, held", settings: { ...S, ramp: [10, 15, 20] }, today: "2027-01-20" },
    { name: "no Soft Launch", settings: { ...S, ramp: [] }, today: "2026-12-10" },
  ];
  for (const c of cases) {
    for (const followups of [1, 2]) {
      const args = { total: 1120, settings: c.settings, launchDay: "2026-12-02", today: c.today, followups, tiers };
      assert.deepEqual(strip(sendingPlan(args)), strip(slowSendingPlan(args)), `${c.name}, ${followups} follow-ups`);
    }
  }
});

test("the plan is fast on a long list (one pass)", () => {
  const t0 = performance.now();
  for (let i = 0; i < 20; i += 1) sendingPlan({ total: 3000, settings: S, launchDay: "2026-12-02", today: "2026-12-18", tiers });
  assert.ok((performance.now() - t0) / 20 < 25, "under 25 ms a plan");
});
