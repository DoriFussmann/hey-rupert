import "server-only";

import { callClaudeAgent } from "@/lib/anthropic";
import type { Rpc } from "@/lib/fdb/engine";
import { checkContact, checkDeal, checkFirm } from "@/lib/fdb/flows";
import { IMPORT_FIELDS, type DealRecord, type ImportCheck, type ImportKind, type ImportRecord } from "@/lib/fdb/import";
import type { ServiceClient } from "@/lib/fdb/server";
import { promptSystem, type ActivePrompt } from "@/lib/prompts";
import { loadPrompt } from "@/lib/prompts-server";

// The AI reading of an import piece, and the check of each record read.

export async function loadImportPrompt(supabase: ServiceClient, kind: ImportKind, actor: string) {
  return loadPrompt(supabase, "fdb_import_read", { purpose: `Funds Database: import ${kind}s from a file or text`, actor });
}

const FIELD_HELP: Record<string, string> = {
  Website: "The firm's website URL.",
  "Type of Firm": "Venture Capital Investment Firm, Private Equity Investment Firm, Individual Angel, Family Investment Office, Angel Investor Group or Corporate Venture Capital.",
  Stage: "Stages it invests in, \"; \"-separated (Pre-Seed; Seed; Series A; Series B; Series C and Beyond; Growth Equity; Buyout).",
  Region: "North America, Europe, Asia, Middle East/Africa or Latin America.",
  Geography: "Where it invests, \"; \"-separated.",
  "Cheque Min (GBP)": "Plain number.",
  "Cheque Max (GBP)": "Plain number.",
  "Leads Rounds": "Yes or No.",
  "Firm Website": "The person's firm's website, or the domain of their work email when nothing else gives it.",
  FirmID: "Only when the input gives a Rupert FirmID (F01234, RUP-…).",
  "Work Email": "The person's own email address.",
  Source: "Where this record came from, only when the input says so (a Source column, or a line such as “Source: …”). Never made up.",
};

function schema(kind: ImportKind): Record<string, unknown> {
  if (kind === "deal") {
    return {
      type: "object",
      properties: {
        records: {
          type: "array",
          items: {
            type: "object",
            properties: {
              "Company Name": { type: "string" },
              "Company Website": { type: "string" },
              "Round Type": { type: "string", description: "Pre-Seed, Seed, Series A, Series B, … as the input says." },
              Date: { type: "string", description: "YYYY-MM-DD, YYYY-MM or YYYY, as precise as the input is." },
              Amount: { type: "string", description: "Plain number, e.g. 2500000." },
              Currency: { type: "string", description: "ISO code, e.g. USD, EUR, GBP." },
              Investors: {
                type: "array",
                items: { type: "object", properties: { name: { type: "string" }, lead: { type: "boolean" }, followOn: { type: "boolean" } }, required: ["name"] },
              },
              Source: { type: "string", description: FIELD_HELP.Source },
            },
            required: ["Company Name"],
          },
        },
      },
      required: ["records"],
    };
  }
  const properties: Record<string, unknown> = {};
  for (const field of [...IMPORT_FIELDS[kind], "Source"]) properties[field] = FIELD_HELP[field] ? { type: "string", description: FIELD_HELP[field] } : { type: "string" };
  return { type: "object", properties: { records: { type: "array", items: { type: "object", properties } } }, required: ["records"] };
}

/** Reads one piece of input into records of the kind. */
export async function readPiece(prompt: ActivePrompt, kind: ImportKind, piece: string): Promise<{ ok: true; records: ImportRecord[] } | { ok: false; error: string }> {
  const result = await callClaudeAgent<{ records?: ImportRecord[] }>({
    system: promptSystem(prompt),
    content: [{ type: "text", text: `Records wanted: ${kind}s.\n\nInput:\n<input>\n${piece}\n</input>` }],
    tool: { name: "records", description: `The ${kind}s found in the input, in the database's fields.`, input_schema: schema(kind) },
    maxTokens: 12_000,
    timeoutMs: 150_000,
  });
  if (!result.ok) return { ok: false, error: result.reason };
  const records = (Array.isArray(result.input.records) ? result.input.records : []).map((record) => tidy(kind, record));
  return { ok: true, records: records.filter((record) => Object.keys(record).length > 0) };
}

/** Trims every value and drops empty ones. */
function tidy(kind: ImportKind, record: ImportRecord): ImportRecord {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record ?? {})) {
    if (kind === "deal" && key === "Investors") {
      const list = Array.isArray(value)
        ? (value as DealRecord["Investors"] & unknown[])
            .filter((investor) => investor && typeof investor.name === "string" && investor.name.trim())
            .map((investor) => ({ name: investor.name.trim().slice(0, 200), lead: !!investor.lead, followOn: !!investor.followOn }))
        : [];
      if (list.length) out.Investors = list;
      continue;
    }
    if (typeof value === "string" && value.trim()) out[key] = value.trim().slice(0, 2000);
    else if (typeof value === "number") out[key] = String(value);
  }
  return out as ImportRecord;
}

/** Checks each record against the database. */
export async function checkRecords(rpc: Rpc, kind: ImportKind, records: ImportRecord[]): Promise<ImportCheck[]> {
  const out: ImportCheck[] = [];
  for (const record of records) {
    if (kind === "firm") out.push(await checkFirm(rpc, record as Record<string, string>));
    else if (kind === "contact") out.push(await checkContact(rpc, record as Record<string, string>));
    else out.push(await checkDeal(rpc, record as DealRecord));
  }
  return out;
}
