import "server-only";

import { boxSuggestions } from "@/lib/match/dedicated";
import { selectAll } from "@/lib/match/db-server";
import { loadProfileState } from "@/lib/match/profile-server";
import { loadCompanyProfile } from "@/lib/company-profile/server";
import { loadFofExceptions } from "@/lib/match/tiers/server";
import { loadBlockedDomains } from "@/lib/outreach/firm-block-server";
import { supabaseRpc, type ServiceClient } from "@/lib/fdb/server";
import { addDeal, companiesOf, findCompany, findFirm, firmsByIds, publishOwnBatches, roundsOf, sectorLists } from "@/lib/fdb/matching";
import { applyFofExceptions, taxonomyResolvers, toFund, toRound } from "@/lib/mx/adapt";
import { assignContacts, build, profileMatch, type Candidate, type Comparable, type Fund } from "@/lib/mx/core";
import type { LegacyComparison } from "@/lib/mx/planner";
import { buildPlan, DEFAULT_PLAN, planSize, weekdays } from "@/lib/mx/plan";
import { estimateAtCut, type BuildSettings, type BuildSummary } from "@/lib/mx/planner";
import { similarityInputs } from "@/lib/fdb/publish";
import { buildModel, lookalikesAbove } from "@/lib/fdb/similarity";
import { engineProfile, nearestVerticals, snapshotFromCompanyProfile, type RunProfile } from "@/lib/mx/profile";
import { findComparables, researchRounds } from "@/lib/mx/research-server";
import { techeuRoundsFor } from "@/lib/mx/sources/techeu-server";
import { boardSeatsFromFormD } from "@/lib/mx/sources/formd-server";
import { boardSeatsFromCompaniesHouse } from "@/lib/mx/sources/companies-house-server";
import { similarCompanies } from "@/lib/mx/sources/exa-server";
import type { BoardSeat } from "@/lib/mx/sources/formd";
import { firmKey as fundKey } from "@/lib/mx/sources/keys";
import { mergeRounds } from "@/lib/mx/sources/techeu";
import { researchSince } from "@/lib/mx/research";
import type { ProposedComparable, ResearchedRound } from "@/lib/mx/research";
import { CONFIG_VERSION, SCORING } from "@/lib/mx/scoring";
import { UMBRELLA, mandateMatch } from "@/lib/fdb/mandates";
import { MANDATE_TOPIC_ID } from "@/lib/intake";
import { suggestMandates } from "@/lib/mx/mandate-suggest";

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
export type { BuildSettings, BuildSummary } from "@/lib/mx/planner";
export type StepKey = "1" | "2" | "3" | "4" | "8";
/** Board seats found outside the rounds for one direct competitor (SEC Form D …). */
export type CompanyBoards = { companyKey: string; company: string; seats: BoardSeat[]; filing: string | null; note?: string };
export type StepState = {
  status: "open" | "confirmed";
  confirmedBy?: string;
  confirmedAt?: string;
  batchIds?: string[];
  publishedVersion?: string | null;
  proposed?: unknown;
  usd?: number;
  researched?: string[];
  boards?: CompanyBoards[];
  /** Step 4 only. */
  settings?: BuildSettings;
  summary?: BuildSummary;
};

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
  // Mandate Match: boxes suggested from the founder's own answer to the onboarding topic (never ticked for the admin).
  const { data: intake } = await supabase.from("intake_interviews").select("summary, topic_status").eq("client_id", clientId).maybeSingle<{ summary: unknown; topic_status: unknown }>();
  const said =
    (Array.isArray(intake?.summary) ? (intake.summary as { topic_id?: string; answer?: string }[]).find((item) => item?.topic_id === MANDATE_TOPIC_ID)?.answer : null) ??
    ((intake?.topic_status as Record<string, { note?: string }> | null)?.[MANDATE_TOPIC_ID]?.note ?? null);
  // A Matching Only client's boxes, as suggestions too. Best effort: unread, there is just nothing to suggest.
  const { data: client } = await supabase.from("clients").select("*").eq("id", clientId).maybeSingle();
  const profile = snapshotFromCompanyProfile(company.value.profile, company.value.index, { mandateSuggestions: boxSuggestions(client, suggestMandates(said)) });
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
  const lists = await sectorLists(rpc, "company");
  // A second list of companies like the client, from its own website (Exa; skipped without a key or a website).
  const similar = p.company?.website ? await similarCompanies(p.company.website) : null;
  const found = await findComparables(
    supabase,
    { clientId: run.value.client_id ?? "", actor },
    p,
    db,
    lists.verticals.filter((v) => v.status === "active").map((v) => v.label),
    similar?.ok ? similar.value : [],
  );
  if (!found.ok) return found;
  if (found.empty) {
    // The AI ran (and cost money) but gave nothing usable: keep the step as it was and say so.
    await log(supabase, runId, 2, "propose", { comparables: 0, usd: found.usd, databaseInVertical: db.length, similarFound: similar?.ok ? similar.value.length : 0 }, actor, { empty: found.empty });
    return {
      ok: false,
      error: found.empty.rows === 0
        ? `The AI finished its research but returned no list of comparables (cost $${found.usd.toFixed(2)}). Press Propose again. If it happens twice, add one or two competitors to the profile in Step 1 first.`
        : `The AI returned ${found.empty.rows} companies but none had a name and a tier 1 to 4 (cost $${found.usd.toFixed(2)}). Press Propose again.`,
    };
  }
  const steps = { ...run.value.steps, "2": { status: "open" as const, proposed: found.value, usd: found.usd } };
  const saved = await saveSteps(supabase, runId, steps);
  if (!saved.ok) return saved;
  await log(supabase, runId, 2, "propose", { comparables: found.value.length, usd: found.usd, databaseInVertical: db.length, similarFound: similar?.ok ? similar.value.length : 0 }, actor, similar && !similar.ok ? { similar: similar.error } : null);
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
  if (run.value.steps["1"]?.status !== "confirmed") return { ok: false, error: "Confirm Step 1 first." };
  if (run.value.steps["3"]?.status === "confirmed") return { ok: false, error: "Step 3 is confirmed: start a new run to change the comparables." };
  const STATUSES = ["active", "acquired", "shut_down"];
  for (const c of list) {
    if (!c?.name || ![1, 2, 3, 4].includes(Number(c.tier))) return { ok: false, error: `Each comparable needs a name and a tier 1-4 (${c?.name ?? "?"}).` };
    if (!STATUSES.includes(c.status)) return { ok: false, error: `${c.name}: status must be active, acquired or shut_down.` };
    if (!["database", "research", "client"].includes(c.source)) return { ok: false, error: `${c.name}: source must be database, research or client.` };
  }
  const rpc = supabaseRpc(supabase);
  const rows: { run_id: string; company_id: string; tier: number; why: string; status: string; source: string }[] = [];
  const seen = new Set<string>();
  let inDb = 0;
  for (const c of list) {
    const found = await findCompany(rpc, { domain: c.domain, name: c.name });
    const id = found.find((f) => !f.staged)?.id ?? null;
    const key = id ?? `new:${c.domain ?? c.name.toLowerCase()}`;
    if (seen.has(key)) continue; // the same company twice: the first (its tier) wins
    seen.add(key);
    if (id) inDb += 1;
    rows.push({ run_id: runId, company_id: key, tier: Number(c.tier), why: c.why || "(no reason given)", status: c.status, source: c.source });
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

export type ProposedDeal = {
  companyKey: string;
  company: string;
  domain: string | null;
  tier: number;
  /** The company's own vertical (Step 2); needed when the company is new to the database. */
  vertical?: string | null;
  round: ResearchedRound;
};

/**
 * Researches the next comparables' rounds (direct competitors first), adding
 * to the step's saved proposal and skipping companies already researched.
 * Saved after each company, and stops before the request's time runs out,
 * so pressing it again carries on. Proposals only; nothing is written to the
 * Funds Database here.
 */
export async function researchDeals(
  supabase: ServiceClient,
  runId: string,
  actor: string,
  options: { limit?: number; startWithinMs?: number } = {},
): Promise<Result<{ proposed: ProposedDeal[]; failed: string[]; usd: number; researched: number; left: number }>> {
  const startedAt = Date.now();
  const startWithinMs = options.startWithinMs ?? 60_000;
  const run = await loadRun(supabase, runId);
  if (!run.ok) return run;
  if (run.value.steps["2"]?.status !== "confirmed") return { ok: false, error: "Confirm Step 2 first." };
  if (run.value.steps["3"]?.status === "confirmed") return { ok: false, error: "Step 3 is already confirmed." };
  const comps = await loadComparables(supabase, runId);
  if (!comps.ok) return comps;
  const step2 = (run.value.steps["2"]?.proposed as ProposedComparable[] | undefined) ?? [];
  const prior = run.value.steps["3"] ?? { status: "open" as const };
  const proposed = [...((prior.proposed as ProposedDeal[] | undefined) ?? [])];
  const researched = new Set(prior.researched ?? []);
  const boards: CompanyBoards[] = [...(prior.boards ?? [])];
  const failed: string[] = [];
  let spent = prior.usd ?? 0;
  const rpc = supabaseRpc(supabase);
  const dbIds = comps.value.filter((c) => !c.companyId.startsWith("new:")).map((c) => c.companyId);
  const known = dbIds.length ? (await roundsOf(rpc, { companyIds: dbIds })).map(toRound) : [];
  const todo = [...comps.value].filter((c) => !researched.has(c.companyId)).sort((a, b) => a.tier - b.tier);
  const max = options.limit && options.limit > 0 ? options.limit : todo.length;
  let done = 0;
  for (const c of todo) {
    // One company's research can take up to 200 s and a request has 300 s: start another only in the first minute.
    if (done >= max || (done > 0 && Date.now() - startedAt > startWithinMs)) break;
    const meta = step2.find((n) => `new:${n.domain ?? n.name.toLowerCase()}` === c.companyId) ?? step2.find((n) => n.name.toLowerCase() === c.name.toLowerCase());
    const mine = known.filter((r) => r.companyId === c.companyId);
    // Outside sources first (free): Tech.eu's rounds for this company, if its name is unambiguous there.
    const tech = await techeuRoundsFor(supabase, c.name, researchSince(today()));
    // Direct competitors: board seats from the company's latest SEC Form D (US; free).
    if (c.tier === 1 && !boards.some((b) => b.companyKey === c.companyId)) {
      // US (SEC Form D) and UK (Companies House) registers; each is skipped without its setting.
      const [fd, uk] = await Promise.all([boardSeatsFromFormD(supabase, c.name), boardSeatsFromCompaniesHouse(supabase, c.name)]);
      const seats = [...(fd.ok ? fd.value.seats : []), ...(uk.ok ? uk.value.seats : [])];
      const filing = [fd.ok ? fd.value.filing : null, uk.ok ? uk.value.filing : null].filter(Boolean).join(" · ") || null;
      const notes = [fd.ok ? null : fd.error, uk.ok ? null : uk.error].filter(Boolean).join(" ");
      boards.push({ companyKey: c.companyId, company: c.name, seats, filing, note: seats.length || filing ? undefined : notes || undefined });
    }
    // Tiers 2–4 need no lead or board research: when Tech.eu has their rounds, the AI is not called.
    if (c.tier !== 1 && tech.rounds.length > 0) {
      done += 1;
      researched.add(c.companyId);
      for (const round of tech.rounds) proposed.push({ companyKey: c.companyId, company: c.name, domain: meta?.domain ?? null, tier: c.tier, vertical: meta?.vertical ?? null, round });
      await saveSteps(supabase, runId, { ...run.value.steps, "3": { status: "open", proposed, usd: spent, researched: Array.from(researched), boards } });
      continue;
    }
    const res = await researchRounds(
      supabase,
      { clientId: run.value.client_id ?? "", actor },
      { name: c.name, domain: meta?.domain ?? null, tier: c.tier },
      [
        ...mine.map((r) => ({ roundType: r.roundType, date: r.date, investors: r.investors.map((i) => `${i.name}${i.lead ? " (lead)" : ""}${i.boardSeat ? " (board)" : ""}`) })),
        // What Tech.eu already has, so the research looks for what's missing (leads, board seats) rather than the rounds again.
        ...tech.rounds.map((r) => ({ roundType: r.roundType, date: r.date, investors: r.investors.map((i) => i.name) })),
      ],
      today(),
    );
    done += 1;
    if (!res.ok) {
      failed.push(`${c.name}: ${res.error}`);
      if (tech.rounds.length) {
        researched.add(c.companyId);
        for (const round of tech.rounds) proposed.push({ companyKey: c.companyId, company: c.name, domain: meta?.domain ?? null, tier: c.tier, vertical: meta?.vertical ?? null, round });
        await saveSteps(supabase, runId, { ...run.value.steps, "3": { status: "open", proposed, usd: spent, researched: Array.from(researched), boards } });
      }
      continue;
    }
    spent += res.usd;
    researched.add(c.companyId);
    // Direct competitors: research (leads, board seats) merged with Tech.eu's dated rounds.
    for (const round of mergeRounds(res.value, tech.rounds)) proposed.push({ companyKey: c.companyId, company: c.name, domain: meta?.domain ?? null, tier: c.tier, vertical: meta?.vertical ?? null, round });
    // Saved after each company, so a cut-off request loses nothing it paid for.
    await saveSteps(supabase, runId, { ...run.value.steps, "3": { status: "open", proposed, usd: spent, researched: Array.from(researched), boards } });
  }
  const left = comps.value.filter((c) => !researched.has(c.companyId)).length;
  await log(supabase, runId, 3, "research", { companies: done, rounds: proposed.length, failed: failed.length, usd: spent, left }, actor);
  return { ok: true, value: { proposed, failed, usd: spent, researched: researched.size, left } };
}

/**
 * Confirms Step 3: each kept round goes through Add a Deal (find before create;
 * the same company + type within 60 days fills the existing round; a lead is
 * upgraded), with clientRef = the client, then the run's batches are published.
 */
export async function confirmDeals(supabase: ServiceClient, runId: string, deals: ProposedDeal[], actor: string): Promise<Result<{ batches: number; version: string | null; notes: string[] }>> {
  const run = await loadRun(supabase, runId);
  if (!run.ok) return run;
  if (run.value.steps["2"]?.status !== "confirmed") return { ok: false, error: "Confirm Step 2 first." };
  if (run.value.steps["3"]?.status === "confirmed") return { ok: false, error: "Step 3 is already confirmed." };
  const comps = await loadComparables(supabase, runId);
  if (!comps.ok) return comps;
  const keys = new Map(comps.value.map((c) => [c.companyId, c]));
  const rpc = supabaseRpc(supabase);
  const prior: StepState = run.value.steps["3"] ?? { status: "open" };
  // Batches staged by an earlier, interrupted confirm are kept and published with these.
  const batchIds: string[] = [...(prior.batchIds ?? [])];
  const notes: string[] = [];
  const save = (extra: Partial<StepState>) => saveSteps(supabase, runId, { ...run.value.steps, "3": { ...prior, ...extra, batchIds } });
  for (const d of deals) {
    if (!keys.has(d.companyKey)) {
      notes.push(`${d.company}: not one of this run's comparables; skipped`);
      continue;
    }
    const companyId = d.companyKey.startsWith("new:") ? null : d.companyKey;
    // A new company enters the database with its OWN vertical (from Step 2), never the client's by default.
    const vertical = d.vertical ?? null;
    if (!companyId && !vertical) {
      notes.push(`${d.company}: new to the database and has no vertical; set "vertical" on its rows, then confirm again`);
      continue;
    }
    // A board seat found in a filing is written on this company's investor row for that fund, when the fund is in this round.
    const seats = (prior.boards ?? []).filter((b) => b.companyKey === d.companyKey).flatMap((b) => b.seats);
    const withBoards = d.round.investors.map((i) => (seats.some((seat) => fundKey(seat.firmName) === fundKey(i.name)) ? { ...i, boardSeat: true } : i));
    try {
      const res = await addDeal(rpc, actor, {
        company: { name: d.company, website: d.domain, companyId, fields: companyId ? undefined : { Vertical: vertical } },
        round: { type: d.round.roundType, date: d.round.date, precision: d.round.precision, amount: d.round.amount, currency: d.round.currency },
        investors: withBoards.map((i) => ({ name: i.name, lead: i.lead, boardSeat: i.boardSeat })),
        source: `Matching research · ${d.round.source}`,
        clientRef: run.value.client_id,
      });
      if (res.ok) {
        batchIds.push(res.batchId);
        await save({});
      } else notes.push(`${d.company} ${d.round.roundType} ${d.round.date}: ${res.error}`);
      if ("notes" in res && res.notes) notes.push(...res.notes.map((n) => `${d.company}: ${n}`));
    } catch (err) {
      notes.push(`${d.company} ${d.round.roundType}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  let version: string | null = null;
  if (batchIds.length) {
    try {
      const published = await publishOwnBatches(rpc, actor, batchIds);
      if (published.ok) version = published.version;
      else notes.push(`Publish: ${published.error} (confirm again to retry; the staged batches are kept)`);
    } catch (err) {
      notes.push(`Publish: ${err instanceof Error ? err.message : String(err)} (confirm again to retry)`);
    }
  }
  // New comparables now exist in the database: replace their "new:" keys.
  for (const c of comps.value.filter((x) => x.companyId.startsWith("new:"))) {
    const key = c.companyId.slice(4);
    const found = await findCompany(rpc, { domain: key.includes(".") ? key : null, name: c.name });
    const id = found.find((f) => !f.staged)?.id;
    if (id) await supabase.from("mx_comparables").update({ company_id: id }).eq("run_id", runId).eq("company_id", c.companyId);
  }
  // Rounds were sent but none could be added (each one refused): the step stays open, so they can be fixed and confirmed again.
  const noneAdded = deals.length > 0 && batchIds.length === 0;
  const confirmed = !noneAdded && (version !== null || batchIds.length === 0);
  await save(confirmed ? { status: "confirmed", confirmedBy: actor, confirmedAt: new Date().toISOString(), publishedVersion: version } : { status: "open" });
  await log(supabase, runId, 3, confirmed ? "confirm" : "confirm_incomplete", { deals: deals.length, batches: batchIds.length, notes: notes.length }, actor, { notes, version });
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

/** The client's exclusions as FirmIDs: profile exclusions (name or website), earlier rejections, funds hidden for all clients. */
async function exclusionsFor(
  supabase: ServiceClient,
  clientId: string | null,
  profile: RunProfile,
  funds: Map<string, Fund>,
): Promise<Result<{ firmIds: Map<string, string>; blockedDomains: Set<string> }>> {
  const firmIds = new Map<string, string>();
  const byKey = new Map<string, string[]>();
  funds.forEach((f) => {
    for (const k of [fundKey(f.name), f.domain ?? ""].filter(Boolean)) byKey.set(k, [...(byKey.get(k) ?? []), f.firmId]);
  });
  const addNames = (names: string[], reason: string) => {
    for (const n of names) {
      const raw = n.trim().toLowerCase();
      const k = raw.includes(".") && !raw.includes(" ") ? raw.replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0] : fundKey(n);
      if (!k) continue;
      for (const id of byKey.get(k) ?? []) if (!firmIds.has(id)) firmIds.set(id, reason);
    }
  };
  addNames(profile.exclusions.noGo, "Client exclusion");
  addNames(profile.exclusions.existingInvestors, "Existing investor");
  addNames(profile.exclusions.alreadyPitched, "Already pitched");
  if (clientId) {
    const reviews = await selectAll<{ firm_id: string }>((from, to) => supabase.from("match_reviews").select("firm_id").eq("client_id", clientId).eq("status", "no").order("firm_id").range(from, to));
    if (!reviews.ok) return reviews;
    for (const r of reviews.rows) if (!firmIds.has(r.firm_id)) firmIds.set(r.firm_id, "Rejected for this client earlier");
  }
  const hidden = await selectAll<{ firm_id: string }>((from, to) => supabase.from("match_suppressions").select("firm_id").order("firm_id").range(from, to));
  if (!hidden.ok) return hidden;
  for (const r of hidden.rows) if (!firmIds.has(r.firm_id)) firmIds.set(r.firm_id, "Hidden for all clients");
  const blocked = await loadBlockedDomains(supabase);
  // An unreadable firm block must not silently let blocked domains through.
  if (blocked.error) return { ok: false, error: `Could not read the bounce blocks: ${blocked.error}` };
  return { ok: true, value: { firmIds, blockedDomains: blocked.blocked } };
}

export type BuiltRun = ReturnType<typeof build> & { plan: ReturnType<typeof buildPlan>; noContact: string[]; summary: BuildSummary };

/** The settings a build uses: what was asked now, else what the run last used, else the config's defaults. Kept inside the slider's range. */
export function buildSettings(run: Pick<RunRow, "steps" | "config">, asked: Partial<BuildSettings> = {}): BuildSettings {
  const saved = run.steps["4"]?.settings;
  const range = SCORING.lookalikeRange;
  const raw = Number(asked.lookalikeCut ?? saved?.lookalikeCut ?? SCORING.lookalikeCut);
  const cut = Number.isFinite(raw) ? Math.min(range.max, Math.max(range.min, Math.round(raw * 100) / 100)) : SCORING.lookalikeCut;
  return { lookalikeCut: cut, profile: asked.profile ?? saved?.profile ?? true, legacy: asked.legacy ?? saved?.legacy ?? true };
}

type Legacy = { planned: { firmId: string; rank: number }[]; planAt: string | null; roster: string[]; contacted: Set<string> };

/**
 * The client's current list and what its live campaign has done with it: the
 * confirmed legacy plan (the funds chosen for sending), the wider roster, and
 * every fund already emailed or queued in Instantly. Read only. A read that
 * fails stops the build: a list built without it could email a fund twice.
 */
async function legacyFor(supabase: ServiceClient, clientId: string): Promise<Result<Legacy>> {
  const plan = await supabase.from("match_plans").select("fund_ids, funds, confirmed_at").eq("client_id", clientId).is("cleared_at", null).order("confirmed_at", { ascending: false }).limit(1).maybeSingle<{ fund_ids: string[] | null; funds: { firmId?: string; rank?: number }[] | null; confirmed_at: string | null }>();
  if (plan.error) return { ok: false, error: `The client's current plan could not be read (${plan.error.message}).` };
  const roster = await supabase.from("final_rosters").select("fund_ids").eq("client_id", clientId).is("cleared_at", null).order("confirmed_at", { ascending: false }).limit(1).maybeSingle<{ fund_ids: string[] | null }>();
  if (roster.error) return { ok: false, error: `The client's current roster could not be read (${roster.error.message}).` };
  const sent = await selectAll<{ firm_id: string | null; pushed_at: string | null; sent_at: string | null; first_sent_at: string | null }>((from, to) =>
    supabase.from("outreach_messages").select("firm_id, pushed_at, sent_at, first_sent_at").eq("client_id", clientId).order("id").range(from, to),
  );
  if (!sent.ok) return { ok: false, error: `The client's sent emails could not be read (${sent.error}).` };
  // The planned funds are `fund_ids` (the funds chosen for sending). `funds` describes the whole roster
  // with its ranks, so it only supplies the order, never the membership.
  const rankOf = new Map((plan.data?.funds ?? []).filter((f) => typeof f?.firmId === "string").map((f, i) => [String(f.firmId), Number.isFinite(Number(f.rank)) ? Number(f.rank) : i + 1]));
  const planned = (plan.data?.fund_ids ?? [])
    .map((firmId, i) => ({ firmId: String(firmId), rank: rankOf.get(String(firmId)) ?? 100000 + i }))
    .sort((a, b) => a.rank - b.rank);
  const seen = new Set<string>();
  return {
    ok: true,
    value: {
      planned: planned.filter((f) => !seen.has(f.firmId) && seen.add(f.firmId)),
      planAt: plan.data?.confirmed_at ?? null,
      roster: Array.from(new Set((roster.data?.fund_ids ?? []).map(String))),
      // Queued in Instantly counts: the live campaign will send it.
      contacted: new Set(sent.rows.filter((m) => m.firm_id && (m.first_sent_at || m.sent_at || m.pushed_at)).map((m) => String(m.firm_id))),
    },
  };
}

/** The current plan against a build's result (lib/mx/planner.ts LegacyComparison). */
function compareLegacy(legacy: Legacy, result: ReturnType<typeof build>): LegacyComparison | null {
  if (!legacy.planned.length) return null;
  const engineFound = (x: Candidate) => x.ways.some((w) => w.how !== "legacy");
  const good = new Map<string, Candidate>();
  for (const x of [...result.list, ...result.alreadyContacted, ...result.removedByClient]) if (engineFound(x)) good.set(x.firmId, x);
  const out = new Map<string, Candidate>();
  for (const x of [...result.filteredOut, ...result.removedConflicts]) if (engineFound(x)) out.set(x.firmId, x);
  const split = () => ({ emailed: 0, notEmailed: 0 });
  const found = split();
  const leftOut = split();
  const notFound = split();
  const reasons = new Map<string, number>();
  for (const f of legacy.planned) {
    const key = legacy.contacted.has(f.firmId) ? "emailed" : "notEmailed";
    if (good.has(f.firmId)) found[key] += 1;
    else if (out.has(f.firmId)) {
      leftOut[key] += 1;
      const x = out.get(f.firmId)!;
      const why = x.conflict?.kind === "removed" && !x.excludedBy && x.filter?.passed ? "Led a round or sits on the board at a direct competitor" : (x.excludedBy ?? (x.filter?.failedBy ? `Filter: ${x.filter.failedBy.replace(/_/g, " ")}` : "Left out"));
      reasons.set(why, (reasons.get(why) ?? 0) + 1);
    } else notFound[key] += 1;
  }
  const emailedCount = legacy.planned.filter((f) => legacy.contacted.has(f.firmId)).length;
  return {
    planned: legacy.planned.length,
    emailed: emailedCount,
    notEmailed: legacy.planned.length - emailedCount,
    found,
    leftOut: { ...leftOut, reasons: Array.from(reasons, ([reason, funds]) => ({ reason, funds })).sort((a, b) => b.funds - a.funds || a.reason.localeCompare(b.reason)) },
    notFound,
    carriedOnly: result.counts.viaLegacy ?? 0,
    roster: legacy.roster.length ? { total: legacy.roster.length, found: legacy.roster.filter((id) => good.has(id)).length } : null,
    planAt: legacy.planAt,
  };
}

/** The columns the profile pre-selection reads (no contacts, no text): what toFund needs for the filters. */
const PROFILE_COLUMNS = "firm_id, firm_name, geography, stage, sectors_from_deals, verticals_from_deals, industry_self_declared, vertical_self_declared, financing_type, invests_in_funds, cheque_min_gbp, cheque_max_gbp, website_domain, activity_status, status_note, mandate, mandate_strength, mandate_sectors";

/**
 * Steps 4–9 in one pass (deterministic; re-run whenever the client's choices
 * change). Loads every fund the steps meet, in up to four rounds (mega list,
 * siblings, co-investors, then any fund they named), then saves the list and
 * the plan to mx_candidates and mx_plan.
 */
export async function buildRun(supabase: ServiceClient, runId: string, actor: string, options: { save?: boolean; start?: string; settings?: Partial<BuildSettings> } = {}): Promise<Result<BuiltRun>> {
  const run = await loadRun(supabase, runId);
  if (!run.ok) return run;
  const settings = buildSettings(run.value, options.settings);
  // A stored config may predate a value: today's fills the gap, one level down for `profile` too, so what is saved back is complete.
  const config = { ...SCORING, ...(run.value.config ?? {}), profile: { ...SCORING.profile, ...(run.value.config?.profile ?? {}) } };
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
    // Stored siblings are not read: lookalikes are computed live below, with no count limit.
    for (const row of await firmsByIds(rpc, want, 0)) funds.set(String(row.firm.firm_id), toFund(row));
  };
  await load(rounds.flatMap((r) => r.investors.map((i) => i.firmId).filter((v): v is string => Boolean(v))));

  // Lookalikes of every fund in the comparables' rounds, scored against the whole database now
  // (a few seconds), so neither the stored top 20 nor any count caps the list (CEO, 2026-12-30).
  // Scored once down to the lowest setting the planner sizes, then cut at this build's setting.
  const directIds = Array.from(funds.keys());
  const direct = new Set(directIds);
  const ladderCuts = SCORING.lookalikeRange.ladder;
  const floor = Math.min(settings.lookalikeCut, ...ladderCuts);
  let lookalikes: Map<string, { firmId: string; score: number }[]>;
  // Each lookalike fund (not a direct investor) with its best similarity to any source: what the planner sizes other settings from.
  const bestSimilarity = new Map<string, number>();
  try {
    const inputs = await similarityInputs(rpc);
    const model = buildModel(inputs.firms, inputs.investments);
    const wide = new Map(directIds.map((id) => [id, lookalikesAbove(model, id, floor)]));
    lookalikes = new Map(Array.from(wide, ([id, list]) => [id, list.filter((s) => s.score >= settings.lookalikeCut)]));
    wide.forEach((list) => {
      for (const s of list) if (!direct.has(s.firmId) && s.score > (bestSimilarity.get(s.firmId) ?? 0)) bestSimilarity.set(s.firmId, s.score);
    });
  } catch (err) {
    return { ok: false, error: `Lookalikes could not be computed from the Funds Database (${(err as Error)?.message ?? err}).` };
  }
  await load(Array.from(lookalikes.values()).flatMap((list) => list.map((s) => s.firmId)));
  const coRounds = (await roundsOf(rpc, { firmIds: Array.from(funds.keys()) })).map(toRound);
  await load(coRounds.flatMap((r) => r.investors.map((i) => i.firmId).filter((v): v is string => Boolean(v))));

  const taxonomy = await import("@/lib/taxonomy/server").then((m) => m.loadTaxonomy(supabase));
  if (!taxonomy.ok) return taxonomy;
  const fof = await loadFofExceptions(supabase);
  const fofApproved = new Set(fof.ok ? Array.from(fof.value.values()).filter((f) => f.status === "approved").map((f) => f.firmId) : []);
  applyFofExceptions(funds, fofApproved);

  // Funds the client named: found in the database by FirmID, website or name, and loaded.
  const namedIds: string[] = [];
  for (const n of run.value.profile.namedFunds) {
    const v = n.trim();
    const looksLikeId = /^(F\d{5,}|(RUP|LND|FF|FDNA)-[0-9A-Za-z]+)$/.test(v);
    const tries = [looksLikeId ? { firmId: v } : null, v.includes(".") && !v.includes(" ") ? { website: v } : null, { name: v }].filter(Boolean) as { firmId?: string; website?: string; name?: string }[];
    for (const t of tries) {
      const hit = ((await findFirm(rpc, t)) as { id: string; staged?: boolean }[]).find((f) => !f.staged);
      if (hit) {
        namedIds.push(hit.id);
        break;
      }
    }
  }
  await load(namedIds);
  const taxonomyChecks = taxonomyResolvers(taxonomy.value);
  // Profile matches: every active fund whose stated stage, sector and geography fit the client.
  // Read light (no contacts) for the whole database, checked with the engine's own rule, and only the fits are loaded.
  const profileFunds: string[] = [];
  if (settings.profile) {
    const light = await selectAll<Record<string, string | null>>((from, to) => supabase.from("fdb_firms").select(PROFILE_COLUMNS).order("firm_id").range(from, to));
    if (!light.ok) return { ok: false, error: `Profile matches could not be read from the Funds Database (${light.error}).` };
    for (const row of light.rows) {
      const id = String(row.firm_id);
      // A fund already loaded is still tried: being a co-investor in one round, say, is not a way onto the list,
      // and must not keep out a fund that fits. The build skips the ones that are on the list another way.
      const fund = funds.get(id) ?? toFund({ firm: row, contacts: [], siblings: [] });
      // An approved fund-of-funds exception counts here as it does for loaded funds.
      if (fofApproved.has(id)) fund.investsInFunds = false;
      if (profileMatch(fund, prof.value, taxonomyChecks, config)) profileFunds.push(id);
    }
    await load(profileFunds);
  }
  // The client's current plan and live campaign: funds already emailed are kept off the list,
  // and (with the setting on) the planned funds not emailed yet are carried over.
  let legacy: Legacy = { planned: [], planAt: null, roster: [], contacted: new Set() };
  if (run.value.client_id) {
    const read = await legacyFor(supabase, run.value.client_id);
    if (!read.ok) return read;
    legacy = read.value;
  }
  const carried = settings.legacy ? legacy.planned.filter((f) => !legacy.contacted.has(f.firmId)) : [];
  await load(carried.map((f) => f.firmId));
  // Mandate Match: every fund whose mandate holds a box the client ticked (or the umbrella), loaded like the others.
  const ticked = prof.value.mandates ?? [];
  if (ticked.length) {
    const wanted = Array.from(new Set([...ticked, ...(mandateMatch([UMBRELLA], ticked).length ? [UMBRELLA] : [])]));
    let mandateIds: string[];
    try {
      mandateIds = (await rpc("fdb_firms_with_mandate", { p_mandates: wanted })) as string[];
    } catch (err) {
      return { ok: false, error: `Mandate Match could not read the Funds Database (${(err as Error)?.message ?? err}). Re-run portal/supabase/fdb_tables.sql and fdb_functions.sql.` };
    }
    await load(mandateIds);
  }
  const named = Array.from(new Set([...namedIds, ...matchNamedFunds(run.value.profile.namedFunds, funds)]));
  const excluded = await exclusionsFor(supabase, run.value.client_id, run.value.profile, funds);
  if (!excluded.ok) return excluded;
  const exclusions = excluded.value;

  // The client's choices, kept across rebuilds.
  const prior = await selectAll<{ firm_id: string; brought_back: boolean; removed_by_client: boolean }>((from, to) =>
    supabase.from("mx_candidates").select("firm_id, brought_back, removed_by_client").eq("run_id", runId).or("brought_back.eq.true,removed_by_client.eq.true").order("firm_id").range(from, to),
  );
  if (!prior.ok) return prior;
  const priorRows = prior.rows;

  // Board seats found in filings, keyed to the comparables as they stand now (a new company's key changes once added).
  const step3Boards = (run.value.steps["3"]?.boards ?? []) as CompanyBoards[];
  const boardSeats = step3Boards.flatMap((b) => {
    const comp = comps.value.find((c) => c.companyId === b.companyKey) ?? comps.value.find((c) => c.name.toLowerCase() === b.company.toLowerCase());
    return comp ? b.seats.map((seat) => ({ companyId: comp.companyId, firmId: seat.firmId, person: seat.person, date: seat.filed || null, source: seat.source })) : [];
  });
  await load(boardSeats.map((b) => b.firmId));

  // Again, for the funds loaded after the first pass (client-named, mandate, board seats).
  applyFofExceptions(funds, fofApproved);

  const result = build({
    boardSeats,
    client: prof.value,
    comparables: comps.value,
    rounds,
    coRounds,
    funds,
    clientNamed: named,
    broughtBack: new Set(priorRows.filter((r) => r.brought_back).map((r) => r.firm_id)),
    removedByClient: new Set(priorRows.filter((r) => r.removed_by_client).map((r) => r.firm_id)),
    exclusions,
    resolvers: taxonomyChecks,
    asOf: today(),
    config,
    lookalikes,
    lookalikeCut: settings.lookalikeCut,
    profileFunds,
    contacted: legacy.contacted,
    carried,
  });
  const { noContact } = assignContacts(result.list, funds);
  // The plan counts every fund on the list: one with no contact yet gets one found before its sending day.
  // A stated specialist is Wave 3 with no link to a comparable: the Soft Launch must not send it ahead of Wave 1.
  const planFunds = result.list.map((x) => ({ firmId: x.firmId, contactId: x.contact?.id ?? null, wave: x.wave ?? 3, rank: x.rank, late: x.ways.length > 0 && x.ways.every((w) => w.how === "profile") }));
  const planSettings = { start: options.start ?? nextWeekday(today()), ...DEFAULT_PLAN, isSendingDay: weekdays };
  const plan = buildPlan(planFunds, planSettings);
  // The other settings, sized against this list (lib/mx/planner.ts estimateAtCut).
  const onListIds = new Set(result.list.map((x) => x.firmId));
  const atBuilt = Array.from(bestSimilarity).filter(([, score]) => score >= settings.lookalikeCut);
  const passRate = atBuilt.length ? atBuilt.filter(([id]) => onListIds.has(id)).length / atBuilt.length : null;
  const fallbackRate = result.counts.megaList ? Math.min(1, (result.counts.viaDeal ?? 0) / result.counts.megaList) : 0;
  // Funds on the list only as lookalikes, with their best similarity: a higher setting drops the ones below it.
  // One that is also on the current plan, or fits the profile, would stay on the list another way, so it is not counted.
  const staysAnyway = new Set([...carried.map((f) => f.firmId), ...profileFunds]);
  const lookalikeOnly = result.list
    .filter((x) => !x.clientNamed && !staysAnyway.has(x.firmId) && x.ways.length > 0 && x.ways.every((w) => w.how === "sibling"))
    .map((x) => Math.max(...x.ways.map((w) => w.similarity ?? 0)));
  const ladder: BuildSummary["ladder"] = Array.from(new Set([...ladderCuts, settings.lookalikeCut]))
    .sort((a, b) => b - a)
    .map((cut) => ({
      cut,
      funds: Array.from(bestSimilarity.values()).filter((score) => score >= cut).length,
      estimate: estimateAtCut({
        cut,
        builtCut: settings.lookalikeCut,
        onList: result.counts.onList,
        extra: Array.from(bestSimilarity).filter(([id, score]) => score >= cut && score < settings.lookalikeCut && !onListIds.has(id)).length,
        dropped: lookalikeOnly.filter((score) => score < cut).length,
        passRate,
        fallbackRate,
      }),
    }));
  const summary: BuildSummary = {
    settings,
    counts: result.counts,
    size: { all: planSize(plan), contactsOnly: planSize(buildPlan(planFunds, planSettings, { contactsOnly: true })) },
    noContact: noContact.length,
    ladder,
    legacy: compareLegacy(legacy, result),
    start: planSettings.start,
    at: new Date().toISOString(),
  };

  if (options.save !== false) {
    const saved = await saveBuilt(supabase, runId, result, plan);
    if (!saved.ok) return saved;
    // The settings and the numbers stay with the run: a rebuild (a fund removed or brought back) uses the same settings.
    // The steps are read again first: a build takes up to a minute, and a step changed meanwhile (a profile
    // saved in another tab reopens Step 1) must not be written back as it was when the build began.
    const fresh = await loadRun(supabase, runId);
    if (!fresh.ok) return fresh;
    // The run now holds a list built under today's rules: its stored config says so.
    const kept = await saveSteps(supabase, runId, { ...fresh.value.steps, "4": { ...(fresh.value.steps["4"] ?? {}), status: "open", settings, summary } }, { config, config_version: CONFIG_VERSION });
    if (!kept.ok) return kept;
    await log(supabase, runId, 4, "build", { ...result.counts, noContact: noContact.length, planEmails: plan.emails.length, months: plan.months.length, sendingDays: plan.sendingDays, lookalikeCut: settings.lookalikeCut, profile: settings.profile ? 1 : 0, legacy: settings.legacy ? 1 : 0 }, actor);
  }
  return { ok: true, value: { ...result, plan, noContact, summary } };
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
    found: x.ways.map((w) => ({ how: w.how, score: w.score, source_firm_id: w.sourceFirmId ?? null, rounds: w.rounds?.map((r) => r.roundId) ?? null, shared: w.sharedRounds ?? null, similarity: w.similarity ?? null, mandates: w.mandates ?? null, strength: w.strength ?? null })),
    parts: { base: x.base, adjustments: x.adjustments, ways: x.ways },
    filters: x.filter?.checks ?? {},
    flags: [...(x.filter?.unknown.map((u) => `unknown_${u}`) ?? []), ...(x.mandateMismatch ? ["mandate_mismatch"] : []), ...(x.carried ? ["carried_over"] : [])],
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
  // Upsert every row with this build's stamp, then remove rows of earlier
  // builds that are no longer met. A failed write leaves the earlier rows, and
  // the client's choices with them, in place.
  const stamp = new Date().toISOString();
  const all = [...result.list, ...result.removedConflicts, ...result.filteredOut, ...result.removedByClient, ...result.alreadyContacted].map((x) => ({ ...candidateRow(runId, x), updated_at: stamp }));
  for (let i = 0; i < all.length; i += 500) {
    const { error } = await supabase.from("mx_candidates").upsert(all.slice(i, i + 500), { onConflict: "run_id,firm_id" });
    if (error) return { ok: false, error: error.message };
  }
  // A fund this build did not reach (the similarity setting was raised, profile matches switched off) keeps its
  // row when it carries a choice made by hand: lowering the setting again must not bring a removed fund back.
  // It is kept off the list (no rank, wave or contact) until a build reaches it again.
  const stale = await supabase.from("mx_candidates").delete().eq("run_id", runId).lt("updated_at", stamp).eq("removed_by_client", false).eq("brought_back", false);
  if (stale.error) return { ok: false, error: stale.error.message };
  const parked = await supabase
    .from("mx_candidates")
    .update({ rank: null, wave: null, contact_id: null, contact_status: null, excluded_by: "Not reached with the current settings", updated_at: stamp })
    .eq("run_id", runId)
    .lt("updated_at", stamp);
  if (parked.error) return { ok: false, error: parked.error.message };
  // The plan is derived from the list and rebuilt whole (no choices live in it).
  const rows = plan.emails.map((e) => ({ run_id: runId, firm_id: e.firmId, contact_id: e.contactId, kind: e.kind, planned_on: e.day, month: e.month, wave: e.wave }));
  const del = await supabase.from("mx_plan").delete().eq("run_id", runId);
  if (del.error) return { ok: false, error: del.error.message };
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
