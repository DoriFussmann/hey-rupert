// Which clients are the demo client, read from the database. Every scheduled
// job and every sender asks here before it acts (rules and wording: demo.ts).
// Before supabase/demo_client.sql has run there is no demo client. Any other
// read failure is tried once more after a moment. If it fails again, the
// client's own campaign row decides: "demo-" campaign ids are the demo client,
// anything else goes on as a real client. An unread flag never blocks, drops or
// delays anything for a real client; lib/instantly.ts still refuses the ids.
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

const reasonOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

const ID_COLUMNS = "instantly_campaign_id, instantly_campaign_ids, group_campaigns";

/** Hands over each campaign row read. Returns why when they can't be read, else null. */
async function campaignRows(query: () => Read<unknown>, each: (row: Record<string, unknown>) => void): Promise<string | null> {
  try {
    const { data, error } = await query();
    if (error) return error.message;
    for (const row of (data ?? []) as Record<string, unknown>[]) each(row);
    return null;
  } catch (err) {
    return reasonOf(err);
  }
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
    const ids = new Set<string>();
    const unread = await campaignRows(() => supabase.from("outreach_campaigns").select(`client_id, ${ID_COLUMNS}`), (row) => {
      if (isDemoCampaignRow(row)) ids.add(String(row.client_id));
    });
    const note = `${reasonOf(err)}. ${unread ? `Its campaign ids couldn't be read either (${unread}), so no client was left out here.` : "Clients were told apart by their campaign ids instead."} Real clients went on as usual.`;
    console.error(note);
    return { ids, note };
  }
}

/** Whether this is the demo client. Never throws: unread, its campaign row decides, and without one it is a real client. */
export async function isDemoClientId(supabase: ServiceClient, id: string): Promise<boolean> {
  try {
    const row = await read<{ is_demo: unknown }>(() => supabase.from("clients").select("is_demo").eq("id", id).maybeSingle());
    return row?.is_demo === true;
  } catch (err) {
    let demo = false;
    const unread = await campaignRows(() => supabase.from("outreach_campaigns").select(ID_COLUMNS).eq("client_id", id), (row) => {
      if (isDemoCampaignRow(row)) demo = true;
    });
    console.error(`${reasonOf(err)}. Client ${id} is taken as ${demo ? "the demo client, by its campaign ids" : `a real client${unread ? ` (its campaign ids couldn't be read either: ${unread})` : ""}`}.`);
    return demo;
  }
}

/** Null for a real client; else the refusal to return, before anything is sent, called or written. */
export async function demoRefusal(supabase: ServiceClient, clientId: string): Promise<{ ok: false; error: string } | null> {
  return (await isDemoClientId(supabase, clientId)) ? { ok: false, error: DEMO_REFUSAL } : null;
}

/** Ids as a PostgREST list, for `.not("client_id", "in", idList(ids))`. Only with at least one id. */
export const idList = (ids: ReadonlySet<string>) => `(${Array.from(ids).join(",")})`;

/** For `.or(...)` on a table whose client_id can be null: a row of no client stays in. */
export const notTheseClients = (ids: ReadonlySet<string>) => `client_id.is.null,client_id.not.in.${idList(ids)}`;
