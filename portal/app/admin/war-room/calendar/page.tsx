import { CalendarView } from "@/app/admin/war-room/calendar/calendar-view";
import { requireAdmin } from "@/lib/auth";
import { isServiceRoleConfigured } from "@/lib/env";
import { loadOpsCalendar } from "@/lib/outreach/ops-calendar-server";
import { createServiceClient } from "@/lib/supabase/admin";

// The operations calendar (CEO, 2026-12-22): a month of sending, in total and per client. Past days
// are what went out; today and later days are what is set to go. Which days send, and why not, is the
// one calendar rule (lib/outreach/live.ts dayStatus), so this grid, This Week, Weekly Readiness and
// the Overview's week agree. Rules in lib/outreach/ops-calendar.ts, data in ops-calendar-server.ts.
// Reads only.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const metadata = { title: "Calendar" };

export default async function OpsCalendarPage({ searchParams }: { searchParams: { m?: string; client?: string; saved?: string; error?: string } }) {
  if (!isServiceRoleConfigured()) {
    return <p className="rounded-card border border-border bg-surface px-lg py-lg text-body-sm text-secondary">The calendar needs the service role key.</p>;
  }
  await requireAdmin();
  const cal = await loadOpsCalendar(createServiceClient(), searchParams.m);
  return <CalendarView cal={cal} clientId={searchParams.client} saved={searchParams.saved?.slice(0, 600)} error={searchParams.error?.slice(0, 600)} />;
}
