import "server-only";
import type { createServiceClient } from "@/lib/supabase/admin";
import { currentWeekStart } from "@/lib/outreach/readiness";

// Weekly mode: a client whose week the Weekly Readiness flow pushed (step 17, readiness_pushes with
// pushed_count > 0). The nightly job reads this to stand down for that client: it adds no new
// contacts (only Swaps), and checks nothing new. Any read error means "not weekly", so a missing
// table or an outage leaves the nightly job exactly as it is today.

type ServiceClient = ReturnType<typeof createServiceClient>;

export type WeeklyPush = { weekStart: string; day: string; pushedOn: string | null; loaded: number };

/** The pushed week that `day` (a sending day, campaign timezone) falls in for this client, if any. */
export async function weeklyPushFor(supabase: ServiceClient, clientId: string, day: string): Promise<WeeklyPush | null> {
  const weekStart = currentWeekStart(day);
  try {
    const { data, error } = await supabase
      .from("readiness_pushes")
      .select("pushed_count, first_pushed_at")
      .eq("week_start", weekStart)
      .eq("client_id", clientId)
      .gt("pushed_count", 0)
      .maybeSingle();
    if (error || !data) return null;
    return { weekStart, day, pushedOn: data.first_pushed_at ? String(data.first_pushed_at) : null, loaded: Number(data.pushed_count ?? 0) };
  } catch {
    return null;
  }
}
