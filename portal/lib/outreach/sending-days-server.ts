import "server-only";
import type { createServiceClient } from "@/lib/supabase/admin";
import { asFlow, honouredChoices } from "@/lib/outreach/readiness-flow";

// The clients' confirmed Weekly Readiness day choices (step 3), as the live jobs read them: a
// weekday turned off, or a holiday turned on, for one client. A row counts only while its week has
// step 3 confirmed and its client isn't held out (readiness-flow.ts honouredChoices), so a row left
// behind by a failed clean-up never pauses anyone. Any read error means "no choices", so the jobs
// behave exactly as before.

type ServiceClient = ReturnType<typeof createServiceClient>;

/** client id → day → sending. Only the given days (and clients, when given). */
export async function loadDayChoices(supabase: ServiceClient, days: string[], clientIds?: string[]): Promise<Map<string, Map<string, boolean>>> {
  if (days.length === 0) return new Map();
  try {
    let query = supabase.from("readiness_day_overrides").select("client_id, day, week_start, sending").in("day", days);
    if (clientIds?.length) query = query.in("client_id", clientIds);
    const { data, error } = await query;
    if (error || !data?.length) return new Map();
    const rows = (data as { client_id: unknown; day: unknown; week_start: unknown; sending: unknown }[]).map((r) => ({
      clientId: String(r.client_id),
      day: String(r.day).slice(0, 10),
      weekStart: String(r.week_start).slice(0, 10),
      sending: r.sending === true,
    }));
    const weekStarts = Array.from(new Set(rows.map((r) => r.weekStart)));
    const { data: weeks, error: weekError } = await supabase.from("readiness_weeks").select("week_start, confirmed, held").in("week_start", weekStarts);
    if (weekError) return new Map();
    const state = new Map(
      ((weeks ?? []) as { week_start: unknown; confirmed: unknown; held: unknown }[]).map((w) => {
        const flow = asFlow({ confirmed: w.confirmed, held: w.held });
        return [String(w.week_start).slice(0, 10), { step3Confirmed: Boolean(flow.confirmed["3"]), held: flow.held }] as const;
      }),
    );
    return honouredChoices(rows, state);
  } catch {
    return new Map();
  }
}
