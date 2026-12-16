import "server-only";

import { callClaudeAgent, callClaudeTool, webSearchTool } from "@/lib/anthropic";
import { promptSystem, type ActivePrompt } from "@/lib/prompts";
import { loadPrompt } from "@/lib/prompts-server";
import type { createServiceClient } from "@/lib/supabase/admin";
import { cleanLine } from "@/lib/fund-db/intake";
import {
  DB_COLUMNS,
  FIRM_COLUMNS,
  PERSON_COLUMNS,
  type DbColumn,
  type HeaderTarget,
  type LineValues,
  type ValueLists,
} from "@/lib/fund-db/schema";

// The three places Update the DB asks Claude: naming unrecognised columns,
// reading input that is not a table, and filling in a firm's missing fields.
// Every value that comes back goes through the same standardizing as typed
// input, so a value outside the database's lists is dropped, not stored.

type ServiceClient = ReturnType<typeof createServiceClient>;

const INPUT_COLUMNS = [...FIRM_COLUMNS, ...PERSON_COLUMNS];

/** Which schema column each unrecognised header means. Same length as `headers`; null = none. */
export async function mapHeaders(supabase: ServiceClient, actor: string | null, headers: string[], sample: string[][]): Promise<(HeaderTarget | null)[]> {
  const prompt = await loadPrompt(supabase, "fund_db_columns", { purpose: "Update the DB: name the columns", actor });
  if (!prompt.ok) return headers.map(() => null);
  const result = await callClaudeTool<{ columns?: { header?: string; column?: string }[] }>({
    system: promptSystem(prompt.value),
    messages: [
      {
        role: "user",
        content: `Database columns: ${INPUT_COLUMNS.join(", ")}\n\nHeaders to map, with sample values:\n${headers
          .map((header, index) => `- "${header}": ${sample.map((row) => row[index] ?? "").filter(Boolean).slice(0, 3).join(" | ") || "(empty)"}`)
          .join("\n")}`,
      },
    ],
    tool: {
      name: "map_columns",
      description: "The database column each header means.",
      input_schema: {
        type: "object",
        properties: {
          columns: {
            type: "array",
            items: {
              type: "object",
              properties: { header: { type: "string" }, column: { type: "string", enum: [...INPUT_COLUMNS, "name", "none"] } },
              required: ["header", "column"],
            },
          },
        },
        required: ["columns"],
      },
    },
    maxTokens: 2000,
  });
  if (!result.ok) return headers.map(() => null);
  const answers = new Map((result.input.columns ?? []).map((item) => [String(item.header ?? ""), String(item.column ?? "")]));
  return headers.map((header) => {
    const column = answers.get(header);
    if (column === "name") return "name";
    return column && (INPUT_COLUMNS as string[]).includes(column) ? (column as DbColumn) : null;
  });
}

/** Lines read out of text that is not a table with headers. */
export async function extractLines(
  supabase: ServiceClient,
  actor: string | null,
  text: string,
): Promise<{ ok: true; lines: LineValues[] } | { ok: false; error: string }> {
  const prompt = await loadPrompt(supabase, "fund_db_reader", { purpose: "Update the DB: read contacts from text", actor });
  if (!prompt.ok) return prompt;
  const properties: Record<string, unknown> = {};
  for (const column of INPUT_COLUMNS) properties[toolKey(column)] = { type: "string", description: column };
  const result = await callClaudeTool<{ records?: unknown[] }>({
    system: promptSystem(prompt.value),
    messages: [{ role: "user", content: `Database columns: ${INPUT_COLUMNS.join(", ")}\n\nText:\n${text}` }],
    tool: {
      name: "contacts",
      description: "The people found in the text.",
      input_schema: {
        type: "object",
        properties: { records: { type: "array", items: { type: "object", properties } } },
        required: ["records"],
      },
    },
    maxTokens: 16000,
    timeoutMs: 180_000,
  });
  if (!result.ok) return { ok: false, error: `The text could not be read: ${result.reason}` };
  // Back from tool property names ("Work_Email") to column names ("Work Email").
  const byKey = new Map(INPUT_COLUMNS.map((column) => [toolKey(column), column]));
  const lines = (result.input.records ?? [])
    .map((record) => {
      const named: Record<string, unknown> = {};
      if (record && typeof record === "object") {
        for (const [key, value] of Object.entries(record as Record<string, unknown>)) named[byKey.get(key) ?? key] = value;
      }
      return cleanLine(named);
    })
    .filter((line) => Object.keys(line).length > 0);
  for (const line of lines) for (const column of DB_COLUMNS) if (!(INPUT_COLUMNS as string[]).includes(column)) delete line[column];
  return { ok: true, lines };
}

export type FirmAsk = {
  /** What is known about the firm so far. */
  firm: LineValues;
  /** The firm fields wanted. */
  fields: DbColumn[];
  /** People whose title is wanted. */
  people: { email: string; name: string }[];
};

export type FirmAnswer = { values: LineValues; titles: Record<string, string>; source: string };

const MULTI: DbColumn[] = ["Stage", "Financing", "Industry", "Vertical", "Geography"];

/** Looks one firm up on the web and returns the fields asked for. Fields it cannot support are left out. */
/** A column name as a tool property name: the API takes only [a-zA-Z0-9_.-]{1,64}. */
export function toolKey(column: string) {
  return column.replace(/[^a-zA-Z0-9_.-]+/g, "_").slice(0, 64);
}

export async function enrichFirm(
  prompt: ActivePrompt,
  ask: FirmAsk,
  lists: ValueLists,
): Promise<{ ok: true; answer: FirmAnswer; searched: boolean } | { ok: false; error: string }> {
  const properties: Record<string, unknown> = {
    source: { type: "string", description: "The page the values came from, e.g. acme.vc/about. Short." },
  };
  // Tool property names may hold only letters, digits, "_", "." and "-": "Type of Firm" becomes "Type_of_Firm".
  for (const column of ask.fields) {
    const allowed = lists[column];
    const item = allowed?.length ? { type: "string", enum: allowed } : { type: "string" };
    const field = MULTI.includes(column) ? { type: "array", items: item } : item;
    properties[toolKey(column)] = { ...field, description: column };
  }
  if (ask.people.length > 0) {
    properties.titles = {
      type: "array",
      items: { type: "object", properties: { email: { type: "string" }, title: { type: "string" } }, required: ["email", "title"] },
    };
  }
  const known = Object.entries(ask.firm)
    .map(([column, value]) => `${column}: ${value}`)
    .join("\n");
  const result = await callClaudeAgent<Record<string, unknown>>({
    system: promptSystem(prompt),
    content: [
      {
        type: "text",
        text:
          `Firm:\n${known || "(nothing known)"}\n\nFields wanted: ${ask.fields.join(", ") || "none"}` +
          (ask.people.length > 0
            ? `\n\nTitles wanted for:\n${ask.people.map((person) => `- ${person.name} <${person.email}>`).join("\n")}`
            : ""),
      },
    ],
    tool: {
      name: "firm_profile",
      description: "The firm's fields, with where they came from.",
      input_schema: { type: "object", properties, required: ["source"] },
    },
    serverTools: [webSearchTool(3)],
    maxTokens: 3000,
    timeoutMs: 150_000,
  });
  if (!result.ok) return { ok: false, error: result.reason };

  const values: LineValues = {};
  for (const column of ask.fields) {
    const raw = result.input[toolKey(column)];
    const text = Array.isArray(raw) ? raw.filter((item) => typeof item === "string").join("; ") : typeof raw === "string" ? raw : "";
    if (text.trim()) values[column] = text.trim().slice(0, 1000);
  }
  const titles: Record<string, string> = {};
  if (Array.isArray(result.input.titles)) {
    for (const item of result.input.titles as { email?: unknown; title?: unknown }[]) {
      if (typeof item?.email === "string" && typeof item?.title === "string" && item.title.trim()) {
        titles[item.email.trim().toLowerCase()] = item.title.trim().slice(0, 200);
      }
    }
  }
  const source = typeof result.input.source === "string" ? result.input.source.trim().slice(0, 200) : "";
  return { ok: true, answer: { values, titles, source: source || "AI" }, searched: !result.serverToolsSkipped };
}
