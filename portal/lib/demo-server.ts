// Which clients are the demo client, read from the database. Every scheduled
// job and every sender asks here before it acts (rules and wording: demo.ts).
// Before supabase/demo_client.sql has run there is no demo client. Any other
// read failure is tried once more after a moment. If it fails again:
// - a job over every client goes on for the real ones (demoClients): the demo
//   client is told apart by its "demo-" campaign ids, and the job reports it;
// - an action for one client is refused, with the reason (demoRefusal).
// Takes the service client; no server-only imports, so the tests can load it.
import { DEMO_REFUSAL, isDemoCampaignRow, isDemoColumnError } from "./demo.ts";
import type { createServiceClient } from "@/lib/supabase/admin";

type ServiceClient = ReturnType<typeof createServiceClient>;
type Read<T> = PromiseLike<{ data: T | null; error: { message: string; code?: string } | null }>;

/** Between the two attempts: long enough for a dropped connection to come back. */
const RETRY_MS = 300;

async function read<T>(query: () => Read<T>): Promise<T | null> {
  let failure = "";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    const { data, error } = await query();
    if (!error) return data;
    if (isDemoColumnError(error.message, error.code)) return null;
    failure = error.message;
  }
  throw new Error(`Couldn't read which client is the demo one: ${failure}`);
}

/** The ids of the demo clients. Empty when there is none, or the column isn't there yet. Throws when it can't be read. */
export async function demoClientIds(supabase: ServiceClient): Promise<Set<string>> {
  const rows = await read<{ id: unknown }[]>(() => supabase.from("clients").select("id").eq("is_demo", true));
  return new Set((rows ?? []).map((row) => String(row.id)));
}

/** `note`: the flag couldn't be read, so `ids` come from the campaign ids instead. For the caller's own errors. */
export type DemoClients = { ids: Set<string>; note: string | null };

/**
 * demoClientIds for a job or a list over every client: never throws, so real
 * clients are never worse off for a failed read.
 */
export async function demoClients(supabase: ServiceClient): Promise<DemoClients> {
  try {
    return { ids: await demoClientIds(supabase), note: null };
  } catch (err) {
    const note = `${err instanceof Error ? err.message : String(err)}. It was left out by its campaign ids instead; real clients went on as usual.`;
    console.error(note);
    const ids = new Set<string>();
    try {
      const { data } = await supabase.from("outreach_campaigns").select("client_id, instantly_campaign_id, instantly_campaign_ids, group_campaigns");
      for (const row of data ?? []) if (isDemoCampaignRow(row)) ids.add(String(row.client_id));
    } catch {
      // Callers with campaign rows check them too; lib/instantly.ts refuses the ids whatever happens.
    }
    return { ids, note };
  }
}

export async function isDemoClientId(supabase: ServiceClient, id: string): Promise<boolean> {
  const row = await read<{ is_demo: unknown }>(() => supabase.from("clients").select("is_demo").eq("id", id).maybeSingle());
  return row?.is_demo === true;
}

/** Null for a real client; else the refusal to return, before anything is sent, called or written. */
export async function demoRefusal(supabase: ServiceClient, clientId: string): Promise<{ ok: false; error: string } | null> {
  try {
    return (await isDemoClientId(supabase, clientId)) ? { ok: false, error: DEMO_REFUSAL } : null;
  } catch (err) {
    return { ok: false, error: `${err instanceof Error ? err.message : String(err)}. Nothing was done; try again.` };
  }
}

/** Ids as a PostgREST list, for `.not("client_id", "in", idList(ids))`. Only with at least one id. */
export const idList = (ids: ReadonlySet<string>) => `(${Array.from(ids).join(",")})`;

/** For `.or(...)` on a table whose client_id can be null: a row of no client stays in. */
export const notTheseClients = (ids: ReadonlySet<string>) => `client_id.is.null,client_id.not.in.${idList(ids)}`;
