import "server-only";
import { demoRefusal } from "@/lib/demo-server";
import { sendAdminEmail } from "@/lib/email";
import { checkPresend, summarySubject, summaryText, type CampaignOutcome, type PushSummary } from "@/lib/outreach/presend-server";
import { PORTAL_URL } from "@/lib/portal-url";
import type { createServiceClient } from "@/lib/supabase/admin";

// Runs the pre-send email check (presend-server.ts) and emails Rupert the
// summary. Kept apart so the code that runs AI calls never sends email.

type ServiceClient = ReturnType<typeof createServiceClient>;

/** email: "always" (default), "if_checked" (only when a contact was checked or an error came up), or "never". */
export async function runPresendChecks(
  supabase: ServiceClient,
  options: {
    clientId?: string;
    email?: "always" | "if_checked" | "never";
    now?: number;
    /** Runs after the check, before the email (the evening push); its result goes in the summary. */
    after?: () => Promise<PushSummary>;
  } = {},
): Promise<{ campaigns: CampaignOutcome[]; delivered: number; emailed: boolean; error: string | null; /** What went wrong without stopping the run (the job list flags it). Absent: nothing. */ errors?: string[] }> {
  // One client (the admin button, or the check after an approval): the demo client is never checked.
  const refused = options.clientId ? await demoRefusal(supabase, options.clientId) : null;
  if (refused) return { campaigns: [], delivered: 0, emailed: false, error: refused.error };
  const result = await checkPresend(supabase, { clientId: options.clientId, now: options.now });
  const push = options.after
    ? await options.after().catch((err: unknown): PushSummary => ({ added: 0, clients: 0, problems: [`Push to Instantly failed: ${err instanceof Error ? err.message : "unknown error"}`] }))
    : null;
  // Once in the email, though the push may report the same thing.
  const notes = result.note && !push?.problems.includes(result.note) ? [result.note] : [];
  const summary = summaryText(result.campaigns, { portalUrl: PORTAL_URL, push, notes });
  const mode = options.email ?? "always";
  const worked = result.campaigns.some((c) => c.outcomes.length > 0 || c.errors.length > 0);
  let emailed = false;
  if (result.campaigns.length > 0 && (mode === "always" || (mode === "if_checked" && worked))) {
    const sent = await sendAdminEmail(summarySubject(result.campaigns, push, notes), summary);
    emailed = sent.ok;
  }
  await supabase.from("presend_runs").insert({
    finished_at: new Date().toISOString(),
    summary: { campaigns: result.campaigns, delivered: result.delivered, text: summary },
    emailed,
    error: result.error,
  });
  const { note, ...rest } = result;
  // First, so a long result cut short in the job log still shows it.
  return { ...(note ? { errors: [note] } : {}), ...rest, emailed };
}
