import "server-only";

import { callClaudeAgent, webSearchTool, type ClaudeUsage } from "@/lib/anthropic";
import { CLAUDE_USD_PER_MTOK_IN, CLAUDE_USD_PER_MTOK_OUT, USD_PER_SEARCH } from "@/lib/match/verify";
import { promptSystem } from "@/lib/prompts";
import { loadPrompt } from "@/lib/prompts-server";
import type { ServiceClient } from "@/lib/fdb/server";
import { answerShape, comparableRows, readComparables, readProfileDraft, readRounds, researchSince, type ProposedComparable } from "@/lib/mx/research";
import type { RunProfile } from "@/lib/mx/profile";

// The AI calls of steps 1–3 (prompts on Agents → Matching). Each returns
// what it found and what it cost; nothing is written here. The server layer
// shows the result on the step's screen, and writes to the Funds Database
// only when Rupert's team confirms the step.

export function usd(usage: ClaudeUsage) {
  return (usage.inputTokens * CLAUDE_USD_PER_MTOK_IN + usage.outputTokens * CLAUDE_USD_PER_MTOK_OUT) / 1e6 + usage.webSearches * USD_PER_SEARCH;
}

type Use = { clientId: string; actor: string };

/** Step 1: draft the fields the client isn't asked for. */
export async function draftProfile(supabase: ServiceClient, use: Use, material: string, verticals: string[]) {
  const prompt = await loadPrompt(supabase, "mx_profile_draft", { purpose: "New matching: Step 1 profile draft", actor: use.actor, clientId: use.clientId });
  if (!prompt.ok) return prompt;
  const result = await callClaudeAgent<Record<string, unknown>>({
    system: promptSystem(prompt.value, `Verticals to choose from: ${verticals.join("; ")}`),
    content: [{ type: "text", text: material.slice(0, 60_000) }],
    tool: {
      name: "profile_draft",
      description: "The drafted profile fields.",
      input_schema: {
        type: "object",
        properties: {
          description: { type: "string" },
          vertical: { type: "string" },
          vertical_from_list: { type: "boolean" },
          markets: { type: "array", items: { type: "object", properties: { name: { type: "string" }, planned: { type: "boolean" } }, required: ["name"] } },
          niche: { type: "string" },
          buyer: { type: "string" },
          business_model: { type: "string" },
          technology: { type: "string" },
          needs_lead: { type: "boolean" },
        },
        required: ["description"],
      },
    },
    maxTokens: 3000,
    timeoutMs: 120_000,
  });
  if (!result.ok) return { ok: false as const, error: result.reason };
  return { ok: true as const, value: readProfileDraft(result.input, verticals), usd: usd(result.usage) };
}

/** Step 2: comparables in four tiers. */
export async function findComparables(
  supabase: ServiceClient,
  use: Use,
  profile: RunProfile,
  databaseCompanies: { name: string; domain: string | null; description: string | null }[],
  verticals: string[],
  similar: { name: string; domain: string }[] = [],
) {
  const prompt = await loadPrompt(supabase, "mx_comparables", { purpose: "New matching: Step 2 comparables", actor: use.actor, clientId: use.clientId });
  if (!prompt.ok) return prompt;
  const named = new Set(profile.competitors.map((c) => c.trim().toLowerCase()));
  const inDb = new Set(databaseCompanies.map((c) => c.name.trim().toLowerCase()));
  const brief = [
    `Startup: ${profile.description}`,
    `Sector: ${profile.sector?.label ?? ""} · Vertical: ${profile.vertical?.label ?? ""}`,
    profile.niche && `Niche: ${profile.niche}`,
    profile.buyer && `Buyer: ${profile.buyer}`,
    profile.businessModel && `Business model: ${profile.businessModel}`,
    `Stage: ${profile.stage?.label ?? ""} · Markets: ${profile.markets.map((m) => m.label + (m.planned ? " (planned)" : "")).join(", ")}`,
    `Competitors the founder named: ${profile.competitors.join("; ") || "none"}`,
    `Companies in Rupert's database for this vertical (${databaseCompanies.length}):`,
    ...databaseCompanies.slice(0, 150).map((c) => `- ${c.name}${c.domain ? ` (${c.domain})` : ""}${c.description ? `: ${c.description}` : ""}`),
    similar.length ? `Companies a similar-site search found from the startup's website (${similar.length}; check each, keep only those that belong):` : "",
    ...similar.map((c) => `- ${c.name} (${c.domain})`),
  ]
    .filter(Boolean)
    .join("\n");
  const result = await callClaudeAgent<Record<string, unknown>>({
    system: promptSystem(prompt.value),
    content: [{ type: "text", text: brief }],
    tool: {
      name: "comparables",
      description: "The comparables, each with its tier and why.",
      input_schema: {
        type: "object",
        properties: {
          companies: {
            type: "array",
            items: {
              type: "object",
              properties: {
                name: { type: "string" },
                domain: { type: "string" },
                tier: { type: "integer", enum: [1, 2, 3, 4] },
                why: { type: "string" },
                status: { type: "string", enum: ["active", "acquired", "shut down"] },
                vertical: verticals.length ? { type: "string", enum: verticals, description: "This company's own vertical, from the list: what it sells, not the startup's." } : { type: "string" },
              },
              // Every company carries its own vertical: a new company can't enter the Funds Database without one.
              required: verticals.length ? ["name", "tier", "why", "vertical"] : ["name", "tier", "why"],
            },
          },
        },
        required: ["companies"],
      },
    },
    serverTools: [webSearchTool(12)],
    maxTokens: 8000,
    timeoutMs: 240_000,
  });
  if (!result.ok) return { ok: false as const, error: result.reason };
  const origin = (name: string): ProposedComparable["source"] => {
    const k = name.trim().toLowerCase();
    return named.has(k) ? "client" : inDb.has(k) ? "database" : "research";
  };
  const value = readComparables(result.input, origin, verticals);
  // Nothing readable: say what came back, so an empty answer and a misread one can be told apart.
  const empty = value.length === 0 ? { rows: comparableRows(result.input).length, shape: answerShape(result.input) } : null;
  return { ok: true as const, value, usd: usd(result.usage), webSearch: !result.serverToolsSkipped, empty };
}

/** Step 3: one comparable's rounds of the research period. Direct competitors: leads and board seats searched for. */
export async function researchRounds(
  supabase: ServiceClient,
  use: Use,
  company: { name: string; domain: string | null; tier: number },
  known: { roundType: string | null; date: string | null; investors: string[] }[],
  asOf: string,
) {
  const prompt = await loadPrompt(supabase, "mx_company_rounds", { purpose: "New matching: Step 3 rounds", actor: use.actor, clientId: use.clientId });
  if (!prompt.ok) return prompt;
  const since = researchSince(asOf);
  const text = [
    `Company: ${company.name}${company.domain ? ` (${company.domain})` : ""}`,
    `Period: rounds from ${since} to ${asOf}.`,
    company.tier === 1 ? "This is a direct competitor: search specifically for who led each round and who took a board seat." : "",
    `Rounds already in the database (${known.length}):`,
    ...known.map((r) => `- ${r.roundType ?? "round"} ${r.date ?? "undated"}: ${r.investors.join(", ")}`),
  ]
    .filter(Boolean)
    .join("\n");
  const result = await callClaudeAgent<Record<string, unknown>>({
    system: promptSystem(prompt.value),
    content: [{ type: "text", text }],
    tool: {
      name: "rounds",
      description: "The company's rounds in the period, with every investor.",
      input_schema: {
        type: "object",
        properties: {
          rounds: {
            type: "array",
            items: {
              type: "object",
              properties: {
                round_type: { type: "string" },
                date: { type: "string", description: "YYYY-MM-DD, YYYY-MM or YYYY." },
                amount: { type: "string" },
                currency: { type: "string" },
                source: { type: "string" },
                investors: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: { name: { type: "string" }, lead: { type: "boolean" }, board_seat: { type: "boolean" }, board_member: { type: "string" } },
                    required: ["name"],
                  },
                },
              },
              required: ["round_type", "date", "investors"],
            },
          },
        },
        required: ["rounds"],
      },
    },
    serverTools: [webSearchTool(company.tier === 1 ? 8 : 5)],
    maxTokens: 5000,
    timeoutMs: 200_000,
  });
  if (!result.ok) return { ok: false as const, error: result.reason };
  const read = readRounds(result.input, since);
  return { ok: true as const, value: read.rounds, skipped: read.skipped, usd: usd(result.usage) };
}
