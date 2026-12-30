// Which clients are the demo client, read from the database. Every scheduled
// job and every sender asks here before it acts (rules and wording: demo.ts).
// Before supabase/demo_client.sql has run there is no demo client. Any other
// read failure is tried once more and then thrown: a job never runs on a guess.
// Takes the service client; no server-only imports, so the tests can load it.
import { DEMO_REFUSAL, isDemoColumnError } from "./demo.ts";
import type { createServiceClient } from "@/lib/supabase/admin";

type ServiceClient = ReturnType<typeof createServiceClient>;
type Read<T> = PromiseLike<{ data: T | null; error: { message: string; code?: string } | null }>;

async function read<T>(query: () => Read<T>): Promise<T | null> {
  let failure = "";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { data, error } = await query();
    if (!error) return data;
    if (isDemoColumnError(error.message, error.code)) return null;
    failure = error.message;
  }
  throw new Error(`Couldn't read which client is the demo one: ${failure}`);
}

/** The ids of the demo clients. Empty when there is none, or the column isn't there yet. */
export async function demoClientIds(supabase: ServiceClient): Promise<Set<string>> {
  const rows = await read<{ id: unknown }[]>(() => supabase.from("clients").select("id").eq("is_demo", true));
  return new Set((rows ?? []).map((row) => String(row.id)));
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
