import "server-only";

import type { ServiceClient } from "@/lib/fdb/server";
import { TECHEU_API, companyKey, readTecheuRound, roundsForComparable, type ExtRound } from "@/lib/mx/sources/techeu";

// Tech.eu Funding Explorer: keeps a local copy of its rounds in mx_ext_rounds.
// The first sync pages through every round (about 53,000, 100 per call); later
// syncs read only the changes feed. Each call to sync stops before the
// request's time runs out and saves its cursor, so pressing it again carries
// on. Rate limits (per IP): 120 a minute, 600 an hour, 2,000 a day.

type Result<T> = { ok: true; value: T } | { ok: false; error: string };
const PAGE = 100;
/** Under Tech.eu's 120 calls a minute: one call every 0.6 s at most. */
const PACE_MS = 600;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A rate-limit answer: not an error, the sync waits and carries on. */
class RateLimited {
  constructor(public seconds: number) {}
}

async function getJson(url: string): Promise<Result<Record<string, unknown>> | RateLimited> {
  const res = await fetch(url, { headers: { Accept: "application/json", "User-Agent": "Hey Rupert matching (heyrupert.com)" }, cache: "no-store" });
  if (res.status === 429) return new RateLimited(Math.min(3600, Math.max(5, Number(res.headers.get("retry-after")) || 60)));
  if (!res.ok) return { ok: false, error: `Tech.eu answered ${res.status}.` };
  try {
    return { ok: true, value: (await res.json()) as Record<string, unknown> };
  } catch {
    return { ok: false, error: "Tech.eu sent something that isn't JSON." };
  }
}

async function upsert(supabase: ServiceClient, rows: ExtRound[]) {
  if (!rows.length) return { ok: true as const };
  const { error } = await supabase.from("mx_ext_rounds").upsert(rows.map((r) => ({ ...r, fetched_at: new Date().toISOString() })), { onConflict: "source,ext_round_id" });
  return error ? { ok: false as const, error: error.message } : { ok: true as const };
}

async function copiedRows(supabase: ServiceClient) {
  const { count } = await supabase.from("mx_ext_rounds").select("ext_round_id", { count: "exact", head: true }).eq("source", "techeu");
  return count ?? 0;
}

export type SyncState = { cursor: string | null; changes_since: string | null; full_started_at: string | null; rows: number; last_run: string | null; last_error: string | null };

export async function techeuState(supabase: ServiceClient): Promise<SyncState | null> {
  const { data } = await supabase.from("mx_ext_sync").select("cursor, changes_since, full_started_at, rows, last_run, last_error").eq("source", "techeu").maybeSingle<SyncState>();
  return data ?? null;
}

/**
 * One press of "Sync Tech.eu". Full sync until the last page (then the
 * changes feed takes over from the time the full sync started).
 */
export async function syncTechEu(supabase: ServiceClient, options: { budgetMs?: number } = {}): Promise<Result<{ added: number; total: number; done: boolean; waitSeconds: number }>> {
  const started = Date.now();
  const budget = options.budgetMs ?? 240_000;
  const state = (await techeuState(supabase)) ?? { cursor: null, changes_since: null, full_started_at: null, rows: 0, last_run: null, last_error: null };
  const save = async (patch: Partial<SyncState>) => {
    await supabase.from("mx_ext_sync").upsert({ source: "techeu", ...state, ...patch, last_run: new Date().toISOString() }, { onConflict: "source" });
  };
  let added = 0;
  // Full sync: page through /rounds (newest first) until there is no next cursor.
  if (!state.changes_since) {
    let cursor = state.cursor;
    // Rounds added while the full sync runs are caught by the changes feed from its start.
    const fullStartedAt = state.full_started_at ?? new Date().toISOString();
    if (!state.full_started_at) state.full_started_at = fullStartedAt;
    while (Date.now() - started < budget) {
      const url = `${TECHEU_API}/rounds?limit=${PAGE}${cursor ? `&after=${encodeURIComponent(cursor)}` : ""}`;
      const page = await getJson(url);
      if (page instanceof RateLimited) {
        const total = await copiedRows(supabase);
        await save({ cursor, rows: total, last_error: null });
        return { ok: true, value: { added, total, done: false, waitSeconds: page.seconds } };
      }
      if (!page.ok) {
        await save({ cursor, last_error: page.error });
        return { ok: false, error: page.error };
      }
      await sleep(PACE_MS);
      const rows = (Array.isArray(page.value.data) ? page.value.data : []).map(readTecheuRound).filter((r): r is ExtRound => r !== null);
      const up = await upsert(supabase, rows);
      if (!up.ok) {
        await save({ cursor, last_error: up.error });
        return up;
      }
      added += rows.length;
      const next = typeof page.value.nextCursor === "string" && page.value.nextCursor ? page.value.nextCursor : null;
      if (!next || rows.length === 0) {
        const total = await copiedRows(supabase);
        await save({ cursor: null, changes_since: fullStartedAt, rows: total, last_error: null });
        return { ok: true, value: { added, total, done: true, waitSeconds: 0 } };
      }
      cursor = next;
    }
    const total = await copiedRows(supabase);
    await save({ cursor, rows: total, last_error: null });
    return { ok: true, value: { added, total, done: false, waitSeconds: 0 } };
  }
  // Incremental: the changes feed since the last sync.
  const since = state.changes_since;
  const startedAt = new Date().toISOString();
  let after: string | null = null;
  while (Date.now() - started < budget) {
    const url = `${TECHEU_API}/changes?type=rounds&since=${encodeURIComponent(since)}&limit=${PAGE}${after ? `&after=${encodeURIComponent(after)}` : ""}`;
    const page = await getJson(url);
    if (page instanceof RateLimited) return { ok: true, value: { added, total: await copiedRows(supabase), done: false, waitSeconds: page.seconds } };
    if (!page.ok) {
      await save({ last_error: page.error });
      return { ok: false, error: page.error };
    }
    await sleep(PACE_MS);
    const rows = (Array.isArray(page.value.data) ? page.value.data : []).map(readTecheuRound).filter((r): r is ExtRound => r !== null);
    const up = await upsert(supabase, rows);
    if (!up.ok) return up;
    added += rows.length;
    // Rounds Tech.eu removed are kept here (a copy is never the master); they are simply no longer refreshed.
    const next = typeof page.value.nextCursor === "string" && page.value.nextCursor ? page.value.nextCursor : null;
    if (!next) {
      const total = await copiedRows(supabase);
      await save({ changes_since: startedAt, rows: total, last_error: null });
      return { ok: true, value: { added, total, done: true, waitSeconds: 0 } };
    }
    after = next;
  }
  const total = await copiedRows(supabase);
  await save({ rows: total, last_error: null });
  return { ok: true, value: { added, total, done: false, waitSeconds: 0 } };
}

/** A comparable's Tech.eu rounds from the local copy (by name; ambiguous names are not guessed). */
export async function techeuRoundsFor(supabase: ServiceClient, name: string, since: string) {
  const key = companyKey(name);
  if (!key) return { companyId: null, rounds: [], ambiguous: false };
  const { data, error } = await supabase.from("mx_ext_rounds").select("*").eq("source", "techeu").eq("company_key", key).limit(200);
  if (error || !data?.length) return { companyId: null, rounds: [], ambiguous: false };
  return roundsForComparable(data as ExtRound[], since);
}
