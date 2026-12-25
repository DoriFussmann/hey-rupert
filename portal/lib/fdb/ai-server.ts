import "server-only";

import { callClaudeAgent, webSearchTool } from "@/lib/anthropic";
import { enrichFirm, isLinkedInProfile } from "@/lib/fund-db/ai-server";
import { domainOf, standardize, websiteValue, type DbColumn, type ValueLists } from "@/lib/fund-db/schema";
import type { Rpc } from "@/lib/fdb/engine";
import { columnName } from "@/lib/fdb/tabs";
import { promptSystem, type ActivePrompt } from "@/lib/prompts";
import { loadPrompt } from "@/lib/prompts-server";
import type { ServiceClient } from "@/lib/fdb/server";
import { matchVertical, type SectorLists } from "@/lib/fdb/lists";
import { CLAUDE_USD_PER_MTOK_IN, CLAUDE_USD_PER_MTOK_OUT, USD_PER_SEARCH } from "@/lib/match/verify";

// Fill Required / Fill All with AI on the Funds Database tables. The AI looks
// a firm (or company) up on the web; what it supports is staged as a fill of
// empty fields only (a different value goes to Review at publish), with
// Source "AI · <page>". Nothing is written to the master tables here.

export type FillScope = "required" | "all";

/** Firm fields asked for, by scope (Guide 8.1: required, then recommended). */
export const FIRM_FIELDS: Record<FillScope, string[]> = {
  required: ["Website", "Type of Firm", "Stage", "HQ Country"],
  all: [
    "Website", "Type of Firm", "Stage", "HQ Country", "Region", "Geography", "HQ City", "Industry (self-declared)", "Vertical (self-declared)",
    "Financing", "Cheque Min (GBP)", "Cheque Max (GBP)", "Leads Rounds", "Fund Description", "LinkedIn",
  ],
};

/** The v11 field name the firm enrichment speaks (its prompt and value lists). */
const V11_NAME: Record<string, DbColumn> = {
  "Industry (self-declared)": "Industry" as DbColumn,
  "Vertical (self-declared)": "Vertical" as DbColumn,
};
const v11 = (header: string) => (V11_NAME[header] ?? header) as DbColumn;

/** Company fields by scope (brief 4.2: sector and vertical required; Status optional, blank = active). */
export const COMPANY_FIELDS: Record<FillScope, string[]> = {
  required: ["Website Domain", "Description", "Sector", "Vertical"],
  all: ["Website Domain", "Description", "Sector", "Vertical", "Niche", "Buyer", "Business Model", "HQ Country", "Status"],
};

const COMPANY_HELP: Record<string, string> = {
  "Website Domain": "The company's own website domain, without www. and path, e.g. acme.com. Only if you found its site.",
  Description: "One plain sentence: what the company sells and to whom.",
  Vertical: "The company's vertical: the one from the list that best fits what it sells. Its sector follows from it.",
  Niche: "The specific niche in your own words, e.g. AP automation for mid-market construction firms.",
  Buyer: "Who buys it, e.g. CFO / finance team at 50–500 employee companies.",
  "Business Model": "e.g. B2B SaaS, Marketplace, B2C subscription.",
  "HQ Country": "Country of the company's headquarters.",
  Status: "active, acquired or shut down. acquired or shut down only if a source says so.",
};

/** The managed prompt a fill uses: the firm enrichment of Update the DB, or the company research. */
export async function loadFillPrompt(supabase: ServiceClient, kind: "firm" | "company", scope: FillScope, actor: string) {
  return loadPrompt(supabase, kind === "firm" ? "fund_db_enrich" : "fdb_company_enrich", {
    purpose: `Funds Database: Fill ${scope === "all" ? "All" : "Required"} with AI (${kind === "firm" ? "firms" : "companies"})`,
    actor,
  });
}

export type FillOutcome = {
  key: string;
  name: string;
  ok: boolean;
  filled: string[];
  note: string;
  /** What was found (dry runs show it instead of staging it). */
  values?: Record<string, string>;
  /** Cost of the lookup in US dollars, estimated from tokens and searches. */
  usd?: number;
};

/** Allowed values per list column, from the tables (the AI's answer is kept only when it matches one). */
export async function valueLists(rpc: Rpc): Promise<ValueLists> {
  const facets = (await rpc("fdb_facets", {})) as Record<string, string[] | null>;
  const financing = (await rpc("fdb_value_list", { p_column: "financing" })) as string[] | null;
  const vertical = (await rpc("fdb_value_list", { p_column: "vertical_self_declared" })) as string[] | null;
  return {
    "Type of Firm": facets.type ?? [],
    Region: facets.region ?? [],
    Stage: facets.stage ?? [],
    Industry: facets.industry ?? [],
    Financing: financing ?? [],
    Vertical: vertical ?? [],
  } as ValueLists;
}

type FirmRow = Record<string, string | null>;

/** Looks one firm up and stages what it found. */
export async function fillFirm(
  rpc: Rpc,
  prompt: ActivePrompt,
  lists: ValueLists,
  by: string,
  input: { firm: FirmRow; contacts: FirmRow[]; scope: FillScope },
): Promise<FillOutcome> {
  const firm = input.firm;
  const wanted = FIRM_FIELDS[input.scope].filter((header) => !firm[columnName(header)]);
  const people =
    input.scope === "all"
      ? input.contacts
          .filter((contact) => contact.work_email && (!contact.title || !contact.contact_linkedin))
          .slice(0, 10)
          .map((contact) => ({ email: String(contact.work_email), name: [contact.first_name, contact.last_name].filter(Boolean).join(" ") }))
      : [];
  const name = String(firm.firm_name);
  const key = String(firm.firm_id);
  if (!wanted.length && !people.length) return { key, name, ok: true, filled: [], note: "Nothing missing." };
  const known: Record<string, string> = {};
  for (const header of ["Firm Name", "Website", "Type of Firm", "HQ City", "HQ Country", "Stage", "Industry (self-declared)", "Fund Description"]) {
    const value = firm[columnName(header)];
    if (value) known[v11(header)] = value;
  }
  const answer = await enrichFirm(prompt, { firm: known, fields: wanted.map(v11), people }, lists);
  if (!answer.ok) {
    await rpc("fdb_ai_attempt", { p_kind: "firm", p_key: key, p_scope: input.scope, p_ok: false, p_note: answer.error.slice(0, 300) });
    return { key, name, ok: false, filled: [], note: answer.error.slice(0, 200) };
  }
  const values: Record<string, string> = {};
  for (const header of wanted) {
    const raw = answer.answer.values[v11(header)];
    if (!raw) continue;
    const value = header === "Website" ? websiteValue(raw) : standardize(v11(header), raw, lists).value;
    if (!value) continue;
    if ((header === "Cheque Min (GBP)" || header === "Cheque Max (GBP)") && !/^\d+$/.test(value.replace(/[,\s]/g, ""))) continue;
    values[columnName(header)] = header.startsWith("Cheque") ? value.replace(/[,\s]/g, "") : value;
  }
  if (values.website && !firm.website_domain && domainOf(values.website)) values.website_domain = domainOf(values.website);
  const source = answer.searched ? `AI · ${answer.answer.source}` : "AI · no web search";
  const rows: { tab: string; action: "update"; target_key: string; values: Record<string, string>; note: string }[] = [];
  if (Object.keys(values).length) rows.push({ tab: "fdb_firms", action: "update", target_key: key, values, note: source });
  for (const person of input.contacts) {
    const email = String(person.work_email ?? "").toLowerCase();
    const fill: Record<string, string> = {};
    if (answer.answer.titles[email] && !person.title) fill.title = answer.answer.titles[email];
    if (answer.answer.linkedins[email] && !person.contact_linkedin && isLinkedInProfile(answer.answer.linkedins[email])) fill.contact_linkedin = answer.answer.linkedins[email];
    if (Object.keys(fill).length) rows.push({ tab: "fdb_contacts", action: "update", target_key: String(person.contact_id), values: fill, note: source });
  }
  await rpc("fdb_ai_attempt", { p_kind: "firm", p_key: key, p_scope: input.scope, p_ok: true, p_note: source.slice(0, 300) });
  if (!rows.length) return { key, name, ok: true, filled: [], note: `Nothing found (${source}).` };
  await rpc("fdb_stage", {
    p_kind: "ai_fill",
    p_title: `AI ${input.scope === "all" ? "Fill All" : "Fill Required"}: ${name} (${key})`,
    p_source: source.slice(0, 200),
    p_client_ref: null,
    p_by: by,
    p_rows: rows,
  });
  return { key, name, ok: true, filled: rows.flatMap((row) => Object.keys(row.values)), note: source };
}

/** Looks one company up and stages what it found; `dryRun` returns it without staging or recording the attempt. */
export async function fillCompany(
  rpc: Rpc,
  prompt: ActivePrompt,
  by: string,
  input: { company: FirmRow; investors: string[]; scope: FillScope; lists: SectorLists; dryRun?: boolean; timeoutMs?: number },
): Promise<FillOutcome> {
  const company = input.company;
  const key = String(company.company_id);
  const name = String(company.company_name);
  const wanted = COMPANY_FIELDS[input.scope].filter((header) => !company[columnName(header)]);
  if (!wanted.length) return { key, name, ok: true, filled: [], note: "Nothing missing." };
  // The AI picks a vertical from the list; the sector follows from it (it is never asked for separately).
  const verticals = input.lists.verticals.filter((vertical) => vertical.status === "active").map((vertical) => vertical.label);
  const asked = wanted.filter((header) => header !== "Sector" || !wanted.includes("Vertical"));
  const needVertical = wanted.includes("Vertical") || wanted.includes("Sector");
  const properties: Record<string, unknown> = { source: { type: "string", description: "The page the values came from, short." } };
  for (const header of asked) {
    if (header === "Sector" || header === "Vertical") continue;
    properties[columnName(header)] = header === "Status" ? { type: "string", enum: ["active", "acquired", "shut down"], description: COMPANY_HELP[header] } : { type: "string", description: `${header}: ${COMPANY_HELP[header]}` };
  }
  if (needVertical) {
    properties.vertical = { type: "string", enum: verticals, description: COMPANY_HELP.Vertical };
    properties.second_vertical = { type: "string", enum: verticals, description: "Only if the company clearly sits in a second vertical too." };
  }
  const result = await callClaudeAgent<Record<string, unknown>>({
    system: promptSystem(prompt),
    content: [
      {
        type: "text",
        text:
          `Company: ${name}\nOther spellings: ${company.name_variants ?? name}\nKnown investors: ${input.investors.slice(0, 12).join(", ") || "none"}\n` +
          `Latest round: ${company.last_round_date ?? "unknown"}${company.website_domain ? `\nWebsite: ${company.website_domain}` : ""}\n\n` +
          `Fields wanted: ${asked.map((header) => (header === "Sector" ? "Vertical" : header)).join(", ")}` +
          (needVertical ? `\nVerticals by sector:\n${input.lists.sectors.map((sector) => `- ${sector.label}: ${input.lists.verticals.filter((vertical) => vertical.status === "active" && vertical.sector === sector.label).map((vertical) => vertical.label).join(", ")}`).join("\n")}` : ""),
      },
    ],
    tool: { name: "company_profile", description: "The company's fields, with where they came from.", input_schema: { type: "object", properties, required: ["source"] } },
    serverTools: [webSearchTool(3)],
    maxTokens: 2000,
    timeoutMs: input.timeoutMs ?? 150_000,
  });
  const usd = (result.usage.inputTokens * CLAUDE_USD_PER_MTOK_IN + result.usage.outputTokens * CLAUDE_USD_PER_MTOK_OUT) / 1_000_000 + result.usage.webSearches * USD_PER_SEARCH;
  if (!result.ok) {
    if (!input.dryRun) await rpc("fdb_ai_attempt", { p_kind: "company", p_key: key, p_scope: input.scope, p_ok: false, p_note: result.reason.slice(0, 300) });
    return { key, name, ok: false, filled: [], note: result.reason.slice(0, 200), usd };
  }
  const values: Record<string, string> = {};
  for (const header of asked) {
    if (header === "Sector" || header === "Vertical") continue;
    const raw = result.input[columnName(header)];
    if (typeof raw !== "string" || !raw.trim()) continue;
    let value = raw.trim().slice(0, 600);
    if (header === "Website Domain") value = domainOf(value);
    if (header === "Status" && !["active", "acquired", "shut down"].includes(value)) continue;
    if (value) values[columnName(header)] = value;
  }
  if (needVertical) {
    const picked = [result.input.vertical, result.input.second_vertical]
      .map((raw) => (typeof raw === "string" ? matchVertical(raw, input.lists) : null))
      .filter((match): match is NonNullable<typeof match> => !!match && match.by === "label");
    const labels = Array.from(new Set(picked.map((match) => match.vertical.label)));
    if (labels.length && !company.vertical) values.vertical = labels.join("; ");
    if (picked.length && !company.sector) values.sector = picked[0].vertical.sector;
  }
  const source = `AI · ${typeof result.input.source === "string" && result.input.source.trim() ? result.input.source.trim().slice(0, 150) : result.serverToolsSkipped ? "no web search" : "web"}`;
  const filled = Object.keys(values);
  if (input.dryRun) return { key, name, ok: true, filled, note: source, values, usd };
  await rpc("fdb_ai_attempt", { p_kind: "company", p_key: key, p_scope: input.scope, p_ok: true, p_note: source });
  if (!filled.length) return { key, name, ok: true, filled: [], note: `Nothing found (${source}).`, usd };
  // AI Filled lists the fields the AI filled, so they can be checked (brief 4.2).
  const marked = COMPANY_FIELDS.all.filter((header) => values[columnName(header)]);
  await rpc("fdb_stage", {
    p_kind: "ai_fill",
    p_title: `AI ${input.scope === "all" ? "Fill All" : "Fill Required"}: ${name} (${key})`,
    p_source: source,
    p_client_ref: null,
    p_by: by,
    p_rows: [
      { tab: "fdb_companies", action: "update", target_key: key, values, note: source },
      ...marked.map((header) => ({ tab: "fdb_companies", action: "update", mode: "append", target_key: key, values: { ai_filled: header }, note: "AI filled" })),
    ],
  });
  return { key, name, ok: true, filled, note: source, values, usd };
}

// ---------------------------------------------------------------------------
// Fill With AI inside the Add forms: suggestions for empty form fields only.
// Nothing is staged here; the person sees the form filled and stages it.

/** Firm form fields (workbook headers) the AI may fill. */
export const FORM_FIRM_FIELDS = [
  "Website", "Type of Firm", "Stage", "Financing", "Geography", "HQ Country", "HQ City", "Region", "Industry (self-declared)",
  "Vertical (self-declared)", "LinkedIn", "Cheque Min (GBP)", "Cheque Max (GBP)", "Leads Rounds", "Fund Description",
];

export async function suggestFirm(prompt: ActivePrompt, lists: ValueLists, fields: Record<string, string>) {
  const wanted = FORM_FIRM_FIELDS.filter((header) => !fields[header]?.trim());
  const known: Record<string, string> = {};
  for (const [header, value] of Object.entries(fields)) if (value?.trim()) known[v11(header)] = value.trim();
  if (!wanted.length) return { ok: true as const, values: {}, source: "Nothing to fill.", searched: false };
  const answer = await enrichFirm(prompt, { firm: known, fields: wanted.map(v11), people: [] }, lists);
  if (!answer.ok) return { ok: false as const, error: answer.error };
  const values: Record<string, string> = {};
  for (const header of wanted) {
    const raw = answer.answer.values[v11(header)];
    if (!raw) continue;
    const value = header === "Website" ? websiteValue(raw) : standardize(v11(header), raw, lists).value;
    if (!value) continue;
    if (header.startsWith("Cheque") && !/^\d+$/.test(value.replace(/[,\s]/g, ""))) continue;
    values[header] = header.startsWith("Cheque") ? value.replace(/[,\s]/g, "") : value;
  }
  // `searched`: at least one web search really ran (false = the values are the model's memory only).
  return { ok: true as const, values, source: answer.searched ? answer.answer.source : "no web search", searched: answer.searched === true && answer.webSearches > 0 };
}

export async function suggestContact(prompt: ActivePrompt, lists: ValueLists, input: { firm: Record<string, string>; name: string; email: string | null }) {
  const key = (input.email ?? "").trim().toLowerCase() || "the-person";
  const known: Record<string, string> = {};
  for (const [header, value] of Object.entries(input.firm)) if (value?.trim()) known[v11(header)] = value.trim();
  const answer = await enrichFirm(prompt, { firm: known, fields: [], people: [{ email: key, name: input.name }] }, lists);
  if (!answer.ok) return { ok: false as const, error: answer.error };
  const values: Record<string, string> = {};
  if (answer.answer.titles[key]) values.Title = answer.answer.titles[key];
  if (answer.answer.linkedins[key]) values["Contact LinkedIn"] = answer.answer.linkedins[key];
  return { ok: true as const, values, source: answer.searched ? answer.answer.source : "no web search" };
}

export type DealSuggestion = {
  "Company Website"?: string;
  "Round Type"?: string;
  Date?: string;
  Amount?: string;
  Currency?: string;
  "Company Description"?: string;
  /** From the vertical list only (the form matches it). */
  "Company Vertical"?: string;
  Investors?: { name: string; lead: boolean; boardSeat: boolean }[];
};

export async function suggestDeal(prompt: ActivePrompt, hints: Record<string, string>, verticals: string[] = []) {
  const known = Object.entries(hints)
    .filter(([, value]) => value?.trim())
    .map(([key, value]) => `${key}: ${value.trim()}`)
    .join("\n");
  const result = await callClaudeAgent<Record<string, unknown>>({
    system: promptSystem(prompt),
    content: [{ type: "text", text: `The round to find:\n${known}` }],
    tool: {
      name: "funding_round",
      description: "The funding round, with where it came from.",
      input_schema: {
        type: "object",
        properties: {
          source: { type: "string" },
          company_website: { type: "string" },
          round_type: { type: "string" },
          date: { type: "string", description: "YYYY-MM-DD, YYYY-MM or YYYY." },
          amount: { type: "string", description: "Plain number." },
          currency: { type: "string", description: "ISO code." },
          company_description: { type: "string", description: "What the company does, one plain sentence." },
          company_vertical: verticals.length
            ? { type: "string", enum: verticals, description: "The company's vertical: the one from the list that best fits what it sells." }
            : { type: "string" },
          investors: {
            type: "array",
            items: {
              type: "object",
              properties: { name: { type: "string" }, lead: { type: "boolean" }, board_seat: { type: "boolean", description: "True only when a source says this investor (or its partner) joined the board." } },
              required: ["name"],
            },
          },
        },
        required: ["source"],
      },
    },
    serverTools: [webSearchTool(4)],
    maxTokens: 3000,
    timeoutMs: 150_000,
  });
  if (!result.ok) return { ok: false as const, error: result.reason };
  const text = (key: string) => (typeof result.input[key] === "string" ? String(result.input[key]).trim().slice(0, 300) : "");
  const values: DealSuggestion = {};
  if (text("company_website")) values["Company Website"] = text("company_website");
  if (text("round_type")) values["Round Type"] = text("round_type");
  if (/^\d{4}(-\d{2}){0,2}$/.test(text("date"))) values.Date = text("date");
  if (/^\d+(\.\d+)?$/.test(text("amount").replace(/[,\s]/g, ""))) values.Amount = text("amount").replace(/[,\s]/g, "");
  if (/^[A-Za-z]{3}$/.test(text("currency"))) values.Currency = text("currency").toUpperCase();
  if (text("company_description")) values["Company Description"] = text("company_description");
  if (text("company_vertical") && (!verticals.length || verticals.includes(text("company_vertical")))) values["Company Vertical"] = text("company_vertical");
  if (Array.isArray(result.input.investors)) {
    values.Investors = (result.input.investors as { name?: unknown; lead?: unknown; board_seat?: unknown }[])
      .filter((investor) => typeof investor?.name === "string" && investor.name.trim())
      .slice(0, 30)
      .map((investor) => ({ name: String(investor.name).trim().slice(0, 200), lead: investor.lead === true, boardSeat: investor.board_seat === true }));
  }
  // `searched`: at least one web search really ran (false = the values are the model's memory only).
  const searched = !result.serverToolsSkipped && result.usage.webSearches > 0;
  return { ok: true as const, values, source: text("source") || (result.serverToolsSkipped ? "no web search" : "web"), searched };
}

export async function loadFormPrompt(supabase: ServiceClient, key: "fund_db_enrich" | "fdb_deal_research", actor: string) {
  return loadPrompt(supabase, key, { purpose: "Funds Database: Fill With AI on an Add form", actor });
}
