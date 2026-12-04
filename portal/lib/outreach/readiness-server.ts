import "server-only";
import type { createServiceClient } from "@/lib/supabase/admin";
import { getCampaign, isInstantlyConfigured, listCampaignLeads } from "@/lib/instantly";
import { loadCampaignData, type CampaignData } from "@/lib/outreach/analytics-server";
import { isApproved } from "@/lib/outreach/core";
import { loadOutreachMessages, type OutreachMessageView } from "@/lib/outreach/core-server";
import { EASTERN, addDays, dripQueue, localDate } from "@/lib/outreach/live";
import { activeCampaignIdsOf, expectedGroupSequences } from "@/lib/outreach/live-server";
import { pushInstant, targetSendDay } from "@/lib/outreach/presend";
import { checkPresendAhead } from "@/lib/outreach/presend-server";
import { asSourceBucket, BUCKET_LABEL, SOURCE_BUCKETS, type SourceBucket } from "@/lib/outreach/source-copy";
import { loadWarRoom, type WarRoom } from "@/lib/outreach/war-room-server";
import type { Cell } from "@/lib/outreach/war-room";
import {
  campaignCell,
  compareCopy,
  copyStepCell,
  instantlyCell,
  overallOf,
  planCell,
  readCampaign,
  readLeadsPage,
  runInProgress,
  RUN_LOCK_MS,
  stepsForMode,
  targetWeekStart,
  verifyBudget,
  verifyCell,
  weekPlan,
  type CampaignRead,
  type InstantlyCampaignCheck,
  type LeadCounts,
  type Overall,
  type ReadinessRow,
  type RunMode,
  type RunRecord,
  type StepId,
  type StepResult,
  type Steps,
  type VerifyNumbers,
  type WeekPlan,
} from "@/lib/outreach/readiness";

// Weekly Readiness: runs the readiness steps for each live client and stores each result in
// weekly_readiness, one upsert per step. Reads the portal's tables, the War Room's loader and
// Instantly (read-only). The verify step runs the nightly Web & Hunter Check (presend-server.ts
// checkPresendAhead), which may Swap contacts exactly as the nightly run does. Nothing here
// pushes to Instantly, writes to Instantly or sends email (the routes send the admin email).

type ServiceClient = ReturnType<typeof createServiceClient>;
type Row = Record<string, unknown>;

/** Leads pages read per campaign (100 each): past this the count is a "couldn't read all". */
const MAX_LEAD_PAGES = 50;
/** Time a step needs left before the deadline to start. */
const STEP_RESERVE_MS = 20_000;


export type ScopeClient = { id: string; company: string; campaign: Row };

const s = (value: unknown) => (value == null || value === "" ? null : String(value));

/**
 * The clients a week's readiness covers: the War Room's live clients (not archived, not Test
 * Pilot, activated). Activate sets the campaign's start day, so a campaign starting inside the
 * target week is live by then too.
 */
export async function readinessScope(supabase: ServiceClient): Promise<{ clients: ScopeClient[]; error: string | null }> {
  const [clientsRes, campaignsRes] = await Promise.all([
    supabase.from("clients").select("id, company_name, archived_at, is_test_pilot").is("archived_at", null),
    supabase.from("outreach_campaigns").select("*"),
  ]);
  const error = clientsRes.error?.message ?? campaignsRes.error?.message ?? null;
  const campaigns = new Map(((campaignsRes.data ?? []) as Row[]).map((row) => [String(row.client_id), row]));
  const clients = ((clientsRes.data ?? []) as Row[])
    .filter((c) => !c.is_test_pilot && campaigns.get(String(c.id))?.live_at)
    .map((c) => ({ id: String(c.id), company: String(c.company_name ?? "Client"), campaign: campaigns.get(String(c.id))! }))
    .sort((a, b) => a.company.localeCompare(b.company));
  return { clients, error };
}

export type StoredRow = { clientId: string; steps: Steps; overall: Overall | null; updatedAt: string | null };

/** The stored rows of a week. */
export async function loadReadinessRows(supabase: ServiceClient, weekStart: string): Promise<{ rows: StoredRow[]; error: string | null }> {
  const { data, error } = await supabase.from("weekly_readiness").select("client_id, steps, overall, updated_at").eq("week_start", weekStart);
  if (error) return { rows: [], error: error.message };
  return {
    rows: ((data ?? []) as Row[]).map((row) => ({
      clientId: String(row.client_id),
      steps: (row.steps && typeof row.steps === "object" ? row.steps : {}) as Steps,
      overall: (s(row.overall) as Overall | null) ?? null,
      updatedAt: s(row.updated_at),
    })),
    error: null,
  };
}

/** The latest week with stored results, if any. */
export async function latestReadinessWeek(supabase: ServiceClient): Promise<string | null> {
  const { data } = await supabase.from("weekly_readiness").select("week_start").order("week_start", { ascending: false }).limit(1);
  return s(((data ?? []) as Row[])[0]?.week_start);
}

// ---------------------------------------------------------------------------
// One client's context, loaded once per run and only as far as its steps need

type Context = {
  client: ScopeClient;
  weekStart: string;
  now: number;
  messages: () => Promise<OutreachMessageView[]>;
  data: () => Promise<CampaignData>;
  plan: () => Promise<{ plan: WeekPlan; paused: boolean; sendStartDay: string | null; launchDay: string }>;
  campaignIds: string[];
  /** Campaign id → its label (the copy group, or "Campaign" for a single one). */
  labels: Map<string, string>;
  /** Campaign id → its copy group. */
  buckets: Map<string, SourceBucket>;
  campaign: (id: string) => Promise<{ read: CampaignRead | null; raw: unknown; error: string | null }>;
};

function memo<T>(load: () => Promise<T>): () => Promise<T> {
  let value: Promise<T> | null = null;
  return () => (value ??= load());
}

function contextFor(supabase: ServiceClient, client: ScopeClient, weekStart: string, now: number): Context {
  const groups = (client.campaign.group_campaigns && typeof client.campaign.group_campaigns === "object" ? client.campaign.group_campaigns : {}) as Record<string, { id?: unknown }>;
  const campaignIds = activeCampaignIdsOf(client.campaign);
  const buckets = new Map<string, SourceBucket>();
  for (const bucket of SOURCE_BUCKETS) {
    const id = groups[bucket]?.id;
    if (typeof id === "string" && id) buckets.set(id, bucket);
  }
  const labels = new Map(campaignIds.map((id) => [id, buckets.has(id) ? BUCKET_LABEL[buckets.get(id)!] : "Campaign"]));
  const messages = memo(async () => {
    const loaded = await loadOutreachMessages(supabase, client.id);
    if (!loaded.ok) throw new Error(loaded.error);
    return loaded.value;
  });
  const data = memo(async () => {
    const loaded = await loadCampaignData(supabase, client.id, await messages());
    if (!loaded.ok) throw new Error(loaded.error);
    if (!loaded.value) throw new Error("live, but no Instantly campaign is linked");
    return loaded.value;
  });
  const plan = memo(async () => {
    const [m, d] = await Promise.all([messages(), data()]);
    const paused = Boolean(client.campaign.paused_at);
    // Waiting: the War Room's count (approved, not in Instantly, not failed by the check).
    const waiting = m.filter((x) => x.slot === "active" && !x.pushed_at && isApproved(x) && x.send_check !== "fail").length;
    // Available: what the queue can actually give the week, as of its last push (the verify step walks the same queue).
    const lastDay = addDays(weekStart, 4);
    const available = dripQueue(m, { delayDays: d.settings.wave2_delay_days, releasedEarly: Boolean(client.campaign.wave2_pushed_at), limit: 0, now: pushInstant(lastDay) }).filter(
      (x) => x.send_check !== "fail",
    ).length;
    const result = weekPlan({
      weekStart,
      launchDay: d.launchDay,
      sendStartDay: d.sendStartDay,
      settings: d.settings,
      followups: d.followups,
      contacts: m,
      waiting,
      available,
      nextPushDay: targetSendDay(now, d.settings.timezone),
      paused,
    });
    return { plan: result, paused, sendStartDay: d.sendStartDay, launchDay: d.launchDay };
  });
  const reads = new Map<string, Promise<{ read: CampaignRead | null; raw: unknown; error: string | null }>>();
  const campaign = (id: string) => {
    if (!reads.has(id)) {
      reads.set(
        id,
        getCampaign(id).then((res) => (res.ok ? { read: readCampaign(res.value), raw: res.value, error: readCampaign(res.value) ? null : "Instantly's answer wasn't in the expected shape" } : { read: null, raw: null, error: res.error })),
      );
    }
    return reads.get(id)!;
  };
  return { client, weekStart, now, messages, data, plan, campaignIds, labels, buckets, campaign };
}

// ---------------------------------------------------------------------------
// The steps

type Shared = { warRoom: () => Promise<WarRoom> };

const result = (c: Cell, data?: unknown): StepResult => ({ ...c, ranAt: new Date().toISOString(), ...(data === undefined ? {} : { data }) });

async function warRoomCells(shared: Shared, clientId: string) {
  const room = await shared.warRoom();
  const row = room.clients.find((c) => c.id === clientId);
  if (!row) {
    const error = room.errors.find(() => true);
    throw new Error(`The War Room couldn't load this client${error ? `: ${error}` : "."}`);
  }
  return row.cells;
}

async function planStep(ctx: Context): Promise<StepResult> {
  const { plan, paused, sendStartDay, launchDay } = await ctx.plan();
  return result(planCell(plan, paused), { plan, sendStartDay, launchDay });
}

async function verifyStep(supabase: ServiceClient, ctx: Context, budgetMs?: number): Promise<StepResult> {
  const { plan } = await ctx.plan();
  const required = plan.required;
  const lastDay = [...plan.days].reverse().find((d) => d.sending)?.day ?? plan.weekEnd;
  const d = await ctx.data();
  const queueStats = (messages: OutreachMessageView[]) => {
    const queue = dripQueue(messages, { delayDays: d.settings.wave2_delay_days, releasedEarly: Boolean(ctx.client.campaign.wave2_pushed_at), limit: 0, now: pushInstant(lastDay) }).filter(
      (m) => m.send_check !== "fail",
    );
    const head = queue.slice(0, required);
    return { available: queue.length, verified: head.filter((m) => m.send_check === "pass").length, unchecked: head.filter((m) => !m.send_check).length };
  };
  if (required === 0) {
    const stats = queueStats(await ctx.messages());
    const numbers: VerifyNumbers = { required, available: stats.available, verified: 0, swapped: 0, failed: 0, unchecked: 0, outOfTime: false, errors: [] };
    return result(verifyCell(numbers), numbers);
  }
  const checked = await checkPresendAhead(supabase, ctx.client.id, { day: lastDay, room: required, now: ctx.now, budgetMs });
  if (!checked.ok) return result({ state: "watch", value: "Not run", detail: `The Web & Hunter Check didn't run: ${checked.error}` });
  const outcome = checked.value;
  const reloaded = await loadOutreachMessages(supabase, ctx.client.id);
  if (!reloaded.ok) return result({ state: "watch", value: "Unknown", detail: `Checked, but the contacts couldn't be read again: ${reloaded.error}` });
  const stats = queueStats(reloaded.value);
  const numbers: VerifyNumbers = {
    required,
    available: stats.available,
    verified: stats.verified,
    swapped: outcome.outcomes.filter((o) => o.replacement && o.pass).length,
    failed: outcome.outcomes.filter((o) => !o.pass && !o.replacement).length,
    unchecked: stats.unchecked,
    outOfTime: outcome.outOfTime,
    errors: Array.from(new Set(outcome.errors)).slice(0, 5),
  };
  return result(verifyCell(numbers), { ...numbers, checkedThisRun: outcome.outcomes.filter((o) => o.how !== "reused").length, usd: outcome.cost.usd, hunter: outcome.cost.hunter, day: lastDay });
}

async function countLeads(id: string): Promise<{ counts: LeadCounts | null; error: string | null }> {
  let cursor: string | null = null;
  const counts: LeadCounts = { total: 0, notContacted: 0 };
  for (let page = 0; page < MAX_LEAD_PAGES; page += 1) {
    const res = await listCampaignLeads(id, cursor);
    if (!res.ok) return { counts: null, error: res.error };
    const read = readLeadsPage(res.value);
    if (!read) return { counts: null, error: "Instantly's leads list wasn't in the expected shape" };
    counts.total += read.counts.total;
    counts.notContacted += read.counts.notContacted;
    if (!read.next || read.counts.total === 0) return { counts, error: null };
    cursor = read.next;
  }
  return { counts: null, error: `more than ${MAX_LEAD_PAGES * 100} leads; not all were read` };
}

/** Rupert's record of a campaign's leads: contacts pushed to it, plus one left behind by each corrected address. */
function rupertRecord(messages: OutreachMessageView[], ctx: Context, id: string) {
  const bucket = ctx.buckets.get(id) ?? null;
  const groupIds = new Set(ctx.campaignIds.filter((c) => ctx.buckets.has(c)));
  const mine = messages.filter((m) => {
    const b = asSourceBucket(m.bucket);
    if (bucket) return b === bucket;
    // A single campaign (from before copy groups): every contact whose group has no campaign of its own.
    const groupCampaign = b ? Array.from(groupIds).find((c) => ctx.buckets.get(c) === b) : undefined;
    return !groupCampaign;
  });
  const pushed = mine.filter((m) => m.pushed_at).length;
  const leftBehind = mine.filter((m) => m.bounce?.action === "new_address" || m.bounce?.prev_action === "new_address").length;
  const waitingToSend = mine.filter((m) => m.pushed_at && !m.sent_at && !m.bounced_at && !m.sequence_stopped_at && !m.unsubscribed_at).length;
  return { pushed: pushed + leftBehind, waitingToSend };
}

async function instantlyStep(ctx: Context): Promise<StepResult> {
  if (!isInstantlyConfigured()) return result({ state: "watch", value: "Unknown", detail: "Instantly is not configured here, so its leads couldn't be read." });
  const [messages, { plan }] = await Promise.all([ctx.messages(), ctx.plan()]);
  const checks: InstantlyCampaignCheck[] = [];
  for (const id of ctx.campaignIds) {
    const { counts, error } = await countLeads(id);
    checks.push({ id, label: ctx.labels.get(id) ?? "Campaign", leads: counts, error, ...rupertRecord(messages, ctx, id) });
  }
  return result(instantlyCell(checks), { campaigns: checks, plannedLoaded: plan.loaded, loadedByDay: plan.days.map((d) => ({ day: d.day, loaded: d.loaded })) });
}

async function campaignStep(ctx: Context, shared: Shared): Promise<StepResult> {
  const [cells, { plan }, d] = await Promise.all([warRoomCells(shared, ctx.client.id), ctx.plan(), ctx.data()]);
  const sending = plan.days.filter((x) => x.sending);
  const firstCap = sending[0]?.cap ?? 0;
  const maxCap = Math.max(0, ...sending.map((x) => x.cap));
  const maxCapDay = sending.find((x) => x.cap === maxCap && x.cap !== firstCap)?.day ?? null;
  const campaigns = await Promise.all(ctx.campaignIds.map(async (id) => ({ id, label: ctx.labels.get(id) ?? "Campaign", ...(await ctx.campaign(id)) })));
  const c = campaignCell({ running: cells.running, campaigns, settings: d.settings, firstCap, maxCap, maxCapDay });
  return result(c, {
    campaigns: campaigns.map((x) => ({ id: x.id, label: x.label, status: x.read?.status ?? null, dailyLimit: x.read?.dailyLimit ?? null, schedules: x.read?.schedules ?? null, error: x.error })),
    firstCap,
    maxCap,
  });
}

async function copyStep(supabase: ServiceClient, ctx: Context, shared: Shared): Promise<StepResult> {
  const cells = await warRoomCells(shared, ctx.client.id);
  const expected = await expectedGroupSequences(supabase, ctx.client.id);
  if (!expected.ok) return result({ state: "watch", value: "Unknown", detail: `Rupert's copy couldn't be read: ${expected.error}` });
  const campaigns: Parameters<typeof copyStepCell>[0]["campaigns"] = [];
  const stored: { id: string | null; label: string; differ: number[] | null; note: string | null; instantlySteps: CampaignRead["steps"] | null }[] = [];
  for (const id of ctx.campaignIds) {
    const label = ctx.labels.get(id) ?? "Campaign";
    const bucket = ctx.buckets.get(id);
    const group = bucket ? expected.value.find((g) => g.bucket === bucket) : undefined;
    const { read, error } = await ctx.campaign(id);
    if (!bucket) {
      const note = "a single campaign whose emails are per-lead variables: no sequence text to compare";
      campaigns.push({ label, words: { state: "na", note } });
      stored.push({ id, label, differ: null, note, instantlySteps: read?.steps ?? null });
      continue;
    }
    if (!read) {
      campaigns.push({ label, words: { state: "unread", note: error ?? undefined } });
      stored.push({ id, label, differ: null, note: error, instantlySteps: null });
      continue;
    }
    if (!group) {
      const note = "the group has no copy in Rupert";
      campaigns.push({ label, words: { state: "unread", note } });
      stored.push({ id, label, differ: null, note, instantlySteps: read.steps });
      continue;
    }
    const differ = compareCopy(group.steps, read.steps);
    campaigns.push({ label, words: differ.length ? { state: "differ", differ } : { state: "match" } });
    stored.push({ id, label, differ, note: null, instantlySteps: read.steps });
  }
  // A copy group with text in Rupert but no campaign in Instantly yet.
  for (const g of expected.value.filter((x) => !x.campaignId || !ctx.campaignIds.includes(x.campaignId))) {
    const note = "no running Instantly campaign for this group";
    campaigns.push({ label: g.label, words: { state: "unread", note } });
    stored.push({ id: g.campaignId, label: g.label, differ: null, note, instantlySteps: null });
  }
  // Instantly's raw step HTML is kept as fixtures for the formatting fix.
  return result(copyStepCell({ confirmed: cells.copy, campaigns }), { campaigns: stored });
}

async function runStep(supabase: ServiceClient, id: StepId, ctx: Context, shared: Shared, budgetMs?: number): Promise<StepResult> {
  switch (id) {
    case "plan":
      return planStep(ctx);
    case "verify":
      return verifyStep(supabase, ctx, budgetMs);
    case "instantly":
      return instantlyStep(ctx);
    case "inbox":
      return result((await warRoomCells(shared, ctx.client.id)).inbox);
    case "bounce":
      return result((await warRoomCells(shared, ctx.client.id)).bounce);
    case "campaign":
      return campaignStep(ctx, shared);
    case "copy":
      return copyStep(supabase, ctx, shared);
  }
}

// ---------------------------------------------------------------------------
// Saving and the lock

/**
 * Saves one step's result: the row is read again just before, and only this step is replaced, so
 * steps another run saved in the meantime are kept (not overwritten with what this run loaded at
 * its start). Returns the row's steps as saved.
 */
async function saveStep(supabase: ServiceClient, weekStart: string, clientId: string, id: StepId, res: StepResult): Promise<{ ok: boolean; error?: string; steps?: Steps }> {
  const { data, error: readError } = await supabase.from("weekly_readiness").select("steps").eq("week_start", weekStart).eq("client_id", clientId).maybeSingle();
  if (readError) return { ok: false, error: readError.message };
  const current = (data?.steps && typeof data.steps === "object" ? data.steps : {}) as Steps;
  const merged: Steps = { ...current, [id]: res };
  const { error } = await supabase
    .from("weekly_readiness")
    .upsert({ week_start: weekStart, client_id: clientId, steps: merged, overall: overallOf(merged), updated_at: new Date().toISOString() }, { onConflict: "week_start,client_id" });
  return error ? { ok: false, error: error.message } : { ok: true, steps: merged };
}

/** The Saturday or button run holding the lock now (readiness.ts runInProgress), if any. */
export async function readinessRunInProgress(supabase: ServiceClient, now = Date.now()): Promise<RunRecord | null> {
  const { data } = await supabase
    .from("cron_runs")
    .select("job, started_at, finished_at")
    .in("job", ["readiness", "readiness-run"])
    .gte("started_at", new Date(now - RUN_LOCK_MS).toISOString())
    .order("started_at", { ascending: false })
    .limit(20);
  return runInProgress(((data ?? []) as Row[]).map((r) => ({ job: String(r.job), started_at: s(r.started_at), finished_at: s(r.finished_at) })), now);
}

// ---------------------------------------------------------------------------
// The run

export type ReadinessRun = {
  weekStart: string;
  mode: RunMode;
  rows: ReadinessRow[];
  /** Steps not started because the deadline was near: client and step. */
  skipped: string[];
  errors: string[];
};

/**
 * Runs the steps `mode` calls for (readiness.ts stepsForMode) for every client in scope, or one
 * (`clientId`), for the week starting `weekStart` (default: the next Monday, Eastern). Step by step
 * across clients, verify last; each result is saved as soon as it is in. `deadline` (epoch ms):
 * no step starts too close to it, so a long run never loses what it finished.
 */
export async function runReadiness(
  supabase: ServiceClient,
  options: { mode: RunMode; clientId?: string | null; step?: StepId | null; weekStart?: string | null; now?: number; deadline?: number },
): Promise<ReadinessRun> {
  const now = options.now ?? Date.now();
  const weekStart = options.weekStart ?? targetWeekStart(localDate(now, EASTERN));
  const errors: string[] = [];
  const skipped: string[] = [];
  const scope = await readinessScope(supabase);
  if (scope.error) errors.push(scope.error);
  const clients = options.clientId ? scope.clients.filter((c) => c.id === options.clientId) : scope.clients;
  if (options.clientId && clients.length === 0) errors.push("That client isn't live, so it has no weekly readiness.");

  // What is stored now, for the rows returned; each save re-reads its row, so another run's newer steps are kept.
  const stored = await loadReadinessRows(supabase, weekStart);
  if (stored.error) errors.push(`weekly_readiness: ${stored.error}`);
  const steps = new Map<string, Steps>(clients.map((c) => [c.id, { ...(stored.rows.find((r) => r.clientId === c.id)?.steps ?? {}) }]));

  const contexts = new Map(clients.map((c) => [c.id, contextFor(supabase, c, weekStart, now)]));
  const shared: Shared = { warRoom: memo(() => loadWarRoom(supabase, now)) };
  const order = stepsForMode(options.mode, options.step);
  // Verify (minutes, AI and Hunter) goes last, after every cheap step has filled in.
  const ordered = [...order.filter((id) => id !== "verify"), ...order.filter((id) => id === "verify")];

  for (const id of ordered) {
    for (const client of clients) {
      let res: StepResult;
      // Verify: at most the nightly budget, and never so long that the run can't finish in time.
      const budget = id === "verify" ? verifyBudget(options.deadline, Date.now()) : undefined;
      if (id !== "verify" && options.deadline && Date.now() > options.deadline - STEP_RESERVE_MS) {
        skipped.push(`${client.company}: ${id}`);
        continue;
      }
      if (budget !== undefined && budget <= 0) {
        skipped.push(`${client.company}: ${id}`);
        // A verify an earlier run of this week finished stands: out of time now doesn't make it worse.
        if (steps.get(client.id)?.verify) continue;
        res = result({ state: "watch", value: "Out of time", detail: "This run ran out of time before this client's Web & Hunter Check: click Run check to verify." });
      } else {
        try {
          res = await runStep(supabase, id, contexts.get(client.id)!, shared, budget);
        } catch (err) {
          res = result({ state: "watch", value: "Failed", detail: `This step failed: ${err instanceof Error ? err.message : String(err)}` });
        }
      }
      const saved = await saveStep(supabase, weekStart, client.id, id, res);
      if (!saved.ok) errors.push(`${client.company} ${id}: not saved: ${saved.error}`);
      steps.set(client.id, saved.steps ?? { ...steps.get(client.id), [id]: res });
    }
  }

  return {
    weekStart,
    mode: options.mode,
    rows: clients.map((c) => ({ clientId: c.id, company: c.company, steps: steps.get(c.id) ?? {}, overall: overallOf(steps.get(c.id) ?? {}) })),
    skipped,
    errors,
  };
}
