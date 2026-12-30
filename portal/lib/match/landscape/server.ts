import "server-only";
import { randomUUID } from "node:crypto";
import { callClaudeAgent, callClaudeTool, webSearchTool, type ClaudeUsage } from "@/lib/anthropic";
import { promptSystem } from "@/lib/prompts";
import { loadPrompt } from "@/lib/prompts-server";
import { loadCompanyProfile } from "@/lib/company-profile/server";
import { loadProfileState } from "@/lib/match/profile-server";
import type { createServiceClient } from "@/lib/supabase/admin";
import { MAX_COMPETITORS, cleanUrl, orderCompetitors, sameName, type Competitor, type LinkState } from "./core.ts";
import { cleanInvestor, cleanInvestorList, coInvestorsOf, mergeInvestor, orderInvestors, type Investor, type ResearchState } from "./investors.ts";
import { checkInvestors, domainOf, type Bucket, type CheckRow, type InvestorDecision, type WebsiteSuggestion } from "./check.ts";
import { GEO_BUCKETS, buildDryData, expandStage, type DryStep } from "@/lib/match/dry/core";
import { cleanLabels } from "@/lib/match/lessons/core";
import { loadLessons, saveLesson } from "@/lib/match/lessons/server";
import { matchDataSnapshot } from "@/lib/match/tiers/server";
import { addFund, addedForLandscape } from "@/lib/match/added/server";
import { lookAlikes } from "./lookalike.ts";
import type { LandscapeKind } from "./kind.ts";
import { loadClientFeedback } from "@/lib/client-feedback-server";
import { feedbackText } from "@/lib/client-feedback";

export type { LandscapeKind };

type ServiceClient = ReturnType<typeof createServiceClient>;
type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export const LANDSCAPE_MIGRATION = "The Step 2 table is missing. Run portal/supabase/competitive_landscape.sql in the Supabase SQL editor.";

export function landscapeTableError(message: string, code?: string) {
  return code === "42P01" || code === "PGRST205" || /competitor_landscapes/.test(message) || message.toLowerCase().includes("schema cache")
    ? LANDSCAPE_MIGRATION
    : message;
}

export type Landscape = {
  id: string;
  status: "draft" | "confirmed";
  competitors: Competitor[];
  unfundedNamed: string[];
  clientNamed: string[];
  searchedAt: string;
  searchedBy: string | null;
  confirmedAt: string | null;
  confirmedBy: string | null;
  /** Step 2B. */
  investors: Investor[];
  research: Record<string, ResearchState>;
  investorsStatus: "none" | "draft" | "confirmed";
  investorsConfirmedAt: string | null;
  investorsConfirmedBy: string | null;
};

type Row = {
  id: string;
  status: "draft" | "confirmed";
  competitors: unknown[];
  unfunded_named: string[];
  client_named: string[];
  searched_at: string;
  searched_by: string | null;
  confirmed_at: string | null;
  confirmed_by: string | null;
  investors: unknown[] | null;
  investor_research: Record<string, ResearchState> | null;
  investors_status: "none" | "draft" | "confirmed" | null;
  investors_confirmed_at: string | null;
  investors_confirmed_by: string | null;
};

const COLUMNS =
  "id, status, competitors, unfunded_named, client_named, searched_at, searched_by, confirmed_at, confirmed_by, investors, investor_research, investors_status, investors_confirmed_at, investors_confirmed_by";

function fromRow(row: Row): Landscape {
  return {
    id: row.id,
    status: row.status,
    competitors: orderCompetitors(row.competitors ?? [], () => randomUUID()),
    unfundedNamed: row.unfunded_named ?? [],
    clientNamed: row.client_named ?? [],
    searchedAt: row.searched_at,
    searchedBy: row.searched_by,
    confirmedAt: row.confirmed_at,
    confirmedBy: row.confirmed_by,
    investors: cleanInvestorList(row.investors ?? [], () => randomUUID()),
    research: row.investor_research ?? {},
    investorsStatus: row.investors_status ?? "none",
    investorsConfirmedAt: row.investors_confirmed_at,
    investorsConfirmedBy: row.investors_confirmed_by,
  };
}

export async function currentLandscape(supabase: ServiceClient, clientId: string, kind: LandscapeKind = "competitors"): Promise<Result<Landscape | null>> {
  const { data, error } = await supabase
    .from("competitor_landscapes")
    .select(COLUMNS)
    .eq("client_id", clientId)
    .eq("kind", kind)
    .is("cleared_at", null)
    .order("searched_at", { ascending: false })
    .limit(1)
    .maybeSingle<Row>();
  if (error) return { ok: false, error: landscapeTableError(error.message, error.code) };
  return { ok: true, value: data ? fromRow(data) : null };
}

/**
 * Whether a layer (Step 2 competitors, Step 3 comparables) is done: its list
 * confirmed and, unless it was confirmed empty (skipped), its investors, the
 * database check and the adds confirmed. With the reason when it isn't.
 */
export async function layerDone(
  supabase: ServiceClient,
  clientId: string,
  kind: LandscapeKind,
): Promise<Result<{ done: boolean; reason: string; skipped: boolean; landscape: Landscape | null }>> {
  const step = kind === "comparables" ? "3" : "2";
  const land = await currentLandscape(supabase, clientId, kind);
  if (!land.ok) return land;
  const l = land.value;
  if (!l || l.status !== "confirmed") return { ok: true, value: { done: false, reason: `Step ${step} isn't done yet.`, skipped: false, landscape: l } };
  if (l.competitors.length === 0) return { ok: true, value: { done: true, reason: "", skipped: true, landscape: l } };
  if (l.investorsStatus !== "confirmed") return { ok: true, value: { done: false, reason: `Step ${step} isn't done (${step}B isn't confirmed).`, skipped: false, landscape: l } };
  const check = await checkAgainstDatabase(supabase, clientId, kind);
  if (!check.ok) return check;
  if (!check.value.confirmedAt) return { ok: true, value: { done: false, reason: `Step ${step} isn't done (${step}C isn't confirmed).`, skipped: false, landscape: l } };
  if (!check.value.addedConfirmedAt) return { ok: true, value: { done: false, reason: `Step ${step} isn't done (${step}D isn't confirmed).`, skipped: false, landscape: l } };
  return { ok: true, value: { done: true, reason: "", skipped: false, landscape: l } };
}

/** The client's confirmed Step 1 list, which Step 2 builds on. */
export async function confirmedDryList(supabase: ServiceClient, clientId: string): Promise<Result<string | null>> {
  const { data, error } = await supabase
    .from("dry_match_lists")
    .select("id")
    .eq("client_id", clientId)
    .is("cleared_at", null)
    .order("confirmed_at", { ascending: false })
    .limit(1)
    .maybeSingle<{ id: string }>();
  if (error) return { ok: false, error: error.message };
  return { ok: true, value: data?.id ?? null };
}

// ---------------------------------------------------------------------------
// What the client said

type CompanyFacts = {
  name: string;
  website: string;
  oneLiner: string;
  product: string;
  customers: string;
  model: string;
  sectors: string[];
  stage: string;
  hq: string;
  markets: string[];
  /** The founder's own words about competitors: profile list and intake note. */
  clientText: string;
  clientList: string[];
  /** Taxonomy labels the competitors' fields must use. */
  sectorLabels: string[];
  stageLabels: string[];
};

async function companyFacts(supabase: ServiceClient, clientId: string): Promise<Result<CompanyFacts>> {
  const state = await loadProfileState(supabase, clientId);
  if (!state.ok) return { ok: false, error: state.error };
  if (!state.value) return { ok: false, error: "This client has no company profile yet." };
  const loaded = await loadCompanyProfile(supabase, clientId, state.value);
  if (!loaded.ok) return { ok: false, error: loaded.error };
  const p = loaded.value.profile;
  const nodes = Array.from(loaded.value.index.nodes.values()).filter((node) => node.status === "active");
  const sectorLabels = nodes.filter((node) => node.dimension === "sector" && node.kind === "sector").map((node) => node.label).sort();
  const stageLabels = nodes
    .filter((node) => node.dimension === "stage" && node.kind === "stage")
    .sort((a, b) => Number(a.attrs.ladder ?? 99) - Number(b.attrs.ladder ?? 99))
    .map((node) => node.label);
  const { data: interview } = await supabase
    .from("intake_interviews")
    .select("topic_status")
    .eq("client_id", clientId)
    .maybeSingle<{ topic_status: Record<string, { note?: string }> | null }>();
  const note = interview?.topic_status?.competitors?.note?.trim() ?? "";
  const clientList = p.exclusions.competitors.map((s) => s.trim()).filter(Boolean);
  return {
    ok: true,
    value: {
      name: p.identity.name,
      website: p.identity.website,
      oneLiner: p.identity.oneLiner,
      product: p.business.product?.text ?? "",
      customers: p.business.customers?.text ?? "",
      model: p.business.businessModel,
      sectors: p.sectors.map((s) => `${s.label} (${s.role})`),
      stage: p.stage?.label ?? "",
      hq: [p.hq.city, p.hq.state?.label, p.hq.country?.label].filter(Boolean).join(", "),
      markets: p.markets.map((m) => m.label),
      clientText: [clientList.length ? `Competitors listed in the profile: ${clientList.join(", ")}` : "", note ? `Intake note on competitors: ${note}` : ""]
        .filter(Boolean)
        .join("\n"),
      clientList,
      sectorLabels,
      stageLabels,
    },
  };
}

/** What the founder told Rupert outside the portal about the investors they want (logged feedback summaries, any step). */
async function founderTargeting(supabase: ServiceClient, clientId: string): Promise<string> {
  const logged = await loadClientFeedback(supabase, clientId);
  if (logged.ok && logged.value.length) return feedbackText(logged.value);
  // Before the client feedback table: feedback logged on a step's thread.
  const { data } = await supabase.from("setup_steps").select("published").eq("client_id", clientId);
  const lines: string[] = [];
  for (const row of (data ?? []) as { published: Record<string, unknown> | null }[]) {
    const questions = Array.isArray(row.published?.questions) ? (row.published!.questions as Record<string, unknown>[]) : [];
    for (const q of questions) {
      if (!q || typeof q !== "object" || !q.via) continue;
      const text = typeof q.summary === "string" && q.summary.trim() ? q.summary : typeof q.question === "string" ? q.question : "";
      if (text.trim()) lines.push(text.trim().slice(0, 3000));
    }
  }
  return lines.join("\n\n");
}

// ---------------------------------------------------------------------------
// The search


const TOOL = {
  name: "submit_competitors",
  description: "Deliver the funded direct competitors, most relevant first.",
  input_schema: {
    type: "object",
    properties: {
      competitors: {
        type: "array",
        maxItems: MAX_COMPETITORS,
        items: {
          type: "object",
          properties: {
            name: { type: "string" },
            website: { type: "string" },
            oneLiner: { type: "string" },
            hq: { type: "string", description: "City and country" },
            stage: { type: "string", description: "The stage of its latest round, one of the stage labels given" },
            geography: { type: "string", description: "Its HQ country, e.g. United States" },
            primarySector: { type: "string", description: "Its primary sector, one of the sector labels given" },
            source: { type: "string", enum: ["client", "web"] },
            why: { type: "string" },
            funding: {
              type: "object",
              properties: {
                totalRaised: { type: "string", description: "e.g. $29M, as reported" },
                lastRound: { type: "string", description: "e.g. $25M Series A" },
                lastRoundDate: { type: "string", description: "e.g. April 2026" },
                investors: { type: "array", items: { type: "string" } },
              },
              required: ["totalRaised", "lastRound", "lastRoundDate", "investors"],
            },
            newsUrl: { type: "string" },
            newsTitle: { type: "string" },
          },
          required: ["name", "website", "source", "why", "funding", "newsUrl", "stage", "geography", "primarySector"],
        },
      },
      unfundedNamed: { type: "array", items: { type: "string" }, description: "Founder-named competitors with no funding found" },
    },
    required: ["competitors", "unfundedNamed"],
  },
};

const BLOCKED = new Set([401, 403, 405, 406, 429, 999]);

/** Opens a link: live (2xx–3xx), broken (404, gone, no such site), or unchecked (the site blocks checks, or it timed out). */
export async function checkLink(url: string): Promise<LinkState> {
  if (!url) return "broken";
  try {
    const response = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(10_000),
      headers: { "user-agent": "Mozilla/5.0 (compatible; RupertLinkCheck/1.0)", accept: "text/html,*/*" },
      cache: "no-store",
    });
    void response.body?.cancel().catch(() => undefined);
    if (response.ok) return "live";
    return BLOCKED.has(response.status) ? "unchecked" : "broken";
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    return name === "TimeoutError" || name === "AbortError" ? "unchecked" : "broken";
  }
}

export async function withLinkChecks(items: Competitor[]): Promise<Competitor[]> {
  return Promise.all(
    items.map(async (c) => {
      const [website, news] = await Promise.all([checkLink(c.website), checkLink(c.newsUrl)]);
      return { ...c, links: { website, news } };
    }),
  );
}

/** Runs the search and saves it as the client's new draft landscape. */
export async function findCompetitors(
  supabase: ServiceClient,
  clientId: string,
  actor: string | null,
  kind: LandscapeKind = "competitors",
): Promise<Result<Landscape>> {
  const dry = await confirmedDryList(supabase, clientId);
  if (!dry.ok) return dry;
  if (!dry.value) return { ok: false, error: "Confirm Step 1 (the Dry Match Short List) first." };
  const facts = await companyFacts(supabase, clientId);
  if (!facts.ok) return facts;
  const f = facts.value;
  // Companies Like You: the confirmed competitors are left out, and what the founder said about who they want (logged feedback) goes in.
  let likeYou = "";
  if (kind === "comparables") {
    const competitors = await currentLandscape(supabase, clientId, "competitors");
    if (!competitors.ok) return competitors;
    if (!competitors.value || competitors.value.status !== "confirmed") return { ok: false, error: "Confirm Step 2 (the funded competitors) first." };
    const known = competitors.value.competitors.map((c) => c.name);
    const feedback = await founderTargeting(supabase, clientId);
    likeYou = [
      known.length ? `Direct competitors already covered (do not list them): ${known.join(", ")}` : "No funded direct competitors were found.",
      feedback ? `What the founder said about the investors they want (Rupert's summary of their feedback):\n${feedback}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  }

  const brief = [
    `Company: ${f.name} (${f.website})`,
    f.oneLiner && `One-liner: ${f.oneLiner}`,
    f.product && `Product: ${f.product}`,
    f.customers && `Customers: ${f.customers}`,
    f.model && `Business model: ${f.model}`,
    f.sectors.length && `Sectors: ${f.sectors.join(", ")}`,
    f.stage && `Stage: ${f.stage}`,
    f.hq && `Based in: ${f.hq}`,
    f.markets.length && `Sells into: ${f.markets.join(", ")}`,
    f.clientText ? `What the founder said about competitors:\n${f.clientText}` : "The founder named no competitors.",
    likeYou,
  ]
    .filter(Boolean)
    .join("\n");

  const prompt =
    kind === "comparables"
      ? await loadPrompt(supabase, "comparables_search", { clientId, purpose: "Step 3: companies like you" })
      : await loadPrompt(supabase, "competitor_search", { clientId, purpose: "Step 2: funded competitors" });
  if (!prompt.ok) return prompt;

  let usage: ClaudeUsage = { inputTokens: 0, outputTokens: 0, webSearches: 0 };
  const result = await callClaudeAgent<{ competitors?: unknown[]; unfundedNamed?: unknown[] }>({
    system: promptSystem(
      prompt.value,
      "## The company",
      brief,
      "## Fields for matching",
      `For each competitor also give stage (the stage of its latest round), geography (its HQ country) and primarySector, using these exact labels. Leave a field empty if you can't tell.\nStages: ${f.stageLabels.join(", ")}\nSectors: ${f.sectorLabels.join(", ")}`,
    ),
    content: [
      {
        type: "text",
        text:
          kind === "comparables"
            ? `Find the funded comparable companies and deliver them by calling the ${TOOL.name} tool (each in the competitors list; "why" says why investors see it as the same bet).`
            : `Find the funded direct competitors and deliver them by calling the ${TOOL.name} tool.`,
      },
    ],
    tool: TOOL,
    serverTools: [webSearchTool(15)],
    requireServerTools: true,
    maxTokens: 12_000,
  });
  usage = result.usage;
  if (!result.ok) return { ok: false, error: `The ${kind === "comparables" ? "comparable companies" : "competitor"} search did not finish: ${result.reason}` };

  // "Client" only when the founder's own words name it.
  const clientWords = f.clientText.toLowerCase();
  const raw = (result.input.competitors ?? []).map((item) => {
    const c = item as Record<string, unknown>;
    const name = typeof c.name === "string" ? c.name : "";
    // Step 3: "client" when the search took it from what the founder said they want (their logged feedback).
    const named =
      kind === "comparables"
        ? c.source === "client"
        : !!name && (clientWords.includes(name.toLowerCase()) || f.clientList.some((n) => sameName(n, name)));
    return { ...c, source: named ? "client" : "web" };
  });
  const sectorSet = new Map(f.sectorLabels.map((l) => [l.toLowerCase(), l]));
  const stageSet = new Map(f.stageLabels.map((l) => [l.toLowerCase(), l]));
  const ordered = orderCompetitors(raw, () => randomUUID())
    .filter((c) => c.newsUrl)
    .map((c) => ({
      ...c,
      primarySector: sectorSet.get(c.primarySector.toLowerCase()) ?? "",
      secondarySectors: [],
      sectorsChecked: false,
      stage: stageSet.get(c.stage.toLowerCase()) ?? c.stage,
    }));
  const checked = await withLinkChecks(ordered);
  const unfunded = (result.input.unfundedNamed ?? [])
    .filter((n): n is string => typeof n === "string" && !!n.trim())
    .map((n) => n.trim().slice(0, 120))
    .filter((n) => !checked.some((c) => sameName(c.name, n)));

  const now = new Date().toISOString();
  const cleared = await supabase
    .from("competitor_landscapes")
    .update({ cleared_at: now, cleared_by: actor })
    .eq("client_id", clientId)
    .eq("kind", kind)
    .is("cleared_at", null);
  if (cleared.error) return { ok: false, error: landscapeTableError(cleared.error.message, cleared.error.code) };
  const { data, error } = await supabase
    .from("competitor_landscapes")
    .insert({
      client_id: clientId,
      kind,
      dry_match_list_id: dry.value,
      competitors: checked,
      unfunded_named: unfunded,
      client_named: f.clientList,
      usage,
      searched_by: actor,
    })
    .select(COLUMNS)
    .single<Row>();
  if (error) return { ok: false, error: landscapeTableError(error.message, error.code) };
  return { ok: true, value: fromRow(data) };
}

/** Saves the admin's edits to the draft (and checks every link again). Confirm also locks it. */
export async function saveCompetitors(
  supabase: ServiceClient,
  clientId: string,
  items: unknown[],
  confirm: boolean,
  actor: string | null,
  kind: LandscapeKind = "competitors",
): Promise<Result<Landscape>> {
  const current = await currentLandscape(supabase, clientId, kind);
  if (!current.ok) return current;
  if (!current.value) return { ok: false, error: "Run Show Competitors first." };
  if (current.value.status === "confirmed") return { ok: false, error: "This list is confirmed. Start over to change it." };
  const list = orderCompetitors(Array.isArray(items) ? items : [], () => randomUUID());
  const checked = await withLinkChecks(list);
  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from("competitor_landscapes")
    .update({
      competitors: checked,
      updated_at: now,
      ...(confirm ? { status: "confirmed", confirmed_at: now, confirmed_by: actor } : {}),
    })
    .eq("id", current.value.id)
    .eq("status", "draft")
    .select(COLUMNS)
    .single<Row>();
  if (error) return { ok: false, error: landscapeTableError(error.message, error.code) };
  return { ok: true, value: fromRow(data) };
}

export async function clearLandscape(supabase: ServiceClient, clientId: string, actor: string | null, kind: LandscapeKind = "competitors"): Promise<Result<null>> {
  const { error } = await supabase
    .from("competitor_landscapes")
    .update({ cleared_at: new Date().toISOString(), cleared_by: actor })
    .eq("client_id", clientId)
    .eq("kind", kind)
    .is("cleared_at", null);
  if (error) return { ok: false, error: landscapeTableError(error.message, error.code) };
  return { ok: true, value: null };
}

// ---------------------------------------------------------------------------
// Primary sectors of the confirmed competitors

async function sectorLabels(supabase: ServiceClient, clientId: string): Promise<Result<string[]>> {
  const facts = await companyFacts(supabase, clientId);
  return facts.ok ? { ok: true, value: facts.value.sectorLabels } : facts;
}

const SECTOR_TOOL = {
  name: "submit_sectors",
  description: "Deliver each competitor's primary sector.",
  input_schema: {
    type: "object",
    properties: {
      sectors: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            primarySector: { type: "string" },
            secondarySectors: { type: "array", items: { type: "string" }, maxItems: 2 },
          },
          required: ["id", "primarySector", "secondarySectors"],
        },
      },
    },
    required: ["sectors"],
  },
};

/** Fills the empty primary sectors of the confirmed competitors. Nothing else on the list changes. */
export async function fillSectors(supabase: ServiceClient, clientId: string, kind: LandscapeKind = "competitors"): Promise<Result<Landscape>> {
  const current = await currentLandscape(supabase, clientId, kind);
  if (!current.ok) return current;
  const land = current.value;
  if (!land) return { ok: false, error: "Run Show Competitors first." };
  const missing = land.competitors.filter((c) => !c.primarySector || !c.sectorsChecked);
  if (missing.length === 0) return { ok: true, value: land };
  const labels = await sectorLabels(supabase, clientId);
  if (!labels.ok) return labels;
  const prompt = await loadPrompt(supabase, "competitor_sector", { clientId, purpose: "Step 2: competitors' primary sector" });
  if (!prompt.ok) return prompt;
  const result = await callClaudeTool<{ sectors?: { id?: string; primarySector?: string; secondarySectors?: unknown }[] }>({
    system: promptSystem(
      prompt.value,
      "## Secondary sectors",
      "Also give up to two secondary sectors, when the company clearly belongs to them too (for example AI/ML for an AI-native fintech). Same labels; none is fine.",
      "## Sector labels",
      labels.value.join(", "),
      "## Competitors (id: name, what it does, why it competes)",
      missing.map((c) => `${c.id}: ${c.name}. ${c.oneLiner} ${c.why}`.trim()).join("\n"),
    ),
    messages: [{ role: "user", content: `Classify each competitor by calling the ${SECTOR_TOOL.name} tool.` }],
    tool: SECTOR_TOOL,
    maxTokens: 2000,
  });
  if (!result.ok) return { ok: false, error: `The sectors were not filled: ${result.reason}` };
  const allowed = new Map(labels.value.map((l) => [l.toLowerCase(), l]));
  const found = new Map(
    (result.input.sectors ?? []).flatMap((x) => {
      if (!x.id) return [];
      const primary = allowed.get(String(x.primarySector ?? "").toLowerCase()) ?? "";
      const secondary = (Array.isArray(x.secondarySectors) ? x.secondarySectors : [])
        .map((v) => allowed.get(String(v).toLowerCase()))
        .filter((v): v is string => !!v);
      return [[x.id, { primary, secondary }] as const];
    }),
  );
  // Only empty fields are filled; a sector already set (by the search or the admin) stays.
  const competitors = land.competitors.map((c) => {
    const f = found.get(c.id);
    if (!f) return c;
    const primary = c.primarySector || f.primary;
    return {
      ...c,
      primarySector: primary,
      secondarySectors: c.secondarySectors.length ? c.secondarySectors : f.secondary.filter((v) => v !== primary).slice(0, 2),
      sectorsChecked: true,
    };
  });
  const { data, error } = await supabase
    .from("competitor_landscapes")
    .update({ competitors, updated_at: new Date().toISOString() })
    .eq("id", land.id)
    .select(COLUMNS)
    .single<Row>();
  if (error) return { ok: false, error: landscapeTableError(error.message, error.code) };
  return { ok: true, value: fromRow(data) };
}

// ---------------------------------------------------------------------------
// Step 2B: investors in the confirmed competitors

const INVESTOR_TOOL = {
  name: "submit_investors",
  description: "Deliver every confirmed investor in this competitor.",
  input_schema: {
    type: "object",
    properties: {
      investors: {
        type: "array",
        items: {
          type: "object",
          properties: {
            name: { type: "string" },
            website: { type: "string" },
            kind: { type: "string", enum: ["fund", "angel", "corporate", "accelerator", "other"] },
            round: { type: "string" },
            lead: { type: "boolean" },
            sourceUrl: { type: "string" },
          },
          required: ["name", "kind", "round", "lead", "sourceUrl"],
        },
      },
    },
    required: ["investors"],
  },
};

/**
 * Researches one confirmed competitor's investors and merges them into the
 * list. The investors already named in Step 2A are added too, with the
 * funding article as their source. Run once per competitor.
 */
export async function researchInvestors(supabase: ServiceClient, clientId: string, competitorId: string, kind: LandscapeKind = "competitors"): Promise<Result<Landscape>> {
  const current = await currentLandscape(supabase, clientId, kind);
  if (!current.ok) return current;
  const land = current.value;
  if (!land || land.status !== "confirmed") return { ok: false, error: "Confirm the competitors first." };
  if (land.investorsStatus === "confirmed") return { ok: false, error: "The investor list is confirmed. Start over to research again." };
  const c = land.competitors.find((x) => x.id === competitorId);
  if (!c) return { ok: false, error: "That competitor is not on the confirmed list." };

  const prompt = await loadPrompt(supabase, "competitor_investors", { clientId, purpose: `Step 2: investors in ${c.name}` });
  if (!prompt.ok) return prompt;
  const facts = [
    `Competitor: ${c.name}${c.website ? ` (${c.website})` : ""}`,
    c.oneLiner && `What it does: ${c.oneLiner}`,
    c.hq && `HQ: ${c.hq}`,
    [c.funding.lastRound, c.funding.lastRoundDate].filter(Boolean).length && `Latest round: ${[c.funding.lastRound, c.funding.lastRoundDate].filter(Boolean).join(", ")}`,
    c.funding.totalRaised && `Total raised: ${c.funding.totalRaised}`,
    c.newsUrl && `Funding article: ${c.newsUrl}`,
    c.funding.investors.length ? `Investors already named: ${c.funding.investors.join(", ")}` : "No investors named yet.",
  ]
    .filter(Boolean)
    .join("\n");

  const result = await callClaudeAgent<{ investors?: unknown[] }>({
    system: promptSystem(prompt.value, "## The competitor", facts),
    content: [{ type: "text", text: `Find every investor in ${c.name} and deliver them by calling the ${INVESTOR_TOOL.name} tool.` }],
    tool: INVESTOR_TOOL,
    serverTools: [webSearchTool(10)],
    requireServerTools: true,
    maxTokens: 10_000,
  });

  const now = new Date().toISOString();
  let list = land.investors;
  // Step 2A already named these, from the competitor's funding article.
  for (const name of c.funding.investors) {
    const seed = cleanInvestor(
      { name, kind: "fund", source: "step2a", backed: [{ competitorId: c.id, competitor: c.name, round: c.funding.lastRound, lead: false, sourceUrl: c.newsUrl }] },
      randomUUID(),
    );
    if (seed) list = mergeInvestor(list, seed);
  }
  let state: ResearchState;
  if (result.ok) {
    let found = 0;
    for (const raw of result.input.investors ?? []) {
      const r = (raw ?? {}) as Record<string, unknown>;
      const inv = cleanInvestor(
        {
          name: r.name,
          website: r.website,
          kind: r.kind,
          source: "research",
          backed: [{ competitorId: c.id, competitor: c.name, round: r.round, lead: r.lead === true, sourceUrl: r.sourceUrl }],
        },
        randomUUID(),
      );
      // A source link is required: no link, no investor.
      if (!inv || !inv.backed[0]?.sourceUrl) continue;
      list = mergeInvestor(list, inv);
      found += 1;
    }
    state = { status: "done", at: now, found };
  } else {
    state = { status: "failed", at: now, found: 0, error: result.reason.slice(0, 300) };
  }

  // Read again just before writing, so two runs never overwrite each other's findings.
  const fresh = await currentLandscape(supabase, clientId, kind);
  if (!fresh.ok) return fresh;
  if (!fresh.value || fresh.value.id !== land.id) return { ok: false, error: "The competitor list changed. Reload the page." };
  let merged = fresh.value.investors;
  for (const inv of list) merged = mergeInvestor(merged, inv);
  const { data, error } = await supabase
    .from("competitor_landscapes")
    .update({
      investors: orderInvestors(merged),
      investor_research: { ...fresh.value.research, [c.id]: state },
      investors_status: "draft",
      updated_at: now,
    })
    .eq("id", land.id)
    .neq("investors_status", "confirmed")
    .select(COLUMNS)
    .single<Row>();
  if (error) return { ok: false, error: landscapeTableError(error.message, error.code) };
  return { ok: true, value: fromRow(data) };
}

/** Saves the admin's edits to the investor list; with confirm, locks it. */
export async function saveInvestors(
  supabase: ServiceClient,
  clientId: string,
  items: unknown[],
  confirm: boolean,
  actor: string | null,
  kind: LandscapeKind = "competitors",
): Promise<Result<Landscape>> {
  const current = await currentLandscape(supabase, clientId, kind);
  if (!current.ok) return current;
  const land = current.value;
  if (!land || land.investorsStatus === "none") return { ok: false, error: "Run Find Investors first." };
  if (land.investorsStatus === "confirmed") return { ok: false, error: "The investor list is confirmed. Start over to change it." };
  const list = cleanInvestorList(Array.isArray(items) ? items : [], () => randomUUID());
  if (confirm && list.length === 0) return { ok: false, error: "The list is empty." };
  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from("competitor_landscapes")
    .update({
      investors: list,
      updated_at: now,
      ...(confirm ? { investors_status: "confirmed", investors_confirmed_at: now, investors_confirmed_by: actor } : {}),
    })
    .eq("id", land.id)
    .eq("investors_status", "draft")
    .select(COLUMNS)
    .single<Row>();
  if (error) return { ok: false, error: landscapeTableError(error.message, error.code) };
  return { ok: true, value: fromRow(data) };
}

/** Start over for Step 2B only: the confirmed competitors stay. */
export async function clearInvestors(supabase: ServiceClient, clientId: string, kind: LandscapeKind = "competitors"): Promise<Result<Landscape>> {
  const current = await currentLandscape(supabase, clientId, kind);
  if (!current.ok) return current;
  if (!current.value) return { ok: false, error: "Nothing to start over." };
  const { data, error } = await supabase
    .from("competitor_landscapes")
    .update({
      investors: [],
      investor_research: {},
      investors_status: "none",
      investors_confirmed_at: null,
      investors_confirmed_by: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", current.value.id)
    .select(COLUMNS)
    .single<Row>();
  if (error) return { ok: false, error: landscapeTableError(error.message, error.code) };
  return { ok: true, value: fromRow(data) };
}

// ---------------------------------------------------------------------------
// Step 2C: the confirmed investors against the Fund Database and the shortlist

export type CheckResult = {
  /** The final confirmation of the check, if given. */
  confirmedAt: string | null;
  confirmedBy: string | null;
  /** Step 2D confirmed (what wasn't added is skipped). */
  addedConfirmedAt: string | null;
  addedConfirmedBy: string | null;
  rows: CheckRow[];
  /** Whether Find websites can run (its column exists). */
  websitesReady: boolean;
  clientSectors: string[];
  /** Investments of this landscape already recorded in the database (null: the table isn't there yet). */
  recorded: number | null;
  counts: Record<Bucket, number>;
  /**
   * What a lesson for Rupert can add to a fund's record, per Step 1 filter (taxonomy labels): every
   * geography choice; for the others, this client's own values (the ones the fund was removed for lacking).
   */
  fixOptions: Record<DryStep, string[]>;
  dryListId: string;
  dryConfirmedAt: string;
  fundDbVersion: string;
};

async function loadDecisions(supabase: ServiceClient, landscapeId: string): Promise<Result<Record<string, InvestorDecision>>> {
  const { data, error } = await supabase
    .from("competitor_landscapes")
    .select("investor_decisions")
    .eq("id", landscapeId)
    .maybeSingle<{ investor_decisions: Record<string, InvestorDecision> | null }>();
  if (error) return { ok: false, error: landscapeTableError(error.message, error.code) };
  return { ok: true, value: data?.investor_decisions ?? {} };
}

export const WEBSITES_MIGRATION = "The suggested-websites column is missing. Run portal/supabase/investor_websites.sql in the Supabase SQL editor.";

/** Find websites' suggestions; empty (not an error) before the migration, so the check still runs. */
async function loadSuggestions(supabase: ServiceClient, landscapeId: string): Promise<{ value: Record<string, WebsiteSuggestion>; missing: boolean }> {
  const { data, error } = await supabase
    .from("competitor_landscapes")
    .select("website_suggestions")
    .eq("id", landscapeId)
    .maybeSingle<{ website_suggestions: Record<string, WebsiteSuggestion> | null }>();
  if (error) return { value: {}, missing: true };
  return { value: data?.website_suggestions ?? {}, missing: false };
}

/** Checks every confirmed investor against the live Fund Database and the confirmed Step 1 list. Reads only. */
export async function checkAgainstDatabase(supabase: ServiceClient, clientId: string, kind: LandscapeKind = "competitors"): Promise<Result<CheckResult>> {
  const current = await currentLandscape(supabase, clientId, kind);
  if (!current.ok) return current;
  const land = current.value;
  if (!land || land.investorsStatus !== "confirmed") return { ok: false, error: "Confirm the investor list first." };
  const { data: dry, error: dryError } = await supabase
    .from("dry_match_lists")
    .select("id, steps, fund_ids, confirmed_at")
    .eq("client_id", clientId)
    .is("cleared_at", null)
    .order("confirmed_at", { ascending: false })
    .limit(1)
    .maybeSingle<{ id: string; steps: { step: DryStep; chosen: string[] }[]; fund_ids: string[]; confirmed_at: string }>();
  if (dryError) return { ok: false, error: dryError.message };
  if (!dry) return { ok: false, error: "Confirm Step 1 first." };
  const snapshot = await matchDataSnapshot(supabase, clientId);
  if (!snapshot.ok) return snapshot;
  const { db, index, profileInputs } = snapshot.value;
  const data = buildDryData(db, index, { financing: [], stage: null, hqCountry: null, primarySector: null });
  type Named = { label?: string | null } | null | undefined;
  const clientSectors = [profileInputs.primarySector as Named, ...((profileInputs.secondarySectors as Named[]) ?? [])]
    .map((x) => x?.label ?? "")
    .filter(Boolean);
  const competitorSectors = Object.fromEntries(land.competitors.map((c) => [c.id, [c.primarySector, ...c.secondarySectors].filter(Boolean)]));
  const decisions = await loadDecisions(supabase, land.id);
  if (!decisions.ok) return decisions;
  const suggestions = await loadSuggestions(supabase, land.id);
  const confirmation = await loadCheckConfirmation(supabase, land.id);
  const addedFunds = await addedForLandscape(supabase, land.id);
  const lessons = await loadLessons(supabase);
  const labelOf = (id: string) => index.nodes.get(id)?.label ?? "";
  const chosenLabels = (step: DryStep) => {
    const ids = dry.steps.find((s) => s.step === step)?.chosen ?? [];
    return (step === "stage" ? expandStage(ids) : ids).map(labelOf).filter(Boolean);
  };
  const fixOptions: Record<DryStep, string[]> = {
    financing: chosenLabels("financing"),
    stage: chosenLabels("stage"),
    geography: GEO_BUCKETS.map((b) => labelOf(b.node)).filter(Boolean),
    sector: clientSectors,
  };
  const checked = checkInvestors({
    added: Object.fromEntries(
      Object.entries(addedFunds).map(([id, f]) => [id, { id: f.id, firmId: f.firmId, status: f.status, contacts: f.contacts.length, website: f.website }]),
    ),
    suggestions: suggestions.value,
    investors: land.investors,
    firms: db.firms.map((f) => ({ id: f.id, name: f.name, web: f.web })),
    data,
    steps: dry.steps.map((s) => ({ step: s.step, chosen: s.chosen })),
    shortlist: new Set(dry.fund_ids),
    decisions: decisions.value,
    clientSectors,
    competitorSectors,
  });
  const rows = checked.map((r) => {
    const fixes = r.firmId ? lessons.filter((l) => l.firmId === r.firmId && l.labels.length).map((l) => ({ field: l.field, labels: l.labels, by: l.by, at: l.at })) : [];
    return fixes.length ? { ...r, fixes } : r;
  });
  const counts = { confirm: 0, in_list: 0, not_in_list: 0, missing_fund: 0, missing_angel: 0, added: 0, removed: 0 } as Record<Bucket, number>;
  rows.forEach((r) => (counts[r.bucket] += 1));
  return {
    ok: true,
    value: { addedConfirmedAt: confirmation.addedAt, addedConfirmedBy: confirmation.addedBy, confirmedAt: confirmation.at, confirmedBy: confirmation.by, rows, websitesReady: !suggestions.missing, counts, fixOptions, clientSectors, recorded: await recordedCount(supabase, land.id), dryListId: dry.id, dryConfirmedAt: dry.confirmed_at, fundDbVersion: snapshot.value.dataVersion },
  };
}

/**
 * A lesson for Rupert, applied: adds values to one Step 1 field of the Fund Database record this
 * investor matched (e.g. Geography: United States), for every client. The field's earlier lesson is
 * replaced; no labels removes it. Only for a fund in the database, while the check is open.
 */
export async function fixFundRecord(
  supabase: ServiceClient,
  clientId: string,
  investorId: string,
  field: DryStep,
  labels: unknown,
  note: string,
  actor: string | null,
  kind: LandscapeKind = "competitors",
): Promise<Result<{ added: string[] }>> {
  const current = await currentLandscape(supabase, clientId, kind);
  if (!current.ok) return current;
  const land = current.value;
  if (!land) return { ok: false, error: "Confirm the investor list first." };
  if (await checkLocked(supabase, land.id)) return { ok: false, error: "The check is confirmed. Reopen it to fix a fund's record." };
  const check = await checkAgainstDatabase(supabase, clientId, kind);
  if (!check.ok) return check;
  const row = check.value.rows.find((r) => r.investor.id === investorId);
  if (!row?.firmId) return { ok: false, error: "This investor isn't matched to a Fund Database record, so there is no record to fix." };
  if (row.bucket === "added") return { ok: false, error: "This fund was added by Rupert: edit it on the Fund Database page (Added by Rupert)." };
  const clean = cleanLabels(labels, check.value.fixOptions[field] ?? []);
  if (Array.isArray(labels) && labels.length && !clean.length) return { ok: false, error: "Those values can't be added to this field." };
  const saved = await saveLesson(supabase, { firmId: row.firmId, field, labels: clean, note, clientId, landscapeId: land.id, investorName: row.firmName ?? row.investor.name, by: actor });
  if (!saved.ok) return saved;
  return { ok: true, value: { added: clean } };
}

/** A change to the admin's decision on one investor. */
export type DecisionPatch = {
  firmId?: string | null;
  action?: "bring_back" | "leave_out" | null;
  note?: string;
  lesson?: boolean;
  website?: string;
  resetMatch?: boolean;
  clear?: boolean;
  unsure?: boolean;
  removed?: boolean;
};

/** The decision after a change (everything but Undo, which removes it). */
function nextDecision(previous: InvestorDecision | undefined, patch: DecisionPatch, actor: string | null, at: string): Result<InvestorDecision> {
  const next: InvestorDecision = { ...(previous ?? {}), by: actor, at };
  if (patch.firmId !== undefined) {
    next.firmId = patch.firmId;
    // A different record means a different reason: the earlier choice no longer applies.
    if (previous?.firmId !== patch.firmId) delete next.action;
  }
  if (patch.action !== undefined) {
    if (patch.action === null) delete next.action;
    else next.action = patch.action;
  }
  if (patch.website !== undefined) {
    const url = cleanUrl(patch.website);
    if (patch.website.trim() && !url) return { ok: false, error: "That is not a website address." };
    if (url) next.website = url;
    else delete next.website;
  }
  // Match again automatically (e.g. by the new website): the earlier record choice and decision go.
  if (patch.resetMatch) {
    delete next.firmId;
    delete next.action;
  }
  if (patch.note !== undefined) next.note = patch.note.trim().slice(0, 1000);
  // A real decision (a record, a website, an action) settles a "Not sure".
  if (patch.firmId !== undefined || patch.website !== undefined || patch.action) delete next.unsure;
  if (patch.unsure !== undefined) {
    if (patch.unsure) next.unsure = true;
    else delete next.unsure;
  }
  if (patch.lesson !== undefined) next.lesson = patch.lesson === true;
  // Removed as not relevant: settled, nothing else to decide. Restoring brings back what was decided before.
  if (patch.removed !== undefined) {
    if (patch.removed) {
      next.removed = true;
      delete next.unsure;
    } else delete next.removed;
  }
  return { ok: true, value: next };
}

/**
 * Several investors' decisions in one write (the confirmation list's "Submit all"): each change as
 * decideInvestor would make it. Nothing is saved if one of them is wrong.
 */
export async function decideInvestors(
  supabase: ServiceClient,
  clientId: string,
  items: { investorId: string; patch: DecisionPatch }[],
  actor: string | null,
  kind: LandscapeKind = "competitors",
): Promise<Result<number>> {
  const current = await currentLandscape(supabase, clientId, kind);
  if (!current.ok) return current;
  const land = current.value;
  if (!land || land.investorsStatus !== "confirmed") return { ok: false, error: "Confirm the investor list first." };
  if (await checkLocked(supabase, land.id)) return { ok: false, error: "The check is confirmed. Reopen it to change a decision." };
  const decisions = await loadDecisions(supabase, land.id);
  if (!decisions.ok) return decisions;
  const names = new Map(land.investors.map((i) => [i.id, i.name]));
  const at = new Date().toISOString();
  const next = { ...decisions.value };
  let changed = 0;
  for (const item of items) {
    const name = names.get(item.investorId);
    if (name === undefined) continue;
    if (item.patch.clear) {
      delete next[item.investorId];
    } else {
      const built = nextDecision(next[item.investorId], item.patch, actor, at);
      if (!built.ok) return { ok: false, error: `${name}: ${built.error} Nothing was saved.` };
      next[item.investorId] = built.value;
    }
    changed += 1;
  }
  if (!changed) return { ok: true, value: 0 };
  const { error } = await supabase.from("competitor_landscapes").update({ investor_decisions: next, updated_at: at }).eq("id", land.id);
  if (error) return { ok: false, error: landscapeTableError(error.message, error.code) };
  return { ok: true, value: changed };
}

/**
 * Several funds' records updated in one go (the list's "Bring back and update the database"): the check
 * is read once, every update is checked against it, then each is saved. As fixFundRecord, per fund.
 */
export async function fixFundRecords(
  supabase: ServiceClient,
  clientId: string,
  fixes: { investorId: string; field: DryStep; labels: unknown; note: string }[],
  actor: string | null,
  kind: LandscapeKind = "competitors",
): Promise<Result<number>> {
  if (!fixes.length) return { ok: true, value: 0 };
  const current = await currentLandscape(supabase, clientId, kind);
  if (!current.ok) return current;
  const land = current.value;
  if (!land) return { ok: false, error: "Confirm the investor list first." };
  if (await checkLocked(supabase, land.id)) return { ok: false, error: "The check is confirmed. Reopen it to update a fund's record." };
  const check = await checkAgainstDatabase(supabase, clientId, kind);
  if (!check.ok) return check;
  const ready: Parameters<typeof saveLesson>[1][] = [];
  for (const fix of fixes) {
    const row = check.value.rows.find((r) => r.investor.id === fix.investorId);
    const name = row?.firmName ?? row?.investor.name ?? "A fund";
    if (!row?.firmId) return { ok: false, error: `${name}: not matched to a Fund Database record, so there is no record to update. Nothing was saved.` };
    if (row.bucket === "added") return { ok: false, error: `${name}: added by Rupert, edit it on the Fund Database page. Nothing was saved.` };
    const clean = cleanLabels(fix.labels, check.value.fixOptions[fix.field] ?? []);
    if (Array.isArray(fix.labels) && fix.labels.length && !clean.length) return { ok: false, error: `${name}: those values can't be added to that field. Nothing was saved.` };
    ready.push({ firmId: row.firmId, field: fix.field, labels: clean, note: fix.note, clientId, landscapeId: land.id, investorName: name, by: actor });
  }
  for (const lesson of ready) {
    const saved = await saveLesson(supabase, lesson);
    if (!saved.ok) return saved;
  }
  return { ok: true, value: ready.length };
}

/** Records the admin's decision on one investor: the record it is, bring back or leave out, and a note. */
export async function decideInvestor(
  supabase: ServiceClient,
  clientId: string,
  investorId: string,
  patch: {
    firmId?: string | null;
    action?: "bring_back" | "leave_out" | null;
    note?: string;
    lesson?: boolean;
    website?: string;
    resetMatch?: boolean;
    clear?: boolean;
    unsure?: boolean;
    removed?: boolean;
  },
  actor: string | null,
  /** A system write (Try and Add to DB found the fund's website in the database), allowed after the check is confirmed. */
  system = false,
  kind: LandscapeKind = "competitors",
): Promise<Result<null>> {
  const current = await currentLandscape(supabase, clientId, kind);
  if (!current.ok) return current;
  const land = current.value;
  if (!land || land.investorsStatus !== "confirmed") return { ok: false, error: "Confirm the investor list first." };
  if (!land.investors.some((i) => i.id === investorId)) return { ok: false, error: "That investor is not on the confirmed list." };
  if (!system && (await checkLocked(supabase, land.id))) return { ok: false, error: "The check is confirmed. Reopen it to change a decision." };
  const decisions = await loadDecisions(supabase, land.id);
  if (!decisions.ok) return decisions;
  const previous = decisions.value[investorId];
  // Undo: the investor goes back to its automatic match, as if never decided.
  if (patch.clear) {
    const rest = { ...decisions.value };
    delete rest[investorId];
    const { error } = await supabase
      .from("competitor_landscapes")
      .update({ investor_decisions: rest, updated_at: new Date().toISOString() })
      .eq("id", land.id);
    return error ? { ok: false, error: landscapeTableError(error.message, error.code) } : { ok: true, value: null };
  }
  const built = nextDecision(previous, patch, actor, new Date().toISOString());
  if (!built.ok) return built;
  const next = built.value;
  const { error } = await supabase
    .from("competitor_landscapes")
    .update({ investor_decisions: { ...decisions.value, [investorId]: next }, updated_at: next.at })
    .eq("id", land.id);
  if (error) return { ok: false, error: landscapeTableError(error.message, error.code) };
  return { ok: true, value: null };
}

/** Sets the same action on many investors at once (the summary table's "apply to all"). */
export async function decideMany(
  supabase: ServiceClient,
  clientId: string,
  investorIds: string[],
  action: "bring_back" | "leave_out" | null,
  actor: string | null,
  kind: LandscapeKind = "competitors",
): Promise<Result<number>> {
  const current = await currentLandscape(supabase, clientId, kind);
  if (!current.ok) return current;
  const land = current.value;
  if (!land || land.investorsStatus !== "confirmed") return { ok: false, error: "Confirm the investor list first." };
  if (await checkLocked(supabase, land.id)) return { ok: false, error: "The check is confirmed. Reopen it to change a decision." };
  const known = new Set(land.investors.map((i) => i.id));
  const ids = investorIds.filter((id) => known.has(id));
  const decisions = await loadDecisions(supabase, land.id);
  if (!decisions.ok) return decisions;
  const at = new Date().toISOString();
  const next = { ...decisions.value };
  for (const id of ids) {
    const d: InvestorDecision = { ...(next[id] ?? {}), by: actor, at };
    if (action) d.action = action;
    else delete d.action;
    next[id] = d;
  }
  const { error } = await supabase.from("competitor_landscapes").update({ investor_decisions: next, updated_at: at }).eq("id", land.id);
  if (error) return { ok: false, error: landscapeTableError(error.message, error.code) };
  return { ok: true, value: ids.length };
}

/**
 * Apply Default to All: every fund in the database but not in the shortlist
 * that is still on its default (Not sure ones too) gets the default as the
 * admin's decision: bring back when it fails only on sector and lists the
 * client's Secondary 1 or 2, otherwise leave out. Decisions already made stay.
 */
export async function applyDefaults(supabase: ServiceClient, clientId: string, actor: string | null, kind: LandscapeKind = "competitors"): Promise<Result<{ broughtBack: number; leftOut: number }>> {
  const check = await checkAgainstDatabase(supabase, clientId, kind);
  if (!check.ok) return check;
  const current = await currentLandscape(supabase, clientId, kind);
  if (!current.ok) return current;
  const land = current.value;
  if (!land || land.investorsStatus !== "confirmed") return { ok: false, error: "Confirm the investor list first." };
  if (await checkLocked(supabase, land.id)) return { ok: false, error: "The check is confirmed. Reopen it to change a decision." };
  const decisions = await loadDecisions(supabase, land.id);
  if (!decisions.ok) return decisions;
  const at = new Date().toISOString();
  const next = { ...decisions.value };
  let broughtBack = 0;
  let leftOut = 0;
  for (const row of check.value.rows) {
    if (row.bucket !== "not_in_list" || !row.defaulted || !row.action) continue;
    const d: InvestorDecision = { ...(next[row.investor.id] ?? {}), action: row.action, by: actor, at };
    delete d.unsure;
    next[row.investor.id] = d;
    if (row.action === "bring_back") broughtBack += 1;
    else leftOut += 1;
  }
  if (!broughtBack && !leftOut) return { ok: true, value: { broughtBack, leftOut } };
  const { error } = await supabase.from("competitor_landscapes").update({ investor_decisions: next, updated_at: at }).eq("id", land.id);
  if (error) return { ok: false, error: landscapeTableError(error.message, error.code) };
  return { ok: true, value: { broughtBack, leftOut } };
}

export const INVESTMENTS_MIGRATION = "The investments table is missing. Run portal/supabase/fund_investments.sql in the Supabase SQL editor.";

/**
 * Records, company-wide, each matched investor's investment in each
 * competitor: the fund, the company, its sectors, the round, whether it led,
 * and the source. A fact about the fund's portfolio, never a change to its
 * sectors. Recording again updates the same rows. For the demo client only
 * new facts are added (`onlyNew`): a row already there keeps every column.
 */
export async function recordInvestments(supabase: ServiceClient, clientId: string, actor: string | null, kind: LandscapeKind = "competitors", options: { onlyNew?: boolean } = {}): Promise<Result<number>> {
  const check = await checkAgainstDatabase(supabase, clientId, kind);
  if (!check.ok) return check;
  const current = await currentLandscape(supabase, clientId, kind);
  if (!current.ok) return current;
  const land = current.value!;
  const byId = new Map(land.competitors.map((c) => [c.id, c]));
  // Matched investors, and those added to the database (by their added record). Removed ones prove nothing.
  const firmOf = (r: (typeof check.value.rows)[number]) =>
    r.bucket === "in_list" || r.bucket === "not_in_list" ? r.firmId : r.bucket === "added" && r.added && r.added.status !== "rejected" ? r.added.firmId : null;
  const rows = check.value.rows
    .filter((r) => firmOf(r))
    .flatMap((r) =>
      r.investor.backed.map((b) => {
        const c = byId.get(b.competitorId);
        return {
          firm_id: firmOf(r)!,
          investor_name: r.investor.name,
          // Everyone else the research found in that round, in the database or not.
          co_investors: coInvestorsOf(land.investors, r.investor, b),
          company: b.competitor,
          company_website: c?.website ?? "",
          company_sectors: c ? [c.primarySector, ...c.secondarySectors].filter(Boolean) : [],
          round: b.round ?? "",
          lead: b.lead,
          source_url: b.sourceUrl ?? "",
          found_for_client: clientId,
          landscape_id: land.id,
          recorded_by: actor,
          recorded_at: new Date().toISOString(),
        };
      }),
    );
  if (!rows.length) return { ok: true, value: 0 };
  // One row per fund, company and round.
  const unique = Array.from(new Map(rows.map((r) => [`${r.firm_id}|${r.company.toLowerCase()}|${r.round.toLowerCase()}`, r])).values());
  const table = supabase.from("fund_investments");
  const onConflict = "firm_id,company_key,round_key";
  // Ignored duplicates are "on conflict do nothing": only the rows really added come back.
  const { data: inserted, error }: { data: { id: unknown }[] | null; error: { message: string; code?: string } | null } = options.onlyNew
    ? await table.upsert(unique, { onConflict, ignoreDuplicates: true }).select("id")
    : await table.upsert(unique, { onConflict, ignoreDuplicates: false });
  if (error) {
    const missing = error.code === "42P01" || error.code === "PGRST205" || /fund_investments/.test(error.message);
    return { ok: false, error: missing ? INVESTMENTS_MIGRATION : error.message };
  }
  return { ok: true, value: options.onlyNew ? (inserted?.length ?? 0) : unique.length };
}

/** How many of this landscape's investments are already recorded. */
export async function recordedCount(supabase: ServiceClient, landscapeId: string): Promise<number | null> {
  const { count, error } = await supabase.from("fund_investments").select("id", { count: "exact", head: true }).eq("landscape_id", landscapeId);
  return error ? null : count ?? 0;
}

// ---------------------------------------------------------------------------
// Find websites: the official website of unclear and missing investors

/** Investors per Find websites request: small enough to finish in one call. */
export const WEBSITE_BATCH = 4;

const WEBSITE_TOOL = {
  name: "submit_websites",
  description: "Deliver each investor's official website.",
  input_schema: {
    type: "object",
    properties: {
      investors: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string" },
            website: { type: "string" },
            confidence: { type: "string", enum: ["high", "medium", "low"] },
            foundIn: { type: "string" },
            portfolioUrl: { type: "string" },
            note: { type: "string", description: "One short sentence: how you know it is this investor." },
          },
          required: ["id", "website", "confidence", "foundIn", "portfolioUrl", "note"],
        },
      },
    },
    required: ["investors"],
  },
};

/** Finds the official website of a few investors (at most WEBSITE_BATCH) and saves the suggestions. */
export async function findWebsites(supabase: ServiceClient, clientId: string, investorIds: string[], kind: LandscapeKind = "competitors"): Promise<Result<number>> {
  const current = await currentLandscape(supabase, clientId, kind);
  if (!current.ok) return current;
  const land = current.value;
  if (!land || land.investorsStatus !== "confirmed") return { ok: false, error: "Confirm the investor list first." };
  const targets = land.investors.filter((i) => investorIds.includes(i.id)).slice(0, WEBSITE_BATCH);
  if (!targets.length) return { ok: true, value: 0 };
  const prompt = await loadPrompt(supabase, "investor_website", { clientId, purpose: "Step 2: investors' websites" });
  if (!prompt.ok) return prompt;
  const list = targets
    .map((i) => {
      const b = i.backed[0];
      return [
        `id: ${i.id}`,
        `name: ${i.name}`,
        `kind: ${i.kind}`,
        `invested in: ${Array.from(new Set(i.backed.map((x) => x.competitor))).join(", ")}${b?.round ? ` (${b.round})` : ""}`,
        `source article: ${i.backed.map((x) => x.sourceUrl).filter(Boolean)[0] ?? "none"}`,
        i.website ? `website found earlier (check it): ${i.website}` : "",
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n\n");
  const result = await callClaudeAgent<{ investors?: Record<string, unknown>[] }>({
    system: promptSystem(prompt.value, "## The investors", list),
    content: [{ type: "text", text: `Find each investor's website and deliver them by calling the ${WEBSITE_TOOL.name} tool.` }],
    tool: WEBSITE_TOOL,
    serverTools: [webSearchTool(4 * targets.length)],
    requireServerTools: true,
    maxTokens: 6000,
  });
  if (!result.ok) return { ok: false, error: `Find websites did not finish: ${result.reason}` };
  const now = new Date().toISOString();
  const found: Record<string, WebsiteSuggestion> = {};
  await Promise.all(
    (result.input.investors ?? []).map(async (raw) => {
      const id = typeof raw.id === "string" ? raw.id : "";
      if (!targets.some((t) => t.id === id)) return;
      const website = cleanUrl(raw.website);
      const confidence = raw.confidence === "high" || raw.confidence === "medium" ? raw.confidence : "low";
      found[id] = {
        website,
        confidence: website ? confidence : "low",
        foundIn: cleanUrl(raw.foundIn),
        portfolioUrl: cleanUrl(raw.portfolioUrl),
        note: typeof raw.note === "string" ? raw.note.trim().slice(0, 300) : "",
        link: website ? await checkLink(website) : "broken",
        at: now,
      };
    }),
  );
  // Investors the answer skipped are recorded as "not found", so they aren't asked again blindly.
  for (const t of targets) {
    if (!found[t.id]) found[t.id] = { website: "", confidence: "low", foundIn: "", portfolioUrl: "", note: "Not found.", link: "broken", at: now };
  }
  const existing = await loadSuggestions(supabase, land.id);
  if (existing.missing) return { ok: false, error: WEBSITES_MIGRATION };
  const { error } = await supabase
    .from("competitor_landscapes")
    .update({ website_suggestions: { ...existing.value, ...found }, updated_at: now })
    .eq("id", land.id);
  if (error) return { ok: false, error: landscapeTableError(error.message, error.code) };
  return { ok: true, value: Object.values(found).filter((f) => f.website).length };
}

// ---------------------------------------------------------------------------
// The final confirmation of the check

export const CHECK_CONFIRM_MIGRATION = "The confirmation columns are missing. Run portal/supabase/check_confirmation.sql in the Supabase SQL editor.";

async function loadCheckConfirmation(
  supabase: ServiceClient,
  landscapeId: string,
): Promise<{ at: string | null; by: string | null; addedAt: string | null; addedBy: string | null }> {
  const { data, error } = await supabase
    .from("competitor_landscapes")
    .select("check_confirmed_at, check_confirmed_by")
    .eq("id", landscapeId)
    .maybeSingle<{ check_confirmed_at: string | null; check_confirmed_by: string | null }>();
  if (error || !data) return { at: null, by: null, addedAt: null, addedBy: null };
  // Step 2D's confirmation: its own columns, read apart so the check works before that migration.
  const added = await supabase
    .from("competitor_landscapes")
    .select("added_confirmed_at, added_confirmed_by")
    .eq("id", landscapeId)
    .maybeSingle<{ added_confirmed_at: string | null; added_confirmed_by: string | null }>();
  return {
    at: data.check_confirmed_at,
    by: data.check_confirmed_by,
    addedAt: added.error ? null : added.data?.added_confirmed_at ?? null,
    addedBy: added.error ? null : added.data?.added_confirmed_by ?? null,
  };
}

export const ADDED_CONFIRM_MIGRATION = "The Step 2D confirmation columns are missing. Run portal/supabase/added_confirmation.sql in the Supabase SQL editor.";

/** Confirms Step 2D (what wasn't added is skipped), or reopens it. Needs the check confirmed and nothing being added. */
export async function confirmAdded(supabase: ServiceClient, clientId: string, confirm: boolean, actor: string | null, kind: LandscapeKind = "competitors"): Promise<Result<null>> {
  const current = await currentLandscape(supabase, clientId, kind);
  if (!current.ok || !current.value) return { ok: false, error: "Nothing to confirm." };
  if (confirm && !(await checkLocked(supabase, current.value.id))) return { ok: false, error: "Confirm Step 2C (the check) first." };
  const { error } = await supabase
    .from("competitor_landscapes")
    .update(confirm ? { added_confirmed_at: new Date().toISOString(), added_confirmed_by: actor } : { added_confirmed_at: null, added_confirmed_by: null })
    .eq("id", current.value.id);
  if (error) return { ok: false, error: /added_confirmed/.test(error.message) ? ADDED_CONFIRM_MIGRATION : error.message };
  return { ok: true, value: null };
}

/** Confirms the check (every match settled, every fund decided), or reopens it. While confirmed, decisions can't change. */
export async function confirmCheck(supabase: ServiceClient, clientId: string, confirm: boolean, actor: string | null, kind: LandscapeKind = "competitors"): Promise<Result<null>> {
  const check = await checkAgainstDatabase(supabase, clientId, kind);
  if (!check.ok) return check;
  if (confirm) {
    const unsure = check.value.rows.filter((r) => r.unsure).length;
    const open = check.value.counts.confirm - check.value.rows.filter((r) => r.unsure && r.bucket === "confirm").length;
    const todo = check.value.rows.filter((r) => r.bucket === "not_in_list" && r.defaulted && !r.unsure).length;
    if (open || todo || unsure) {
      return { ok: false, error: `Not yet: ${open} to confirm, ${todo} to decide, ${unsure} marked Not sure.` };
    }
  }
  const current = await currentLandscape(supabase, clientId, kind);
  if (!current.ok || !current.value) return { ok: false, error: "Nothing to confirm." };
  const { error } = await supabase
    .from("competitor_landscapes")
    .update(confirm ? { check_confirmed_at: new Date().toISOString(), check_confirmed_by: actor } : { check_confirmed_at: null, check_confirmed_by: null })
    .eq("id", current.value.id);
  if (error) return { ok: false, error: /check_confirmed/.test(error.message) ? CHECK_CONFIRM_MIGRATION : error.message };
  return { ok: true, value: null };
}

/** Whether the check is confirmed (decisions locked). */
export async function checkLocked(supabase: ServiceClient, landscapeId: string) {
  return !!(await loadCheckConfirmation(supabase, landscapeId)).at;
}

// ---------------------------------------------------------------------------
// Step 2D: Try and Add to DB

/**
 * Adds one missing investor (research, then Hunter) as a pending fund for
 * this client. If its website turns out to belong to a record already in the
 * database, nothing is added: the website is saved on the investor, so it
 * matches that record instead.
 */
export async function addMissingInvestor(
  supabase: ServiceClient,
  clientId: string,
  investorId: string,
  actor: string | null,
  kind: LandscapeKind = "competitors",
): Promise<Result<{ created: boolean; message: string }>> {
  const current = await currentLandscape(supabase, clientId, kind);
  if (!current.ok) return current;
  const land = current.value;
  if (!land || land.investorsStatus !== "confirmed") return { ok: false, error: "Confirm the investor list first." };
  const check = await checkAgainstDatabase(supabase, clientId, kind);
  if (!check.ok) return check;
  const row = check.value.rows.find((r) => r.investor.id === investorId);
  if (!row) return { ok: false, error: "That investor is not on the confirmed list." };
  if (check.value.addedConfirmedAt) return { ok: false, error: "Step 2D is confirmed. Reopen it to add more." };
  if (row.bucket === "added" && row.added?.status !== "rejected") return { ok: true, value: { created: false, message: `${row.investor.name} was already added.` } };
  if (row.bucket !== "missing_fund" && row.bucket !== "missing_angel" && row.bucket !== "added") {
    return { ok: false, error: "Only investors not in the database can be added." };
  }
  const snapshot = await matchDataSnapshot(supabase, clientId);
  if (!snapshot.ok) return snapshot;
  const byDomain = new Map<string, { id: string; name: string }[]>();
  for (const f of snapshot.value.db.firms) {
    const d = f.web ? domainOf(f.web) : "";
    if (!d) continue;
    byDomain.set(d, [...(byDomain.get(d) ?? []), { id: f.id, name: f.name }]);
  }
  const inDatabase = (website: string) => {
    const hits = byDomain.get(domainOf(website)) ?? [];
    return hits.length ? hits[0] : null;
  };
  const added = await addFund(
    supabase,
    snapshot.value.index,
    {
      clientId,
      landscapeId: land.id,
      investorId,
      name: row.investor.name,
      kind: row.bucket === "missing_angel" || row.investor.kind === "angel" ? "angel" : "fund",
      website: row.investor.website || row.suggestion?.website || "",
      competitors: Array.from(new Set(row.investor.backed.map((b) => b.competitor))),
      sourceUrl: row.investor.backed.map((b) => b.sourceUrl).find(Boolean) ?? "",
    },
    actor,
    inDatabase,
  );
  if (!added.ok) return { ok: false, error: added.error };
  const outcome = added.value;
  if (outcome.kind === "in_database") {
    const saved = await decideInvestor(supabase, clientId, investorId, { website: outcome.website, resetMatch: true }, actor, true, kind);
    if (!saved.ok) return saved;
    return { ok: true, value: { created: false, message: `${row.investor.name} is already in the database as ${outcome.firm.name} (same website): matched to it, not added.` } };
  }
  if (outcome.kind === "existing") return { ok: true, value: { created: false, message: `${row.investor.name} was already added.` } };
  if (outcome.kind === "adopted") {
    const c = outcome.fund.contacts.length;
    return { ok: true, value: { created: true, message: `${outcome.fund.name}: an earlier entry that belonged to no client is now used for this client (pending review), ${c} ${c === 1 ? "contact" : "contacts"}.` } };
  }
  const f = outcome.fund;
  return {
    ok: true,
    value: {
      created: true,
      message: `${f.name} added (pending review), ${f.contacts.length} ${f.contacts.length === 1 ? "contact" : "contacts"}${f.contacts.length ? "" : `: ${f.notes || "none found"}`}.`,
    },
  };
}

// ---------------------------------------------------------------------------
// Look-alike funds (preview)

export type LookAlikePreview = {
  seeds: number;
  shortlist: number;
  profile: { sector: string; share: number }[];
  funds: { id: string; name: string; score: number; shares: string[]; sectorCount: number }[];
};

/**
 * The Step 1 shortlist ranked by how much each fund resembles the
 * competitors' investors found in the database (their stated sectors). Reads only.
 */
export async function lookAlikePreview(supabase: ServiceClient, clientId: string, kind: LandscapeKind = "competitors"): Promise<Result<LookAlikePreview>> {
  const check = await checkAgainstDatabase(supabase, clientId, kind);
  if (!check.ok) return check;
  const seedIds = new Set(
    check.value.rows.filter((r) => r.firmId && (r.bucket === "in_list" || r.bucket === "not_in_list")).map((r) => r.firmId!),
  );
  const { data: dry, error } = await supabase
    .from("dry_match_lists")
    .select("fund_ids")
    .eq("id", check.value.dryListId)
    .maybeSingle<{ fund_ids: string[] }>();
  if (error || !dry) return { ok: false, error: error?.message ?? "Confirm Step 1 first." };
  const snapshot = await matchDataSnapshot(supabase, clientId);
  if (!snapshot.ok) return snapshot;
  const data = buildDryData(snapshot.value.db, snapshot.value.index, { financing: [], stage: null, hqCountry: null, primarySector: null });
  const asSector = (f: (typeof data.funds)[number]) => ({ id: f.id, name: f.name, sectors: f.sector.map((i) => data.labels.sector[i]).filter(Boolean) });
  const shortlist = new Set(dry.fund_ids);
  const seeds = data.funds.filter((f) => seedIds.has(f.id)).map(asSector);
  const candidates = data.funds.filter((f) => shortlist.has(f.id)).map(asSector);
  const result = lookAlikes(seeds, candidates, 25);
  return { ok: true, value: { seeds: seeds.length, shortlist: candidates.length, profile: result.profile.slice(0, 10), funds: result.funds } };
}
