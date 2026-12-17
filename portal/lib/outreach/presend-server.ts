import "server-only";
import { callClaudeAgent, isClaudeConfigured, webSearchTool, type ClaudeUsage } from "@/lib/anthropic";
import { isHunterConfigured, verifyEmail } from "@/lib/hunter";
import { loadDecisions } from "@/lib/match/corrections-server";
import { selectAll } from "@/lib/match/db-server";
import {
  addCost,
  CLAUDE_USD_PER_MTOK_IN,
  CLAUDE_USD_PER_MTOK_OUT,
  emailKey,
  finalStatus,
  safeUrl,
  USD_PER_SEARCH,
  ZERO_COST,
  type CheckCost,
  type CheckSteps,
  type Evidence,
  type MailboxStep,
} from "@/lib/match/verify";
import { promptSystem, type ActivePrompt } from "@/lib/prompts";
import { loadPrompt } from "@/lib/prompts-server";
import { emailsPerContact } from "@/lib/outreach/campaign";
import { emailsHash } from "@/lib/outreach/core";
import { loadOutreachMessages, type OutreachMessageView } from "@/lib/outreach/core-server";
import {
  asLiveSettings,
  capForWeek,
  paceWeekOf,
  dripQueue,
  newInvestorRoom,
} from "@/lib/outreach/live";
import {
  DELIVERED_AFTER_MS,
  presendVerdict,
  pushInstant,
  spareFor,
  stepsVerdict,
  targetSendDay,
  heldPassFailure,
  walkQueue,
  webStageDecision,
  afterWebSearch,
  afterHunter,
  swapStageDecision,
  hunterStageGate,
  type DeliveryProof,
  type StoredCheck,
} from "@/lib/outreach/presend";
import { isTestPilot } from "@/lib/outreach/live-server";
import { loadSendDays } from "@/lib/outreach/sending-days-server";
import { applyAddressCorrections, hunterAddress, recoverBounce, saveAddressCorrection } from "@/lib/outreach/bounce-server";
import { domainOf, needsRecovery, validButFormatDiffers } from "@/lib/outreach/bounce";
import { blockedFor } from "@/lib/outreach/firm-block";
import { enforceBlock, loadBlockedDomains, setDomainAside } from "@/lib/outreach/firm-block-server";
import { noteMailServers } from "@/lib/outreach/mail-server-server";
import { PORTAL_URL } from "@/lib/portal-url";
import type { createServiceClient } from "@/lib/supabase/admin";

// The nightly pre-send check (rules in presend.ts). For each campaign with
// leads in Instantly: works out the contacts the next morning's push will add,
// checks the ones not already settled, replaces a contact that fails with the
// next person at the same fund, and records each verdict on the contact row
// (send_check), which the push reads. Then emails Rupert a summary.

type ServiceClient = ReturnType<typeof createServiceClient>;
type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const WEB_MAX_SEARCHES = 4;
const CONCURRENCY = 8;
/** Stop starting new checks after this long, so the function finishes; the 5am run picks up the rest. */
const TIME_BUDGET_MS = 230_000;
const REPLACEMENT_TRIES = 3;

export type ContactOutcome = {
  fund: string;
  person: string;
  email: string;
  pass: boolean;
  reason: string;
  /** How it was settled: reused proof, or a new check this run. */
  how: "reused" | "web" | "hunter";
  replacedBy?: string;
  replacement?: boolean;
};

export type CampaignOutcome = {
  clientId: string;
  company: string;
  day: string;
  room: number;
  ready: number;
  outcomes: ContactOutcome[];
  cost: CheckCost;
  errors: string[];
  outOfTime: boolean;
};

// ---------------------------------------------------------------------------
// Stored checks and delivery proof

type CheckRow = StoredCheck & { firm_id: string; email_key: string; email: string; cost: CheckCost | null };

async function loadChecks(supabase: ServiceClient, firmIds: string[]): Promise<Result<Map<string, CheckRow>>> {
  const out = new Map<string, CheckRow>();
  for (let i = 0; i < firmIds.length; i += 200) {
    const rows = await selectAll<Record<string, unknown>>((from, to) =>
      supabase
        .from("contact_checks")
        .select("firm_id, email_key, email, status, steps, checked_at, had_error, cost")
        .in("firm_id", firmIds.slice(i, i + 200))
        .range(from, to),
    );
    if (!rows.ok) return { ok: false, error: rows.error };
    for (const row of rows.rows) {
      const check: CheckRow = {
        firm_id: String(row.firm_id),
        email_key: String(row.email_key),
        email: String(row.email ?? ""),
        status: row.status ? String(row.status) : null,
        steps: (row.steps ?? {}) as CheckSteps,
        checked_at: row.checked_at ? String(row.checked_at) : null,
        had_error: Boolean(row.had_error),
        cost: (row.cost ?? null) as CheckCost | null,
      };
      // Keyed by fund and the address checked (a corrected address is checked under its original key).
      out.set(`${check.firm_id}|${emailKey(check.email || check.email_key)}`, check);
    }
  }
  return { ok: true, value: out };
}

async function loadDelivery(supabase: ServiceClient, emails: string[]): Promise<Result<Map<string, DeliveryProof>>> {
  const out = new Map<string, DeliveryProof>();
  const keys = Array.from(new Set(emails.map(emailKey).filter(Boolean)));
  for (let i = 0; i < keys.length; i += 200) {
    const { data, error } = await supabase
      .from("contact_delivery")
      .select("email_key, last_sent_at, delivered_at, replied_at, bounced_at")
      .in("email_key", keys.slice(i, i + 200));
    if (error) return { ok: false, error: error.message };
    for (const row of data ?? []) {
      out.set(String(row.email_key), {
        last_sent_at: row.last_sent_at ? String(row.last_sent_at) : null,
        delivered_at: row.delivered_at ? String(row.delivered_at) : null,
        replied_at: row.replied_at ? String(row.replied_at) : null,
        bounced_at: row.bounced_at ? String(row.bounced_at) : null,
      });
    }
  }
  return { ok: true, value: out };
}

/**
 * From the Instantly webhook, real sends only (never a test run's redirected
 * address): sent, replied and bounced per address, shared by every client.
 */
export async function recordDeliveryEvent(
  supabase: ServiceClient,
  input: { email: string; firmId: string; eventType: string; at: string; bounceType?: string | null; bounceReason?: string | null },
) {
  const key = emailKey(input.email);
  if (!key) return;
  const column =
    input.eventType === "email_sent"
      ? "last_sent_at"
      : input.eventType === "reply_received"
        ? "replied_at"
        : input.eventType === "email_bounced"
          ? "bounced_at"
          : null;
  if (!column) return;
  const row: Record<string, string | null> = { email_key: key, firm_id: input.firmId, [column]: input.at, updated_at: new Date().toISOString() };
  // A bounce keeps Instantly's type and reason (supabase/bounce_firm_block.sql); until those columns
  // exist the write is retried without them.
  const why = column === "bounced_at" ? { bounce_type: input.bounceType?.trim().slice(0, 40) || null, bounce_reason: input.bounceReason?.trim().slice(0, 300) || null } : null;
  let { error } = await supabase.from("contact_delivery").upsert(why ? { ...row, ...why } : row, { onConflict: "email_key" });
  if (error && why && /bounce_(type|reason)/.test(error.message)) ({ error } = await supabase.from("contact_delivery").upsert(row, { onConflict: "email_key" }));
  if (error) console.error(`Delivery not recorded for ${key}: ${error.message}`);
}

/** Sent more than 72 hours ago and not bounced since: delivered. */
async function markDelivered(supabase: ServiceClient, now: number) {
  const cutoff = new Date(now - DELIVERED_AFTER_MS).toISOString();
  const { data, error } = await supabase
    .from("contact_delivery")
    .select("email_key, last_sent_at, delivered_at, bounced_at")
    .not("last_sent_at", "is", null)
    .lte("last_sent_at", cutoff)
    .limit(5000);
  if (error) return { marked: 0, error: error.message };
  let marked = 0;
  for (const row of data ?? []) {
    const sent = Date.parse(String(row.last_sent_at));
    const bounced = row.bounced_at ? Date.parse(String(row.bounced_at)) : NaN;
    const delivered = row.delivered_at ? Date.parse(String(row.delivered_at)) : NaN;
    if (Number.isFinite(bounced) && bounced >= sent) continue;
    if (Number.isFinite(delivered) && delivered >= sent) continue;
    const { error: saveError } = await supabase
      .from("contact_delivery")
      .update({ delivered_at: row.last_sent_at, updated_at: new Date().toISOString() })
      .eq("email_key", row.email_key);
    if (!saveError) marked += 1;
  }
  return { marked, error: null };
}

// ---------------------------------------------------------------------------
// The checks

const PRESEND_TOOL = {
  name: "report_presend",
  description: "Report whether this exact address belongs to this person, whether they are still at the fund, and the firm's address format.",
  input_schema: {
    type: "object",
    properties: {
      email_evidence: { type: "string", enum: ["exact", "none"], description: "exact: a page you found shows this exact address for this person." },
      email_evidence_url: { type: "string", description: "Only for exact: the page that shows it." },
      at_firm: { type: "string", enum: ["confirmed", "role_changed", "left_firm", "not_found"] },
      current_title: { type: "string" },
      new_firm: { type: "string", description: "Only for left_firm." },
      new_firm_website: { type: "string", description: "Only for left_firm." },
      new_title: { type: "string", description: "Only for left_firm." },
      domain_pattern: { type: "string", enum: ["matches", "differs", "unknown"] },
      pattern_example: { type: "string", description: "The domain's format, for example first.last@" },
      summary: { type: "string" },
      evidence: {
        type: "array",
        items: { type: "object", properties: { url: { type: "string" }, note: { type: "string" } }, required: ["url", "note"] },
      },
    },
    required: ["email_evidence", "at_firm", "domain_pattern", "summary", "evidence"],
  },
};

const clip = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

function usageCost(usage: ClaudeUsage): Partial<CheckCost> {
  return {
    usd:
      (usage.inputTokens * CLAUDE_USD_PER_MTOK_IN) / 1_000_000 +
      (usage.outputTokens * CLAUDE_USD_PER_MTOK_OUT) / 1_000_000 +
      usage.webSearches * USD_PER_SEARCH,
    searches: usage.webSearches,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
  };
}

function evidenceOf(value: unknown): Evidence[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      const record = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
      return { url: safeUrl(record.url), note: clip(record.note, 200) };
    })
    .filter((item) => item.url)
    .slice(0, 4);
}

async function webStep(message: OutreachMessageView, prompt: ActivePrompt) {
  const domain = message.person.email.split("@")[1] ?? "";
  const result = await callClaudeAgent<Record<string, unknown>>({
    system: promptSystem(prompt),
    content: [
      {
        type: "text",
        text: [
          `Person: ${message.person.name}`,
          `Email address to check: ${message.person.email}`,
          `Title in our database: ${message.person.title || "(none)"}`,
          `Fund: ${message.fund_name}`,
          `Email domain: ${domain}`,
        ].join("\n"),
      },
    ],
    tool: PRESEND_TOOL,
    serverTools: [webSearchTool(WEB_MAX_SEARCHES)],
    requireServerTools: true,
    maxTokens: 2000,
    timeoutMs: 120_000,
  });
  const cost = usageCost(result.usage);
  if (!result.ok) return { ok: false as const, error: result.reason, cost };
  const input = result.input;
  const atFirm = String(input.at_firm ?? "");
  if (!["confirmed", "role_changed", "left_firm", "not_found"].includes(atFirm)) {
    return { ok: false as const, error: "Claude returned an unreadable answer.", cost };
  }
  const evidence = evidenceOf(input.evidence);
  const exactUrl = safeUrl(input.email_evidence_url);
  // "Exact" needs a page we can show.
  const exact = input.email_evidence === "exact" && Boolean(exactUrl || evidence.length);
  const left = atFirm === "left_firm";
  const steps: CheckSteps = {
    role: {
      result: atFirm as "confirmed" | "role_changed" | "left_firm" | "not_found",
      currentTitle: clip(input.current_title, 200),
      newFirm: left ? clip(input.new_firm, 200) : "",
      newFirmWebsite: left ? safeUrl(input.new_firm_website) : "",
      newTitle: left ? clip(input.new_title, 200) : "",
      summary: clip(input.summary, 400),
      evidence,
      promptVersion: prompt.version,
    },
    public: {
      result: exact ? "found" : "not_found",
      summary: exact ? "A page shows this exact address for this person." : "No page found showing this exact address.",
      evidence: exact ? (exactUrl ? [{ url: exactUrl, note: "Shows this address" }] : evidence.slice(0, 1)) : [],
    },
    pattern: {
      result: (["matches", "differs", "unknown"].includes(String(input.domain_pattern)) ? input.domain_pattern : "unknown") as "matches" | "differs" | "unknown",
      pattern: clip(input.pattern_example, 60),
    },
  };
  return { ok: true as const, steps, cost };
}

async function mailboxStep(email: string): Promise<{ step: MailboxStep; hunter: number } | { error: string }> {
  if (!isHunterConfigured()) return { error: "Hunter is not set up (HUNTER_API_KEY)." };
  const verified = await verifyEmail(email);
  if (!verified.ok) return { error: verified.reason };
  const details = verified.value.details;
  return { step: { result: verified.value.status, score: verified.value.score, summary: `Hunter: ${verified.value.status}.`, suggestedEmail: "", ...(details ? { details } : {}) }, hunter: 1 };
}

type Checked = { pass: boolean; reason: string; how: ContactOutcome["how"]; cost: Partial<CheckCost>; error?: string };

/** Settles one contact: reused proof, else the web search, then Hunter if needed. Saves a new check for every client. */
async function settle(
  supabase: ServiceClient,
  message: OutreachMessageView,
  ctx: { checks: Map<string, CheckRow>; delivery: Map<string, DeliveryProof>; decisions: Map<string, { decision: "keep" | "remove" }>; prompt: ActivePrompt | null; now: number; clientId: string },
): Promise<Checked> {
  const email = message.person.email.trim();
  const key = `${message.firm_id}|${emailKey(email)}`;
  const stored = ctx.checks.get(key) ?? null;
  const verdict = presendVerdict({
    delivery: ctx.delivery.get(emailKey(email)) ?? null,
    check: stored,
    decision: ctx.decisions.get(message.person_key)?.decision ?? null,
    now: ctx.now,
  });
  if (verdict.kind === "pass") return { pass: true, reason: verdict.reason, how: "reused", cost: {} };
  if (verdict.kind === "fail") return { pass: false, reason: verdict.reason, how: "reused", cost: {} };
  if (verdict.kind === "lookup") return lookupInFirmFormat(supabase, message, stored?.steps ?? {}, {}, ctx.clientId);
  if (!ctx.prompt) return { pass: false, reason: "Not checked: the web search isn't available.", how: "web", cost: {}, error: "Claude is not set up." };

  const web = await webStep(message, ctx.prompt);
  if (!web.ok) return { pass: false, reason: `Not checked: ${web.error}`, how: "web", cost: web.cost, error: web.error };
  const steps: CheckSteps = { ...web.steps };
  let cost: CheckCost = addCost({ ...ZERO_COST }, web.cost);
  let how: ContactOutcome["how"] = "web";
  let error: string | undefined;
  if (!stepsVerdict(steps)) {
    const reused = verdict.reuseMailbox ? stored?.steps.mailbox : undefined;
    if (reused) steps.mailbox = reused;
    else {
      const mailbox = await mailboxStep(email);
      if ("error" in mailbox) error = mailbox.error;
      else {
        steps.mailbox = mailbox.step;
        cost = addCost(cost, { hunter: mailbox.hunter });
      }
    }
    how = "hunter";
  }
  const settled = stepsVerdict(steps);
  const status = finalStatus(steps);
  const { error: saveError } = await supabase.from("contact_checks").upsert(
    {
      firm_id: message.firm_id,
      email_key: stored?.email_key ?? emailKey(email),
      email,
      status,
      steps,
      suggestion: null,
      cost: { ...cost, pipeline: 3 },
      had_error: Boolean(error),
      checked_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    { onConflict: "firm_id,email_key" },
  );
  if (saveError) console.error(`Pre-send check not saved for ${email}: ${saveError.message}`);
  if (!settled) return { pass: false, reason: error ? `Not confirmed: ${error}` : "Not confirmed.", how, cost, error };
  if (!settled.pass && validButFormatDiffers(steps)) return lookupInFirmFormat(supabase, message, steps, cost, ctx.clientId);
  return { pass: settled.pass, reason: settled.reason, how, cost };
}

/**
 * Hunter rated the mailbox valid, but the firm's other addresses use a different format: Hunter's
 * lookup for this person at the fund's domain. A different address Hunter rates valid is used (the
 * contact's address and the fund database are corrected, for every client); otherwise it fails,
 * and the next contact at the fund takes its place.
 */
async function lookupInFirmFormat(
  supabase: ServiceClient,
  message: OutreachMessageView,
  steps: CheckSteps,
  cost: Partial<CheckCost>,
  clientId: string,
): Promise<Checked> {
  const found = await hunterAddress(message.person);
  const spent = addCost(addCost({ ...ZERO_COST }, cost), { hunter: found.email ? 2 : 1 });
  if (!found.email) {
    return { pass: false, reason: `${stepsVerdict(steps)?.reason ?? "Not confirmed."} ${found.note}`, how: "hunter", cost: spent };
  }
  const { data: proof } = await supabase.from("contact_delivery").select("bounced_at").eq("email_key", emailKey(found.email)).maybeSingle();
  if (proof?.bounced_at) {
    return { pass: false, reason: `${stepsVerdict(steps)?.reason ?? "Not confirmed."} Hunter's lookup suggested ${found.email}, which bounced before.`, how: "hunter", cost: spent };
  }
  const old = message.person.email.trim();
  const { error } = await supabase
    .from("outreach_messages")
    .update({ person: { ...message.person, email: found.email } })
    .eq("id", message.id);
  if (error) return { pass: false, reason: `Not confirmed: ${error.message}`, how: "hunter", cost: spent, error: error.message };
  message.person = { ...message.person, email: found.email };
  await saveAddressCorrection(supabase, {
    firmId: message.firm_id,
    oldEmail: old,
    newEmail: found.email,
    fund: message.fund_name,
    person: message.person.name,
    note: `Pre-send check: ${old} didn't follow the firm's format; ${found.note}`,
    clientId,
  }).catch(() => 0);
  return { pass: true, reason: `Hunter: ${old} didn't follow the firm's format; ${found.note}`, how: "hunter", cost: spent };
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        out[index] = await fn(items[index]);
      }
    }),
  );
  return out;
}

// ---------------------------------------------------------------------------
// One campaign

function writtenFor(message: OutreachMessageView) {
  return message.emails.some((e) => e.body.trim()) && !message.emails.some((e) => /\{\{[^}]*\}\}/.test(`${e.subject}\n${e.body}`));
}

async function saveVerdict(supabase: ServiceClient, id: string, pass: boolean, note: string) {
  return supabase
    .from("outreach_messages")
    .update({ send_check: pass ? "pass" : "fail", send_check_at: new Date().toISOString(), send_check_note: note.slice(0, 500) })
    .eq("id", id);
}

/**
 * A contact that failed: moved out of the campaign (to reserve, marked
 * failed), and the next unchecked reserve at the same fund that passes takes
 * its place, with the same group copy already written for that person.
 */
async function replace(
  supabase: ServiceClient,
  failed: OutreachMessageView,
  messages: OutreachMessageView[],
  check: (m: OutreachMessageView) => Promise<Checked>,
  outcomes: ContactOutcome[],
  costs: Partial<CheckCost>[],
  taken: Set<string>,
  /** Domains that refuse our senders (firm-block.ts), any client: never Swapped into. */
  blocked: ReadonlySet<string> = new Set(),
): Promise<string | null> {
  await supabase.from("outreach_messages").update({ slot: "reserve" }).eq("id", failed.id);
  // The failed contact's own domain refuses our senders: no Swap there, the fund is set aside (every client).
  const failedDomain = domainOf(failed.person.email);
  if (blocked.has(failedDomain)) {
    await setDomainAside(supabase, failedDomain);
    return null;
  }
  const reserves = messages
    .filter((m) => m.firm_id === failed.firm_id && m.slot === "reserve" && m.id !== failed.id && m.send_check !== "fail" && !m.pushed_at && writtenFor(m) && !blocked.has(domainOf(m.person.email)))
    .sort((a, b) => a.position - b.position)
    .slice(0, REPLACEMENT_TRIES);
  for (const reserve of reserves) {
    if (taken.has(reserve.id)) continue;
    taken.add(reserve.id);
    const result = await check(reserve);
    costs.push(result.cost);
    await saveVerdict(supabase, reserve.id, result.pass, result.reason);
    if (!result.pass) {
      outcomes.push({ fund: reserve.fund_name, person: reserve.person.name, email: reserve.person.email, pass: false, reason: result.reason, how: result.how, replacement: true });
      continue;
    }
    // The replacement takes the failed contact's place in the fund's order.
    const swapped = await supabase
      .from("outreach_messages")
      .update({
        slot: "active",
        position: failed.position,
        status: "approved",
        approved_by: `Swapped for ${failed.person.name} (pre-send check)`,
        approved_at: new Date().toISOString(),
        approved_hash: emailsHash(reserve.emails),
        replaces_message_id: failed.id,
      })
      .eq("id", reserve.id)
      // Only if it is still a reserve: two runs at once never take the same contact.
      .eq("slot", "reserve")
      .select("id");
    if (swapped.error || !swapped.data?.length) return null;
    await supabase.from("outreach_messages").update({ position: reserve.position }).eq("id", failed.id);
    outcomes.push({ fund: reserve.fund_name, person: reserve.person.name, email: reserve.person.email, pass: true, reason: result.reason, how: result.how, replacement: true });
    return reserve.person.name;
  }
  return null;
}

async function checkCampaign(
  supabase: ServiceClient,
  row: Record<string, unknown>,
  prompt: ActivePrompt | null,
  started: number,
  now: number,
  /** Weekly Readiness only (checkPresendAhead): check the first `room` contacts in line (plus spares) as of `day`'s push, instead of the next send day's room. Absent: the nightly behaviour, unchanged. */
  ahead?: { day: string; room: number; budgetMs?: number },
): Promise<CampaignOutcome> {
  // How long new checks may start for: the nightly budget, or less when Weekly Readiness has less time left.
  const budget = Math.min(TIME_BUDGET_MS, ahead?.budgetMs ?? TIME_BUDGET_MS);
  const clientId = String(row.client_id);
  const settings = asLiveSettings(row.settings);
  const tz = settings.timezone;
  const day = ahead ? ahead.day : targetSendDay(now, tz);
  const { data: client } = await supabase.from("clients").select("company_name").eq("id", clientId).maybeSingle();
  const outcome: CampaignOutcome = {
    clientId,
    company: String(client?.company_name ?? clientId),
    day,
    room: 0,
    ready: 0,
    outcomes: [],
    cost: { ...ZERO_COST },
    errors: [],
    outOfTime: false,
  };
  const decisions = await loadDecisions(supabase, clientId);
  const decisionMap = decisions.ok ? decisions.value : new Map();
  const costs: Partial<CheckCost>[] = [];
  // Contacts whose check couldn't run this time: not tried again in this run.
  const skipped = new Set<string>();
  // Replacements at one fund run one after another, so two never take the same reserve.
  const fundLocks = new Map<string, Promise<unknown>>();
  const taken = new Set<string>();

  // Corrected addresses in the fund database go into this client's unsent contacts first.
  await applyAddressCorrections(supabase, { clientId }).catch((err) => outcome.errors.push(`Corrections: ${err instanceof Error ? err.message : String(err)}`));

  // Bounces not handled yet (the right-away run didn't start or died): handle them first.
  if (!settings.redirect_to_test_inbox) outcome.errors.push(...(await recoverPendingBounces(supabase, clientId, { retryStale: true })));

  // The Soft Launch counts Send Days (CEO, 2026-12-10): the client's holds, read once for every round.
  const holds = await loadSendDays(supabase, clientId, { ...row, settings }, now);
  // Fund domains that refuse our senders, shared by every client (firm-block.ts): read once, fresh.
  const firm = await loadBlockedDomains(supabase, { fresh: true });
  if (firm.error) outcome.errors.push(firm.error);
  const blocked = firm.blocked;
  for (let round = 0; round < 4; round += 1) {
    const loaded = await loadOutreachMessages(supabase, clientId);
    if (!loaded.ok) {
      outcome.errors.push(loaded.error);
      break;
    }
    const messages = loaded.value;
    const week = paceWeekOf(row, settings, day, holds);
    const room = ahead ? Math.max(0, ahead.room) : newInvestorRoom(messages, day, settings, capForWeek(settings, week), emailsPerContact(messages) - 1, row.send_start_day ? String(row.send_start_day) : null);
    const pushed = messages.filter((m) => m.pushed_at).length;
    const redirect = settings.redirect_to_test_inbox;
    outcome.room = redirect && settings.contact_limit > 0 ? Math.max(0, Math.min(room, settings.contact_limit - pushed)) : room;
    const queue = dripQueue(messages, {
      delayDays: settings.wave2_delay_days,
      releasedEarly: Boolean(row.wave2_pushed_at),
      limit: 0,
      now: pushInstant(day),
    });
    const want = outcome.room + spareFor(outcome.room);
    // Walk the queue in order: passed ones count; unchecked ones are checked, up to what the day needs plus spares.
    const walk = walkQueue(queue, want, skipped);
    // Passed ones not pushed yet get only the cheap re-check (a pass can be days old): the address
    // bounced since (shared proof, any client) or Rupert removed it. Those fail and are Swapped like
    // a fresh fail; the rest stand, with no new search.
    const heldFails = new Map<string, string>();
    if (walk.passed.length > 0) {
      const proof = await loadDelivery(supabase, walk.passed.map((m) => m.person.email));
      if (!proof.ok) outcome.errors.push(proof.error);
      else {
        for (const m of walk.passed) {
          const reason = heldPassFailure({ delivery: proof.value.get(emailKey(m.person.email)) ?? null, decision: decisionMap.get(m.person_key)?.decision ?? null, now }) ?? blockedFor(m.person.email, blocked);
          if (reason) heldFails.set(m.id, reason);
        }
      }
    }
    // Held passes that now fail go first and are never dropped for time: left as a pass they would be pushed.
    const heldToFail = walk.passed.filter((m) => heldFails.has(m.id));
    outcome.ready = Math.min(outcome.room, queue.filter((m) => m.send_check === "pass" && !heldFails.has(m.id)).length);
    if (walk.toCheck.length + heldToFail.length === 0) break;
    const late = Date.now() - started > budget;
    if (late) outcome.outOfTime = true;
    if (late && heldToFail.length === 0) break;
    const toCheck = late ? heldToFail : [...heldToFail, ...walk.toCheck];

    const firmIds = Array.from(new Set(messages.map((m) => m.firm_id)));
    const [checks, delivery] = await Promise.all([loadChecks(supabase, firmIds), loadDelivery(supabase, messages.map((m) => m.person.email))]);
    if (!checks.ok || !delivery.ok) {
      outcome.errors.push(!checks.ok ? checks.error : (delivery as { error: string }).error);
      break;
    }
    const ctx = { checks: checks.value, delivery: delivery.value, decisions: decisionMap, prompt, now, clientId };
    const check = async (m: OutreachMessageView) => blockedCheck(m, blocked) ?? settle(supabase, m, ctx);

    await mapLimit(toCheck, CONCURRENCY, async (m) => {
      const held = heldFails.get(m.id);
      if (!held && Date.now() - started > budget) {
        outcome.outOfTime = true;
        return;
      }
      const result: Checked = held ? { pass: false, reason: held, how: "reused", cost: {} } : await check(m);
      costs.push(result.cost);
      if (result.error) outcome.errors.push(`${m.person.email}: ${result.error}`);
      // A check that couldn't run is left unchecked, so the next run tries again; nothing is sent meanwhile.
      if (result.error && !result.pass && result.reason.startsWith("Not checked")) {
        skipped.add(m.id);
        outcome.outcomes.push({ fund: m.fund_name, person: m.person.name, email: m.person.email, pass: false, reason: result.reason, how: result.how });
        return;
      }
      await saveVerdict(supabase, m.id, result.pass, result.reason);
      const entry: ContactOutcome = { fund: m.fund_name, person: m.person.name, email: m.person.email, pass: result.pass, reason: result.reason, how: result.how };
      if (!result.pass) {
        const turn = (fundLocks.get(m.firm_id) ?? Promise.resolve()).then(() =>
          replace(supabase, m, messages.filter((r) => !taken.has(r.id)), check, outcome.outcomes, costs, taken, blocked),
        );
        fundLocks.set(m.firm_id, turn.catch(() => null));
        const by = await turn;
        if (by) entry.replacedBy = by;
      }
      outcome.outcomes.push(entry);
    });
    if (outcome.outOfTime || outcome.errors.some((e) => /not set up|isn't set up/.test(e))) break;
  }

  // Each checked fund domain's mail server, once per campaign (flag only; never fails a contact; waits at most 5 s).
  await noteMailServers(supabase, outcome.outcomes.map((o) => domainOf(o.email)));

  // Final count of contacts ready for the day.
  const final = await loadOutreachMessages(supabase, clientId);
  if (final.ok) {
    const queue = dripQueue(final.value, {
      delayDays: settings.wave2_delay_days,
      releasedEarly: Boolean(row.wave2_pushed_at),
      limit: 0,
      now: pushInstant(day),
    });
    outcome.ready = Math.min(outcome.room, queue.filter((m) => m.send_check === "pass").length);
  }
  outcome.cost = costs.reduce<CheckCost>((sum, c) => addCost(sum, c), { ...ZERO_COST });
  return outcome;
}


/** A contact at a fund domain that refuses our senders (firm-block.ts, shared by every client): never sent. */
function blockedCheck(m: OutreachMessageView, blocked: ReadonlySet<string>): Checked | null {
  const reason = blockedFor(m.person.email, blocked);
  return reason ? { pass: false, reason, how: "reused", cost: {} } : null;
}

// ---------------------------------------------------------------------------
// A Swap, checked at once

/** Every bounce of the client's not handled yet (bounce-server.ts recoverBounce). Returns errors. */
export async function recoverPendingBounces(supabase: ServiceClient, clientId: string, options: { retryStale?: boolean } = {}): Promise<string[]> {
  const errors: string[] = [];
  const loaded = await loadOutreachMessages(supabase, clientId);
  if (!loaded.ok) return [loaded.error];
  for (const m of loaded.value.filter((x) => needsRecovery(x, options))) {
    await recoverBounce(supabase, clientId, m, loaded.value, m.bounced_at!, options).catch((err) =>
      errors.push(`Bounce ${m.person.email}: ${err instanceof Error ? err.message : String(err)}`),
    );
  }
  return errors;
}

/**
 * Right after a bounce (the webhook kicks this in its own request): the Web & Hunter Check on the
 * client's Swapped-in contacts that aren't checked yet, so they can go out the same day. One that
 * fails is replaced by the next contact at the fund, as in the nightly run.
 */
export async function checkSwaps(supabase: ServiceClient, clientId: string): Promise<{ checked: number; passed: number; errors: string[] }> {
  const errors: string[] = [];
  const loaded = await loadOutreachMessages(supabase, clientId);
  if (!loaded.ok) return { checked: 0, passed: 0, errors: [loaded.error] };
  const messages = loaded.value;
  const swaps = messages.filter((m) => m.slot === "active" && !m.pushed_at && !m.send_check && (m.replaces_message_id || m.bounce?.action === "new_address"));
  if (swaps.length === 0) return { checked: 0, passed: 0, errors };
  let prompt: ActivePrompt | null = null;
  if (isClaudeConfigured()) {
    const p = await loadPrompt(supabase, "verify_presend_check", { purpose: "Pre-send email check" });
    if (p.ok) prompt = p.value;
  }
  const firmIds = Array.from(new Set(swaps.map((m) => m.firm_id)));
  const [checks, delivery, decisions] = await Promise.all([
    loadChecks(supabase, firmIds),
    loadDelivery(supabase, messages.map((m) => m.person.email)),
    loadDecisions(supabase, clientId),
  ]);
  if (!checks.ok || !delivery.ok) return { checked: 0, passed: 0, errors: [!checks.ok ? checks.error : (delivery as { error: string }).error] };
  const ctx = { checks: checks.value, delivery: delivery.value, decisions: decisions.ok ? decisions.value : new Map(), prompt, now: Date.now(), clientId };
  const { blocked, error: blockError } = await loadBlockedDomains(supabase, { fresh: true });
  if (blockError) errors.push(blockError);
  const check = async (m: OutreachMessageView) => blockedCheck(m, blocked) ?? settle(supabase, m, ctx);
  const outcomes: ContactOutcome[] = [];
  const costs: Partial<CheckCost>[] = [];
  const taken = new Set<string>(swaps.map((m) => m.id));
  let passed = 0;
  for (const m of swaps) {
    const result = await check(m);
    costs.push(result.cost);
    // A check that couldn't run or finish (an outage) stays unchecked: the nightly run tries again.
    if (result.error && !result.pass) {
      errors.push(`${m.person.email}: ${result.error}`);
      continue;
    }
    await saveVerdict(supabase, m.id, result.pass, result.reason);
    if (result.pass) passed += 1;
    else if (await replace(supabase, m, messages, check, outcomes, costs, taken, blocked)) passed += 1;
  }
  const cost = costs.reduce<CheckCost>((sum, c) => addCost(sum, c), { ...ZERO_COST });
  if (cost.usd || cost.hunter) console.log(`Swap check ${clientId}: $${cost.usd.toFixed(2)}, ${cost.hunter} Hunter credits, ${outcomes.length} replacement tries`);
  return { checked: swaps.length, passed, errors };
}

// ---------------------------------------------------------------------------
// The run

/**
 * Checks every campaign that is live, has leads in Instantly, or whose
 * client has approved the launch, except paused ones and Test Pilot clients.
 * `clientId`: one campaign only (the admin button). The summary email is sent
 * by presend-report-server.ts: code that runs AI calls never sends email.
 */
export async function checkPresend(
  supabase: ServiceClient,
  options: { clientId?: string; now?: number } = {},
): Promise<{ campaigns: CampaignOutcome[]; delivered: number; error: string | null }> {
  const started = Date.now();
  const now = options.now ?? started;
  const delivered = await markDelivered(supabase, now);
  // The nightly run: every domain that refuses our senders, acted on for every client (unsent contacts
  // set aside, loaded-but-never-sent leads pulled from Instantly). Covers blocks from before this rule.
  if (!options.clientId) {
    const firm = await loadBlockedDomains(supabase, { fresh: true });
    if (firm.blocked.size) {
      const done = await enforceBlock(supabase, firm.blocked);
      if (done.setAside || done.pulled || done.errors.length) console.log(`Firm block: ${done.setAside} set aside, ${done.pulled} pulled from Instantly, ${done.errors.length} errors.`);
    }
  }

  // The evening run: only campaigns Rupert has activated (live), and not paused.
  // A client who approved the launch but isn't activated yet is checked once, when
  // they approve (?client=), and from the admin button, which checks one client
  // whatever its state.
  let query = supabase
    .from("outreach_campaigns")
    .select("client_id, live_at, leads_added_at, launch_requested_at, settings, paused_at, wave2_pushed_at, instantly_campaign_id, send_start_day");
  if (options.clientId) query = query.eq("client_id", options.clientId);
  const { data, error } = await query;
  if (error) return { campaigns: [], delivered: delivered.marked, error: error.message };

  const rows: Record<string, unknown>[] = [];
  for (const row of data ?? []) {
    if (!options.clientId && !row.live_at) continue;
    if (row.paused_at && !options.clientId) continue;
    if (await isTestPilot(supabase, String(row.client_id))) continue;
    rows.push(row as Record<string, unknown>);
  }

  let prompt: ActivePrompt | null = null;
  if (rows.length > 0 && isClaudeConfigured()) {
    const loaded = await loadPrompt(supabase, "verify_presend_check", { purpose: "Pre-send email check" });
    if (loaded.ok) prompt = loaded.value;
  }

  const campaigns: CampaignOutcome[] = [];
  for (const row of rows) campaigns.push(await checkCampaign(supabase, row, prompt, started, now));

  return { campaigns, delivered: delivered.marked, error: delivered.error };
}

/**
 * Weekly Readiness (readiness-server.ts): the same Web & Hunter Check as the nightly run (address
 * corrections, pending bounces, Swaps, the same verdicts saved on each contact), over the first
 * `room` contacts in line as of `day`'s evening push plus spares (spareFor), for one client. It
 * only checks: nothing is pushed to Instantly and no email is sent.
 */
export async function checkPresendAhead(
  supabase: ServiceClient,
  clientId: string,
  options: { day: string; room: number; now?: number; /** At most this long starting new checks (default and cap: the nightly 230 s). */ budgetMs?: number },
): Promise<{ ok: true; value: CampaignOutcome } | { ok: false; error: string }> {
  const { data, error } = await supabase
    .from("outreach_campaigns")
    .select("client_id, live_at, leads_added_at, launch_requested_at, settings, paused_at, wave2_pushed_at, instantly_campaign_id, send_start_day")
    .eq("client_id", clientId)
    .maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "No campaign for this client." };
  if (await isTestPilot(supabase, clientId)) return { ok: false, error: "Test Pilot clients aren't checked." };
  let prompt: ActivePrompt | null = null;
  if (isClaudeConfigured()) {
    const loaded = await loadPrompt(supabase, "verify_presend_check", { purpose: "Pre-send email check" });
    if (loaded.ok) prompt = loaded.value;
  }
  const started = Date.now();
  const outcome = await checkCampaign(supabase, data as Record<string, unknown>, prompt, started, options.now ?? started, { day: options.day, room: options.room, budgetMs: options.budgetMs });
  return { ok: true, value: outcome };
}

// ---------------------------------------------------------------------------
// The summary email

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const dayText = (day: string) =>
  new Intl.DateTimeFormat("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

export function summarySubject(campaigns: CampaignOutcome[]) {
  const failed = campaigns.reduce((n, c) => n + c.outcomes.filter((o) => !o.pass && !o.replacement).length, 0);
  const short = campaigns.filter((c) => c.ready < c.room).length;
  const day = campaigns[0]?.day;
  const flags = [failed ? `${failed} failed` : "", short ? `${plural(short, "campaign")} short` : ""].filter(Boolean).join(", ");
  return `Pre-send check for ${day ? dayText(day) : "the next send"}: ${flags || "all clear"}`;
}

export function summaryText(campaigns: CampaignOutcome[], delivered: number) {
  const parts: string[] = [];
  for (const c of campaigns) {
    const checkedNew = c.outcomes.filter((o) => o.how !== "reused");
    const reused = c.outcomes.filter((o) => o.how === "reused");
    const byWeb = checkedNew.filter((o) => o.pass && o.how === "web").length;
    const byHunter = checkedNew.filter((o) => o.pass && o.how === "hunter").length;
    const failed = c.outcomes.filter((o) => !o.pass);
    const lines = [
      `${c.company}: ${dayText(c.day)}`,
      `${c.ready} of ${c.room} contacts ready to add.${c.ready < c.room ? " The day is short: the rest of the queue didn't pass or wasn't checked." : ""}`,
      `Web & Hunter Check tonight: ${checkedNew.length} (${byWeb} passed on Web, ${byHunter} on Hunter). Reused earlier proof: ${reused.length}.`,
      `Cost: $${c.cost.usd.toFixed(2)}, ${plural(c.cost.searches, "search")}, ${plural(c.cost.hunter, "Hunter credit")}.`,
    ];
    if (failed.length) {
      lines.push("", "Did not pass (not sent):");
      for (const o of failed) {
        lines.push(`- ${o.person} <${o.email}>, ${o.fund}${o.replacement ? " (Swap)" : ""}: ${o.reason}${o.replacedBy ? ` Swapped: ${o.replacedBy}.` : !o.replacement ? " No one else at this fund to Swap in." : ""}`);
      }
    }
    const replacements = c.outcomes.filter((o) => o.replacement && o.pass);
    if (replacements.length) {
      lines.push("", "Swapped in (same fund, same copy):");
      for (const o of replacements) lines.push(`- ${o.person} <${o.email}>, ${o.fund}: ${o.reason}`);
    }
    if (c.outOfTime) lines.push("", "Ran out of time; the 5am run checks the rest before the morning push.");
    if (c.errors.length) lines.push("", "Errors:", ...Array.from(new Set(c.errors)).slice(0, 10).map((e) => `- ${e}`));
    lines.push("", `Open: ${PORTAL_URL}/admin/clients/${c.clientId}/setup`);
    parts.push(lines.join("\n"));
  }
  parts.push(`Addresses newly marked delivered (sent 72+ hours ago, no bounce): ${delivered}.`);
  return parts.join("\n\n---\n\n");
}

// ---------------------------------------------------------------------------
// Weekly Readiness, guided flow: the Web & Hunter Check in three stages
//
// Additive: the nightly run (checkPresend, checkCampaign, settle, replace) is unchanged and still
// runs the whole chain per contact. These run one stage over the leads they are given, reusing the
// same pieces (webStep, mailboxStep, lookupInFirmFormat, saveVerdict, replace, blockedCheck), with
// the decisions in presend.ts (webStageDecision, afterWebSearch, afterHunter) that mirror settle.
// A pass is saved when final (after the web stage, or after Hunter); a fail is only returned, and
// the caller holds it until the Swap stage, which saves it and Swaps exactly as the nightly run does.
// Nothing here pushes to Instantly or sends email.

export type StageLead = {
  messageId: string;
  /** Hunter stage: the web search's steps held from the web stage. */
  webSteps?: CheckSteps | null;
  reuseMailbox?: boolean;
  /** Hunter stage: Hunter's lookup in the firm's format instead of the mailbox check. */
  lookup?: boolean;
  /** Swap stage: why the lead failed. */
  reason?: string | null;
  /** Hunter stage: the address the web check checked (readiness_leads.email). */
  checkedEmail?: string | null;
};

export type StageResult = {
  messageId: string;
  /** pass: saved as a pass. hunter / lookup: on to the Hunter stage. swap: failed, held for the Swap stage. error: couldn't be checked (try again). gone: no longer in line. swapped / out: the Swap stage's outcome. readdress: the address changed since the web check; back to the web check. */
  outcome: "pass" | "hunter" | "lookup" | "swap" | "error" | "gone" | "swapped" | "out" | "readdress";
  /** The contact's address after this stage (a lookup can correct it). */
  email?: string;
  reason: string;
  how: string;
  webSteps?: CheckSteps;
  reuseMailbox?: boolean;
  cost: Partial<CheckCost>;
  replacement?: { person: string; email: string; pass: boolean; reason: string; how: string } | null;
};

/** The same contact_checks row settle saves, for a check finished in stages. */
async function saveStagedCheck(supabase: ServiceClient, message: OutreachMessageView, stored: CheckRow | null, steps: CheckSteps, cost: CheckCost, error?: string) {
  const email = message.person.email.trim();
  const { error: saveError } = await supabase.from("contact_checks").upsert(
    {
      firm_id: message.firm_id,
      email_key: stored?.email_key ?? emailKey(email),
      email,
      status: finalStatus(steps),
      steps,
      suggestion: null,
      cost: { ...cost, pipeline: 3 },
      had_error: Boolean(error),
      checked_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    { onConflict: "firm_id,email_key" },
  );
  if (saveError) console.error(`Pre-send check not saved for ${email}: ${saveError.message}`);
}

/**
 * The week's leads, before any check: verified already (a pass, or a check under 180 days old
 * that passes) or still to check. Read-only.
 */
export async function classifyLeads(supabase: ServiceClient, clientId: string, messages: OutreachMessageView[]): Promise<Result<Map<string, "verified" | "check">>> {
  const detailed = await classifyLeadsDetailed(supabase, clientId, messages);
  if (!detailed.ok) return detailed;
  return { ok: true, value: new Map(Array.from(detailed.value, ([id, v]) => [id, v.kind])) };
}

/**
 * classifyLeads plus, for a verified lead, when its address was last shown to work: the newest of its
 * own pass, the stored check and a delivered or answered email. Null when no date is on record.
 */
export async function classifyLeadsDetailed(
  supabase: ServiceClient,
  clientId: string,
  messages: OutreachMessageView[],
): Promise<Result<Map<string, { kind: "verified" | "check"; verifiedAt: string | null }>>> {
  const [checks, delivery, decisions] = await Promise.all([
    loadChecks(supabase, Array.from(new Set(messages.map((m) => m.firm_id)))),
    loadDelivery(supabase, messages.map((m) => m.person.email)),
    loadDecisions(supabase, clientId),
  ]);
  if (!checks.ok) return checks;
  if (!delivery.ok) return delivery;
  const decisionMap = decisions.ok ? decisions.value : new Map();
  const now = Date.now();
  const out = new Map<string, { kind: "verified" | "check"; verifiedAt: string | null }>();
  for (const m of messages) {
    const proof = delivery.value.get(emailKey(m.person.email)) ?? null;
    const check = checks.value.get(`${m.firm_id}|${emailKey(m.person.email)}`) ?? null;
    let kind: "verified" | "check";
    if (m.send_check === "pass") kind = "verified";
    else kind = presendVerdict({ delivery: proof, check, decision: decisionMap.get(m.person_key)?.decision ?? null, now }).kind === "pass" ? "verified" : "check";
    out.set(m.id, { kind, verifiedAt: kind === "verified" ? newestDate([m.send_check === "pass" ? m.send_check_at : null, check?.checked_at ?? null, proof?.delivered_at ?? null, proof?.replied_at ?? null]) : null });
  }
  return { ok: true, value: out };
}

function newestDate(dates: (string | null | undefined)[]): string | null {
  let best: number | null = null;
  for (const d of dates) {
    const t = d ? Date.parse(d) : NaN;
    if (Number.isFinite(t) && (best === null || t > best)) best = t;
  }
  return best === null ? null : new Date(best).toISOString();
}

/**
 * One stage of the Web & Hunter Check over `leads` of one client. Each lead's result is handed to
 * `onResult` as soon as it is in (the caller stores it, so the page can show it live). New checks
 * start only within `budgetMs`; leads not started are left for the next chunk.
 */
export async function runCheckStage(
  supabase: ServiceClient,
  clientId: string,
  stage: "web" | "hunter" | "swap",
  leads: StageLead[],
  options: { budgetMs: number; onResult: (result: StageResult) => Promise<void> },
): Promise<{ outOfTime: boolean; errors: string[] }> {
  const started = Date.now();
  const errors: string[] = [];
  let outOfTime = false;
  if (leads.length === 0) return { outOfTime, errors };
  const loaded = await loadOutreachMessages(supabase, clientId);
  if (!loaded.ok) return { outOfTime, errors: [loaded.error] };
  const messages = loaded.value;
  const byId = new Map(messages.map((m) => [m.id, m]));
  const [checks, delivery, decisions] = await Promise.all([
    loadChecks(supabase, Array.from(new Set(messages.map((m) => m.firm_id)))),
    loadDelivery(supabase, messages.map((m) => m.person.email)),
    loadDecisions(supabase, clientId),
  ]);
  if (!checks.ok || !delivery.ok) return { outOfTime, errors: [!checks.ok ? checks.error : (delivery as { error: string }).error] };
  const decisionMap = decisions.ok ? decisions.value : new Map();
  const now = Date.now();
  let prompt: ActivePrompt | null = null;
  if (stage !== "hunter" && isClaudeConfigured()) {
    const p = await loadPrompt(supabase, "verify_presend_check", { purpose: "Pre-send email check" });
    if (p.ok) prompt = p.value;
  }
  const ctx = { checks: checks.value, delivery: delivery.value, decisions: decisionMap, prompt, now, clientId };
  const firm = await loadBlockedDomains(supabase);
  if (firm.error) errors.push(firm.error);
  const blocked = firm.blocked;
  // Each fund domain's mail server, for the leads the web stage looks at (flag only).
  if (stage === "web") await noteMailServers(supabase, leads.map((l) => domainOf(byId.get(l.messageId)?.person.email ?? "")));
  // A Swap's replacement goes through the whole chain, as in the nightly run.
  const fullCheck = async (m: OutreachMessageView) => blockedCheck(m, blocked) ?? settle(supabase, m, ctx);
  const fundLocks = new Map<string, Promise<unknown>>();
  const taken = new Set<string>();

  const one = async (lead: StageLead): Promise<StageResult> => {
    const m = byId.get(lead.messageId);
    const gone = (reason: string): StageResult => ({ messageId: lead.messageId, outcome: "gone", reason, how: "", cost: {} });
    if (!m || m.pushed_at || m.slot !== "active") return gone(m?.pushed_at ? "Already in Instantly." : "No longer in the campaign (Swapped out or moved).");
    if (stage !== "swap" && m.send_check === "fail") return gone(`Failed in another run: ${m.send_check_note ?? ""}`.trim());
    const stored = ctx.checks.get(`${m.firm_id}|${emailKey(m.person.email)}`) ?? null;

    if (stage === "web") {
      const blockedHere = blockedCheck(m, blocked);
      const decision = webStageDecision({
        sendCheck: m.send_check,
        // A pass held since: the cheap re-check, and a domain that has refused our senders since.
        heldFail: m.send_check === "pass" ? heldPassFailure({ delivery: ctx.delivery.get(emailKey(m.person.email)) ?? null, decision: decisionMap.get(m.person_key)?.decision ?? null, now }) ?? blockedHere?.reason ?? null : null,
        blocked: blockedHere?.reason ?? null,
        verdict: presendVerdict({ delivery: ctx.delivery.get(emailKey(m.person.email)) ?? null, check: stored, decision: decisionMap.get(m.person_key)?.decision ?? null, now }),
      });
      if (decision.kind === "pass") {
        if (m.send_check !== "pass") await saveVerdict(supabase, m.id, true, decision.reason);
        return { messageId: m.id, outcome: "pass", reason: decision.reason, how: decision.how, cost: {} };
      }
      if (decision.kind === "swap") return { messageId: m.id, outcome: "swap", reason: decision.reason, how: "reused", cost: {} };
      if (decision.kind === "lookup") return { messageId: m.id, outcome: "lookup", reason: "Hunter: valid, but not in the firm's format: Hunter's lookup next.", how: "reused", cost: {} };
      if (!ctx.prompt) return { messageId: m.id, outcome: "error", reason: "Not checked: the web search isn't available.", how: "web", cost: {} };
      const web = await webStep(m, ctx.prompt);
      if (!web.ok) return { messageId: m.id, outcome: "error", reason: `Not checked: ${web.error}`, how: "web", cost: web.cost };
      const cost = addCost({ ...ZERO_COST }, web.cost);
      const after = afterWebSearch(web.steps);
      if (after.kind === "hunter") return { messageId: m.id, outcome: "hunter", reason: "The web didn't settle it: Hunter next.", how: "web", webSteps: web.steps, reuseMailbox: decision.reuseMailbox, cost };
      // Settled on the web: saved like settle saves it.
      await saveStagedCheck(supabase, m, stored, { ...web.steps }, cost);
      if (after.kind === "pass") {
        await saveVerdict(supabase, m.id, true, after.reason);
        return { messageId: m.id, outcome: "pass", reason: after.reason, how: "web", cost };
      }
      return { messageId: m.id, outcome: "swap", reason: after.reason, how: "web", cost };
    }

    if (stage === "hunter") {
      const gate = hunterStageGate({ checkedEmail: lead.checkedEmail ?? "", currentEmail: m.person.email, sendCheck: m.send_check });
      if (gate.kind === "pass") return { messageId: m.id, outcome: "pass", reason: gate.reason, how: "reused", cost: {} };
      if (gate.kind === "readdress") return { messageId: m.id, outcome: "readdress", reason: gate.reason, how: "hunter", cost: {} };
      if (lead.lookup) {
        const looked = await lookupInFirmFormat(supabase, m, stored?.steps ?? {}, {}, clientId);
        if (looked.pass) await saveVerdict(supabase, m.id, true, looked.reason);
        return { messageId: m.id, outcome: looked.pass ? "pass" : "swap", reason: looked.reason, how: looked.how, cost: looked.cost };
      }
      if (!lead.webSteps) return { messageId: m.id, outcome: "error", reason: "Not checked: the web check's result is missing; re-do the web check.", how: "hunter", cost: {} };
      const steps: CheckSteps = { ...lead.webSteps };
      let cost: CheckCost = { ...ZERO_COST };
      let error: string | undefined;
      const reused = lead.reuseMailbox ? stored?.steps.mailbox : undefined;
      if (reused) steps.mailbox = reused;
      else {
        const mailbox = await mailboxStep(m.person.email.trim());
        if ("error" in mailbox) error = mailbox.error;
        else {
          steps.mailbox = mailbox.step;
          cost = addCost(cost, { hunter: mailbox.hunter });
        }
      }
      await saveStagedCheck(supabase, m, stored, steps, cost, error);
      const after = afterHunter(steps, error);
      if (after.kind === "pass") {
        await saveVerdict(supabase, m.id, true, after.reason);
        return { messageId: m.id, outcome: "pass", reason: after.reason, how: "hunter", cost };
      }
      if (after.kind === "lookup") {
        const looked = await lookupInFirmFormat(supabase, m, steps, cost, clientId);
        if (looked.pass) await saveVerdict(supabase, m.id, true, looked.reason);
        return { messageId: m.id, outcome: looked.pass ? "pass" : "swap", reason: looked.reason, how: "hunter", cost: looked.cost };
      }
      return { messageId: m.id, outcome: "swap", reason: after.reason, how: "hunter", cost };
    }

    // Swap: the contact's current row is read again first: a later run may have sent, passed or
    // Swapped it since it was held. Only then is the fail saved and the next contact at the fund
    // Swapped in (replace, as nightly).
    const { data: fresh, error: freshError } = await supabase.from("outreach_messages").select("pushed_at, slot, send_check, person").eq("id", m.id).maybeSingle();
    if (freshError) return { messageId: m.id, outcome: "error", reason: `Not Swapped: ${freshError.message}`, how: "swap", cost: {} };
    const freshEmail = String((fresh?.person as { email?: unknown } | null)?.email ?? m.person.email);
    const freshCheck = fresh?.send_check === "pass" || fresh?.send_check === "fail" ? fresh.send_check : null;
    const [freshProof, freshDecisions] = freshCheck === "pass" ? await Promise.all([loadDelivery(supabase, [freshEmail]), loadDecisions(supabase, clientId)]) : [null, null];
    const swapGate = swapStageDecision({
      exists: Boolean(fresh),
      pushed: Boolean(fresh?.pushed_at),
      slot: fresh ? String(fresh.slot ?? "") : null,
      sendCheck: freshCheck,
      heldFail:
        freshCheck === "pass"
          ? heldPassFailure({
              delivery: freshProof?.ok ? freshProof.value.get(emailKey(freshEmail)) ?? null : null,
              decision: (freshDecisions?.ok ? freshDecisions.value : decisionMap).get(m.person_key)?.decision ?? null,
              now: Date.now(),
            }) ?? blockedFor(freshEmail, blocked)
          : null,
    });
    if (swapGate.kind === "gone") return { messageId: m.id, outcome: "gone", reason: swapGate.reason, how: "swap", cost: {} };
    const reason = lead.reason || "Did not pass the Web & Hunter Check.";
    await saveVerdict(supabase, m.id, false, reason);
    const outcomes: ContactOutcome[] = [];
    const costs: Partial<CheckCost>[] = [];
    const turn = (fundLocks.get(m.firm_id) ?? Promise.resolve()).then(() => replace(supabase, m, messages.filter((r) => !taken.has(r.id)), fullCheck, outcomes, costs, taken, blocked));
    fundLocks.set(m.firm_id, turn.catch(() => null));
    const by = await turn;
    const cost = costs.reduce<CheckCost>((sum, c) => addCost(sum, c), { ...ZERO_COST });
    const last = [...outcomes].reverse().find((o) => o.replacement) ?? null;
    return {
      messageId: m.id,
      outcome: by ? "swapped" : "out",
      reason: by ? `${reason} Swapped: ${by}.` : `${reason} No one else at this fund to Swap in.`,
      how: "swap",
      cost,
      replacement: last ? { person: last.person, email: last.email, pass: last.pass, reason: last.reason, how: last.how } : null,
    };
  };

  await mapLimit(leads, CONCURRENCY, async (lead) => {
    if (Date.now() - started > options.budgetMs) {
      outOfTime = true;
      return;
    }
    let result: StageResult;
    try {
      result = await one(lead);
    } catch (err) {
      result = { messageId: lead.messageId, outcome: "error", reason: `Not checked: ${err instanceof Error ? err.message : String(err)}`, how: stage, cost: {} };
    }
    const now2 = byId.get(lead.messageId);
    if (now2 && !result.email) result = { ...result, email: now2.person.email.trim() };
    await options.onResult(result).catch((err) => errors.push(err instanceof Error ? err.message : String(err)));
  });
  return { outOfTime, errors };
}
