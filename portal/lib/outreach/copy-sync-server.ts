import "server-only";

// Email copy ↔ Instantly (CEO, 2026-12-22): the portal controls the campaigns' text. The published
// Email Copy is the only source; Instantly's sequences are written from it by a confirmed push, read
// back, and anything not identical is named. Pure rules: copy-sync.ts, copy-diff.ts, email-html.ts.

import { createHash } from "node:crypto";
import { isDemoCampaignRow } from "@/lib/demo";
import { demoClients, demoRefusal } from "@/lib/demo-server";
import { getCampaign, isInstantlyConfigured } from "@/lib/instantly";
import { loadGroupCopy } from "@/lib/outreach/campaign-server";
import { compareCampaignCopy } from "@/lib/outreach/copy-diff";
import { copyTextKey, importInstantlyCopy, refreshPlan, syncCounts, type CopySyncCampaign, type CopySyncState, type ImportedCopy } from "@/lib/outreach/copy-sync";
import { loadOutreachMessages } from "@/lib/outreach/core-server";
import { expectedGroupSequences, footerTexts, loadLiveRow, writeGroupSequences } from "@/lib/outreach/live-server";
import { readCampaign } from "@/lib/outreach/readiness";
import { BUCKET_LABEL, SOURCE_BUCKETS, type SourceCopy } from "@/lib/outreach/source-copy";
import { asEmailCopy } from "@/lib/setup";
import { loadSetupStep } from "@/lib/setup-server";
import type { createServiceClient } from "@/lib/supabase/admin";

type ServiceClient = ReturnType<typeof createServiceClient>;
type Result<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Copy against what each of the client's Instantly campaigns holds now. Read-only. The copy is the
 * one in the client's portal (published), or `editor`: exactly what the admin has in the editor
 * (CEO, 2026-12-23: the comparison is of what you see in the portal's editor with Instantly).
 */
export async function readCopySync(supabase: ServiceClient, clientId: string, editor?: SourceCopy, options: { /** The caller has already left the demo client out. */ notDemo?: boolean } = {}): Promise<Result<CopySyncState>> {
  const demo = options.notDemo ? null : await demoRefusal(supabase, clientId);
  if (demo) return demo;
  if (!isInstantlyConfigured()) return { ok: false, error: "Instantly isn't set up (INSTANTLY_API_KEY)." };
  const step = await loadSetupStep(supabase, clientId, "email_copy");
  if (!step.ok) return step;
  const published = asEmailCopy(step.row?.published);
  if (!step.row || published.copy_version !== 3 || !published.by_source) {
    return { ok: false, error: "This client has no published copy by source: push the Email Copy to the client portal first." };
  }
  const inPortal = !editor || copyTextKey(editor) === copyTextKey(published.by_source);
  const expected = await expectedGroupSequences(supabase, clientId, inPortal ? undefined : editor);
  if (!expected.ok) return expected;
  const campaigns: CopySyncCampaign[] = await Promise.all(
    expected.value.map(async (group): Promise<CopySyncCampaign> => {
      const base = { bucket: group.bucket, label: group.label, campaignId: group.campaignId };
      if (!group.campaignId) return { ...base, note: "No Instantly campaign yet: it is created with this text.", emails: null };
      const got = await getCampaign(group.campaignId);
      if (!got.ok) return { ...base, note: got.error, emails: null };
      const read = readCampaign(got.value);
      if (!read) return { ...base, note: "Instantly's answer wasn't in the expected shape.", emails: null };
      return { ...base, note: null, emails: compareCampaignCopy(group.steps, read.steps, group.footer) };
    }),
  );
  const token = createHash("sha256").update(JSON.stringify(expected.value.map((g) => [g.bucket, g.campaignId, g.steps]))).digest("hex").slice(0, 32);
  return {
    ok: true,
    value: {
      version: step.row.version,
      status: step.row.status,
      draftDiffers: !inPortal,
      campaigns,
      ...syncCounts(campaigns),
      token,
      checkedAt: new Date().toISOString(),
    },
  };
}

type LogState = Pick<CopySyncState, "version" | "identical" | "differing" | "campaigns"> | null;
const logValues = (state: LogState) => ({
  copy_version: state?.version ?? null,
  // Nothing to compare (no campaign yet) is "not known", not "differs".
  identical: state && state.campaigns.some((c) => c.campaignId) ? state.identical : null,
  differing: state?.differing ?? 0,
});

async function log(supabase: ServiceClient, clientId: string, kind: "check" | "push" | "import", actor: string | null, state: LogState, result: Record<string, unknown>) {
  const { error } = await supabase.from("copy_sync_log").insert({ client_id: clientId, kind, actor, result, ...logValues(state) });
  return error ? `The record of this ${kind} wasn't saved (${error.message}).` : null;
}

export type ContactRefresh = {
  /** Contacts not yet in Instantly whose emails were written again from the published copy. */
  refreshed: number;
  /** Left as they were: edited after their approval, or a field has no value. */
  edited: number;
  unfilled: number;
  note: string | null;
};

/**
 * The contacts waiting to be added must carry the copy their campaign holds (matchesGroup holds
 * back any that differ): writes their emails again from the published copy. Only called when
 * Instantly holds that copy (after a push that read back, or a check that found it identical), and
 * only does anything once the client has confirmed that copy.
 */
async function refreshWaitingContacts(supabase: ServiceClient, clientId: string, copy: Pick<CopySyncState, "version" | "status">): Promise<ContactRefresh> {
  // Their approval is the client's confirmation of the copy: an unconfirmed version doesn't reach
  // them. Until it is confirmed they keep the old text and are held back when leads are added.
  if (copy.status !== "confirmed") {
    return { refreshed: 0, edited: 0, unfilled: 0, note: `The client hasn't confirmed v${copy.version}, so the contacts waiting to be added keep their old emails and won't be added. Check again once it is confirmed.` };
  }
  const [messages, groups] = await Promise.all([loadOutreachMessages(supabase, clientId), loadGroupCopy(supabase, clientId)]);
  if (!messages.ok) return { refreshed: 0, edited: 0, unfilled: 0, note: `The waiting contacts' emails weren't updated: ${messages.error}` };
  const plan = refreshPlan(messages.value, groups);
  let refreshed = 0;
  for (let i = 0; i < plan.rows.length; i += 300) {
    const { data, error } = await supabase.rpc("outreach_refresh_emails", { p_client: clientId, p_rows: plan.rows.slice(i, i + 300), p_approved_by: `client confirmation (copy v${copy.version})` });
    if (error) return { refreshed, edited: plan.edited, unfilled: plan.unfilled, note: `The waiting contacts' emails weren't all updated (${refreshed} of ${plan.rows.length}): ${error.message}. Check again to finish.` };
    refreshed += typeof data === "number" ? data : 0;
  }
  return { refreshed, edited: plan.edited, unfilled: plan.unfilled, note: null };
}

/**
 * A check, stored as the client's latest known state. `refresh` (the admin's own check, not the
 * daily one): when Instantly is identical to the published copy, the waiting contacts are brought
 * to that copy too (they can be behind after an import: Instantly already had the text, so no push ran).
 */
export async function checkCopySync(
  supabase: ServiceClient,
  clientId: string,
  actor: string | null,
  options: { refresh?: boolean; editor?: SourceCopy; notDemo?: boolean } = {},
): Promise<Result<{ state: CopySyncState; note: string | null; contacts: ContactRefresh | null }>> {
  const state = await readCopySync(supabase, clientId, options.editor, { notDemo: options.notDemo });
  if (!state.ok) return state;
  // Emails still only in the editor say nothing about the client's state: shown, not stored, and no contact is touched.
  if (state.value.draftDiffers) return { ok: true, value: { state: state.value, note: null, contacts: null } };
  const contacts = options.refresh && state.value.identical ? await refreshWaitingContacts(supabase, clientId, state.value) : null;
  const note = await log(supabase, clientId, "check", actor, state.value, { state: state.value, ...(contacts ? { contacts } : {}) });
  return { ok: true, value: { state: state.value, note: [note, contacts?.note].filter(Boolean).join(" ") || null, contacts } };
}

export type CopySyncRecord = { kind: "check" | "push"; at: string; actor: string | null; state: CopySyncState };

/** The last stored check or push (what Instantly held then), without asking Instantly. Null: none yet. */
export async function lastCopySync(supabase: ServiceClient, clientId: string): Promise<CopySyncRecord | null> {
  const { data, error } = await supabase
    .from("copy_sync_log")
    .select("kind, created_at, actor, result")
    .eq("client_id", clientId)
    .in("kind", ["check", "push"])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error || !data) return null;
  const state = (data.result as { state?: CopySyncState } | null)?.state;
  if (!state || !Array.isArray(state.campaigns)) return null;
  return { kind: data.kind === "push" ? "push" : "check", at: String(data.created_at), actor: data.actor ? String(data.actor) : null, state };
}

export type CopyPushOutcome = ContactRefresh & {
  /** Instantly read back after the write. */
  state: CopySyncState;
  written: string[];
  notes: string[];
};

/**
 * Writes the published copy into the client's existing Instantly campaigns, reads them back, and
 * writes the emails of the contacts not yet in Instantly again from the new copy. `token` is the
 * preview's: if the copy (or the campaigns) changed since the admin saw it, nothing is written.
 * What Instantly held before is kept in the log (`before`), so it can be put back by hand.
 */
export async function pushCopyToInstantly(supabase: ServiceClient, clientId: string, token: string, actor: string | null): Promise<Result<CopyPushOutcome>> {
  const before = await readCopySync(supabase, clientId);
  if (!before.ok) return before;
  if (before.value.token !== token) return { ok: false, error: "These emails aren't the ones in the client's portal (or they changed since the comparison). Push them to the client's portal first, compare again, then push to Instantly." };
  if (!before.value.campaigns.some((c) => c.campaignId)) return { ok: false, error: "This client has no Instantly campaign yet. Campaigns are created with the current text on Go Live." };
  if (before.value.unread > 0) return { ok: false, error: "A campaign couldn't be read in Instantly, so what the push would replace isn't known. Check again." };
  // What Instantly holds now is recorded BEFORE anything is written: without that record there is no push.
  const started = await supabase
    .from("copy_sync_log")
    .insert({ client_id: clientId, kind: "push", actor, result: { pending: true, before: before.value }, copy_version: before.value.version, identical: null, differing: before.value.differing })
    .select("id")
    .single();
  if (started.error || !started.data) {
    return { ok: false, error: `Nothing was written: Instantly's current emails couldn't be recorded first (${started.error?.message ?? "no row"}). Is supabase/copy_sync.sql applied?` };
  }
  const finish = async (state: LogState, result: Record<string, unknown>) => {
    const { error } = await supabase.from("copy_sync_log").update({ result: { before: before.value, ...result }, ...logValues(state) }).eq("id", started.data.id);
    return error ? `The record of this push wasn't completed (${error.message}).` : null;
  };
  const wrote = await writeGroupSequences(supabase, clientId);
  const notes: string[] = [];
  if (!wrote.ok) {
    // Some campaigns may already hold the new text: record what Instantly has now.
    const now = await readCopySync(supabase, clientId);
    await finish(now.ok ? now.value : null, { error: wrote.error, ...(now.ok ? { state: now.value } : {}) });
    return wrote;
  }
  const after = await readCopySync(supabase, clientId);
  if (!after.ok) {
    await finish(null, { written: wrote.value.updated, error: `read back failed: ${after.error}` });
    return { ok: false, error: `The text was written (${wrote.value.updated.map((b) => BUCKET_LABEL[b]).join(", ")}), but Instantly couldn't be read back: ${after.error} Check again.` };
  }
  // Contacts waiting to be added must match the copy their campaign now holds.
  const contacts: ContactRefresh = after.value.identical ? await refreshWaitingContacts(supabase, clientId, after.value) : { refreshed: 0, edited: 0, unfilled: 0, note: "Instantly doesn't hold the copy exactly yet, so the waiting contacts were left as they are." };
  if (contacts.note) notes.push(contacts.note);
  const saved = await finish(after.value, { written: wrote.value.updated, contacts, state: after.value });
  if (saved) notes.push(saved);
  return { ok: true, value: { ...contacts, state: after.value, written: wrote.value.updated.map((b) => BUCKET_LABEL[b]), notes } };
}

/**
 * Instantly's current emails as copy for the editor (the baseline): nothing is saved here and
 * nothing changes in Instantly. The admin reviews it in the editor and saves it like any edit.
 */
export async function importCopyFromInstantly(supabase: ServiceClient, clientId: string, actor: string | null): Promise<Result<ImportedCopy>> {
  const demo = await demoRefusal(supabase, clientId);
  if (demo) return demo;
  if (!isInstantlyConfigured()) return { ok: false, error: "Instantly isn't set up (INSTANTLY_API_KEY)." };
  const row = await loadLiveRow(supabase, clientId);
  if (!row.ok) return row;
  const buckets = SOURCE_BUCKETS.filter((bucket) => row.value.group_campaigns[bucket]);
  if (buckets.length === 0) return { ok: false, error: "This client has no Instantly campaign to read." };
  const campaigns: Parameters<typeof importInstantlyCopy>[0] = [];
  for (const bucket of buckets) {
    const got = await getCampaign(row.value.group_campaigns[bucket]!.id);
    if (!got.ok) return { ok: false, error: `${BUCKET_LABEL[bucket]}: ${got.error}` };
    const read = readCampaign(got.value);
    if (!read) return { ok: false, error: `${BUCKET_LABEL[bucket]}: Instantly's answer wasn't in the expected shape.` };
    campaigns.push({ bucket, label: BUCKET_LABEL[bucket], steps: read.steps });
  }
  const [optOutLine, postalAddress] = await footerTexts(supabase, clientId);
  const imported = importInstantlyCopy(campaigns, { optOutLine, postalAddress });
  // Instantly's raw emails are kept with the record: the starting point, exactly as it was.
  await log(supabase, clientId, "import", actor, null, { campaigns, footer: imported.footer, notes: imported.notes });
  return { ok: true, value: imported };
}

/**
 * The daily check (with the inbox check, 12:30 UTC): every live client's published copy against
 * Instantly, stored as its latest state, so the War Room's Copy cell and the Email Copy panel show a
 * difference the day it appears (someone edited an email in Instantly). Read-only toward Instantly.
 */
export async function runCopyChecks(supabase: ServiceClient): Promise<{ checked: number; differing: string[]; errors: string[] }> {
  const out = { checked: 0, differing: [] as string[], errors: [] as string[] };
  if (!isInstantlyConfigured()) return out;
  const { data, error } = await supabase.from("outreach_campaigns").select("client_id, instantly_campaign_id, instantly_campaign_ids, group_campaigns").not("live_at", "is", null);
  if (error) return { ...out, errors: [error.message] };
  const demo = await demoClients(supabase);
  if (demo.note) out.errors.push(demo.note);
  for (const row of data ?? []) {
    if (!row.group_campaigns || typeof row.group_campaigns !== "object" || Object.keys(row.group_campaigns as object).length === 0) continue;
    const clientId = String(row.client_id);
    if (demo.ids.has(clientId) || isDemoCampaignRow(row)) continue;
    const { data: client } = await supabase.from("clients").select("is_test_pilot, archived_at, company_name").eq("id", clientId).maybeSingle();
    if (!client || client.is_test_pilot || client.archived_at) continue;
    const checked = await checkCopySync(supabase, clientId, "daily check", { notDemo: true });
    if (!checked.ok) {
      out.errors.push(`${client.company_name}: ${checked.error}`);
      continue;
    }
    out.checked += 1;
    if (!checked.value.state.identical) out.differing.push(String(client.company_name));
  }
  return out;
}
