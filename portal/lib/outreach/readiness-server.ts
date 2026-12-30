import "server-only";
import { isDemoCampaignRow } from "@/lib/demo";
import { demoClients } from "@/lib/demo-server";
import { adminAddresses } from "@/lib/email";
import type { createServiceClient } from "@/lib/supabase/admin";
import { sendAdminEmail } from "@/lib/email";
import { getAccount, getCampaign, getWarmupAnalytics, isInstantlyConfigured, listCampaignLeads } from "@/lib/instantly";
import { loadCampaignData, type CampaignData } from "@/lib/outreach/analytics-server";
import { isApproved } from "@/lib/outreach/core";
import { loadOutreachMessages, type OutreachMessageView } from "@/lib/outreach/core-server";
import { addDays, asLiveSettings, dripQueue, softLaunchHint, withChoices } from "@/lib/outreach/live";
import { mergeClientChoices, weekdaysOf } from "@/lib/outreach/send-day-guard";
import { loadThisWeekChoices } from "@/lib/outreach/sending-days-server";
import { activeCampaignIdsOf, campaignIdsOf, expectedGroupSequences, pushWeek } from "@/lib/outreach/live-server";
import { heldPassFailure, spareFor, targetSendDay, type DeliveryProof } from "@/lib/outreach/presend";
import { loadDecisions } from "@/lib/match/corrections-server";
import { emailKey } from "@/lib/match/verify";
import { classifyLeadsDetailed, runCheckStage, type StageLead, type StageResult } from "@/lib/outreach/presend-server";
import { blockedFor, bounceSplit } from "@/lib/outreach/firm-block";
import { loadBlockedDomains } from "@/lib/outreach/firm-block-server";
import { cachedMailServers } from "@/lib/outreach/mail-server-server";
import { domainOf } from "@/lib/outreach/bounce";
import { PORTAL_URL } from "@/lib/portal-url";
import { compareCampaignCopy, isWarning, warningEmails, type EmailCompare } from "@/lib/outreach/copy-diff";
import { asSourceBucket, BUCKET_LABEL, SOURCE_BUCKETS, type SourceBucket } from "@/lib/outreach/source-copy";
import { loadWarRoom, type WarRoom } from "@/lib/outreach/war-room-server";
import type { Cell, CellState } from "@/lib/outreach/war-room";
import {
  campaignCell,
  copyStepCell,
  dayLabel,
  readCampaign,
  readLeadsPage,
  runInProgress,
  RUN_LOCK_MS,
  sendingDaysLabel,
  verifyBudget,
  weekPlan,
  type CampaignRead,
  type LeadCounts,
  type RunRecord,
  type StepResult,
  type WeekPlan,
} from "@/lib/outreach/readiness";
import {
  afterConfirm,
  afterRun,
  asFlow,
  acceptReason,
  acceptedOf,
  ACCEPTED_MARK,
  isAcceptedCell,
  withAcceptance,
  type Acceptance,
  asStepResult,
  canConfirm,
  canRun,
  capacityOf,
  finalRow,
  finalExtras,
  fundsNotReached,
  GUIDED_STEPS,
  leadPrep,
  isReplacementRow,
  ALERT_ONLY_STEPS,
  bounceKpis,
  pickReplacements,
  replacementCap,
  prepCell,
  replaceCell,
  replaceComplete,
  REPLACE_STEP,
  stepOrder,
  displayNo,
  inFlowOrder,
  type FinalRow,
  type FundNotReached,
  type PrepClient,
  LEAD_STEPS,
  nightlyBlock,
  summarySendGate,
  costOf,
  currentStep,
  inboxHealthCell,
  isAvailable,
  paceCell,
  requiredCell,
  requiredOf,
  setHold,
  nextVerifyWork,
  redoVerifyRows,
  verifyCell,
  verifyComplete,
  verifySummary,
  VERIFY_STEP,
  stepKey,
  stepTitle,
  summaryEmail,
  weekCalendar,
  worstState,
  type ClientStates,
  type FlowState,
  type LeadRow,
  type Mark,
  type Required,
  type Stage,
  type SummaryClient,
  byDayText,
  dayTooLate,
  fixedDayBlock,
  tooLateChoices,
  TOO_LATE,
  loadedCell,
  overridesFrom,
  readLeadItems,
  reconcileLeads,
  pushedUnstopped,
  stillLoaded,
  syncCandidates,
  scopeDays,
  sendingOnFrom,
  type DayChoices,
  type LeadItem,
  type PaceCell,
  selectWeekLeads,
  landedCell,
  plannedDays,
  plannedByDayOf,
  forecastSettings,
  goLiveForecastFrom,
  goLiveForecastHint,
  goLivePushSplit,
  weekScope,
  type ScopeStatus,
  pushCell,
  type LandedCampaign,
  type PushNumbers,
} from "@/lib/outreach/readiness-flow";

// Weekly Readiness, the guided flow (rules in readiness-flow.ts): runs one step when the admin
// clicks it, stores its result (per client in weekly_readiness.steps under s<n>, week-level in
// readiness_weeks.results), and records runs, confirmations and held clients in readiness_weeks.
// Step order is enforced here, not only in the page. The lead stages (steps 8 to 10) run in chunks
// (runStageChunk, from the kick route) over readiness_leads, using presend-server.ts runCheckStage.
// Reads the portal's tables, the War Room's loader and Instantly (read-only). Writes nothing to
// Instantly. The only email is step 19's, on Confirm, to the admin address.

type ServiceClient = ReturnType<typeof createServiceClient>;
type Row = Record<string, unknown>;
type Result<T> = { ok: true; value: T } | { ok: false; error: string };

/** Leads pages read per campaign (100 each): past this the count is a "couldn't read all". */
const MAX_LEAD_PAGES = 50;

export type ScopeClient = { id: string; company: string; campaign: Row };

const s = (value: unknown) => (value == null || value === "" ? null : String(value));

/**
 * The clients a week's readiness covers: the War Room's live clients (not archived, not Test
 * Pilot, activated). Activate sets the campaign's start day, so a campaign starting inside the
 * target week is live by then too.
 */
export async function readinessScope(supabase: ServiceClient): Promise<{ clients: ScopeClient[]; error: string | null; /** Not a reason to stop: the demo client's flag wasn't read. */ note: string | null }> {
  const [demo, clientsRes, campaignsRes] = await Promise.all([
    demoClients(supabase),
    supabase.from("clients").select("id, company_name, archived_at, is_test_pilot").is("archived_at", null),
    supabase.from("outreach_campaigns").select("*"),
  ]);
  const error = clientsRes.error?.message ?? campaignsRes.error?.message ?? null;
  const campaigns = new Map(((campaignsRes.data ?? []) as Row[]).map((row) => [String(row.client_id), row]));
  const clients = ((clientsRes.data ?? []) as Row[])
    .filter((c) => !demo.ids.has(String(c.id)) && !isDemoCampaignRow(campaigns.get(String(c.id))) && !c.is_test_pilot && campaigns.get(String(c.id))?.live_at)
    .map((c) => ({ id: String(c.id), company: String(c.company_name ?? "Client"), campaign: campaigns.get(String(c.id))! }))
    .sort((a, b) => a.company.localeCompare(b.company));
  return { clients, error, note: demo.note };
}


/** One row of step 2: every non-archived client, whether it sends this week and why not. */
export type ScopeRow = { id: string; company: string; testPilot: boolean; status: ScopeStatus };

/**
 * The week's scope (CEO, 2026-12-11; replaces Hold out): `rows` lists every non-archived client for
 * step 2; `out` holds the ids of readinessScope's clients that don't send any day of the week (by
 * live state and the merged day choices the plan reads, `planChoices`), plus any held out in a week
 * stored before. Every later step covers only the others. Read only: nothing here is written.
 */
async function weekScopeOf(supabase: ServiceClient, weekStart: string, week: Pick<WeekRecord, "results" | "flow">) {
  const [clientsRes, campaignsRes, scope, thisWeek] = await Promise.all([
    // Every column: is_match_only may not be in the database yet.
    supabase.from("clients").select("*").is("archived_at", null),
    supabase.from("outreach_campaigns").select("client_id, live_at, send_start_day, paused_at, stopped_by"),
    readinessScope(supabase),
    thisWeekChoices(supabase, weekStart),
  ]);
  // The choices the plan reads (step 3's once confirmed, This Week's on top), as planChoices merges them.
  const confirmed = confirmedChoices(week);
  const campaigns = new Map(((campaignsRes.data ?? []) as Row[]).map((row) => [String(row.client_id), row]));
  const statusFor = (id: string, testPilot: boolean, choices: Record<string, boolean> | undefined) => {
    const campaign = campaigns.get(id);
    return weekScope({
      weekStart,
      live: Boolean(campaign?.live_at),
      testPilot,
      sendStartDay: s(campaign?.send_start_day),
      paused: Boolean(campaign?.paused_at),
      stoppedBy: s(campaign?.stopped_by),
      held: week.flow.held.includes(id),
      choices,
    });
  };
  const rows: ScopeRow[] = ((clientsRes.data ?? []) as Row[])
    // Matching Only companies and the demo client never send: they have no row at all.
    .filter((c) => c.is_match_only !== true && c.is_demo !== true)
    .map((c) => {
      const id = String(c.id);
      const testPilot = c.is_test_pilot === true;
      return { id, company: String(c.company_name ?? "Client"), testPilot, status: statusFor(id, testPilot, mergeClientChoices(confirmed[id], thisWeek[id]) ?? undefined) };
    })
    .sort((a, b) => Number(b.status.sending) - Number(a.status.sending) || a.company.localeCompare(b.company));
  const sending = new Set(rows.filter((r) => r.status.sending).map((r) => r.id));
  const out = scope.clients.filter((c) => !sending.has(c.id)).map((c) => c.id);
  // Steps 2 and 3 (and their re-do) judge the scope without step 3's own choices: a client whose every
  // day step 3 turned off is still in step 3's table, so it can be recomputed and turned back on.
  const outBeforeStep3 = scope.clients.filter((c) => !statusFor(c.id, false, thisWeek[c.id]).sending).map((c) => c.id);
  const error = clientsRes.error?.message ?? campaignsRes.error?.message ?? scope.error;
  const heldWith = (ids: string[]) => ({ ...week.flow, held: Array.from(new Set([...week.flow.held, ...ids])) }) as FlowState;
  return { rows, scope: { clients: scope.clients, error, note: scope.note }, out, outBeforeStep3, flow: heldWith(out), flowBeforeStep3: heldWith(outBeforeStep3) };
}

// ---------------------------------------------------------------------------
// Stored state

/** Every client's stored per-step results for a week: client id → step key → result. */
export async function loadClientResults(supabase: ServiceClient, weekStart: string): Promise<Map<string, Record<string, StepResult>>> {
  const { data } = await supabase.from("weekly_readiness").select("client_id, steps").eq("week_start", weekStart);
  const out = new Map<string, Record<string, StepResult>>();
  for (const row of (data ?? []) as Row[]) {
    const steps: Record<string, StepResult> = {};
    for (const [k, v] of Object.entries((row.steps && typeof row.steps === "object" ? row.steps : {}) as Record<string, unknown>)) {
      const r = asStepResult(v);
      if (r) steps[k] = r;
    }
    out.set(String(row.client_id), steps);
  }
  return out;
}

/** Saves one step's result for one client: the row is read again and only this step replaced. */
async function saveClientStep(supabase: ServiceClient, weekStart: string, clientId: string, key: string, res: StepResult): Promise<string | null> {
  const { data, error: readError } = await supabase.from("weekly_readiness").select("steps").eq("week_start", weekStart).eq("client_id", clientId).maybeSingle();
  if (readError) return readError.message;
  const current = (data?.steps && typeof data.steps === "object" ? data.steps : {}) as Record<string, unknown>;
  const merged = { ...current, [key]: res };
  const guided = Object.entries(merged).filter(([k]) => /^s\d+$/.test(k)).map(([, v]) => asStepResult(v)?.state);
  const worst = worstState(Object.fromEntries(guided.map((st, i) => [String(i), st])), []);
  const overall = worst === "problem" ? "Blocked" : worst === "watch" ? "Needs you" : "Ready";
  const { error } = await supabase.from("weekly_readiness").upsert({ week_start: weekStart, client_id: clientId, steps: merged, overall, updated_at: new Date().toISOString() }, { onConflict: "week_start,client_id" });
  return error ? error.message : null;
}

export type WeekRecord = {
  flow: FlowState;
  results: Record<string, unknown>;
  version: number;
  summarySentAt: string | null;
  summarySends: number;
  /** Set by changeWeek when the change was saved but clearing step 3's old day choices failed (they no longer apply). */
  cleanupError?: string;
};

export async function loadWeek(supabase: ServiceClient, weekStart: string): Promise<Result<WeekRecord & { exists: boolean }>> {
  const { data, error } = await supabase.from("readiness_weeks").select("confirmed, ran, held, results, version, summary_sent_at, summary_sends").eq("week_start", weekStart).maybeSingle();
  if (error) return { ok: false, error: error.message };
  const row = data as Row | null;
  return {
    ok: true,
    value: {
      exists: Boolean(row),
      flow: asFlow(row),
      results: (row?.results as Record<string, unknown>) ?? {},
      version: Number(row?.version ?? 0),
      summarySentAt: s(row?.summary_sent_at),
      summarySends: Number(row?.summary_sends ?? 0),
    },
  };
}

/**
 * Changes the week's record without losing anyone else's change: read, change, and write only if
 * the version is still the one read (else read again and retry). `change` returns null to refuse
 * (its reason in `refused`). A change that un-confirms step 19 clears its send claim, so a new
 * summary can go (marked "updated").
 */
async function changeWeek(
  supabase: ServiceClient,
  weekStart: string,
  change: (week: WeekRecord) => WeekRecord | { refused: string },
): Promise<Result<WeekRecord>> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const loaded = await loadWeek(supabase, weekStart);
    if (!loaded.ok) return loaded;
    if (!loaded.value.exists) {
      await supabase.from("readiness_weeks").upsert({ week_start: weekStart }, { onConflict: "week_start", ignoreDuplicates: true });
      continue;
    }
    const next = change(loaded.value);
    if ("refused" in next) return { ok: false, error: next.refused };
    // The send claim goes when a re-do un-confirms 19, and when 19 is run again while unconfirmed (a claim
    // left by a send that never finished would otherwise block the summary for good).
    const reran19 = !next.flow.confirmed["19"] && next.flow.ran["19"]?.at !== loaded.value.flow.ran["19"]?.at;
    // A week whose later steps asFlow took back for Replacements (notice): a summary sent before goes too.
    const unconfirms19 =
      (Boolean(loaded.value.flow.confirmed["19"]) && !next.flow.confirmed["19"]) ||
      (reran19 && Boolean(loaded.value.summarySentAt)) ||
      (Boolean(loaded.value.flow.notice) && Boolean(loaded.value.summarySentAt) && !next.flow.confirmed["19"]);
    const { data, error } = await supabase
      .from("readiness_weeks")
      .update({
        confirmed: next.flow.confirmed,
        ran: next.flow.ran,
        held: next.flow.held,
        results: next.results,
        current_step: currentStep(next.flow),
        version: loaded.value.version + 1,
        ...(unconfirms19 ? { summary_sent_at: null } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq("week_start", weekStart)
      .eq("version", loaded.value.version)
      .select("week_start");
    if (error) return { ok: false, error: error.message };
    if (data && data.length) {
      // Step 3 no longer confirmed: its day choices stop applying to the live jobs.
      // (The live jobs already ignore them: loadDayChoices honours a row only while step 3 is confirmed.
      // This is clean-up, tried twice; a failure is reported, the change itself stands.)
      let cleanupError: string | undefined;
      if (loaded.value.flow.confirmed["3"] && !next.flow.confirmed["3"]) cleanupError = (await dropDayChoices(supabase, weekStart)) ?? undefined;
      return { ok: true, value: { ...next, version: loaded.value.version + 1, summarySentAt: unconfirms19 ? null : next.summarySentAt, ...(cleanupError ? { cleanupError } : {}) } };
    }
  }
  return { ok: false, error: "Someone else changed this week at the same moment. Try again." };
}

/** Deletes a week's stored day choices (all, or one client's, or all but days too late to change), retried once. Returns the error if both tries failed. */
async function dropDayChoices(supabase: ServiceClient, weekStart: string, filter?: { clientId: string; afterDay?: string }): Promise<string | null> {
  let last: string | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let q = supabase.from("readiness_day_overrides").delete().eq("week_start", weekStart);
    if (filter) q = q.eq("client_id", filter.clientId);
    if (filter?.afterDay) q = q.gt("day", filter.afterDay);
    const { error } = await q;
    if (!error) return null;
    last = error.message;
  }
  return last;
}

/** Whether any client's week has been pushed to Instantly (the days are fixed from then on). */
async function weekPushed(supabase: ServiceClient, weekStart: string): Promise<{ pushed: boolean; error?: string }> {
  const { data, error } = await supabase.from("readiness_pushes").select("client_id").eq("week_start", weekStart).gt("pushed_count", 0).limit(1);
  if (error) return { pushed: true, error: `Couldn't check whether the week was pushed (${error.message}), so nothing was changed. Try again.` };
  return { pushed: Boolean(data?.length) };
}

/**
 * Why re-opening the week's days (or holding `holding`) must wait: a pushed week, or a confirmed,
 * honoured day choice that is already set (readiness-flow.ts fixedDayBlock). Fails closed: a read
 * error refuses. Null: allowed.
 */
async function daysReopenBlock(supabase: ServiceClient, weekStart: string, week: WeekRecord, opts: { holding?: string; ignorePushed?: boolean } = {}): Promise<string | null> {
  if (!opts.ignorePushed) {
    const pushed = await weekPushed(supabase, weekStart);
    if (pushed.error) return pushed.error;
    if (pushed.pushed) return DAYS_FIXED;
  }
  if (!week.flow.confirmed["3"]) return null;
  const { data, error } = await supabase.from("readiness_day_overrides").select("client_id, day, sending").eq("week_start", weekStart);
  if (error) return `Couldn't check the confirmed day choices (${error.message}), so nothing was changed. Try again.`;
  const rows = ((data ?? []) as { client_id: unknown; day: unknown; sending: unknown }[])
    .map((r) => ({ clientId: String(r.client_id), day: String(r.day).slice(0, 10), sending: r.sending === true }))
    .filter((r) => !week.flow.held.includes(r.clientId) && (!opts.holding || r.clientId === opts.holding));
  if (!rows.length) return null;
  const ids = Array.from(new Set(rows.map((r) => r.clientId)));
  const [{ data: campaigns, error: cError }, { data: clients }] = await Promise.all([
    supabase.from("outreach_campaigns").select("client_id, settings").in("client_id", ids),
    supabase.from("clients").select("id, company_name").in("id", ids),
  ]);
  if (cError) return `Couldn't read the clients' settings (${cError.message}), so nothing was changed. Try again.`;
  const settings = new Map(((campaigns ?? []) as Row[]).map((c) => [String(c.client_id), asLiveSettings(c.settings)]));
  const names = new Map(((clients ?? []) as Row[]).map((c) => [String(c.id), String(c.company_name ?? "A client")]));
  return fixedDayBlock({
    step3Confirmed: true,
    rows: rows.map((r) => ({ ...r, company: names.get(r.clientId) ?? "A client" })),
    now: Date.now(),
    settingsFor: (id) => settings.get(id) ?? asLiveSettings(null),
  });
}

const DAYS_FIXED = "Days are fixed once the week is pushed: a lead already planned for a day would be left on a day that no longer sends.";

/** Whether the nightly Web & Hunter Check is running now (a `presend` run under 15 minutes old, not finished). */
async function presendRunning(supabase: ServiceClient, now = Date.now()) {
  const { data } = await supabase
    .from("cron_runs")
    .select("job, started_at, finished_at")
    .eq("job", "presend")
    .gte("started_at", new Date(now - RUN_LOCK_MS).toISOString())
    .is("finished_at", null)
    .limit(1);
  return Boolean(data && data.length);
}

/** Null when the lead steps may run now; else why not and when to try again (readiness-flow.ts nightlyBlock). */
export async function nightlyGate(supabase: ServiceClient, now = Date.now()) {
  return nightlyBlock({ now, presendRunning: await presendRunning(supabase, now) });
}

function leadFromRow(row: Row): LeadRow & { webSteps: unknown; lookup: boolean; reuseMailbox: boolean } {
  return {
    clientId: String(row.client_id),
    messageId: String(row.message_id),
    position: Number(row.position ?? 0),
    person: String(row.person ?? ""),
    fund: String(row.fund ?? ""),
    email: String(row.email ?? ""),
    verifiedBefore: row.verified_before === true,
    verifiedAt: row.verified_at ? String(row.verified_at) : null,
    webState: (s(row.web_state) as LeadRow["webState"]) ?? null,
    hunterState: (s(row.hunter_state) as LeadRow["hunterState"]) ?? null,
    swapState: (s(row.swap_state) as LeadRow["swapState"]) ?? null,
    reason: s(row.reason),
    how: s(row.how),
    replacement: (row.replacement as LeadRow["replacement"]) ?? null,
    cost: (row.cost as LeadRow["cost"]) ?? null,
    updatedAt: s(row.updated_at),
    // Columns from readiness_leadprep.sql: absent before it is applied (then every row is a listed lead).
    kind: row.kind === "replacement" ? "replacement" : "listed",
    replacesMessageId: s(row.replaces_message_id),
    webSteps: row.web_steps ?? null,
    lookup: row.lookup === true,
    reuseMailbox: row.reuse_mailbox === true,
  };
}

export async function loadLeads(supabase: ServiceClient, weekStart: string) {
  const { data, error } = await supabase.from("readiness_leads").select("*").eq("week_start", weekStart).order("client_id").order("position");
  if (error) return { leads: [], error: error.message };
  return { leads: ((data ?? []) as Row[]).map(leadFromRow), error: null };
}

const stamp = (c: Cell, data?: unknown): StepResult => ({ ...c, ranAt: new Date().toISOString(), ...(data === undefined ? {} : { data }) });

// ---------------------------------------------------------------------------
// One client's context

type Context = {
  client: ScopeClient;
  weekStart: string;
  now: number;
  messages: () => Promise<OutreachMessageView[]>;
  data: () => Promise<CampaignData>;
  /**
   * The week's plan, at step 3's numbers: a client whose Send Day 11 falls in the week and whose Go
   * Live isn't approved is planned at full pace from day 11 (`forecastFrom`). `real`: the same week at
   * the caps sending has now (equal to `plan` when there is no forecast): step 17 loads only those.
   */
  plan: () => Promise<{ plan: WeekPlan; real: WeekPlan; forecastFrom: string | null; paused: boolean; sendStartDay: string | null; launchDay: string }>;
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

function contextFor(supabase: ServiceClient, client: ScopeClient, weekStart: string, now: number, choices?: Record<string, boolean>): Context {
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
    const waiting = m.filter((x) => x.slot === "active" && !x.pushed_at && isApproved(x) && x.send_check !== "fail" && !x.fund_stopped_at).length;
    // Available: what the queue can give TODAY, the same queue the push reads (CEO, 2026-12-06: the week is
    // filled on push day; a second contact still inside its delay isn't counted, the next fund is taken).
    const available = dripQueue(m, { delayDays: d.settings.wave2_delay_days, releasedEarly: Boolean(client.campaign.wave2_pushed_at), limit: 0 }).filter(
      (x) => x.send_check !== "fail",
    ).length;
    const holds = withChoices(d.holds, choices);
    const forecastFrom = goLiveForecastFrom({ start: d.paceStart, settings: d.settings, weekStart, holds, today: d.holds.today });
    const planWith = (settings: typeof d.settings) => weekPlan({
      weekStart,
      launchDay: d.launchDay,
      paceStart: d.paceStart,
      sendStartDay: d.sendStartDay,
      settings,
      followups: d.followups,
      contacts: m,
      waiting,
      available,
      nextPushDay: targetSendDay(now, d.settings.timezone),
      paused,
      // Step 3's confirmed day choices: an unchecked day sends nothing, a checked holiday sends.
      sendingOn: sendingOnFrom(choices),
      // The Soft Launch counts Send Days: the client's holds, with this week's choices on top.
      holds,
    });
    const real = planWith(d.settings);
    const result = forecastFrom ? planWith(forecastSettings(d.settings, forecastFrom)) : real;
    return { plan: result, real, forecastFrom, paused, sendStartDay: d.sendStartDay, launchDay: d.launchDay };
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
// The per-client steps

type Shared = { warRoom: () => Promise<WarRoom> };

async function warRoomCells(shared: Shared, clientId: string) {
  const room = await shared.warRoom();
  const row = room.clients.find((c) => c.id === clientId);
  if (!row) {
    const error = room.errors.find(() => true);
    throw new Error(`The War Room couldn't load this client${error ? `: ${error}` : "."}`);
  }
  return row.cells;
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
  const waitingToSend = mine.filter(pushedUnstopped).length;
  return { pushed: pushed + leftBehind, waitingToSend };
}


async function campaignStep(ctx: Context, shared: Shared): Promise<StepResult> {
  // Instantly's limits follow the real caps (the evening push sets them): a day planned at full pace
  // before Go Live is approved is still at 15 there, so it is checked against the real plan.
  const [cells, { real: plan }, d] = await Promise.all([warRoomCells(shared, ctx.client.id), ctx.plan(), ctx.data()]);
  const sending = plan.days.filter((x) => x.sending);
  const firstCap = sending[0]?.cap ?? 0;
  const maxCap = Math.max(0, ...sending.map((x) => x.cap));
  const maxCapDay = sending.find((x) => x.cap === maxCap && x.cap !== firstCap)?.day ?? null;
  const campaigns = await Promise.all(ctx.campaignIds.map(async (id) => ({ id, label: ctx.labels.get(id) ?? "Campaign", ...(await ctx.campaign(id)) })));
  const c = campaignCell({ running: cells.running, campaigns, settings: d.settings, firstCap, maxCap, maxCapDay });
  return stamp(c, {
    campaigns: campaigns.map((x) => ({ id: x.id, label: x.label, status: x.read?.status ?? null, dailyLimit: x.read?.dailyLimit ?? null, schedules: x.read?.schedules ?? null, error: x.error })),
    firstCap,
    maxCap,
  });
}

async function copyStep(supabase: ServiceClient, ctx: Context, shared: Shared): Promise<StepResult> {
  const cells = await warRoomCells(shared, ctx.client.id);
  const expected = await expectedGroupSequences(supabase, ctx.client.id);
  if (!expected.ok) return stamp({ state: "watch", value: "Unknown", detail: `Rupert's copy couldn't be read: ${expected.error}` });
  const campaigns: Parameters<typeof copyStepCell>[0]["campaigns"] = [];
  // Both sides are stored per email (Rupert's expected HTML and text, Instantly's first active variant), with what differs.
  const stored: { id: string | null; label: string; differ: number[] | null; note: string | null; emails?: EmailCompare[]; instantlySteps: CampaignRead["steps"] | null }[] = [];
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
    const emails = compareCampaignCopy(group.steps, read.steps, group.footer);
    const warn = warningEmails(emails);
    const differ = warn.map((e) => e.n);
    const issues = warn.map((e) => `email ${e.n}: ${e.labels.filter(isWarning).join(", ")}`).join("; ");
    const formatting = emails.filter((e) => e.labels.includes("Formatting differs")).length;
    campaigns.push({ label, words: differ.length ? { state: "differ", differ, issues } : { state: "match", formatting } });
    stored.push({ id, label, differ, note: null, emails, instantlySteps: read.steps });
  }
  // A copy group with text in Rupert but no campaign in Instantly yet.
  for (const g of expected.value.filter((x) => !x.campaignId || !ctx.campaignIds.includes(x.campaignId))) {
    const note = "no running Instantly campaign for this group";
    campaigns.push({ label: g.label, words: { state: "unread", note } });
    stored.push({ id: g.campaignId, label: g.label, differ: null, note, emails: compareCampaignCopy(g.steps, [], g.footer), instantlySteps: null });
  }
  // Instantly's raw step HTML is kept as fixtures for the formatting fix.
  return stamp(copyStepCell({ confirmed: cells.copy, campaigns }), { campaigns: stored });
}

/** The run holding the lock now (readiness.ts runInProgress), if any: a chunk of the lead stages. */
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
// Running a step (not the lead stages)

/** Each client's stored state for one step (held clients included; the gate ignores them). */
function statesFor(results: Map<string, Record<string, StepResult>>, clients: ScopeClient[], n: number): ClientStates {
  return Object.fromEntries(clients.map((c) => [c.id, results.get(c.id)?.[stepKey(n)]?.state]));
}

/**
 * The queue as it stands now: what the lead list, the replacements and the push all read, so a lead
 * that is listed and verified can be pushed the same day. A fund's second contact still inside its
 * delay is not in it; it comes up in a later week (CEO, 2026-12-06: no topping up during the week).
 */
const queueFor = (messages: OutreachMessageView[], ctx: Context, d: CampaignData) =>
  dripQueue(messages, { delayDays: d.settings.wave2_delay_days, releasedEarly: Boolean(ctx.client.campaign.wave2_pushed_at), limit: 0 }).filter(
    (m) => m.send_check !== "fail",
  );

/**
 * Already loaded, as step 6 subtracts it: the contacts that will still send (stillLoaded), less the
 * ones step 5 found missing from Instantly (stored as `notInInstantlyIds`).
 */
const unsentOf = (messages: OutreachMessageView[], missing: string[] = []) => {
  const gone = new Set(missing);
  return stillLoaded(messages, null).filter((m) => !gone.has(m.id)).length;
};
const missingOf = (stored: Record<string, StepResult> | undefined) => {
  const ids = (stored?.[stepKey(5)]?.data as { notInInstantlyIds?: unknown } | undefined)?.notInInstantlyIds;
  return Array.isArray(ids) ? ids.map(String) : [];
};

/** A client's lead-prep target from its stored steps: To add (step 6) + spares (spareFor, as step 7 listed them). */
function targetFor(stored: Record<string, StepResult> | undefined) {
  const toAdd = Number((stored?.[stepKey(6)]?.data as Required | undefined)?.required ?? 0);
  const spares = spareFor(toAdd);
  return { toAdd, spares, target: toAdd + spares };
}

/** Which clients' pipelines ran out during Replacements (week results "20"). */
const exhaustedOf = (week: Pick<WeekRecord, "results">): Record<string, boolean> => ({ ...(((week.results[String(REPLACE_STEP)] as { exhausted?: Record<string, boolean> } | undefined)?.exhausted) ?? {}) });

async function requiredFor(ctx: Context, stored: Record<string, StepResult>): Promise<Required> {
  const [{ plan }, messages] = await Promise.all([ctx.plan(), ctx.messages()]);
  return requiredOf({ slots: capacityOf(plan).slots, unsent: unsentOf(messages, missingOf(stored)), waiting: plan.waiting, available: plan.available });
}

/** Step 2 for one live client: sending this week or not, and why (weekScope). Never a problem: a client not sending is simply out of the week. */
function scopeStep(status: ScopeStatus | undefined): StepResult {
  if (!status) return stamp({ state: "na", value: "Not sending", detail: "Not in this week." });
  return stamp({ state: status.sending ? "ok" : "na", value: status.sending ? "Sending" : "Not sending", detail: status.reason }, status);
}

async function clientStep(supabase: ServiceClient, n: number, ctx: Context, shared: Shared, stored: Record<string, StepResult>, accepted?: Acceptance | null): Promise<StepResult> {
  const startLine = () => {
    const start = s(ctx.client.campaign.send_start_day);
    return start && start >= ctx.weekStart ? `Starts ${dayLabel(start)}` : "Live";
  };
  switch (n) {
    case 2:
      return stamp({ state: "ok", value: startLine(), detail: startLine() }, { days: scopeDays(ctx.weekStart, s(ctx.client.campaign.send_start_day)) });
    case 3:
      return paceStep(ctx);
    case 4: {
      const { plan } = await ctx.plan();
      const cap = capacityOf(plan);
      return stamp({ state: "ok", value: String(cap.totalSends), detail: `${cap.totalSends} emails this week − ${cap.followups} follow-ups = ${cap.slots} new-lead slots.` }, cap);
    }
    case 5:
      return loadedStep(supabase, ctx, syncLogOf(stored));
    case 6: {
      const r = await requiredFor(ctx, stored);
      return stamp(requiredCell(r, accepted), r);
    }
    case 7:
      return leadListStep(supabase, ctx, stored, accepted);
    case 11: {
      // No step-6 result: the client came into scope after the week was planned. Not "none needed".
      if (!stored[stepKey(6)]) return stamp({ state: "problem", value: "Not planned", detail: "This client joined after the week was planned: re-do from step 3 (or turn its days off there)." });
      // The lead-prep summary (CEO, 2026-12-06): To add + spares, all verified; Swaps and Replacements counted apart.
      const { toAdd, target } = targetFor(stored);
      const [messages, { leads }] = await Promise.all([ctx.messages(), loadLeads(supabase, ctx.weekStart)]);
      const mine = leads.filter((l) => l.clientId === ctx.client.id);
      // A listed lead the nightly push sent meanwhile ("Already in Instantly") is in the week: ready.
      const pushed = new Set(messages.filter((m) => m.pushed_at).map((m) => m.id));
      const prep = leadPrep(mine, { target, pushed, exhausted: true });
      return stamp(prepCell(prep, toAdd, { accepted }), { ...finalRow(prep, toAdd), ...finalExtras(stored), notReplaced: prep.notReplaced, notReached: fundsNotReached(mine) });
    }
    case 12:
      return stamp((await warRoomCells(shared, ctx.client.id)).inbox);
    case 13:
      return inboxHealthStep(ctx);
    case 14: {
      // The step's colour is the last 7 days (is it happening now); the since-launch rate sits beside it.
      const cells = await warRoomCells(shared, ctx.client.id);
      return stamp(cells.bounce, { ...bounceKpis(cells.bounce.detail, cells.delivery.detail), split: await recentBounceSplit(supabase, ctx) });
    }
    case 15:
      return campaignStep(ctx, shared);
    case 16:
      return copyStep(supabase, ctx, shared);
    case 18:
      return landedStep(ctx, stored);
    default:
      throw new Error(`Step ${n} has no per-client run.`);
  }
}

/**
 * Step 14: the client's bounces of the last 7 days, split by cause (firm-block.ts classifyBounce): the
 * firm refused us (its domain is blocked, or a policy reason), the address was wrong (an address
 * reason, or the recovery found a new address), or not known. Null when it can't be read.
 */
async function recentBounceSplit(supabase: ServiceClient, ctx: Context): Promise<{ firm: number; address: number; unknown: number } | null> {
  try {
    const since = ctx.now - 7 * 86_400_000;
    const messages = await ctx.messages();
    const recent = messages.filter((m) => {
      const at = Date.parse(m.bounce?.at ?? m.bounced_at ?? "");
      return Number.isFinite(at) && at >= since;
    });
    const { data } = await supabase
      .from("outreach_events")
      .select("lead_email, reason:payload->>bounce_reason")
      .eq("client_id", ctx.client.id)
      .eq("event_type", "email_bounced")
      .gte("received_at", new Date(since).toISOString());
    const reasons = new Map(((data ?? []) as Row[]).filter((r) => r.reason).map((r) => [String(r.lead_email).toLowerCase(), String(r.reason)]));
    const { blocked } = await loadBlockedDomains(supabase);
    return bounceSplit(
      recent.map((m) => {
        const email = (m.bounce?.email ?? m.person.email).trim().toLowerCase();
        return { email, reason: (m.bounce as { reason?: string } | null | undefined)?.reason ?? reasons.get(email) ?? null, action: m.bounce?.action ?? null };
      }),
      blocked,
    );
  } catch {
    return null;
  }
}

/** Step 7: the week's leads (Required + spares, dripQueue order), stored with whether each was verified before. */
async function leadListStep(supabase: ServiceClient, ctx: Context, stored: Record<string, StepResult>, accepted?: Acceptance | null): Promise<StepResult> {
  const required = Number((stored[stepKey(6)]?.data as Required | undefined)?.required ?? 0);
  const [messages, d] = await Promise.all([ctx.messages(), ctx.data()]);
  const spares = spareFor(required);
  const list = queueFor(messages, ctx, d).slice(0, required + spares);
  const classes = await classifyLeadsDetailed(supabase, ctx.client.id, list);
  if (!classes.ok) throw new Error(classes.error);
  const { error: delError } = await supabase.from("readiness_leads").delete().eq("week_start", ctx.weekStart).eq("client_id", ctx.client.id);
  if (delError) throw new Error(delError.message);
  const rows = list.map((m, i) => ({
    week_start: ctx.weekStart,
    message_id: m.id,
    client_id: ctx.client.id,
    position: i,
    person: m.person.name,
    fund: m.fund_name,
    email: m.person.email,
    verified_before: classes.value.get(m.id)?.kind === "verified",
    verified_at: classes.value.get(m.id)?.verifiedAt ?? null,
    // Every lead enters the web stage; one verified before only gets the cheap re-check there (no search).
    web_state: "pending",
    updated_at: new Date().toISOString(),
  }));
  if (rows.length) {
    const { error } = await supabase.from("readiness_leads").insert(rows);
    if (error) throw new Error(error.message);
  }
  const verifiedBefore = rows.filter((r) => r.verified_before).length;
  const toCheck = rows.length - verifiedBefore;
  const c: Cell =
    required === 0
      ? { state: "na", value: "None", detail: "The week is already full: nothing to add." }
      : rows.length < required
        ? accepted
          ? { state: "watch", value: `${rows.length} / ${required}${ACCEPTED_MARK}${accepted.reason}`, detail: `Only ${rows.length} leads are in line for the ${required} to add: shortfall accepted in step 6 (${accepted.reason}). ${verifiedBefore} verified in the last 180 days, ${toCheck} to check.` }
          : { state: "problem", value: `${rows.length} / ${required}`, detail: `Only ${rows.length} leads are in line for the ${required} to add.` }
        : { state: "ok", value: String(rows.length), detail: `${rows.length} leads (${required} to add + ${rows.length - required} spares). ${verifiedBefore} verified in the last 180 days: not re-checked. ${toCheck} to check.` };
  return stamp(c, { required, spares: Math.max(0, rows.length - required), listed: rows.length, verifiedBefore, toCheck });
}

/**
 * Step 3: the week's days for one client, each with the pace it has if it sends (15 / 30, Soft Launch
 * or not), whether it sends by default (a holiday doesn't), and whether it can send at all (a day
 * before the campaign's start can't: Instantly's start date holds it).
 */
async function paceStep(ctx: Context): Promise<StepResult> {
  const [{ plan, paused }, d, messages] = await Promise.all([ctx.plan(), ctx.data(), ctx.messages()]);
  // Go Live not approved and Send Day 11 in the week: planned at full pace from day 11 (marked).
  const forecastFrom = goLiveForecastFrom({ start: d.paceStart, settings: d.settings, weekStart: ctx.weekStart, holds: d.holds, today: d.holds.today });
  const settings = forecastSettings(d.settings, forecastFrom);
  // The same week with every weekday sending: the pace a day would have if the admin checks it.
  const every = weekPlan({
    weekStart: ctx.weekStart,
    launchDay: d.launchDay,
    paceStart: d.paceStart,
    sendStartDay: d.sendStartDay,
    settings,
    followups: d.followups,
    contacts: messages,
    waiting: 0,
    nextPushDay: targetSendDay(ctx.now, d.settings.timezone),
    sendingOn: () => true,
    holds: d.holds,
  });
  const cells: PaceCell[] = plan.days.map((day, i) => {
    const cap = every.days[i].cap;
    const forecast = Boolean(forecastFrom && day.day >= forecastFrom);
    const hint = softLaunchHint(settings, d.paceStart, day.day, d.holds);
    return {
      day: day.day,
      cap,
      // The Soft Launch (the client's first 10 sending days, and after them until Go Live is approved), with its day number: not Instantly's warm-up.
      warmup: !forecast && Boolean(hint),
      paceHint: forecast ? goLiveForecastHint(cap) : hint,
      ...(forecast ? { forecast: true } : {}),
      defaultSending: day.sending,
      offReason: day.sending ? null : day.before ? "Before the campaign starts" : day.holiday ?? "Off",
      locked: Boolean(every.days[i].before),
      tooLate: dayTooLate(day.day, ctx.now, d.settings),
    };
  });
  return stamp(paceCell(plan, paused), { cells, pace: plan.pace, sendingDays: plan.sendingDays, label: sendingDaysLabel(plan), startsOn: plan.startsOn, settings: { timezone: d.settings.timezone, to: d.settings.to } });
}

/**
 * Step 5, "Already loaded": New-lead slots − Already loaded = To add. Already loaded counts the
 * contacts that will really still send: pushed, first email not gone, nothing stopped them (a reply,
 * their fund's reply, a bounce, an unsubscribe), and, when Instantly's leads could be read, present in
 * Instantly. Step 6 subtracts the same number. In the detail: Instantly's own count of leads not yet
 * emailed, per campaign, and the address-by-address match of Rupert's record against Instantly (all
 * campaigns, retired ones too). An old address of a bounced contact is bookkeeping, not a mismatch;
 * a real mismatch is amber only. Contacts Rupert counts as pushed that Instantly doesn't have are
 * listed for Sync (syncLoaded), which puts them back in the queue.
 */
async function loadedStep(supabase: ServiceClient, ctx: Context, sync?: { at: string; by: string | null; contacts: SyncedContact[] }[]): Promise<StepResult> {
  const [{ plan }, messages, d] = await Promise.all([ctx.plan(), ctx.messages(), ctx.data()]);
  const slots = capacityOf(plan).slots;
  const syncLog = sync?.length ? { syncLog: sync } : {};
  const testMode = Boolean(d.settings.redirect_to_test_inbox);
  const notRead = (error: string) => {
    const alreadyLoaded = stillLoaded(messages, null).length;
    return stamp(loadedCell({ loadedNotEmailed: alreadyLoaded, inInstantly: null, reconcile: null, error }), { slots, alreadyLoaded, toAdd: Math.max(0, slots - alreadyLoaded), ...syncLog });
  };
  if (!isInstantlyConfigured()) return notRead("Instantly is not configured here.");
  const read = await readClientLeads(ctx, messages);
  const { campaigns, instantlyEmails, instantlyNotEmailed, readError } = read;
  // Test mode: Instantly holds test aliases, so presence can't be judged by address.
  const present = readError || testMode ? null : new Set(instantlyEmails.filter(Boolean));
  const alreadyLoaded = stillLoaded(messages, present).length;
  const toAdd = Math.max(0, slots - alreadyLoaded);
  const math = { slots, alreadyLoaded, toAdd };
  // Every address Rupert put in Instantly: each pushed contact's address, and the old one a bounce's correction left behind.
  const rupertEmails = messages.flatMap((m) => [
    ...(m.pushed_at ? [m.person.email] : []),
    ...(m.bounce && (m.bounce.action === "new_address" || m.bounce.prev_action === "new_address") && m.bounce.email ? [m.bounce.email] : []),
  ]);
  let reconcile: ReturnType<typeof reconcileLeads> | null = null;
  let notInInstantlyIds: string[] = [];
  let syncable: SyncedContact[] = [];
  let syncNote: string | null = null;
  if (present) {
    const rupertSet = new Set(rupertEmails.map((e) => e.trim().toLowerCase()));
    const extra = Array.from(present).filter((e) => !rupertSet.has(e));
    reconcile = reconcileLeads({ instantly: instantlyEmails, rupert: rupertEmails, oldAddresses: await oldAddressesOf(supabase, messages, extra) });
    const missing = messages.filter((m) => pushedUnstopped(m) && !present.has(m.person.email.trim().toLowerCase()));
    notInInstantlyIds = missing.map((m) => m.id);
    try {
      const sent = await sentEmailsOf(supabase, ctx.client.id, missing.map((m) => m.person.email));
      syncable = syncCandidates(missing, present, sent).map(syncedOf);
    } catch (err) {
      syncNote = `Sync isn't offered: ${err instanceof Error ? err.message : String(err)}.`;
    }
  } else if (!readError) {
    // Test mode: the match isn't judged (loadedCell), but the cell still needs a value.
    reconcile = reconcileLeads({ instantly: instantlyEmails, rupert: rupertEmails });
  }
  const inInstantly = readError ? null : new Set(instantlyEmails.filter(Boolean)).size;
  return stamp(loadedCell({ loadedNotEmailed: alreadyLoaded, inInstantly, reconcile, error: readError, testMode }), {
    ...math,
    instantlyNotEmailed: readError ? null : instantlyNotEmailed,
    inInstantly,
    reconcile,
    campaigns,
    testMode,
    notInInstantlyIds,
    syncable,
    ...(syncNote ? { syncNote } : {}),
    ...syncLog,
  });
}

/** A contact Sync put back (or may put back) in the queue. */
export type SyncedContact = { id: string; name: string; fund: string; email: string; pushedAt: string | null };
const syncedOf = (m: OutreachMessageView): SyncedContact => ({ id: m.id, name: m.person.name, fund: m.fund_name, email: m.person.email, pushedAt: m.pushed_at });

/** Every lead in all of a client's campaigns (retired ones too), lower-cased, with the per-campaign counts. */
async function readClientLeads(ctx: Context, messages: OutreachMessageView[]) {
  const campaigns: { id: string; label: string; retired: boolean; inInstantly: number | null; notEmailed: number | null; rupert: number; rupertNotEmailed: number; error: string | null }[] = [];
  const instantlyEmails: string[] = [];
  let instantlyNotEmailed = 0;
  let readError: string | null = null;
  for (const id of campaignIdsOf(ctx.client.campaign)) {
    const read = await readCampaignLeads(id);
    const record = rupertRecord(messages, ctx, id);
    const retired = !ctx.campaignIds.includes(id);
    // Fewer leads than Rupert pushed there (none, or short by more than 20% and by at least 5): a read that
    // can't be trusted. A handful missing is a real desync to show and Sync, not a bad read.
    const short = read.items && record.pushed > 0 && (read.items.length === 0 || (read.items.length < record.pushed * 0.8 && record.pushed - read.items.length >= 5));
    if (short) readError = readError ?? "Instantly returned fewer leads than expected";
    if (!read.items) readError = readError ?? read.error;
    else {
      instantlyEmails.push(...read.items.map((l) => l.email));
      if (!retired) instantlyNotEmailed += read.items.filter((l) => !l.emailed).length;
    }
    campaigns.push({
      id,
      label: `${ctx.labels.get(id) ?? "Campaign"}${retired ? " (retired)" : ""}`,
      retired,
      inInstantly: read.items ? read.items.length : null,
      notEmailed: read.items ? read.items.filter((l) => !l.emailed).length : null,
      rupert: record.pushed,
      rupertNotEmailed: record.waitingToSend,
      error: read.error,
    });
  }
  return { campaigns, instantlyEmails, instantlyNotEmailed, readError };
}

/**
 * Of the addresses only Instantly has, those that are an earlier address of one of the client's
 * contacts whose address changed after a bounce: address → the contact's name. Found in the
 * contact's own bounce record, or in contact_corrections (a corrected address keys on the old one;
 * a second bounce keeps that key) for a bounced contact at the same fund.
 */
async function oldAddressesOf(supabase: ServiceClient, messages: OutreachMessageView[], extra: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (!extra.length) return out;
  const wanted = new Set(extra);
  const lower = (e: string | null | undefined) => String(e ?? "").trim().toLowerCase();
  for (const m of messages) {
    const old = lower(m.bounce?.email);
    if (old && wanted.has(old) && old !== lower(m.person.email)) out[old] = m.person.name;
  }
  const bounced = messages.filter((m) => m.bounce || m.bounced_at);
  const firmIds = Array.from(new Set(bounced.map((m) => m.firm_id).filter(Boolean)));
  const keys = extra.filter((e) => !out[e]).slice(0, 500);
  if (!firmIds.length || !keys.length) return out;
  const { data } = await supabase.from("contact_corrections").select("firm_id, email_key, person_name, email").in("firm_id", firmIds).in("email_key", keys);
  for (const row of (data ?? []) as Row[]) {
    const key = lower(String(row.email_key ?? ""));
    const name = lower(String(row.person_name ?? ""));
    const corrected = lower(String(row.email ?? ""));
    const who = bounced.find((m) => m.firm_id === String(row.firm_id) && lower(m.person.email) !== key && ((name && lower(m.person.name) === name) || (corrected && lower(m.person.email) === corrected)));
    if (who) out[key] = who.person.name;
  }
  return out;
}

/** The addresses among `emails` with any email_sent event logged for the client (lower-cased). */
async function sentEmailsOf(supabase: ServiceClient, clientId: string, emails: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  // Case-insensitive (ilike, with its wildcards escaped): a few addresses at most, one query each.
  for (const email of Array.from(new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean)))) {
    const pattern = email.replace(/[\\%_]/g, (c) => `\\${c}`);
    const { data, error } = await supabase.from("outreach_events").select("id").eq("client_id", clientId).eq("event_type", "email_sent").ilike("lead_email", pattern).limit(1);
    if (error) throw new Error(`Couldn't read the sent emails: ${error.message}`);
    if (data?.length) out.add(email);
  }
  return out;
}

type SyncEntry = { at: string; by: string | null; contacts: SyncedContact[] };
const syncLogOf = (stored: Record<string, StepResult> | undefined): SyncEntry[] => {
  const log = (stored?.[stepKey(5)]?.data as { syncLog?: unknown } | undefined)?.syncLog;
  return Array.isArray(log) ? (log as SyncEntry[]) : [];
};

/**
 * Step 5's Sync for one client: the contacts Rupert counts as pushed that Instantly doesn't have
 * (unsent, not stopped, no email_sent event) go back in the queue: pushed_at, planned_send_day and
 * the Instantly lead id are cleared; their verification is kept. Only the ids the admin saw (`ids`)
 * and only those that still qualify now: Instantly is read again first. Logged in step 5's stored
 * data, and step 5 is worked out again for the client. Refused once step 5 is confirmed (later
 * steps would rest on the old number): re-do step 5 first.
 */
export async function syncLoaded(supabase: ServiceClient, input: { weekStart: string; clientId: string; ids: string[]; by: string | null }): Promise<ActionResult> {
  const week = await loadWeek(supabase, input.weekStart);
  if (!week.ok) return week;
  if (week.value.flow.confirmed["5"]) return { ok: false, error: "Step 5 is confirmed: re-do it first, then Sync." };
  if (!week.value.flow.ran["5"]) return { ok: false, error: "Run step 5 first." };
  if (await readinessRunInProgress(supabase)) return { ok: false, error: "A check is running. Wait for it to finish, then try again." };
  if (!isInstantlyConfigured()) return { ok: false, error: "Instantly is not configured here." };
  const { active } = await activeClients(supabase, input.weekStart, week.value);
  const client = active.find((c) => c.id === input.clientId);
  if (!client) return { ok: false, error: "That client isn't in this week." };
  const choices = await planChoices(supabase, input.weekStart, week.value);
  const ctx = contextFor(supabase, client, input.weekStart, Date.now(), choices[client.id]);
  try {
    const [messages, d] = await Promise.all([ctx.messages(), ctx.data()]);
    if (d.settings.redirect_to_test_inbox) return { ok: false, error: "Test mode: Instantly holds test aliases, so Sync can't compare addresses." };
    const read = await readClientLeads(ctx, messages);
    if (read.readError) return { ok: false, error: `Instantly's leads couldn't be read: ${read.readError}. Nothing changed.` };
    const present = new Set(read.instantlyEmails.filter(Boolean));
    const asked = new Set(input.ids);
    const missing = messages.filter((m) => asked.has(m.id) && pushedUnstopped(m) && !present.has(m.person.email.trim().toLowerCase()));
    const sent = await sentEmailsOf(supabase, client.id, missing.map((m) => m.person.email));
    const reset = syncCandidates(missing, present, sent);
    const changed: SyncedContact[] = [];
    for (const m of reset) {
      // Guarded: only while still pushed and unsent.
      const { data, error } = await supabase
        .from("outreach_messages")
        .update({ pushed_at: null, planned_send_day: null, instantly_lead_id: null })
        .eq("id", m.id)
        .eq("client_id", client.id)
        .not("pushed_at", "is", null)
        .is("sent_at", null)
        .is("bounced_at", null)
        .is("replied_at", null)
        .is("sequence_stopped_at", null)
        .is("fund_stopped_at", null)
        .is("unsubscribed_at", null)
        .select("id");
      if (error) return { ok: false, error: `${m.person.name}: ${error.message}` };
      if (data?.length) changed.push(syncedOf(m));
    }
    const stored = (await loadClientResults(supabase, input.weekStart)).get(client.id);
    const log = changed.length ? [...syncLogOf(stored), { at: new Date().toISOString(), by: input.by, contacts: changed }] : syncLogOf(stored);
    // Step 5 again, from a fresh read of the contacts.
    const fresh = contextFor(supabase, client, input.weekStart, Date.now(), choices[client.id]);
    const saveError = await saveClientStep(supabase, input.weekStart, client.id, stepKey(5), await loadedStep(supabase, fresh, log));
    if (saveError) return { ok: false, error: `Synced ${changed.length}, but step 5 couldn't be saved: ${saveError}` };
    const skipped = input.ids.length - changed.length;
    return {
      ok: true,
      note: `${changed.length} contact${changed.length === 1 ? "" : "s"} put back in the queue${changed.length ? `: ${changed.map((c) => c.name).join(", ")}` : ""}.${skipped ? ` ${skipped} skipped: no longer missing from Instantly, sent, or stopped.` : ""}`,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Every lead of one campaign, read defensively. */
async function readCampaignLeads(id: string): Promise<{ items: LeadItem[] | null; error: string | null }> {
  let cursor: string | null = null;
  const items: LeadItem[] = [];
  for (let page = 0; page < MAX_LEAD_PAGES; page += 1) {
    const res = await listCampaignLeads(id, cursor);
    if (!res.ok) return { items: null, error: res.error };
    const read = readLeadItems(res.value);
    if (!read) return { items: null, error: "Instantly's leads list wasn't in the expected shape" };
    items.push(...read.items);
    if (!read.next || read.items.length === 0) return { items, error: null };
    cursor = read.next;
  }
  return { items: null, error: `more than ${MAX_LEAD_PAGES * 100} leads; not all were read` };
}

/** Step 13: Instantly's warm-up health score and landing rate for the inbox (read-only). */
async function inboxHealthStep(ctx: Context): Promise<StepResult> {
  const email = s(ctx.client.campaign.inbox_email);
  if (!email || !isInstantlyConfigured()) return stamp(inboxHealthCell({ email, score: null, landed: null, error: email ? "Instantly is not configured here." : null }));
  const [account, warmup] = await Promise.all([getAccount(email), getWarmupAnalytics([email])]);
  const agg = warmup.ok ? (warmup.value?.aggregate_data ?? {})[email] ?? Object.entries(warmup.value?.aggregate_data ?? {}).find(([k]) => k.toLowerCase() === email.toLowerCase())?.[1] : undefined;
  const score = typeof agg?.health_score === "number" ? agg.health_score : account.ok && typeof account.value.stat_warmup_score === "number" ? account.value.stat_warmup_score : null;
  const landed = agg && typeof agg.landed_inbox === "number" && typeof agg.landed_spam === "number" && agg.landed_inbox + agg.landed_spam > 0 ? agg.landed_inbox / (agg.landed_inbox + agg.landed_spam) : null;
  const error = !account.ok ? account.error : !warmup.ok ? warmup.error : null;
  const warmupOn = account.ok && typeof account.value.warmup_status === "number" ? account.value.warmup_status === 1 : null;
  const warmupSent = agg && typeof agg.sent === "number" ? agg.sent : null;
  return stamp(inboxHealthCell({ email, score, landed, error, warmupOn, warmupSent }), { email, score, landed, warmupOn, warmupSent });
}

/** `note`: saved, with something the admin should know (a clean-up that failed, a choice that couldn't apply). */
export type ActionResult = { ok: true; note?: string } | { ok: false; error: string };

/** The note for a change that was saved but whose clean-up of old day choices failed. */
const cleanupNote = (w: { cleanupError?: string }) =>
  w.cleanupError ? `Saved. Step 3's old day choices couldn't be cleared (${w.cleanupError}); they no longer apply to sending, so nothing is needed now.` : undefined;
const savedResult = (w: { cleanupError?: string }): ActionResult => (cleanupNote(w) ? { ok: true, note: cleanupNote(w) } : { ok: true });

/** Step 3's day choices as the admin set them (stored on the week, applied only once step 3 is confirmed). */
const choicesOf = (week: Pick<WeekRecord, "results">): DayChoices => ((week.results["3"] as { choices?: DayChoices } | undefined)?.choices ?? {});
/** The choices that apply: only while step 3 is confirmed. */
const confirmedChoices = (week: Pick<WeekRecord, "results" | "flow">): DayChoices => (week.flow.confirmed["3"] ? choicesOf(week) : {});

/** War Room → This Week's choices for the week's days (send_day_choices; none until that table exists): client id → day → sending. */
async function thisWeekChoices(supabase: ServiceClient, weekStart: string): Promise<DayChoices> {
  const map = await loadThisWeekChoices(supabase, weekdaysOf(weekStart));
  return Object.fromEntries(Array.from(map, ([client, days]) => [client, Object.fromEntries(days)]));
}

/**
 * The choices the week's plan reads (steps 4 on, the push): step 3's confirmed choices with This
 * Week's on top, as the live jobs honour them (sending-days-server.ts loadDayChoices).
 */
async function planChoices(supabase: ServiceClient, weekStart: string, week: Pick<WeekRecord, "results" | "flow">): Promise<DayChoices> {
  const confirmed = confirmedChoices(week);
  const thisWeek = await thisWeekChoices(supabase, weekStart);
  const ids = new Set([...Object.keys(confirmed), ...Object.keys(thisWeek)]);
  return Object.fromEntries(Array.from(ids, (id) => [id, mergeClientChoices(confirmed[id], thisWeek[id]) ?? {}]));
}

/** Step 3: the admin checks or unchecks one client's day. Only while step 3 isn't confirmed. */
export async function setDayChoice(supabase: ServiceClient, input: { weekStart: string; clientId: string; day: string; sending: boolean }): Promise<ActionResult> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.day) || input.day < input.weekStart || input.day > addDays(input.weekStart, 4)) return { ok: false, error: "That day isn't in this week." };
  const pushed = await weekPushed(supabase, input.weekStart);
  if (pushed.error) return { ok: false, error: pushed.error };
  if (pushed.pushed) return { ok: false, error: DAYS_FIXED };
  const { data: campaign } = await supabase.from("outreach_campaigns").select("settings").eq("client_id", input.clientId).maybeSingle();
  const settings = asLiveSettings(campaign?.settings);
  if (dayTooLate(input.day, Date.now(), settings)) return { ok: false, error: TOO_LATE };
  // A day set on the War Room's This Week tab wins over step 3: it is changed there.
  if ((await loadThisWeekChoices(supabase, [input.day], [input.clientId])).get(input.clientId)?.has(input.day)) {
    return { ok: false, error: "This day was set on the War Room's This Week tab: change it there." };
  }
  const saved = await changeWeek(supabase, input.weekStart, (w) => {
    if (!canRun(w.flow, 3).ok) return { refused: "Confirm the steps before step 3 first." };
    if (w.flow.confirmed["3"]) return { refused: "Step 3 is confirmed: re-do it to change the days." };
    const prev = (w.results["3"] as Record<string, unknown> | undefined) ?? {};
    const choices = { ...choicesOf(w) };
    choices[input.clientId] = { ...(choices[input.clientId] ?? {}), [input.day]: input.sending };
    return { ...w, results: { ...w.results, "3": { ...prev, choices } } };
  });
  return saved.ok ? savedResult(saved.value) : saved;
}

/**
 * Start over: every step of the week un-confirmed and un-run (held clients and step 3's choices
 * stay). Refused once any client's week has been pushed: the push can't be undone.
 */
export async function startOver(supabase: ServiceClient, input: { weekStart: string }): Promise<ActionResult> {
  const pushed = await weekPushed(supabase, input.weekStart);
  if (pushed.error) return { ok: false, error: pushed.error };
  if (pushed.pushed) return { ok: false, error: "A client's week is already pushed to Instantly, and a push can't be undone: re-do single steps instead." };
  const week = await loadWeek(supabase, input.weekStart);
  if (!week.ok) return week;
  const blocked = await daysReopenBlock(supabase, input.weekStart, week.value, { ignorePushed: true });
  if (blocked) return { ok: false, error: blocked };
  const saved = await changeWeek(supabase, input.weekStart, (w) => ({ ...w, flow: { ...w.flow, confirmed: {}, ran: {} } }));
  return saved.ok ? savedResult(saved.value) : saved;
}

/**
 * The clients a later step covers: those sending this week (weekScopeOf). `flow` is the week's flow
 * with every client out of the week counted as held, for the gates and progress: never written back.
 */
async function activeClients(supabase: ServiceClient, weekStart: string, week: Pick<WeekRecord, "results" | "flow">, opts: { beforeStep3?: boolean } = {}) {
  const w = await weekScopeOf(supabase, weekStart, week);
  const flow = opts.beforeStep3 ? w.flowBeforeStep3 : w.flow;
  return { scope: w.scope, rows: w.rows, flow, active: w.scope.clients.filter((c) => !flow.held.includes(c.id)) };
}

/** How long a step's run claim holds before it is treated as abandoned. */
const CLAIM_MS = 5 * 60 * 1000;
type Claims = Record<string, string>;
const claimsOf = (results: Record<string, unknown>): Claims => ((results.claims && typeof results.claims === "object" ? results.claims : {}) as Claims);

/**
 * Runs (or re-does) step `n` for the week: refused unless every earlier step is confirmed, while
 * a lead-stage chunk holds the lock, while the same step is already running (a claim), and, for
 * the lead steps (7 to 11), while the nightly check runs or its window is on. A run un-confirms it
 * and every later step. The lead stages only start here; their chunks run from the kick route.
 */
export async function runGuidedStep(supabase: ServiceClient, input: { weekStart: string; n: number; by: string | null }): Promise<ActionResult> {
  const week = await loadWeek(supabase, input.weekStart);
  if (!week.ok) return week;
  const gate = canRun(week.value.flow, input.n);
  if (!gate.ok) return { ok: false, error: gate.reason };
  // Running steps 1 to 3 again un-confirms step 3, whose days are fixed once the week is pushed.
  if (input.n <= 3 && week.value.flow.confirmed["3"]) {
    const blocked = await daysReopenBlock(supabase, input.weekStart, week.value);
    if (blocked) return { ok: false, error: blocked };
  }
  const busy = await readinessRunInProgress(supabase);
  if (busy) return { ok: false, error: "A check is running. Wait for it to finish, then try again." };
  if (LEAD_STEPS.includes(input.n)) {
    const night = await nightlyGate(supabase);
    if (night) return { ok: false, error: night.reason };
  }
  const mark: Mark = { at: new Date().toISOString(), by: input.by };
  // Steps 1 to 3 (a re-do un-confirms step 3): the scope without step 3's own choices, so a client it
  // turned off for the whole week is computed again.
  const { scope, active, rows: scopeRows, flow: effective } = await activeClients(supabase, input.weekStart, week.value, { beforeStep3: input.n <= 3 });
  if (scope.error) return { ok: false, error: scope.error };

  if (input.n === VERIFY_STEP) {
    // Verify all (or Re-do): only leads that errored go back to waiting; a lead with a pass is never reset.
    // The chunks (runStageChunk) then work through whatever waits, client by client, name by name.
    const { leads, error } = await loadLeads(supabase, input.weekStart);
    if (error) return { ok: false, error };
    const reset = redoVerifyRows(leads);
    for (let i = 0; i < leads.length; i += 1) {
      const a = leads[i];
      const b = reset[i];
      if (a.webState === b.webState && a.hunterState === b.hunterState && a.swapState === b.swapState) continue;
      const { error: saveError } = await supabase
        .from("readiness_leads")
        .update({ web_state: b.webState, hunter_state: b.hunterState, swap_state: b.swapState, updated_at: new Date().toISOString() })
        .eq("week_start", input.weekStart)
        .eq("message_id", a.messageId);
      if (saveError) return { ok: false, error: saveError.message };
    }
    const saved = await changeWeek(supabase, input.weekStart, (w) => ({ ...w, flow: afterRun(w.flow, input.n, mark) }));
    if (!saved.ok) return saved;
    await refreshVerifyCells(supabase, input.weekStart, active.map((c) => c.id));
    return savedResult(saved.value);
  }

  if (input.n === REPLACE_STEP) {
    // Replace all (or Re-do): replacements that errored go back to waiting (a listed lead is Email
    // verification's, never touched here); the pipeline is read afresh. The first replacements go in
    // now, so the page shows them; the chunks check them, and add the next ones for any that fail.
    const { leads, error } = await loadLeads(supabase, input.weekStart);
    if (error) return { ok: false, error };
    const reset = redoVerifyRows(leads);
    for (let i = 0; i < leads.length; i += 1) {
      const a = leads[i];
      const b = reset[i];
      if (!a.replacesMessageId || (a.webState === b.webState && a.hunterState === b.hunterState && a.swapState === b.swapState)) continue;
      const { error: saveError } = await supabase
        .from("readiness_leads")
        .update({ web_state: b.webState, hunter_state: b.hunterState, swap_state: b.swapState, updated_at: new Date().toISOString() })
        .eq("week_start", input.weekStart)
        .eq("message_id", a.messageId);
      if (saveError) return { ok: false, error: saveError.message };
    }
    const top = await topUpReplacements(supabase, input.weekStart, active, week.value, {});
    if (top.error) return { ok: false, error: top.error };
    const saved = await changeWeek(supabase, input.weekStart, (w) => ({
      ...w,
      results: { ...w.results, [String(REPLACE_STEP)]: { exhausted: top.exhausted } },
      flow: afterRun(w.flow, input.n, mark),
    }));
    if (!saved.ok) return saved;
    await refreshReplaceCells(supabase, input.weekStart, active.map((c) => c.id), top.exhausted);
    return savedResult(saved.value);
  }

  // One run of a step at a time (a second click, another tab): claimed first, released at the end.
  const claimed = await changeWeek(supabase, input.weekStart, (w) => {
    const claims = claimsOf(w.results);
    const at = claims[String(input.n)];
    if (at && Date.now() - Date.parse(at) < CLAIM_MS) return { refused: `Step ${input.n} is already running (started ${new Date(at).toISOString().slice(11, 16)} UTC).` };
    return { ...w, results: { ...w.results, claims: { ...claims, [input.n]: mark.at } } };
  });
  if (!claimed.ok) return claimed;
  const release = (w: WeekRecord): Record<string, unknown> => {
    const claims = { ...claimsOf(w.results) };
    delete claims[String(input.n)];
    return { ...w.results, claims };
  };

  const results: Record<string, unknown> = {};
  const errors: string[] = [];
  if (input.n === 1) results["1"] = { calendar: weekCalendar(input.weekStart), ranAt: mark.at };
  if (input.n === 2) results["2"] = { clients: scopeRows.map((r) => ({ id: r.id, company: r.company, testPilot: r.testPilot, sending: r.status.sending, reason: r.status.reason })), ranAt: mark.at };
  if (input.n === 19) {
    const preview = await buildSummary(supabase, input.weekStart, effective, scope.clients, week.value.summarySends > 0, scopeRows);
    results["19"] = { ...preview, builtAt: mark.at };
  }
  if (input.n !== 1 && input.n !== 19) {
    const stored = await loadClientResults(supabase, input.weekStart);
    const shared: Shared = { warRoom: memo(() => loadWarRoom(supabase)) };
    // Step 3's confirmed choices with War Room → This Week's on top (steps 4 on).
    const choices = input.n > 3 ? await planChoices(supabase, input.weekStart, week.value) : {};
    // Step 2 stores each live client's place in the week; later steps cover the clients sending.
    const statusOf = new Map(scopeRows.map((r) => [r.id, r.status]));
    const accepted = acceptedOf(week.value.results);
    for (const client of input.n === 2 ? scope.clients : active) {
      const ctx = contextFor(supabase, client, input.weekStart, Date.now(), input.n > 3 ? choices[client.id] : undefined);
      let res: StepResult;
      try {
        // Step 17 is the only step that writes to Instantly.
        res =
          input.n === 2
            ? scopeStep(statusOf.get(client.id))
            : input.n === 17
              ? await pushStep(supabase, ctx, stored.get(client.id) ?? {}, input.by, accepted[client.id])
              : await clientStep(supabase, input.n, ctx, shared, stored.get(client.id) ?? {}, accepted[client.id]);
      } catch (err) {
        res = stamp({ state: "watch", value: "Failed", detail: `This step failed: ${err instanceof Error ? err.message : String(err)}` });
      }
      const error = await saveClientStep(supabase, input.weekStart, client.id, stepKey(input.n), res);
      if (error) errors.push(`${client.company}: ${error}`);
    }
  }
  const saved = await changeWeek(supabase, input.weekStart, (w) =>
    errors.length ? { ...w, results: release(w) } : { ...w, results: { ...release(w), ...results }, flow: afterRun(w.flow, input.n, mark) },
  );
  if (errors.length) return { ok: false, error: `Not saved: ${errors.join("; ")}` };
  return saved.ok ? savedResult(saved.value) : saved;
}

/**
 * Whether a step's run is complete: Email verification when no active lead waits in any stage;
 * Replacements when, besides, no active client still needs a replacement the pipeline could give.
 */
async function isComplete(supabase: ServiceClient, weekStart: string, n: number, held: string[], scopeIds: string[], week: Pick<WeekRecord, "results">) {
  if (n !== VERIFY_STEP && n !== REPLACE_STEP) return true;
  const { leads } = await loadLeads(supabase, weekStart);
  if (n === VERIFY_STEP) return verifyComplete(leads, held, scopeIds);
  return replaceComplete(leads, await prepClients(supabase, weekStart, scopeIds, week), held, scopeIds);
}

/** Each client's lead-prep target and whether its pipeline ran out. */
async function prepClients(supabase: ServiceClient, weekStart: string, ids: string[], week: Pick<WeekRecord, "results">): Promise<PrepClient[]> {
  const results = await loadClientResults(supabase, weekStart);
  const exhausted = exhaustedOf(week);
  return ids.map((id) => ({ id, target: targetFor(results.get(id)).target, exhausted: Boolean(exhausted[id]) }));
}

/**
 * Confirms step `n` for every client: refused while an earlier step isn't confirmed, before it ran,
 * while a lead stage is still working, while an active client has no result, or while one has a
 * problem. Confirming step 19 sends the summary to the admin address once: the send is claimed on
 * readiness_weeks first (summary_sent_at, set only while null) and only a claim that took sends.
 */
export async function confirmGuidedStep(supabase: ServiceClient, input: { weekStart: string; n: number; by: string | null }): Promise<ActionResult> {
  const week = await loadWeek(supabase, input.weekStart);
  if (!week.ok) return week;
  // The clients sending this week (step 3's choices count only once confirmed, so a client whose
  // every day step 3 turns off is still here while step 3 is confirmed: its choices are saved).
  const { scope, active, flow: effective } = await activeClients(supabase, input.weekStart, week.value, { beforeStep3: input.n <= 3 });
  // Email verification's cells are worked out again first, so Confirm judges the leads as they are now
  // (a week carried over from the old three steps may hold an older Web check cell).
  if (input.n === VERIFY_STEP) await refreshVerifyCells(supabase, input.weekStart, active.map((c) => c.id));
  if (input.n === REPLACE_STEP) await refreshReplaceCells(supabase, input.weekStart, active.map((c) => c.id), exhaustedOf(week.value));
  const results = await loadClientResults(supabase, input.weekStart);
  const scopeIds = scope.clients.map((c) => c.id);
  const gate = canConfirm(effective, input.n, {
    states: input.n === 1 || input.n === 19 ? {} : statesFor(results, scope.clients, input.n),
    complete: await isComplete(supabase, input.weekStart, input.n, effective.held, scopeIds, week.value),
    names: Object.fromEntries(scope.clients.map((c) => [c.id, c.company])),
  });
  if (!gate.ok) return { ok: false, error: gate.reason };
  const mark: Mark = { at: new Date().toISOString(), by: input.by };
  if (input.n === 19) {
    const preview = week.value.results["19"] as { subject?: string; text?: string } | undefined;
    if (!preview?.subject || !preview.text) return { ok: false, error: "Build the preview first (Run)." };
    const send = summarySendGate({ confirmed: Boolean(week.value.flow.confirmed["19"]), sentAt: week.value.summarySentAt });
    // A claim older than two minutes with 19 still unconfirmed: the send finished (or died) but the confirm
    // wasn't saved. Confirm without sending again; running step 19 again clears the claim for a fresh send.
    const staleClaim = !week.value.flow.confirmed["19"] && week.value.summarySentAt !== null && Date.now() - Date.parse(week.value.summarySentAt) > 2 * 60_000;
    if (staleClaim) {
      const saved = await changeWeek(supabase, input.weekStart, (w) => ({ ...w, flow: afterConfirm(w.flow, input.n, mark) }));
      return saved.ok ? savedResult(saved.value) : saved;
    }
    if (!send.ok) return { ok: false, error: send.reason };
    const { data: claim, error: claimError } = await supabase.from("readiness_weeks").update({ summary_sent_at: mark.at }).eq("week_start", input.weekStart).is("summary_sent_at", null).select("week_start");
    if (claimError) return { ok: false, error: claimError.message };
    if (!claim?.length) return { ok: false, error: "The summary is being sent or was sent already." };
    const sent = await sendAdminEmail(preview.subject, preview.text);
    if (!sent.ok) {
      // Not sent: the claim is released so Confirm can try again.
      await supabase.from("readiness_weeks").update({ summary_sent_at: null }).eq("week_start", input.weekStart).eq("summary_sent_at", mark.at);
      return { ok: false, error: `The email wasn't sent: ${sent.reason}` };
    }
    await supabase.from("readiness_weeks").update({ summary_sends: week.value.summarySends + 1 }).eq("week_start", input.weekStart);
  }
  const extra: Record<string, unknown> = input.n === 19 ? { "19": { ...(week.value.results["19"] as object), sentAt: mark.at, sentBy: input.by } } : {};
  const saved = await changeWeek(supabase, input.weekStart, (w) => ({ ...w, results: { ...w.results, ...extra }, flow: afterConfirm(w.flow, input.n, mark) }));
  if (saved.ok && input.n === 3) {
    // Step 3 confirmed: its day choices now apply to the live jobs (only days that differ from the
    // default). A day already too late to change (its leads are loaded) keeps its default: its choice
    // is dropped and named to the admin. Every row of the week is replaced, so any row present now
    // is a leftover (a day already set can't be un-confirmed away: daysReopenBlock).
    const now = Date.now();
    const rows = active
      .filter((c) => !saved.value.flow.held.includes(c.id))
      .map((c) => {
        const data = results.get(c.id)?.[stepKey(3)]?.data as { cells?: PaceCell[]; settings?: { timezone: string; to: string } } | undefined;
        const settings = data?.settings ?? { timezone: "America/Detroit", to: "17:00" };
        return { clientId: c.id, company: c.company, cells: (data?.cells ?? []).map((cell) => ({ ...cell, tooLate: dayTooLate(cell.day, now, settings) })) };
      });
    const all = choicesOf(saved.value);
    const dropped = rows.flatMap((r) => tooLateChoices(r.cells, all[r.clientId]).map((d) => ({ ...d, company: r.company })));
    const settled: DayChoices = {};
    for (const r of rows) {
      const mine = { ...(all[r.clientId] ?? {}) };
      for (const cell of r.cells.filter((c) => c.tooLate)) delete mine[cell.day];
      settled[r.clientId] = mine;
    }
    const overrides = overridesFrom(rows, settled);
    const rollback = async (why: string): Promise<ActionResult> => {
      const back = await changeWeek(supabase, input.weekStart, (w) => ({ ...w, flow: { ...w.flow, confirmed: Object.fromEntries(Object.entries(w.flow.confirmed).filter(([k]) => k !== "3")) } }));
      return back.ok
        ? { ok: false, error: `${why} Step 3 is back to unconfirmed, so nothing applies; try Confirm again.` }
        : { ok: false, error: `${why} Step 3 couldn't be set back to unconfirmed either (${back.error}): the plan may not match sending. Re-do step 3 now.` };
    };
    // The plan reads the stored choices: store them as they will apply.
    const stored = await changeWeek(supabase, input.weekStart, (w) => ({ ...w, results: { ...w.results, "3": { ...((w.results["3"] as object) ?? {}), choices: { ...choicesOf(w), ...settled } } } }));
    if (!stored.ok) return rollback(`The day choices couldn't be stored (${stored.error}).`);
    for (const r of rows) {
      const failed = await dropDayChoices(supabase, input.weekStart, { clientId: r.clientId });
      if (failed) return rollback(`Old day choices couldn't be replaced (${failed}).`);
    }
    if (overrides.length) {
      const { error: addError } = await supabase
        .from("readiness_day_overrides")
        .upsert(overrides.map((o) => ({ client_id: o.clientId, day: o.day, week_start: input.weekStart, sending: o.sending })), { onConflict: "client_id,day" });
      if (addError) return rollback(`The day choices couldn't be saved for sending (${addError.message}).`);
    }
    if (dropped.length) {
      const day = (d: string) => new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));
      return { ok: true, note: `Confirmed. ${dropped.map((d) => `${d.company}: ${day(d.day)} was already set and stays ${d.stays ? "on" : "off"}`).join("; ")}.` };
    }
  }
  return saved.ok ? savedResult(saved.value) : saved;
}

/** Hold a client out of this week, or bring it back (which un-confirms every step after 2). Not once its week is pushed. */
export async function holdClient(supabase: ServiceClient, input: { weekStart: string; clientId: string; hold: boolean }): Promise<ActionResult> {
  // Hold out was removed (CEO, 2026-12-11): a client is in the week when it sends a day of it. Only
  // bringing back a client held in a week stored before is still accepted.
  if (input.hold) return { ok: false, error: "Hold out was removed: a client is in the week when it sends at least one day. Turn its days off in step 3 instead." };
  const scope = await readinessScope(supabase);
  if (!scope.clients.some((c) => c.id === input.clientId)) return { ok: false, error: "That client isn't in scope for this week." };
  const { data: pushed, error: pushedError } = await supabase.from("readiness_pushes").select("pushed_count").eq("week_start", input.weekStart).eq("client_id", input.clientId).maybeSingle();
  if (pushedError) return { ok: false, error: `Couldn't check whether this client's week was pushed (${pushedError.message}), so nothing was changed. Try again.` };
  if (Number(pushed?.pushed_count ?? 0) > 0) return { ok: false, error: "This client's week is already pushed to Instantly: it can't be held out or brought back now." };
  const week = await loadWeek(supabase, input.weekStart);
  if (!week.ok) return week;
  // Bringing a client back un-confirms step 3; holding one takes its choices out of force. Neither may
  // flip a day that is already set, and bringing back waits once any client's week is pushed.
  const blocked = input.hold
    ? await daysReopenBlock(supabase, input.weekStart, week.value, { holding: input.clientId, ignorePushed: true })
    : await daysReopenBlock(supabase, input.weekStart, week.value);
  if (blocked) return { ok: false, error: blocked };
  const saved = await changeWeek(supabase, input.weekStart, (w) => ({ ...w, flow: setHold(w.flow, input.clientId, input.hold) }));
  if (!saved.ok) return saved;
  if (input.hold) {
    // A held client's day choices stop applying (the live jobs ignore them already); tidy its rows.
    const failed = await dropDayChoices(supabase, input.weekStart, { clientId: input.clientId });
    if (failed) return { ok: true, note: `Held out. Its old day choices couldn't be cleared (${failed}); they no longer apply to sending, so nothing is needed now.` };
  }
  return savedResult(saved.value);
}

/**
 * Accept a client's lead shortfall for the week (step 6), or undo it. Stored on the week
 * (results["6"].accepted), so a re-do of step 6 keeps it. The client's stored cells of the steps
 * that judge ready against To add (6, Replacements, Final list, Push) are worked out again at once.
 * Undo is refused once the client's week is pushed; an undo that turns a confirmed step red takes
 * that step's confirmation back (and the later ones').
 */
export async function acceptShortfall(supabase: ServiceClient, input: { weekStart: string; clientId: string; accept: boolean; reason?: string; by: string | null }): Promise<ActionResult> {
  const scope = await readinessScope(supabase);
  const client = scope.clients.find((c) => c.id === input.clientId);
  if (!client) return { ok: false, error: "That client isn't in scope for this week." };
  const stored = (await loadClientResults(supabase, input.weekStart)).get(input.clientId) ?? {};
  const six = stored[stepKey(6)];
  if (!six?.data) return { ok: false, error: "Run step 6 first." };
  if (input.accept && !(Number((six.data as Required).shortfall) > 0)) return { ok: false, error: "This client isn't short this week: nothing to accept." };
  if (!input.accept) {
    const { data: pushed, error: pushedError } = await supabase.from("readiness_pushes").select("pushed_count").eq("week_start", input.weekStart).eq("client_id", input.clientId).maybeSingle();
    if (pushedError) return { ok: false, error: `Couldn't check whether this client's week was pushed (${pushedError.message}), so nothing was changed. Try again.` };
    if (Number(pushed?.pushed_count ?? 0) > 0) return { ok: false, error: "This client's week is already pushed to Instantly: the acceptance stays for this week." };
  }
  const acceptance: Acceptance | null = input.accept ? { reason: acceptReason(input.reason), by: input.by, at: new Date().toISOString() } : null;
  const saved = await changeWeek(supabase, input.weekStart, (w) => ({ ...w, results: withAcceptance(w.results, input.clientId, acceptance) }));
  if (!saved.ok) return saved;

  // The client's cells, worked out again with (or without) the acceptance. ranAt and data are kept.
  const errors: string[] = [];
  const keep = (old: StepResult, c: Cell): StepResult => ({ ...c, ranAt: old.ranAt, ...(old.data === undefined ? {} : { data: old.data }) });
  const save = async (n: number, res: StepResult) => {
    const e = await saveClientStep(supabase, input.weekStart, input.clientId, stepKey(n), res);
    if (e) errors.push(e);
  };
  await save(6, keep(six, requiredCell(six.data as Required, acceptance)));
  if (stored[stepKey(REPLACE_STEP)]) await refreshReplaceCells(supabase, input.weekStart, [input.clientId], exhaustedOf(saved.value));
  if (stored[stepKey(11)]) {
    try {
      const choices = await planChoices(supabase, input.weekStart, saved.value);
      const ctx = contextFor(supabase, client, input.weekStart, Date.now(), choices[input.clientId]);
      const res = await clientStep(supabase, 11, ctx, { warRoom: memo(() => loadWarRoom(supabase)) }, stored, acceptance);
      await save(11, keep(stored[stepKey(11)], res));
    } catch (err) {
      errors.push(`Final list: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const push = stored[stepKey(17)];
  if (push?.data && typeof (push.data as PushNumbers).limit === "number") await save(17, keep(push, pushCell(push.data as PushNumbers, acceptance)));

  // An undo that turns a confirmed step red takes its confirmation back, and every later one's.
  if (!acceptance) {
    const now = (await loadClientResults(supabase, input.weekStart)).get(input.clientId) ?? {};
    const red = [6, REPLACE_STEP, 11, 17].filter((n) => saved.value.flow.confirmed[n] && now[stepKey(n)]?.state === "problem");
    if (red.length) {
      const from = inFlowOrder(red)[0];
      const back = await changeWeek(supabase, input.weekStart, (w) => ({
        ...w,
        flow: { ...w.flow, confirmed: Object.fromEntries(Object.entries(w.flow.confirmed).filter(([k]) => stepOrder(Number(k)) < stepOrder(from))) },
      }));
      if (!back.ok) errors.push(back.error);
      else if (!errors.length) return { ok: true, note: `Undone. Step ${displayNo(from)} (${stepTitle(from)}) is red again for this client, so its confirmation was taken back.` };
    }
  }
  if (errors.length) return { ok: true, note: `Saved, but a cell couldn't be updated (${errors.join("; ")}): re-do the step to refresh it.` };
  return savedResult(saved.value);
}

// ---------------------------------------------------------------------------
// The lead stages (steps 8 to 10), in chunks

/** Each active client's cell for a lead stage, from its rows. */
/** Each client's Email verification cell, from its leads, against its To add (step 6). */
async function refreshVerifyCells(supabase: ServiceClient, weekStart: string, clientIds: string[]) {
  const [{ leads }, results] = await Promise.all([loadLeads(supabase, weekStart), loadClientResults(supabase, weekStart)]);
  for (const id of clientIds) {
    const rows = leads.filter((l) => l.clientId === id);
    const { toAdd, target } = targetFor(results.get(id));
    await saveClientStep(supabase, weekStart, id, stepKey(VERIFY_STEP), stamp(verifyCell(rows, target), { cost: costOf(rows), ...verifySummary(rows, target), toAdd }));
  }
}

/** Each client's Replacements cell: its lead prep, the funds not reached, and whether its pipeline ran out. */
async function refreshReplaceCells(supabase: ServiceClient, weekStart: string, clientIds: string[], exhausted: Record<string, boolean>) {
  const [{ leads }, results, week] = await Promise.all([loadLeads(supabase, weekStart), loadClientResults(supabase, weekStart), loadWeek(supabase, weekStart)]);
  const accepted = week.ok ? acceptedOf(week.value.results) : {};
  for (const id of clientIds) {
    const rows = leads.filter((l) => l.clientId === id);
    const { toAdd, target } = targetFor(results.get(id));
    const prep = leadPrep(rows, { target, exhausted: Boolean(exhausted[id]) });
    const replacements = rows.filter((r) => r.replacesMessageId);
    await saveClientStep(
      supabase,
      weekStart,
      id,
      stepKey(REPLACE_STEP),
      stamp(replaceCell(rows, { toAdd, target, exhausted: Boolean(exhausted[id]), accepted: accepted[id] }), {
        ...finalRow(prep, toAdd),
        ...finalExtras(results.get(id)),
        toReplace: prep.toReplace,
        notReplaced: prep.notReplaced,
        added: replacements.length,
        exhausted: Boolean(exhausted[id]),
        notReached: fundsNotReached(rows),
        cost: costOf(replacements),
      }),
    );
  }
}

/**
 * Adds the next investors from the pipeline for every lead to replace (leadPrep.need), per client:
 * the queue the list came from (queueFor, dripQueue order), skipping anyone already on the week's list,
 * in Instantly, or a Swap's replacement for a listed lead (pickReplacements). Each goes on the list as
 * a replacement for one failed lead, waiting for the web check. A client whose pipeline ran out is
 * marked (`exhausted`) and not asked again until Replace all is run again.
 */
async function topUpReplacements(
  supabase: ServiceClient,
  weekStart: string,
  clients: ScopeClient[],
  week: Pick<WeekRecord, "results" | "flow">,
  exhaustedIn: Record<string, boolean>,
): Promise<{ added: number; exhausted: Record<string, boolean>; error: string | null }> {
  const exhausted = { ...exhaustedIn };
  const [{ leads, error }, stored] = await Promise.all([loadLeads(supabase, weekStart), loadClientResults(supabase, weekStart)]);
  if (error) return { added: 0, exhausted, error };
  const taken = new Set(leads.map((l) => l.messageId));
  const choices = await planChoices(supabase, weekStart, week);
  // Fund domains that refuse our senders (shared by every client): never a replacement.
  const firm = await loadBlockedDomains(supabase);
  let added = 0;
  for (const client of clients) {
    if (exhausted[client.id]) continue;
    const rows = leads.filter((l) => l.clientId === client.id);
    const { target } = targetFor(stored.get(client.id));
    const need = leadPrep(rows, { target }).need;
    if (!need.length) continue;
    const ctx = contextFor(supabase, client, weekStart, Date.now(), choices[client.id]);
    let pairs: ReturnType<typeof pickReplacements<OutreachMessageView>>["pairs"];
    try {
      const [messages, d] = await Promise.all([ctx.messages(), ctx.data()]);
      const pick = pickReplacements({ queue: queueFor(messages, ctx, d), taken, takenEmails: new Set(rows.map((r) => r.email.trim().toLowerCase()).filter(Boolean)), need, blockedDomains: firm.blocked });
      if (pick.exhausted) exhausted[client.id] = true;
      pairs = pick.pairs;
      // A ceiling per client per week, so a streak of failing replacements can't work through the whole
      // approved pipeline (each failure is paid for and marked failed for good): half the listed leads, at least 5.
      const already = rows.filter(isReplacementRow).length;
      const allowance = replacementCap(rows.length - already) - already;
      if (pairs.length > allowance) {
        pairs = pairs.slice(0, Math.max(0, allowance));
        exhausted[client.id] = true;
      }
    } catch (err) {
      return { added, exhausted, error: `${client.company}: ${err instanceof Error ? err.message : String(err)}` };
    }
    if (!pairs.length) continue;
    const classes = await classifyLeadsDetailed(supabase, client.id, pairs.map((p) => p.lead));
    if (!classes.ok) return { added, exhausted, error: `${client.company}: ${classes.error}` };
    const last = Math.max(-1, ...rows.map((r) => r.position));
    const insert = pairs.map((p, i) => ({
      week_start: weekStart,
      message_id: p.lead.id,
      client_id: client.id,
      position: last + 1 + i,
      person: p.lead.person.name,
      fund: p.lead.fund_name,
      email: p.lead.person.email,
      verified_before: classes.value.get(p.lead.id)?.kind === "verified",
      verified_at: classes.value.get(p.lead.id)?.verifiedAt ?? null,
      web_state: "pending",
      kind: "replacement",
      replaces_message_id: p.replaces,
      updated_at: new Date().toISOString(),
    }));
    const { error: insertError } = await supabase.from("readiness_leads").insert(insert);
    if (insertError) {
      const missing = /replaces_message_id|\bkind\b/.test(insertError.message);
      return { added, exhausted, error: missing ? `Replacements need supabase/readiness_leadprep.sql applied first (${insertError.message}).` : `${client.company}: ${insertError.message}` };
    }
    for (const p of pairs) taken.add(p.lead.id);
    added += pairs.length;
  }
  return { added, exhausted, error: null };
}

const stateColumn = (stage: Stage) => (stage === "web" ? "web_state" : stage === "hunter" ? "hunter_state" : "swap_state");

/** How one stage result moves its lead on (readiness_leads columns). */
function patchFor(stage: Stage, r: StageResult, prevCost: LeadRow["cost"]): Row {
  const cost = { usd: (prevCost?.usd ?? 0) + (r.cost.usd ?? 0), searches: (prevCost?.searches ?? 0) + (r.cost.searches ?? 0), hunter: (prevCost?.hunter ?? 0) + (r.cost.hunter ?? 0) };
  const base: Row = { reason: r.reason.slice(0, 500), how: r.how, cost, updated_at: new Date().toISOString(), ...(r.email && stage === "web" ? { email: r.email } : {}) };
  if (stage === "web") {
    if (r.outcome === "hunter") return { ...base, web_state: "hunter", hunter_state: "pending", web_steps: r.webSteps ?? null, reuse_mailbox: Boolean(r.reuseMailbox), lookup: false };
    if (r.outcome === "lookup") return { ...base, web_state: "hunter", hunter_state: "pending", lookup: true };
    if (r.outcome === "swap") return { ...base, web_state: "swap", swap_state: "pending" };
    return { ...base, web_state: r.outcome === "pass" ? "pass" : r.outcome === "gone" ? "gone" : "error" };
  }
  if (stage === "hunter") {
    // The address changed since the web check: back to the web check (re-do step 8), shown as an error here.
    if (r.outcome === "readdress") return { ...base, hunter_state: "error", web_state: "pending" };
    if (r.outcome === "swap") return { ...base, hunter_state: "swap", swap_state: "pending" };
    return { ...base, hunter_state: r.outcome === "pass" ? "pass" : r.outcome === "gone" ? "gone" : "error" };
  }
  return { ...base, swap_state: r.outcome === "swapped" || r.outcome === "out" || r.outcome === "gone" ? r.outcome : "error", replacement: r.replacement ?? null };
}

/**
 * One chunk of a lead stage: every active client's leads waiting in the stage, within the time
 * left (verifyBudget). Called by the kick route under the run lock; refused during the nightly
 * check's window. Leads of a client no longer in scope are marked gone; a result that can't be
 * saved marks its lead as an error (done, re-doable), so a stage can't stay running for ever.
 * Records how many leads the chunk changed: none means a stall, which the page shows instead of
 * starting chunk after chunk.
 */
export async function runStageChunk(supabase: ServiceClient, input: { weekStart: string; n: number; deadline: number }) {
  // Email verification (old pages may still ask for the retired 9 and 10: the same work), or Replacements.
  const n = input.n === REPLACE_STEP ? REPLACE_STEP : VERIFY_STEP;
  const night = await nightlyGate(supabase);
  if (night) return { ok: false as const, error: night.reason };
  const week = await loadWeek(supabase, input.weekStart);
  if (!week.ok) return week;
  if (!canRun(week.value.flow, n).ok || !week.value.flow.ran[n] || week.value.flow.confirmed[n]) return { ok: false as const, error: `${stepTitle(n)} isn't running.` };
  const { scope, active, flow } = await activeClients(supabase, input.weekStart, week.value);
  if (scope.error) return { ok: false as const, error: scope.error };
  let outOfTime = false;
  let changed = 0;
  const errors: string[] = scope.note ? [scope.note] : [];
  const startedAt = new Date().toISOString();

  // Clients that left scope (no longer live): their waiting leads are done, as gone.
  const first = await loadLeads(supabase, input.weekStart);
  if (first.error) return { ok: false as const, error: first.error };
  const inScope = new Set(scope.clients.map((c) => c.id));
  for (const l of first.leads.filter((x) => !inScope.has(x.clientId))) {
    for (const stage of ["web", "hunter", "swap"] as const) {
      const key = stage === "web" ? "webState" : stage === "hunter" ? "hunterState" : "swapState";
      if (l[key] !== "pending") continue;
      const { error: goneError } = await supabase
        .from("readiness_leads")
        .update({ [stateColumn(stage)]: "gone", reason: "The client is no longer live.", updated_at: new Date().toISOString() })
        .eq("week_start", input.weekStart)
        .eq("message_id", l.messageId);
      if (goneError) errors.push(goneError.message);
      else changed += 1;
    }
  }

  // Client by client, a few names at a time, each batch through every stage it needs (nextVerifyWork).
  const order = active.map((c) => c.id);
  const touched = new Set<string>();
  // Replacements: whose pipeline ran out (kept on the week, so a client isn't asked again).
  const exhausted = exhaustedOf(week.value);
  let exhaustedChanged = false;
  const refresh = (ids: string[]) => (n === REPLACE_STEP ? refreshReplaceCells(supabase, input.weekStart, ids, exhausted) : refreshVerifyCells(supabase, input.weekStart, ids));
  for (;;) {
    const budgetMs = verifyBudget(input.deadline, Date.now());
    if (budgetMs <= 0) {
      outOfTime = true;
      break;
    }
    const { leads, error } = await loadLeads(supabase, input.weekStart);
    if (error) {
      errors.push(error);
      break;
    }
    const work = nextVerifyWork(leads, order, flow.held);
    if (!work) {
      // Replacements: every replacement checked; one that failed is replaced in turn, until the target is ready or the pipeline runs out.
      if (n !== REPLACE_STEP) break;
      const top = await topUpReplacements(supabase, input.weekStart, active, week.value, exhausted);
      for (const [id, v] of Object.entries(top.exhausted)) {
        if (v && !exhausted[id]) {
          exhausted[id] = true;
          exhaustedChanged = true;
        }
      }
      if (top.error) errors.push(top.error);
      if (top.error || top.added === 0) break;
      changed += top.added;
      continue;
    }
    const stage = work.stage;
    const column = stateColumn(stage);
    const byId = new Map(leads.map((l) => [l.messageId, l]));
    const stageLeads: StageLead[] = work.ids.map((id) => {
      const l = byId.get(id)!;
      return { messageId: l.messageId, webSteps: (l.webSteps as StageLead["webSteps"]) ?? null, reuseMailbox: l.reuseMailbox, lookup: l.lookup, reason: l.reason, checkedEmail: l.email };
    });
    let batchChanged = 0;
    const ran = await runCheckStage(supabase, work.clientId, stage, stageLeads, {
      budgetMs,
      onResult: async (r) => {
        const where = (q: ReturnType<ReturnType<ServiceClient["from"]>["update"]>) => q.eq("week_start", input.weekStart).eq("message_id", r.messageId);
        const { error: saveError } = await where(supabase.from("readiness_leads").update(patchFor(stage, r, byId.get(r.messageId)?.cost ?? null)));
        if (!saveError) {
          batchChanged += 1;
          return;
        }
        // Not saved: the lead is marked an error (done, shown, re-doable) rather than left waiting for ever.
        const { error: markError } = await where(
          supabase.from("readiness_leads").update({ [column]: "error", reason: `Result not saved: ${saveError.message}`.slice(0, 500), updated_at: new Date().toISOString() }),
        );
        if (!markError) batchChanged += 1;
        throw new Error(`${r.messageId}: result not saved: ${saveError.message}`);
      },
    });
    changed += batchChanged;
    touched.add(work.clientId);
    const company = active.find((c) => c.id === work.clientId)?.company ?? "A client";
    errors.push(...ran.errors.map((e) => `${company}: ${e}`));
    await refresh([work.clientId]);
    if (ran.outOfTime) {
      outOfTime = true;
      break;
    }
    // A batch that moved no lead would be asked for again for ever: stop, and let the page show it.
    if (batchChanged === 0) break;
  }
  if (touched.size === 0 || exhaustedChanged) await refresh(order);
  await changeWeek(supabase, input.weekStart, (w) => ({
    ...w,
    results: {
      ...w.results,
      [`chunk${n}`]: { at: startedAt, changed, errors: errors.slice(0, 5) },
      ...(n === REPLACE_STEP ? { [String(REPLACE_STEP)]: { ...((w.results[String(REPLACE_STEP)] as object) ?? {}), exhausted: { ...exhaustedOf(w), ...exhausted } } } : {}),
    },
  }));
  return { ok: true as const, outOfTime, changed, errors };
}


// ---------------------------------------------------------------------------
// Steps 17 and 18: the weekly push and its check

/** A claim on a client's push for the week that is older than this belongs to a run that died. */
const PUSH_CLAIM_MS = 15 * 60 * 1000;

export type PushPreviewLead = { id: string; person: string; fund: string; campaign: string; plannedDay: string };

/**
 * What step 17 pushes for one client: the verified, unpushed leads of the week's list, in the push's
 * own queue order (dripQueue, as pushBatchDetailed reads it), up to the slots the plan still has,
 * each with its planned day. The same selection feeds the preview and the push.
 */
async function weekSelection(supabase: ServiceClient, ctx: Context, stored: Record<string, StepResult>) {
  const [{ plan, real, forecastFrom }, messages, d] = await Promise.all([ctx.plan(), ctx.messages(), ctx.data()]);
  const days = plannedDays(plan);
  const required = (stored[stepKey(6)]?.data as Required | undefined)?.required;
  const planned = Math.min(days.length, typeof required === "number" ? required : days.length);
  // A day whose full pace waits for Go Live is loaded only up to its real cap now; the rest of its
  // verified leads wait, and the evening push adds them once Go Live is approved.
  const split = goLivePushSplit({ days: days.slice(0, planned), realRoom: Object.fromEntries(real.days.filter((x) => x.sending).map((x) => [x.day, x.needed])), forecastFrom });
  const limit = split.push.length;
  const { leads } = await loadLeads(supabase, ctx.weekStart);
  const listed = new Set(leads.filter((l) => l.clientId === ctx.client.id).map((l) => l.messageId));
  const already = messages.filter((m) => m.pushed_at && (listed.has(m.id) || (m.replaces_message_id && listed.has(m.replaces_message_id)))).length;
  const queue = dripQueue(messages, { delayDays: d.settings.wave2_delay_days, releasedEarly: Boolean(ctx.client.campaign.wave2_pushed_at), limit: 0 });
  // The cheap re-check the nightly walk gives held passes (bounced since, or removed), with the same data.
  const [proof, decisions, firm] = await Promise.all([deliveryProof(supabase, queue.map((m) => m.person.email)), loadDecisions(supabase, ctx.client.id), loadBlockedDomains(supabase)]);
  const decisionMap = decisions.ok ? decisions.value : new Map<string, { decision: "keep" | "remove" }>();
  const now = Date.now();
  const pick = selectWeekLeads({
    queue,
    listed,
    limit: planned,
    // ... and a domain that refuses our senders (shared by every client): not pushed.
    recheck: (m) => heldPassFailure({ delivery: proof.get(emailKey(m.person.email)) ?? null, decision: decisionMap.get(m.person_key)?.decision ?? null, now }) ?? blockedFor(m.person.email, firm.blocked),
  });
  const label = (m: OutreachMessageView) => {
    const bucket = asSourceBucket(m.bucket);
    return bucket && ctx.buckets.size ? BUCKET_LABEL[bucket] : "Campaign";
  };
  const preview: PushPreviewLead[] = pick.push.slice(0, limit).map((m, i) => ({ id: m.id, person: m.person.name, fund: m.fund_name, campaign: label(m), plannedDay: split.push[i] ?? split.push[split.push.length - 1] ?? ctx.weekStart }));
  // Verified and listed, planned for a day whose full pace waits for Go Live: not pushed now.
  const waiting: PushPreviewLead[] = pick.push.slice(limit).map((m, i) => ({ id: m.id, person: m.person.name, fund: m.fund_name, campaign: label(m), plannedDay: split.wait[i] ?? split.wait[split.wait.length - 1] ?? ctx.weekStart }));
  const failedRecheck = pick.failed.map((f) => `${f.lead.person.name} (${f.lead.fund_name}): ${f.reason}`);
  // The week's plan for new leads per day, stored with the push for the Daily Check: what each day
  // already had loaded plus what this push loads (up to To add; a day waiting for Go Live at its real cap).
  const plannedByDay = plannedByDayOf(real, split.push);
  return { limit, days: split.push, ready: pick.push.slice(0, limit), already, preview, waiting, forecastFrom, label, failedRecheck, plannedByDay };
}

/** Shared delivery proof per address (contact_delivery: the table the nightly check reads), for the re-check. */
async function deliveryProof(supabase: ServiceClient, emails: string[]): Promise<Map<string, DeliveryProof>> {
  const out = new Map<string, DeliveryProof>();
  const keys = Array.from(new Set(emails.map(emailKey).filter(Boolean)));
  for (let i = 0; i < keys.length; i += 200) {
    const { data, error } = await supabase.from("contact_delivery").select("email_key, last_sent_at, delivered_at, replied_at, bounced_at").in("email_key", keys.slice(i, i + 200));
    if (error) throw new Error(`Delivery proof couldn't be read: ${error.message}`);
    for (const row of (data ?? []) as Row[]) {
      out.set(String(row.email_key), { last_sent_at: s(row.last_sent_at), delivered_at: s(row.delivered_at), replied_at: s(row.replied_at), bounced_at: s(row.bounced_at) });
    }
  }
  return out;
}

/**
 * Step 17 for one client: claims the client's push for the week (readiness_pushes.running_since, set
 * only while free or stale), pushes through live-server.ts pushWeek (the same push as every other),
 * and records what went. A lead already in Instantly is never pushed again; a Re-do pushes only what
 * isn't in yet.
 */
async function pushStep(supabase: ServiceClient, ctx: Context, stored: Record<string, StepResult>, by: string | null, accepted?: Acceptance | null): Promise<StepResult> {
  const now = new Date().toISOString();
  await supabase.from("readiness_pushes").upsert({ week_start: ctx.weekStart, client_id: ctx.client.id }, { onConflict: "week_start,client_id", ignoreDuplicates: true });
  const stale = new Date(Date.now() - PUSH_CLAIM_MS).toISOString();
  const { data: claim, error: claimError } = await supabase
    .from("readiness_pushes")
    .update({ running_since: now, updated_at: now })
    .eq("week_start", ctx.weekStart)
    .eq("client_id", ctx.client.id)
    // The timestamp is quoted: it holds "." and ":", which PostgREST's or() reads as separators otherwise.
    .or(`running_since.is.null,running_since.lt."${stale}"`)
    .select("pushed_count, first_pushed_at");
  if (claimError) return stamp({ state: "problem", value: "Not pushed", detail: `The push couldn't be claimed: ${claimError.message}` });
  if (!claim?.length) return stamp({ state: "problem", value: "Busy", detail: "Another push for this client is running. Wait a minute and re-do the step." });
  const release = async (patch: Row) => {
    await supabase.from("readiness_pushes").update({ ...patch, running_since: null, updated_at: new Date().toISOString() }).eq("week_start", ctx.weekStart).eq("client_id", ctx.client.id);
  };
  try {
    const pick = await weekSelection(supabase, ctx, stored);
    const ids = new Set(pick.preview.map((p) => p.id));
    const outcome = ids.size ? await pushWeek(supabase, ctx.client.id, { ids, limit: pick.limit, days: pick.days, start: !ctx.client.campaign.paused_at, notDemo: true }) : { ok: true as const, pushed: 0, held: [] as string[] };
    // What went, read back: the week's planned leads of this client now in Instantly, per campaign.
    const reread = await loadOutreachMessages(supabase, ctx.client.id);
    const week = new Set(Array.from({ length: 5 }, (_, i) => addDays(ctx.weekStart, i)));
    const planned = reread.ok ? reread.value.filter((m) => m.pushed_at && m.planned_send_day && week.has(m.planned_send_day)) : [];
    const perCampaign: Record<string, number> = {};
    for (const m of planned.filter((x) => ids.has(x.id))) perCampaign[pick.label(m)] = (perCampaign[pick.label(m)] ?? 0) + 1;
    const pushedNow = outcome.ok ? outcome.pushed : (outcome as { pushed?: number }).pushed ?? 0;
    const numbers: PushNumbers = {
      limit: pick.limit,
      ready: pick.ready.length,
      pushed: pushedNow,
      already: pick.already,
      held: (outcome as { held?: string[] }).held ?? [],
      failedRecheck: pick.failedRecheck,
      waitGoLive: pick.waiting.length,
      error: outcome.ok ? null : outcome.error,
    };
    // Leads that wait for Go Live (verified, not pushed), for the page and the summary.
    const waitGoLive = pick.waiting.length ? { byDay: byDayText(pick.waiting.map((w) => w.plannedDay)), leads: pick.waiting.map((w) => `${w.person} (${w.fund})`) } : null;
    const first = claim[0]?.first_pushed_at ?? (planned.length ? now : null);
    await release({
      pushed_count: planned.length,
      first_pushed_at: first,
      last_pushed_at: pushedNow > 0 ? new Date().toISOString() : undefined,
      pushed_by: by,
      result: { ...numbers, perCampaign, byDay: byDayText(planned.map((m) => m.planned_send_day!)), plannedByDay: pick.plannedByDay, waitGoLiveByDay: waitGoLive?.byDay ?? null },
    });
    return stamp(pushCell(numbers, accepted), {
      ...numbers,
      perCampaign,
      weekPushed: planned.length,
      byDay: byDayText(planned.map((m) => m.planned_send_day!)),
      plannedByDay: pick.plannedByDay,
      waitGoLiveByDay: waitGoLive?.byDay ?? null,
      waitGoLiveLeads: waitGoLive?.leads ?? [],
    });
  } catch (err) {
    await release({});
    throw err;
  }
}

/** Step 18: Instantly's lead count per campaign against step 5's count plus what Rupert pushed since. */
async function landedStep(ctx: Context, stored: Record<string, StepResult>): Promise<StepResult> {
  if (!isInstantlyConfigured()) return stamp({ state: "watch", value: "Unknown", detail: "Instantly is not configured here, so its leads couldn't be read." });
  // Step 5's per-campaign numbers: Instantly's count then, and Rupert's record then.
  const before = (stored[stepKey(5)]?.data as { campaigns?: { id: string; inInstantly: number | null; rupert: number }[] } | undefined)?.campaigns ?? [];
  const step17 = (stored[stepKey(17)]?.data as { perCampaign?: Record<string, number> } | undefined)?.perCampaign ?? {};
  const messages = await ctx.messages();
  const campaigns: LandedCampaign[] = [];
  for (const id of ctx.campaignIds) {
    const label = ctx.labels.get(id) ?? "Campaign";
    const then = before.find((c) => c.id === id);
    const nowRecord = rupertRecord(messages, ctx, id);
    const { counts, error } = await countLeads(id);
    // Expected: what Instantly had at step 5, plus everything Rupert pushed to it since (this push included).
    const expected = (then?.inInstantly ?? nowRecord.pushed) + (nowRecord.pushed - (then?.rupert ?? nowRecord.pushed));
    campaigns.push({ label, expected, actual: counts?.total ?? null, error, pushedByStep17: step17[label] ?? 0 });
  }
  return stamp(landedCell(campaigns), { campaigns });
}

// ---------------------------------------------------------------------------
// Step 19: the summary

async function buildSummary(supabase: ServiceClient, weekStart: string, flow: FlowState, clients: ScopeClient[], updated: boolean, scopeRows: ScopeRow[] = []) {
  const reasons = new Map(scopeRows.map((r) => [r.id, r.status.reason]));
  const [results, week] = await Promise.all([loadClientResults(supabase, weekStart), loadWeek(supabase, weekStart)]);
  const acceptedAll = week.ok ? acceptedOf(week.value.results) : {};
  const rows: SummaryClient[] = clients.map((c) => {
    const r = results.get(c.id) ?? {};
    const watches: string[] = [];
    for (const { n } of GUIDED_STEPS.filter((st) => stepOrder(st.n) >= stepOrder(3) && stepOrder(st.n) <= stepOrder(16))) {
      const res = r[stepKey(n)];
      // An accepted shortfall is named once, on its own line, not as a watch per step.
      if (isAcceptedCell(res)) continue;
      if (isAvailable(n) && flow.confirmed[n] && (res?.state === "watch" || (res?.state === "problem" && ALERT_ONLY_STEPS.has(n)))) watches.push(`${stepTitle(n)}: ${res.detail}`);
    }
    const acc = acceptedAll[c.id];
    const short = Number((r[stepKey(6)]?.data as Required | undefined)?.shortfall ?? 0);
    const final = r[stepKey(11)]?.data as (FinalRow & { notReached?: FundNotReached[] }) | undefined;
    const push = r[stepKey(17)]?.data as { weekPushed?: number; byDay?: string; waitGoLive?: number; waitGoLiveByDay?: string | null } | undefined;
    return {
      pushed: flow.confirmed[17] || push ? (push?.weekPushed ?? null) : null,
      pushedByDay: push?.byDay ?? null,
      company: c.company,
      held: flow.held.includes(c.id),
      outReason: flow.held.includes(c.id) ? (reasons.get(c.id) ?? null) : null,
      waitGoLive: push?.waitGoLive ?? null,
      waitGoLiveByDay: push?.waitGoLiveByDay ?? null,
      sendingDays: String((r[stepKey(3)]?.data as { label?: string } | undefined)?.label ?? "–"),
      prep: final && typeof final.ready === "number" ? final : null,
      notReached: final?.notReached ?? [],
      watches,
      accepted: acc && short > 0 ? { short, reason: acc.reason } : null,
    };
  });
  return summaryEmail({ weekStart, clients: rows, portalUrl: PORTAL_URL, pushAvailable: isAvailable(17), updated });
}

// ---------------------------------------------------------------------------
// The page's view

export async function loadGuidedView(supabase: ServiceClient, weekStart: string) {
  const [week, results, leads, busy, night, thisWeek] = await Promise.all([
    loadWeek(supabase, weekStart),
    loadClientResults(supabase, weekStart),
    loadLeads(supabase, weekStart),
    readinessRunInProgress(supabase),
    nightlyGate(supabase),
    // War Room → This Week's choices for these days: step 3 shows them, set and locked (they win over step 3's).
    thisWeekChoices(supabase, weekStart),
  ]);
  // The week's scope: every client sending at least one day; the flow counts the others as held (read only).
  const scoped = await weekScopeOf(supabase, weekStart, week.ok ? week.value : { results: {}, flow: asFlow(null) });
  const scope = scoped.scope;
  const errors = [week.ok ? null : week.error, scope.error, scope.note, leads.error].filter((e): e is string => Boolean(e));
  const flow = scoped.flow;
  const states: Record<number, CellState> = {};
  const clientStates: Record<number, ClientStates> = {};
  for (const { n } of GUIDED_STEPS) {
    clientStates[n] = n === 1 || n === 19 ? {} : statesFor(results, scope.clients, n);
    states[n] = worstState(clientStates[n], flow.held);
  }
  // Step 17's preview (what would be pushed, per client), while it can run and hasn't.
  const pushPreview: Record<string, { limit: number; already: number; leads: PushPreviewLead[]; waiting?: PushPreviewLead[]; failedRecheck?: string[]; error?: string }> = {};
  if (canRun(flow, 17).ok && !flow.ran[17]) {
    const choices = week.ok ? await planChoices(supabase, weekStart, week.value) : thisWeek;
    for (const client of scope.clients.filter((c) => !flow.held.includes(c.id))) {
      try {
        const pick = await weekSelection(supabase, contextFor(supabase, client, weekStart, Date.now(), choices[client.id]), results.get(client.id) ?? {});
        pushPreview[client.id] = { limit: pick.limit, already: pick.already, leads: pick.preview, waiting: pick.waiting, failedRecheck: pick.failedRecheck };
      } catch (err) {
        pushPreview[client.id] = { limit: 0, already: 0, leads: [], error: err instanceof Error ? err.message : String(err) };
      }
    }
  }
  // Each lead's fund domain: its security gateway (cached MX, flag only) and whether it refuses our senders.
  const leadDomains = Array.from(new Set(leads.leads.flatMap((l) => [l.email, l.replacement?.email ?? ""]).map((e) => domainOf(e ?? "")).filter(Boolean)));
  const firm = await loadBlockedDomains(supabase);
  const servers = await cachedMailServers(supabase, [...leadDomains, ...Array.from(firm.blocked)]).catch(() => new Map());
  const gateways: Record<string, string> = {};
  for (const [domain, server] of Array.from(servers)) if (server.gateway) gateways[domain] = server.gateway;
  const blockedList = Array.from(firm.blocks.values())
    .filter((b) => b.blocked)
    .map((b) => ({ domain: b.domain, bounces: b.bounces.length }))
    .sort((a, b) => b.bounces - a.bounces || a.domain.localeCompare(b.domain));
  return {
    weekStart,
    flow,
    pushPreview,
    /** Fund domains: security gateway by domain (flag only), and the domains that refuse our senders (every client) with their bounce counts. */
    mail: { gateways, blocked: blockedList },
    weekResults: week.ok ? week.value.results : {},
    /** War Room → This Week's choices for the week (client id → day → sending): they win over step 3's. */
    thisWeek,
    /** Live clients; `held`: not in this week (not sending, or held out in a week stored before). */
    clients: scope.clients.map((c) => ({ id: c.id, company: c.company, startDay: s(c.campaign.send_start_day), held: flow.held.includes(c.id) })),
    /** Step 2: every non-archived client, sending this week or not and why. */
    scopeRows: scoped.rows,
    /** Step 3's clients: those sending by everything but step 3's own choices (one it turned off for the week stays, so it can be turned back on). */
    step3Clients: scoped.scope.clients.filter((c) => !scoped.flowBeforeStep3.held.includes(c.id)).map((c) => c.id),
    results: Object.fromEntries(scope.clients.map((c) => [c.id, results.get(c.id) ?? {}])) as Record<string, Record<string, StepResult>>,
    // The page doesn't need the held web steps.
    leads: leads.leads.map((l): LeadRow => ({ clientId: l.clientId, messageId: l.messageId, position: l.position, person: l.person, fund: l.fund, email: l.email, verifiedBefore: l.verifiedBefore, verifiedAt: l.verifiedAt, webState: l.webState, hunterState: l.hunterState, swapState: l.swapState, reason: l.reason, how: l.how, replacement: l.replacement, cost: l.cost, updatedAt: l.updatedAt, kind: l.kind, replacesMessageId: l.replacesMessageId })),
    /** Per client: To add, spares, the target and whether Replacements found the pipeline empty (the page's counts). */
    prep: Object.fromEntries(
      scope.clients.map((c) => {
        const t = targetFor(results.get(c.id));
        return [c.id, { ...t, exhausted: Boolean((week.ok ? exhaustedOf(week.value) : {})[c.id]) }];
      }),
    ) as Record<string, { toAdd: number; spares: number; target: number; exhausted: boolean }>,
    clientStates,
    states,
    lock: busy ? { job: busy.job, startedAt: busy.started_at } : null,
    /** The nightly check's window: lead steps and chunks wait until `retryAt`. */
    nightly: night,
    /** Where step 19's summary goes (ADMIN_NOTIFY_EMAIL). */
    adminTo: adminAddresses(),
    errors,
  };
}

export type GuidedView = Awaited<ReturnType<typeof loadGuidedView>>;
