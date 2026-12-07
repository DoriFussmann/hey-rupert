import "server-only";
import type { createServiceClient } from "@/lib/supabase/admin";
import { staleClearedKeys, type AttentionItem } from "@/lib/outreach/war-room";

// The "Needs attention" lines Rupert cleared (table war_room_cleared). The War Room's checks are
// worked out fresh on every load and never stored; this is the only thing the page keeps.

type ServiceClient = ReturnType<typeof createServiceClient>;
type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export const CLEARED_SETUP = "Run portal/supabase/war_room_cleared.sql in Supabase first.";
const missing = (message: string) => /war_room_cleared|schema cache/.test(message);
const fail = (message: string) => ({ ok: false as const, error: missing(message) ? CLEARED_SETUP : message });

/** Every cleared key. Without the table (not set up yet) nothing is cleared and the page still loads. */
export async function loadClearedKeys(supabase: ServiceClient): Promise<string[]> {
  const { data, error } = await supabase.from("war_room_cleared").select("key").limit(2000);
  if (error) return [];
  return (data ?? []).map((row) => String(row.key));
}

/**
 * Forgets cleared keys whose condition is over, and returns the ones still in force. Skipped when
 * the page couldn't read everything (`complete` false): a line missing only because a client or
 * Instantly didn't load must not come back as new.
 */
export async function currentClearedKeys(supabase: ServiceClient, items: AttentionItem[], complete: boolean): Promise<string[]> {
  const stored = await loadClearedKeys(supabase);
  const stale = complete ? staleClearedKeys(stored, items) : [];
  if (stale.length) await supabase.from("war_room_cleared").delete().in("key", stale);
  const gone = new Set(stale);
  return stored.filter((key) => !gone.has(key));
}

export async function clearAttention(supabase: ServiceClient, items: Pick<AttentionItem, "key" | "level" | "who" | "what">[], actor: string | null): Promise<Result<null>> {
  if (items.length === 0) return { ok: true, value: null };
  const at = new Date().toISOString();
  const rows = items.map((i) => ({ key: i.key, level: i.level, who: i.who.slice(0, 200), what: i.what.slice(0, 1000), cleared_by: actor, cleared_at: at }));
  const { error } = await supabase.from("war_room_cleared").upsert(rows, { onConflict: "key" });
  return error ? fail(error.message) : { ok: true, value: null };
}

export async function restoreAttention(supabase: ServiceClient, keys: string[]): Promise<Result<null>> {
  if (keys.length === 0) return { ok: true, value: null };
  const { error } = await supabase.from("war_room_cleared").delete().in("key", keys);
  return error ? fail(error.message) : { ok: true, value: null };
}
