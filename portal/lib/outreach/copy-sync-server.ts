import "server-only";

// Email copy ↔ Instantly (CEO, 2026-12-22): the portal controls the campaigns' text. The published
// Email Copy is the only source; Instantly's sequences are written from it by a confirmed push, read
// back, and anything not identical is named. Pure rules: copy-sync.ts, copy-diff.ts, email-html.ts.

import { createHash } from "node:crypto";
import { getCampaign, isInstantlyConfigured } from "@/lib/instantly";
import { loadGroupCopy } from "@/lib/outreach/campaign-server";
import { compareCampaignCopy } from "@/lib/outreach/copy-diff";
import { copyTextKey, importInstantlyCopy, refreshPlan, syncCounts, type CopySyncCampaign, type CopySyncState, type ImportedCopy } from "@/lib/outreach/copy-sync";
import { loadOutreachMessages } from "@/lib/outreach/core-server";
import { expectedGroupSequences, footerTexts, loadLiveRow, writeGroupSequences } from "@/lib/outreach/live-server";
import { readCampaign } from "@/lib/outreach/readiness";
import { BUCKET_LABEL, SOURCE_BUCKETS } from "@/lib/outreach/source-copy";
import { asEmailCopy } from "@/lib/setup";
import { loadSetupStep } from "@/lib/setup-server";
import type { createServiceClient } from "@/lib/supabase/admin";

type ServiceClient = ReturnType<typeof createServiceClient>;
type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const sourceJson = (value: unknown) => {
  const copy = asEmailCopy(value);
  return copyTextKey(copy.copy_version === 3 ? copy.by_source : null);
};

/** The published copy against what each of the client's Instantly campaigns holds now. Read-only. */
export async function readCopySync(supabase: ServiceClient, clientId: string): Promise<Result<CopySyncState>> {
  if (!isInstantlyConfigured()) return { ok: false, error: "Instantly isn't set up (INSTANTLY_API_KEY)." };
  const step = await loadSetupStep(supabase, clientId, "email_copy");
  if (!step.ok) return step;
  const published = asEmailCopy(step.row?.published);
  if (!step.row || published.copy_version !== 3 || !published.by_source) {
    return { ok: false, error: "This client has no published copy by source: push the Email Copy to the client portal first." };
  }
  const expected = await expectedGroupSequences(supabase, clientId);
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
      draftDiffers: sourceJson(step.row.draft) !== sourceJson(step.row.published),
      campaigns,
      ...syncCounts(campaigns),
      token,
      checkedAt: new Date().toISOString(),
    },
  };
}

async function log(supabase: ServiceClient, clientId: string, kind: "check" | "push" | "import", actor: string | null, state: Pick<CopySyncState, "version" | "identical" | "differing"> | null, result: Record<string, unknown>) {
  const { error } = await supabase.from("copy_sync_log").insert({
    client_id: clientId,
    kind,
    copy_version: state?.version ?? null,
    identical: state?.identical ?? null,
    differing: state?.differing ?? 0,
    actor,
    result,
  });
  return error ? `The record of this ${kind} wasn't saved (${error.message}).` : null;
}

/** A check, stored as the client's latest known state. */
export async function checkCopySync(supabase: ServiceClient, clientId: string, actor: string | null): Promise<Result<{ state: CopySyncState; note: string | null }>> {
  const state = await readCopySync(supabase, clientId);
  if (!state.ok) return state;
  const note = await log(supabase, clientId, "check", actor, state.value, { state: state.value });
  return { ok: true, value: { state: state.value, note } };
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

export type CopyPushOutcome = {
  /** Instantly read back after the write. */
  state: CopySyncState;
  written: string[];
  /** Contacts not yet in Instantly whose emails were written again from the new copy. */
  refreshed: number;
  /** Left as they were: edited after their approval, or a field has no value. */
  edited: number;
  unfilled: number;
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
  if (before.value.token !== token) return { ok: false, error: "The copy changed since this preview was made. Check again, then push." };
  if (!before.value.campaigns.some((c) => c.campaignId)) return { ok: false, error: "This client has no Instantly campaign yet. Campaigns are created with the current text on Go Live." };
  if (before.value.unread > 0) return { ok: false, error: "A campaign couldn't be read in Instantly, so what the push would replace isn't known. Check again." };
  const wrote = await writeGroupSequences(supabase, clientId);
  const notes: string[] = [];
  if (!wrote.ok) {
    // Some campaigns may already hold the new text: record what Instantly has now.
    const now = await readCopySync(supabase, clientId);
    await log(supabase, clientId, "push", actor, now.ok ? now.value : null, { error: wrote.error, before: before.value, ...(now.ok ? { state: now.value } : {}) });
    return wrote;
  }
  const after = await readCopySync(supabase, clientId);
  if (!after.ok) {
    await log(supabase, clientId, "push", actor, null, { written: wrote.value.updated, before: before.value, error: `read back failed: ${after.error}` });
    return { ok: false, error: `The text was written (${wrote.value.updated.map((b) => BUCKET_LABEL[b]).join(", ")}), but Instantly couldn't be read back: ${after.error} Check again.` };
  }
  // Contacts waiting to be added must match the copy their campaign now holds.
  let refreshed = 0;
  let edited = 0;
  let unfilled = 0;
  const [messages, groups] = await Promise.all([loadOutreachMessages(supabase, clientId), loadGroupCopy(supabase, clientId)]);
  if (!messages.ok) notes.push(`The waiting contacts' emails weren't updated: ${messages.error}`);
  else {
    const plan = refreshPlan(messages.value, groups);
    edited = plan.edited;
    unfilled = plan.unfilled;
    for (let i = 0; i < plan.rows.length; i += 300) {
      const { data, error } = await supabase.rpc("outreach_refresh_emails", { p_client: clientId, p_rows: plan.rows.slice(i, i + 300) });
      if (error) {
        notes.push(`The waiting contacts' emails weren't all updated (${refreshed} of ${plan.rows.length}): ${error.message}. Push again to finish.`);
        break;
      }
      refreshed += typeof data === "number" ? data : 0;
    }
  }
  const saved = await log(supabase, clientId, "push", actor, after.value, { written: wrote.value.updated, refreshed, edited, unfilled, before: before.value, state: after.value });
  if (saved) notes.push(saved);
  return { ok: true, value: { state: after.value, written: wrote.value.updated.map((b) => BUCKET_LABEL[b]), refreshed, edited, unfilled, notes } };
}

/**
 * Instantly's current emails as copy for the editor (the baseline): nothing is saved here and
 * nothing changes in Instantly. The admin reviews it in the editor and saves it like any edit.
 */
export async function importCopyFromInstantly(supabase: ServiceClient, clientId: string, actor: string | null): Promise<Result<ImportedCopy>> {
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
  const { data, error } = await supabase.from("outreach_campaigns").select("client_id, group_campaigns").not("live_at", "is", null);
  if (error) return { ...out, errors: [error.message] };
  for (const row of data ?? []) {
    if (!row.group_campaigns || typeof row.group_campaigns !== "object" || Object.keys(row.group_campaigns as object).length === 0) continue;
    const clientId = String(row.client_id);
    const { data: client } = await supabase.from("clients").select("is_test_pilot, archived_at, company_name").eq("id", clientId).maybeSingle();
    if (!client || client.is_test_pilot || client.archived_at) continue;
    const checked = await checkCopySync(supabase, clientId, "daily check");
    if (!checked.ok) {
      out.errors.push(`${client.company_name}: ${checked.error}`);
      continue;
    }
    out.checked += 1;
    if (!checked.value.state.identical) out.differing.push(String(client.company_name));
  }
  return out;
}
