import "server-only";
import type { createServiceClient } from "@/lib/supabase/admin";

// The clients' confirmed Weekly Readiness day choices (step 3), as the live jobs read them: a
// weekday turned off, or a holiday turned on, for one client. Rows exist only while step 3 of that
// week is confirmed (readiness-server.ts writes them on Confirm and removes them when step 3 is
// un-confirmed). Any read error means "no choices", so the jobs behave exactly as before.

type ServiceClient = ReturnType<typeof createServiceClient>;

/** client id → day → sending. Only the given days (and clients, when given). */
export async function loadDayChoices(supabase: ServiceClient, days: string[], clientIds?: string[]): Promise<Map<string, Map<string, boolean>>> {
  const out = new Map<string, Map<string, boolean>>();
  if (days.length === 0) return out;
  try {
    let query = supabase.from("readiness_day_overrides").select("client_id, day, sending").in("day", days);
    if (clientIds?.length) query = query.in("client_id", clientIds);
    const { data, error } = await query;
    if (error) return out;
    for (const row of (data ?? []) as { client_id: unknown; day: unknown; sending: unknown }[]) {
      const id = String(row.client_id);
      if (!out.has(id)) out.set(id, new Map());
      out.get(id)!.set(String(row.day).slice(0, 10), row.sending === true);
    }
  } catch {
    return new Map();
  }
  return out;
}
