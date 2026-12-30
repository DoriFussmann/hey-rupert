// Creating the demo client (rules: demo.ts): the parts that make it one, used by
// createClientRecord (app/admin/actions.ts), and what /admin/demo shows.
// Unlike the guards in demo-server.ts, a failed read here always refuses:
// nothing is created on a guess.
import { randomUUID } from "node:crypto";
import { DEMO_CAMPAIGN_PREFIX, isDemoCampaignId, isDemoColumnError } from "./demo.ts";
import { testPilotEmail } from "./test-pilot.ts";
import type { createServiceClient } from "@/lib/supabase/admin";

type ServiceClient = ReturnType<typeof createServiceClient>;
type Failure = { ok: false; error: string };

export const DEMO_MIGRATION_MISSING =
  "The demo client column is missing. Run portal/supabase/demo_client.sql in the Supabase SQL editor, then try again.";

export const DEMO_EXISTS = "There is already a demo client. Delete or archive it before creating another.";

type DemoRow = { id: string; companyName: string; email: string; archived: boolean };

async function demoRows(supabase: ServiceClient): Promise<{ ok: true; rows: DemoRow[] } | Failure> {
  const { data, error } = await supabase.from("clients").select("id, company_name, email, archived_at").eq("is_demo", true);
  if (error) return { ok: false, error: isDemoColumnError(error.message, error.code) ? DEMO_MIGRATION_MISSING : `Couldn't check for a demo client: ${error.message}` };
  return {
    ok: true,
    rows: ((data ?? []) as Record<string, unknown>[]).map((row) => ({
      id: String(row.id),
      companyName: String(row.company_name ?? ""),
      email: String(row.email ?? "").trim().toLowerCase(),
      archived: row.archived_at != null,
    })),
  };
}

/**
 * The placeholder login for a new demo client; refused while one exists that isn't archived.
 * The address is the same for two requests at once, and a login's address is unique, so a
 * double click can't make two. Archived demo clients keep theirs: the next number is used.
 */
export async function freeDemoLogin(supabase: ServiceClient): Promise<{ ok: true; email: string } | Failure> {
  const read = await demoRows(supabase);
  if (!read.ok) return read;
  if (read.rows.some((row) => !row.archived)) return { ok: false, error: DEMO_EXISTS };
  const taken = new Set(read.rows.map((row) => row.email));
  let number = 1;
  while (taken.has(testPilotEmail(`demo-${number}`))) number += 1;
  return { ok: true, email: testPilotEmail(`demo-${number}`) };
}

/** The new demo client's campaign row: a "demo-" campaign id, not live. */
export async function createDemoCampaignRow(supabase: ServiceClient, clientId: string): Promise<{ ok: true } | Failure> {
  const { error } = await supabase
    .from("outreach_campaigns")
    .upsert({ client_id: clientId, instantly_campaign_id: `${DEMO_CAMPAIGN_PREFIX}${randomUUID()}`, live_at: null }, { onConflict: "client_id" });
  return error ? { ok: false, error: error.message } : { ok: true };
}

/** `problem`: its campaign row has no "demo-" id (or can't be read), so the second layer of protection is missing. */
export type CurrentDemo = { id: string; companyName: string; problem: string | null };

/** The demo client /admin/demo shows, or null when there is none (archived ones don't count). */
export async function currentDemo(supabase: ServiceClient): Promise<{ ok: true; demo: CurrentDemo | null } | Failure> {
  const read = await demoRows(supabase);
  if (!read.ok) return read;
  const row = read.rows.find((item) => !item.archived);
  if (!row) return { ok: true, demo: null };
  const { data, error } = await supabase.from("outreach_campaigns").select("instantly_campaign_id").eq("client_id", row.id).maybeSingle();
  const problem = error
    ? `Its campaign row couldn't be read: ${error.message}`
    : isDemoCampaignId(data?.instantly_campaign_id)
      ? null
      : "Its campaign row is missing its demo id. Delete this client on its page and create it again.";
  return { ok: true, demo: { id: row.id, companyName: row.companyName, problem } };
}
