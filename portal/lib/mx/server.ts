import "server-only";

import { loadProfileState } from "@/lib/match/profile-server";
import { loadCompanyProfile } from "@/lib/company-profile/server";
import { loadFofExceptions } from "@/lib/match/tiers/server";
import { loadBlockedDomains } from "@/lib/outreach/firm-block-server";
import { supabaseRpc, type ServiceClient } from "@/lib/fdb/server";
import { addDeal, companiesOf, findCompany, findFirm, firmsByIds, publishOwnBatches, roundsOf, sectorLists } from "@/lib/fdb/matching";
import { applyFofExceptions, taxonomyResolvers, toFund, toRound } from "@/lib/mx/adapt";
import { assignContacts, build, type Candidate, type Comparable, type Fund } from "@/lib/mx/core";
import { buildPlan, DEFAULT_PLAN, weekdays } from "@/lib/mx/plan";
import { engineProfile, nearestVerticals, snapshotFromCompanyProfile, type RunProfile } from "@/lib/mx/profile";
import { findComparables, researchRounds } from "@/lib/mx/research-server";
import type { ProposedComparable, ResearchedRound } from "@/lib/mx/research";
import { CONFIG_VERSION, SCORING } from "@/lib/mx/scoring";

// The new matching engine's server layer: reads the live profile and the
// Funds Database, runs the pure steps, and keeps a run's working data in
// mx_* (never master data). Facts found go to the Funds Database only through
// its flows (addDeal…), when Rupert's team confirms a step, and are published
// with publishOwnBatches (the run's own batches only).
//
// Current clients are untouched: nothing here writes to match_*, final_rosters
// or outreach tables, and a client is on this engine only with a row in
// mx_engine_flags.

type Result<T> = { ok: true; value: T } | { ok: false; error: string };
export type Engine = "current" | "shadow" | "new";
export type StepKey = "1" | "2" | "3" | "4" | "8";
export type StepState = { status: "open" | "confirmed"; confirmedBy?: string; confirmedAt?: string; batchIds?: string[]; publishedVersion?: string | null; proposed?: unknown; usd?: number };

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });

export async function engineFor(supabase: ServiceClient, clientId: string): Promise<Engine> {
  const { data } = await supabase.from("mx_engine_flags").select("engine").eq("client_id", clientId).maybeSingle<{ engine: Engine }>();
  return data?.engine ?? "current";
}

export async function setEngine(supabase: ServiceClient, clientId: string, engine: Engine, actor: string, note = ""): Promise<Result<null>> {
  const { error } = await supabase.from("mx_engine_flags").upsert({ client_id: clientId, engine, set_by: actor, set_at: new Date().toISOString(), note }, { onConflict: "client_id" });
  return error ? { ok: false, error: error.message } : { ok: true, value: null };
}

async function log(supabase: ServiceClient, runId: string, step: number | null, action: string, counts: Record<string, unknown> = {}, by: string | null = null, detail: unknown = null) {
  await supabase.from("mx_log").insert({ run_id: runId, step, action, counts, detail, by });
}

export type RunRow = {
  id: string;
  client_id: string | null;
  mode: "shadow" | "live" | "backtest";
  profile: RunProfile;
  fdb_version: string | null;
  config: typeof SCORING;
  config_version: string;
  steps: Partial<Record<StepKey | "9", StepState>>;
  status: string;
  created_at: string;
};

export async function loadRun(supabase: ServiceClient, runId: string): Promise<Result<RunRow>> {
  const { data, error } = await supabase.from("mx_runs").select("*").eq("id", runId).maybeSingle<RunRow>();
  if (error) return { ok: false, error: error.message };
  if (!data) return { ok: false, error: "Run not found." };
  return { ok: true, value: data };
}

export async function latestRun(supabase: ServiceClient, clientId: string): Promise<Result<RunRow | null>> {
  const { data, error } = await supabase.from("mx_runs").select("*").eq("client_id", clientId).neq("status", "superseded").order("created_at", { ascending: false }).limit(1).maybeSingle<RunRow>();
  return error ? { ok: false, error: error.message } : { ok: true, value: data ?? null };
}

async function saveSteps(supabase: ServiceClient, runId: string, steps: RunRow["steps"], extra: Record<string, unknown> = {}) {
  const { error } = await supabase.from("mx_runs").update({ steps, updated_at: new Date().toISOString(), ...extra }).eq("id", runId);
  return error ? { ok: false as const, error: error.message } : { ok: true as const, value: null };
}

// ---------------------------------------------------------------------------
// Step 1

/** Starts a run from the live profile. Shadow unless the client's flag is "new". */
export async function startRun(supabase: ServiceClient, clientId: string, actor: string): Promise<Result<{ runId: string }>> {
  const state = await loadProfileState(supabase, clientId);
  if (!state.ok) return state;
  if (!state.value) return { ok: false, error: "The client has no profile yet. Fill the company profile first." };
  const company = await loadCompanyProfile(supabase, clientId, state.value);
  if (!company.ok) return company;
  const profile = snapshotFromCompanyProfile(company.value.profile, company.value.index);
  const { data: version } = await supabase.from("fdb_versions").select("version").eq("status", "published").order("seq", { ascending: false }).limit(1).maybeSingle<{ version: string }>();
  const engine = await engineFor(supabase, clientId);
  // Earlier open runs of this client are superseded (kept, never deleted).
  await supabase.from("mx_runs").update({ status: "superseded" }).eq("client_id", clientId).eq("status", "open");
  const { data, error } = await supabase
    .from("mx_runs")
    .insert({
      client_id: clientId,
      mode: engine === "new" ? "live" : "shadow",
      profile,
      profile_version: company.value.version ? String((company.value.version as { id?: string }).id ?? "") : null,
      fdb_version: version?.version ?? null,
      config: SCORING,
      config_version: CONFIG_VERSION,
      steps: { "1": { status: "open" } },
      created_by: actor,
    })
    .select("id")
    .single<{ id: string }>();
  if (error || !data) return { ok: false, error: error?.message ?? "Could not start the run." };
  await log(supabase, data.id, 1, "start", { engine }, actor);
  return { ok: true, value: { runId: data.id } };
}

/** The Step 1 screen's choices for a proposed vertical: the 1–3 nearest of the list. */
export async function verticalChoices(supabase: ServiceClient, label: string) {
  const lists = await sectorLists(supabaseRpc(supabase), "company");
  return nearestVerticals(label, lists, 3);
}

/** Saves the run's profile; with confirm, Step 1 is confirmed (refused while anything required is missing). */
export async function saveProfile(supabase: ServiceClient, runId: string, profile: RunProfile, actor: string, confirm: boolean): Promise<Result<null>> {
  const run = await loadRun(supabase, runId);
  if (!run.ok) return run;
  if (confirm) {
    const ok = engineProfile(profile);
    if (!ok.ok) return ok;
  }
  const steps = { ...run.value.steps, "1": confirm ? { status: "confirmed" as const, confirmedBy: actor, confirmedAt: new Date().toISOString() } : { status: "open" as const } };
  const { error } = await supabase.from("mx_runs").update({ profile, steps, updated_at: new Date().toISOString() }).eq("id", runId);
  if (error) return { ok: false, error: error.message };
  await log(supabase, runId, 1, confirm ? "confirm" : "save", {}, actor);
  return { ok: true, value: null };
}

// ---------------------------------------------------------------------------
// Step 2

/** The AI proposes comparables (database first, then research, then the client's list). Saved as the step's proposal. */
export async function proposeComparables(supabase: ServiceClient, runId: string, actor: string): Promise<Result<ProposedComparable[]>> {
  const run = await loadRun(supabase, runId);
  if (!run.ok) return run;
  if (run.value.steps["1"]?.status !== "confirmed") return { ok: false, error: "Confirm Step 1 first." };
  const p = run.value.profile;
  const rpc = supabaseRpc(supabase);
  const inVertical = p.vertical ? await companiesOf(rpc, { verticals: [p.vertical.label] }) : [];
  const db = inVertical.map((c) => ({ name: String(c.company_name ?? ""), domain: c.website_domain ?? null, description: c.description ?? null }));
  const found = await findComparables(supabase, { clientId: run.value.client_id ?? "", actor }, p, db);
  if (!found.ok) return found;
  const steps = { ...run.value.steps, "2": { status: "open" as const, proposed: found.value, usd: found.usd } };
  const saved = await saveSteps(supabase, runId, steps);
  if (!saved.ok) return saved;
  await log(supabase, runId, 2, "propose", { comparables: found.value.length, usd: found.usd, databaseInVertical: db.length }, actor);
  return { ok: true, value: found.value };
}

/**
 * Confirms the comparables as edited on the Step 2 screen. Companies already
 * in the database keep their CompanyID; new ones get a "new:" key until step
 * 3 adds them with their rounds (a company enters the database with a deal).
 */
export async function confirmComparables(supabase: ServiceClient, runId: string, list: ProposedComparable[], actor: string): Promise<Result<{ inDatabase: number; new: number }>> {
  const run = await loadRun(supabase, runId);
  if (!run.ok) return run;
  const rpc = supabaseRpc(supabase);
  const rows = [];
  let inDb = 0;
  for (const c of list) {
    const found = await findCompany(rpc, { domain: c.domain, name: c.name });
    const id = found.find((f) => !f.staged)?.id ?? null;
    if (id) inDb += 1;
    rows.push({ run_id: runId, company_id: id ?? `new:${c.domain ?? c.name.toLowerCase()}`, tier: c.tier, why: c.why, status: c.status, source: c.source });
  }
  await supabase.from("mx_comparables").delete().eq("run_id", runId); // the run's own working rows
  const { error } = await supabase.from("mx_comparables").insert(rows);
  if (error) return { ok: false, error: error.message };
  const steps = { ...run.value.steps, "2": { ...run.value.steps["2"], status: "confirmed" as const, confirmedBy: actor, confirmedAt: new Date().toISOString(), proposed: list } };
  await saveSteps(supabase, runId, steps);
  await log(supabase, runId, 2, "confirm", { comparables: rows.length, inDatabase: inDb }, actor);
  return { ok: true, value: { inDatabase: inDb, new: rows.length - inDb } };
}

// ---------------------------------------------------------------------------
// Step 3

export type ProposedDeal = { companyKey: string; company: string; domain: string | null; tier: number; round: ResearchedRound };

/** Researches each comparable's rounds (database first; research adds what's missing). Proposals only; nothing written. */
export async function researchDeals(supabase: ServiceClient, runId: string, actor: string, options: { limit?: number } = {}): Promise<Result<{ proposed: ProposedDeal[]; failed: string[]; usd: number }>> {
  const run = await loadRun(supabase, runId);
  if (!run.ok) return run;
  if (run.value.steps["2"]?.status !== "confirmed") return { ok: false, error: "Confirm Step 2 first." };
  const comps = await loadComparables(supabase, runId);
  if (!comps.ok) return comps;
  const named = (run.value.steps["2"]?.proposed as ProposedComparable[] | undefined) ?? [];
  const rpc = supabaseRpc(supabase);
  const dbIds = comps.value.filter((c) => !c.companyId.startsWith("new:")).map((c) => c.companyId);
  const known = dbIds.length ? (await roundsOf(rpc, { companyIds: dbIds })).map(toRound) : [];
  const proposed: ProposedDeal[] = [];
  const failed: string[] = [];
  let spent = 0;
  // Direct competitors first: step 5 depends on their leads and board seats.
  const order = [...comps.value].sort((a, b) => a.tier - b.tier).slice(0, options.limit ?? Infinity);
  for (const c of order) {
    const meta = named.find((n) => (n.domain ?? n.name.toLowerCase()) === c.companyId.replace(/^new:/, "")) ?? named.find((n) => n.name === c.name);
    const mine = known.filter((r) => r.companyId === c.companyId);
    const res = await researchRounds(
      supabase,
      { clientId: run.value.client_id ?? "", actor },
      { name: c.name, domain: meta?.domain ?? null, tier: c.tier },
      mine.map((r) => ({ roundType: r.roundType, date: r.date, investors: r.investors.map((i) => `${i.name}${i.lead ? " (lead)" : ""}${i.boardSeat ? " (board)" : ""}`) })),
      today(),
    );
    if (!res.ok) {
      failed.push(`${c.name}: ${res.error}`);
      continue;
    }
    spent += res.usd;
    for (const round of res.value) proposed.push({ companyKey: c.companyId, company: c.name, domain: meta?.domain ?? null, tier: c.tier, round });
  }
  const steps = { ...run.value.steps, "3": { status: "open" as const, proposed, usd: spent } };
  await saveSteps(supabase, runId, steps);
  await log(supabase, runId, 3, "research", { companies: order.length, rounds: proposed.length, failed: failed.length, usd: spent }, actor);
  return { ok: true, value: { proposed, failed, usd: spent } };
}

/**
 * Confirms Step 3: each kept round goes through Add a Deal (find before create;
 * the same company + type within 60 days fills the existing round; a lead is
 * upgraded), with clientRef = the client, then the run's batches are published.
 */
export async function confirmDeals(supabase: ServiceClient, runId: string, deals: ProposedDeal[], actor: string): Promise<Result<{ batches: number; version: string | null; notes: string[] }>> {
  const run = await loadRun(supabase, runId);
  if (!run.ok) return run;
  const rpc = supabaseRpc(supabase);
  const batchIds: string[] = [];
  const notes: string[] = [];
  for (const d of deals) {
    const companyId = d.companyKey.startsWith("new:") ? null : d.companyKey;
    const res = await addDeal(rpc, actor, {
      company: { name: d.company, website: d.domain, companyId, fields: companyId ? undefined : { Vertical: run.value.profile.vertical?.label ?? undefined } },
      round: { type: d.round.roundType, date: d.round.date, precision: d.round.precision, amount: d.round.amount, currency: d.round.currency },
      investors: d.round.investors.map((i) => ({ name: i.name, lead: i.lead, boardSeat: i.boardSeat })),
      source: `Matching research · ${d.round.source}`,
      clientRef: run.value.client_id,
    });
    if (res.ok) batchIds.push(res.batchId);
    else notes.push(`${d.company} ${d.round.roundType} ${d.round.date}: ${res.error}`);
    if ("notes" in res && res.notes) notes.push(...res.notes.map((n) => `${d.company}: ${n}`));
  }
  const published = batchIds.length ? await publishOwnBatches(rpc, actor, batchIds) : null;
  if (published && !published.ok) notes.push(`Publish: ${published.error}`);
  // New comparables now exist in the database: replace their "new:" keys.
  const comps = await loadComparables(supabase, runId);
  if (comps.ok) {
    for (const c of comps.value.filter((x) => x.companyId.startsWith("new:"))) {
      const found = await findCompany(rpc, { domain: c.companyId.slice(4).includes(".") ? c.companyId.slice(4) : null, name: c.name });
      const id = found.find((f) => !f.staged)?.id;
      if (id) await supabase.from("mx_comparables").update({ company_id: id }).eq("run_id", runId).eq("company_id", c.companyId);
    }
  }
  const version = published && published.ok ? published.version : null;
  const steps = { ...run.value.steps, "3": { ...run.value.steps["3"], status: "confirmed" as const, confirmedBy: actor, confirmedAt: new Date().toISOString(), batchIds, publishedVersion: version } };
  await saveSteps(supabase, runId, steps);
  await log(supabase, runId, 3, "confirm", { deals: deals.length, batches: batchIds.length, notes: notes.length }, actor, { notes, version });
  return { ok: true, value: { batches: batchIds.length, version, notes } };
}

// ---------------------------------------------------------------------------
// Steps 4 to 9

export async function loadComparables(supabase: ServiceClient, runId: string): Promise<Result<(Comparable & { why: string; source: string })[]>> {
  const { data, error } = await supabase.from("mx_comparables").select("company_id, tier, why, status, source, removed").eq("run_id", runId).eq("removed", false);
  if (error) return { ok: false, error: error.message };
  const rows = (data ?? []) as { company_id: string; tier: 1 | 2 | 3 | 4; why: string; status: Comparable["status"]; source: string }[];
  const rpc = supabaseRpc(supabase);
  const ids = rows.filter((r) => !r.company_id.startsWith("new:")).map((r) => r.company_id);
  const names = new Map((ids.length ? await companiesOf(rpc, { ids }) : []).map((c) => [String(c.company_id), String(c.company_name ?? c.company_id)]));
  return {
    ok: true,
    value: rows.map((r) => ({ companyId: r.company_id, name: names.get(r.company_id) ?? r.company_id.replace(/^new:/, ""), tier: r.tier, status: r.status, why: r.why, source: r.source })),
  };
}

/** The client's exclusions as FirmIDs: profile exclusions (by name), earlier rejections, funds hidden for all clients. */
async function exclusionsFor(supabase: ServiceClient, clientId: string | null, profile: RunProfile, funds: Map<string, Fund>) {
  const firmIds = new Map<string, string>();
  const byName = new Map<string, string>();
  funds.forEach((f) => byName.set(f.name.trim().toLowerCase(), f.firmId));
  const addNames = (names: string[], reason: string) => {
    for (const n of names) {
      const id = byName.get(n.trim().toLowerCase());
      if (id && !firmIds.has(id)) firmIds.set(id, reason);
    }
  };
  addNames(profile.exclusions.noGo, "Client exclusion");
  addNames(profile.exclusions.existingInvestors, "Existing investor");
  addNames(profile.exclusions.alreadyPitched, "Already pitched");
  if (clientId) {
    const { data } = await supabase.from("match_reviews").select("firm_id").eq("client_id", clientId).eq("status", "no");
    for (const r of (data ?? []) as { firm_id: string }[]) if (!firmIds.has(r.firm_id)) firmIds.set(r.firm_id, "Rejected for this client earlier");
  }
  const { data: hidden } = await supabase.from("match_suppressions").select("firm_id");
  for (const r of (hidden ?? []) as { firm_id: string }[]) if (!firmIds.has(r.firm_id)) firmIds.set(r.firm_id, "Hidden for all clients");
  const blocked = await loadBlockedDomains(supabase);
  return { firmIds, blockedDomains: blocked.blocked };
}

export type BuiltRun = ReturnType<typeof build> & { plan: ReturnType<typeof buildPlan>; noContact: string[] };

/**
 * Steps 4–9 in one pass (deterministic; re-run whenever the client's choices
 * change). Loads every fund the steps meet, in up to four rounds (mega list,
 * siblings, co-investors, then any fund they named), then saves the list and
 * the plan to mx_candidates and mx_plan.
 */
export async function buildRun(supabase: ServiceClient, runId: string, actor: string, options: { save?: boolean; start?: string } = {}): Promise<Result<BuiltRun>> {
  const run = await loadRun(supabase, runId);
  if (!run.ok) return run;
  const prof = engineProfile(run.value.profile);
  if (!prof.ok) return prof;
  const comps = await loadComparables(supabase, runId);
  if (!comps.ok) return comps;
  const rpc = supabaseRpc(supabase);
  const ids = comps.value.filter((c) => !c.companyId.startsWith("new:")).map((c) => c.companyId);
  const rounds = (ids.length ? await roundsOf(rpc, { companyIds: ids }) : []).map(toRound);

  const funds = new Map<string, Fund>();
  const load = async (firmIds: string[]) => {
    const want = Array.from(new Set(firmIds)).filter((id) => !funds.has(id));
    if (!want.length) return;
    for (const row of await firmsByIds(rpc, want, 10)) funds.set(String(row.firm.firm_id), toFund(row));
  };
  await load(rounds.flatMap((r) => r.investors.map((i) => i.firmId).filter((v): v is string => Boolean(v))));
  await load(Array.from(funds.values()).flatMap((f) => f.siblings.map((s) => s.firmId)));
  const coRounds = (await roundsOf(rpc, { firmIds: Array.from(funds.keys()) })).map(toRound);
  await load(coRounds.flatMap((r) => r.investors.map((i) => i.firmId).filter((v): v is string => Boolean(v))));

  const taxonomy = await import("@/lib/taxonomy/server").then((m) => m.loadTaxonomy(supabase));
  if (!taxonomy.ok) return taxonomy;
  const fof = await loadFofExceptions(supabase);
  if (fof.ok) applyFofExceptions(funds, new Set(Array.from(fof.value.values()).filter((f) => f.status === "approved").map((f) => f.firmId)));

  // Funds the client named: found in the database by FirmID, website or name, and loaded.
  const namedIds: string[] = [];
  for (const n of run.value.profile.namedFunds) {
    const hit = ((await findFirm(rpc, /^[A-Z]+-?[0-9A-F]+$/.test(n.trim()) ? { firmId: n.trim() } : n.includes(".") ? { website: n.trim() } : { name: n.trim() })) as { id: string; staged?: boolean }[]).find((f) => !f.staged);
    if (hit) namedIds.push(hit.id);
  }
  await load(namedIds);
  const named = Array.from(new Set([...namedIds, ...matchNamedFunds(run.value.profile.namedFunds, funds)]));
  const exclusions = await exclusionsFor(supabase, run.value.client_id, run.value.profile, funds);

  // The client's choices, kept across rebuilds.
  const { data: prior } = await supabase.from("mx_candidates").select("firm_id, brought_back, removed_by_client").eq("run_id", runId);
  const priorRows = (prior ?? []) as { firm_id: string; brought_back: boolean; removed_by_client: boolean }[];

  const result = build({
    client: prof.value,
    comparables: comps.value,
    rounds,
    coRounds,
    funds,
    clientNamed: named,
    broughtBack: new Set(priorRows.filter((r) => r.brought_back).map((r) => r.firm_id)),
    removedByClient: new Set(priorRows.filter((r) => r.removed_by_client).map((r) => r.firm_id)),
    exclusions,
    resolvers: taxonomyResolvers(taxonomy.value),
    asOf: today(),
    config: run.value.config ?? SCORING,
  });
  const { noContact } = assignContacts(result.list, funds);
  const plan = buildPlan(
    result.list.map((x) => ({ firmId: x.firmId, contactId: x.contact?.id ?? null, wave: x.wave ?? 3, rank: x.rank })),
    { start: options.start ?? nextWeekday(today()), ...DEFAULT_PLAN, isSendingDay: weekdays },
  );

  if (options.save !== false) {
    const saved = await saveBuilt(supabase, runId, result, plan);
    if (!saved.ok) return saved;
    await log(supabase, runId, 4, "build", { ...result.counts, noContact: noContact.length, planEmails: plan.emails.length, months: plan.months.length }, actor);
  }
  return { ok: true, value: { ...result, plan, noContact } };
}

function matchNamedFunds(names: string[], funds: Map<string, Fund>) {
  const out: string[] = [];
  for (const n of names) {
    const key = n.trim().toLowerCase();
    funds.forEach((f) => {
      if (f.firmId === n || f.name.trim().toLowerCase() === key || (f.domain && f.domain === key)) out.push(f.firmId);
    });
  }
  return Array.from(new Set(out));
}

function nextWeekday(day: string) {
  const d = new Date(`${day}T12:00:00Z`);
  do d.setUTCDate(d.getUTCDate() + 1);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
  return d.toISOString().slice(0, 10);
}

function candidateRow(runId: string, x: Candidate) {
  return {
    run_id: runId,
    firm_id: x.firmId,
    found: x.ways.map((w) => ({ how: w.how, score: w.score, source_firm_id: w.sourceFirmId ?? null, rounds: w.rounds?.map((r) => r.roundId) ?? null, shared: w.sharedRounds ?? null, similarity: w.similarity ?? null })),
    parts: { base: x.base, adjustments: x.adjustments, ways: x.ways },
    filters: x.filter?.checks ?? {},
    flags: x.filter?.unknown.map((u) => `unknown_${u}`) ?? [],
    excluded_by: x.excludedBy ?? x.filter?.failedBy ?? null,
    conflict: x.conflict,
    brought_back: x.broughtBack,
    removed_by_client: x.removedByClient,
    client_named: x.clientNamed,
    score: x.score,
    shown_score: x.shown,
    rank: x.rank || null,
    wave: x.wave,
    contact_id: x.contact?.id ?? null,
    contact_status: x.rank ? (x.contact ? "chosen" : "no_contact") : null,
    reasons: x.reasons,
    updated_at: new Date().toISOString(),
  };
}

async function saveBuilt(supabase: ServiceClient, runId: string, result: ReturnType<typeof build>, plan: ReturnType<typeof buildPlan>): Promise<Result<null>> {
  const all = [...result.list, ...result.removedConflicts, ...result.filteredOut, ...result.removedByClient].map((x) => candidateRow(runId, x));
  // The run's own working rows are replaced as a whole on every build.
  const del = await supabase.from("mx_candidates").delete().eq("run_id", runId);
  if (del.error) return { ok: false, error: del.error.message };
  for (let i = 0; i < all.length; i += 500) {
    const { error } = await supabase.from("mx_candidates").insert(all.slice(i, i + 500));
    if (error) return { ok: false, error: error.message };
  }
  await supabase.from("mx_plan").delete().eq("run_id", runId);
  const rows = plan.emails.map((e) => ({ run_id: runId, firm_id: e.firmId, contact_id: e.contactId, kind: e.kind, planned_on: e.day, month: e.month, wave: e.wave }));
  for (let i = 0; i < rows.length; i += 1000) {
    const { error } = await supabase.from("mx_plan").insert(rows.slice(i, i + 1000));
    if (error) return { ok: false, error: error.message };
  }
  return { ok: true, value: null };
}

/** The client's choice on the review screen: bring back a removed fund, or remove one. Rebuilds the list and plan. */
export async function setClientChoice(supabase: ServiceClient, runId: string, firmId: string, choice: { broughtBack?: boolean; removed?: boolean }, actor: string): Promise<Result<BuiltRun>> {
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (choice.broughtBack !== undefined) patch.brought_back = choice.broughtBack;
  if (choice.removed !== undefined) patch.removed_by_client = choice.removed;
  const { error } = await supabase.from("mx_candidates").update(patch).eq("run_id", runId).eq("firm_id", firmId);
  if (error) return { ok: false, error: error.message };
  await log(supabase, runId, 9, "client_choice", { firmId, ...choice }, actor);
  return buildRun(supabase, runId, actor);
}
