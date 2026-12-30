import "server-only";

import { callClaudeAgent, webSearchTool } from "@/lib/anthropic";
import type { Rpc } from "@/lib/fdb/engine";
import { findFirm } from "@/lib/fdb/flows";
import { MANDATE_LABELS, MANDATE_STRENGTHS } from "@/lib/fdb/mandates";
import { readCandidates, readFundRow, readProposal, type DedicatedFund, type FundCandidate, type MandateProposal, type StagedMandate } from "@/lib/fdb/dedicated";
import { FdbError, type ServiceClient } from "@/lib/fdb/server";
import { promptSystem, type ActivePrompt } from "@/lib/prompts";
import { loadPrompt } from "@/lib/prompts-server";
import { CLAUDE_USD_PER_MTOK_IN, CLAUDE_USD_PER_MTOK_OUT, USD_PER_SEARCH } from "@/lib/match/verify";

// Dedicated Funds tab: the reads (plain SELECTs, no new SQL) and the two
// research calls. Research only proposes: a person checks the values and
// stages them, and Publish writes them, as for every other change.

/** Every firm with a Mandate that is not merged away. */
export async function loadDedicated(supabase: ServiceClient): Promise<{ funds: DedicatedFund[]; staged: StagedMandate[] }> {
  // A thousand at a time: the API returns at most a page per call.
  const data: Record<string, string | null>[] = [];
  for (let from = 0; ; from += 1000) {
    const page = await supabase
      .from("fdb_firms")
      .select("firm_id, firm_name, website_domain, type_of_firm, hq_country, stage, mandate, mandate_strength, mandate_sectors, status_note, activity_status")
      .not("mandate", "is", null)
      .neq("mandate", "")
      .order("firm_name")
      .order("firm_id")
      .range(from, from + 999);
    if (page.error) throw new FdbError(`Dedicated funds: ${page.error.message}`);
    data.push(...((page.data ?? []) as Record<string, string | null>[]));
    if ((page.data ?? []).length < 1000) break;
  }
  const funds: DedicatedFund[] = [];
  for (const row of data) {
    if ((row.status_note ?? "").startsWith("Merged into ")) continue;
    const fields = readFundRow(row);
    if (!fields.mandates.length) continue;
    funds.push({
      id: String(row.firm_id),
      name: String(row.firm_name ?? row.firm_id),
      domain: row.website_domain,
      type: row.type_of_firm,
      hq: row.hq_country,
      stage: row.stage,
      ...fields,
      inactive: (row.activity_status ?? "").toLowerCase() === "inactive",
    });
  }
  return { funds, staged: await loadStagedMandates(supabase, new Map(funds.map((fund) => [fund.id, fund.name]))) };
}

/** Mandates in batches that wait for Publish (new firms and edits). */
async function loadStagedMandates(supabase: ServiceClient, names: Map<string, string>): Promise<StagedMandate[]> {
  const batches = await supabase.from("fdb_batches").select("id, title").eq("status", "staged").limit(500);
  if (batches.error) throw new FdbError(`Dedicated funds: ${batches.error.message}`);
  const titles = new Map(((batches.data ?? []) as { id: string; title: string | null }[]).map((batch) => [batch.id, batch.title ?? ""]));
  if (!titles.size) return [];
  const rows = await supabase
    .from("fdb_staged")
    .select("batch_id, target_key, values")
    .eq("tab", "fdb_firms")
    .in("batch_id", Array.from(titles.keys()))
    .not("values->>mandate", "is", null)
    .limit(2000);
  if (rows.error) throw new FdbError(`Dedicated funds: ${rows.error.message}`);
  const out: StagedMandate[] = [];
  for (const row of (rows.data ?? []) as { batch_id: string; target_key: string | null; values: Record<string, unknown> | null }[]) {
    const fields = readFundRow(row.values ?? {});
    if (!fields.mandates.length) continue;
    const firmId = row.target_key ?? (typeof row.values?.firm_id === "string" ? row.values.firm_id : null);
    const name = typeof row.values?.firm_name === "string" ? row.values.firm_name : (firmId && names.get(firmId)) || firmId || "New firm";
    out.push({ firmId, name, mandates: fields.mandates, strength: fields.strength, batch: titles.get(row.batch_id) ?? "" });
  }
  return out;
}

/** Fixed with the managed prompt: the only values that may come back. */
const FIXED = `The only mandates that exist: ${MANDATE_LABELS.join("; ")}. Strength is ${MANDATE_STRENGTHS.join(" or ")}, or empty.`;

export async function loadMandatePrompt(supabase: ServiceClient, purpose: string, actor: string) {
  return loadPrompt(supabase, "fdb_mandate_research", { purpose, actor });
}

function cost(usage: { inputTokens: number; outputTokens: number; webSearches: number }) {
  return (usage.inputTokens * CLAUDE_USD_PER_MTOK_IN + usage.outputTokens * CLAUDE_USD_PER_MTOK_OUT) / 1e6 + usage.webSearches * USD_PER_SEARCH;
}

export type ResearchMeta = { usd: number; searched: boolean };

/** Looks one fund up and proposes its Mandate, Strength and Sectors. Nothing is staged. */
export async function researchFund(prompt: ActivePrompt, firm: { name: string; website: string | null; current: string }): Promise<{ ok: true; proposal: MandateProposal; meta: ResearchMeta } | { ok: false; error: string }> {
  const result = await callClaudeAgent<Record<string, unknown>>({
    system: promptSystem(prompt, FIXED),
    content: [
      {
        type: "text",
        text: `The fund: ${firm.name}${firm.website ? ` (${firm.website})` : ""}.\nRecorded today: ${firm.current || "no mandate"}.\nWhat is its mandate, if any? Confirm or correct what is recorded.`,
      },
    ],
    tool: {
      name: "fund_mandate",
      description: "The fund's mandate as its sources state it. Empty mandates = none found.",
      input_schema: {
        type: "object",
        properties: {
          mandates: { type: "array", items: { type: "string", enum: [...MANDATE_LABELS] } },
          strength: { type: "string", enum: [...MANDATE_STRENGTHS, ""] },
          sectors: { type: "string", description: 'Sector limit the fund states, "; " separated. Empty = any industry.' },
          evidence: { type: "string", description: "One sentence, in your own words: what the source says." },
          source: { type: "string", description: "The page's full web address." },
        },
        required: ["mandates", "evidence"],
      },
    },
    serverTools: [webSearchTool(4)],
    maxTokens: 2000,
    timeoutMs: 150_000,
  });
  if (!result.ok) return { ok: false, error: result.reason };
  const searched = !result.serverToolsSkipped && result.usage.webSearches > 0;
  const proposal = readProposal(result.input);
  // With no web search the page named is the model's memory, possibly invented: it is not kept as a source.
  if (!searched) proposal.source = "";
  return { ok: true, proposal, meta: { usd: cost(result.usage), searched } };
}

export type CheckedCandidate = FundCandidate & { inDb: { id: string; name: string; matchedBy: string; staged: boolean } | null };

/** Looks for funds dedicated to one group that are not on the list yet, and says which are in the database. Nothing is staged. */
export async function findFunds(prompt: ActivePrompt, rpc: Rpc, label: string, known: string[]): Promise<{ ok: true; candidates: CheckedCandidate[]; meta: ResearchMeta } | { ok: false; error: string }> {
  if (!MANDATE_LABELS.includes(label)) return { ok: false, error: "Pick a group from the list." };
  const result = await callClaudeAgent<Record<string, unknown>>({
    system: promptSystem(prompt, FIXED),
    content: [
      {
        type: "text",
        text: [
          `Find venture funds, angel groups and accelerators that are dedicated to: ${label}.`,
          "Active investors only (investing in the last two years), any country. Up to 12, the best supported first.",
          known.length ? `Already on our list, leave these out:\n${known.slice(0, 200).join("; ")}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
      },
    ],
    tool: {
      name: "dedicated_funds",
      description: "Funds dedicated to the group, each with its source.",
      input_schema: {
        type: "object",
        properties: {
          funds: {
            type: "array",
            items: {
              type: "object",
              properties: {
                name: { type: "string" },
                website: { type: "string" },
                hq_country: { type: "string" },
                strength: { type: "string", enum: [...MANDATE_STRENGTHS, ""] },
                also: { type: "array", items: { type: "string", enum: [...MANDATE_LABELS] }, description: "Other mandates the fund states." },
                sectors: { type: "string" },
                evidence: { type: "string", description: "One sentence, in your own words." },
                source: { type: "string", description: "The page's full web address." },
              },
              required: ["name", "evidence"],
            },
          },
        },
        required: ["funds"],
      },
    },
    serverTools: [webSearchTool(6)],
    maxTokens: 5000,
    timeoutMs: 240_000,
  });
  if (!result.ok) return { ok: false, error: result.reason };
  const searched = !result.serverToolsSkipped && result.usage.webSearches > 0;
  const candidates: CheckedCandidate[] = [];
  for (const candidate of readCandidates(result.input.funds, label)) {
    // Find before create: FirmID is unknown here, so by website domain, then by name.
    // A firm merged away is not a place to record a mandate: its survivor is found by the same website or name, or the fund is added.
    const found = (await findFirm(rpc, { website: candidate.website || null, name: candidate.name })).filter((entry) => !String(entry.statusNote ?? "").startsWith("Merged into "));
    const hit = found.find((entry) => entry.matchedBy === "Website Domain") ?? found[0] ?? null;
    // With no web search the page named is the model's memory, possibly invented: it is not kept as a source.
    if (!searched) candidate.source = "";
    candidates.push({ ...candidate, inDb: hit ? { id: hit.id, name: hit.name, matchedBy: hit.matchedBy, staged: hit.staged } : null });
  }
  return { ok: true, candidates, meta: { usd: cost(result.usage), searched } };
}
