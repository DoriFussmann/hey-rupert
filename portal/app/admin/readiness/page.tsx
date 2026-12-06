import { GuidedFlow } from "@/app/admin/readiness/guided-flow";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { EASTERN, localDate } from "@/lib/outreach/live";
import { isMonday } from "@/lib/outreach/readiness";
import { allowedWeeks, currentStep, isStepNo } from "@/lib/outreach/readiness-flow";
import { loadGuidedView } from "@/lib/outreach/readiness-server";
import { createServiceClient } from "@/lib/supabase/admin";

// Weekly Readiness: the guided flow. The admin walks the week's steps by hand; each runs when
// clicked, shows its result on the right, and the next opens after Confirm. Rules in
// lib/outreach/readiness-flow.ts, running in readiness-server.ts, buttons in ../readiness-actions.ts.
export const dynamic = "force-dynamic";
// Steps run inside the page's server actions (Instantly reads, the War Room loader); the lead stages run in their own route.
export const maxDuration = 300;

export const metadata = { title: "Weekly Readiness" };

export default async function ReadinessPage({ searchParams }: { searchParams: { week?: string; step?: string } }) {
  if (!isServiceRoleConfigured()) {
    return <p className="rounded-card border border-border bg-surface px-lg py-lg text-body-sm text-secondary">Weekly Readiness needs the service role key.</p>;
  }
  await requireAdmin();
  const today = localDate(Date.now(), EASTERN);
  const choices = allowedWeeks(today);
  // Only the weeks offered (this week on a weekday, next week, the week after): any other ?week= falls back to the default.
  const weekStart = searchParams.week && isMonday(searchParams.week) && choices.choices.some((c) => c.weekStart === searchParams.week) ? searchParams.week : choices.default;
  const view = await loadGuidedView(createServiceClient(), weekStart);
  const asked = Number(searchParams.step);
  const selected = isStepNo(asked) ? asked : currentStep(view.flow);
  return <GuidedFlow view={view} choices={choices.choices} initialStep={selected} />;
}
