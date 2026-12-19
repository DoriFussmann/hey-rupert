// Writes supabase/fdb_tables.sql from lib/fdb/tabs.ts, so the tables and the
// workbook can't drift apart. Run from /portal:
//   node --experimental-strip-types lib/fdb/sql-gen.ts > supabase/fdb_tables.sql
// The test in fdb.test.ts fails when the committed file is out of date.

import { LOAD_ORDER, TABS, columnName, type TabDef } from "./tabs.ts";

type Fk = { column: string; table: string; references: string; required: boolean };

const FKS: Record<string, Fk[]> = {
  fdb_contacts: [{ column: "firm_id", table: "fdb_firms", references: "firm_id", required: true }],
  fdb_rounds: [{ column: "company_id", table: "fdb_companies", references: "company_id", required: true }],
  fdb_round_investors: [
    { column: "round_id", table: "fdb_rounds", references: "round_id", required: true },
    { column: "firm_id", table: "fdb_firms", references: "firm_id", required: false },
    { column: "partner_contact_id", table: "fdb_contacts", references: "contact_id", required: false },
  ],
  fdb_firm_similarity: [
    { column: "firm_id_a", table: "fdb_firms", references: "firm_id", required: true },
    { column: "firm_id_b", table: "fdb_firms", references: "firm_id", required: true },
  ],
  fdb_client_comparables: [
    { column: "client_id", table: "fdb_clients", references: "client_id", required: true },
    { column: "company_id", table: "fdb_companies", references: "company_id", required: true },
  ],
  fdb_match_log: [
    { column: "client_id", table: "fdb_clients", references: "client_id", required: true },
    { column: "firm_id", table: "fdb_firms", references: "firm_id", required: true },
  ],
  fdb_outcomes: [
    { column: "client_id", table: "fdb_clients", references: "client_id", required: true },
    { column: "firm_id", table: "fdb_firms", references: "firm_id", required: true },
  ],
};

/** Columns that must be filled besides the key. */
const REQUIRED: Record<string, string[]> = {
  fdb_firms: ["firm_name", "source"],
  fdb_contacts: ["source"],
  fdb_companies: ["company_name", "source"],
  fdb_rounds: ["round_type", "source"],
  fdb_round_investors: ["firm_name", "source"],
};

const INDEXES: string[] = [
  "create index if not exists fdb_firms_domain on public.fdb_firms (website_domain);",
  "create index if not exists fdb_firms_name on public.fdb_firms (lower(firm_name));",
  "create index if not exists fdb_contacts_firm on public.fdb_contacts (firm_id);",
  "create index if not exists fdb_contacts_email on public.fdb_contacts (lower(work_email));",
  "create index if not exists fdb_companies_name on public.fdb_companies (lower(company_name));",
  "create index if not exists fdb_companies_domain on public.fdb_companies (website_domain);",
  "create index if not exists fdb_rounds_company on public.fdb_rounds (company_id);",
  "create index if not exists fdb_round_investors_round on public.fdb_round_investors (round_id);",
  "create index if not exists fdb_round_investors_firm on public.fdb_round_investors (firm_id);",
  "-- One row per round per investor: by FirmID, or by name for a name-only investor.",
  "create unique index if not exists fdb_round_investors_one_firm on public.fdb_round_investors (round_id, firm_id) where firm_id is not null;",
  "create unique index if not exists fdb_round_investors_one_name on public.fdb_round_investors (round_id, lower(firm_name)) where firm_id is null;",
  "create index if not exists fdb_firm_similarity_b on public.fdb_firm_similarity (firm_id_b);",
  "create index if not exists fdb_match_log_client on public.fdb_match_log (client_id, firm_id);",
  "create index if not exists fdb_outcomes_client on public.fdb_outcomes (client_id, firm_id);",
];

function tableSql(def: TabDef): string {
  const lines: string[] = [];
  const keyColumns = def.key.map(columnName);
  const surrogate = def.key.length === 0 || def.table === "fdb_round_investors";
  if (surrogate) lines.push("id bigint generated always as identity primary key");
  lines.push("-- Position in the workbook; new rows go after the last.");
  lines.push("row_order integer not null unique");
  const fks = FKS[def.table] ?? [];
  const required = new Set(REQUIRED[def.table] ?? []);
  for (const header of [...def.headers, ...(def.added ?? [])]) {
    const column = columnName(header);
    const fk = fks.find((entry) => entry.column === column);
    const notNull = (!surrogate && keyColumns.includes(column)) || fk?.required || required.has(column);
    let line = `${column} text${notNull ? " not null" : ""}`;
    if (fk) line += ` references public.${fk.table} (${fk.references})`;
    lines.push(line);
  }
  if (def.tracked) {
    if (!def.headers.includes("Source")) lines.push("source text not null default 'v13 workbook'");
    lines.push("-- The version in which the row entered the tables.");
    lines.push("added_in text not null");
    lines.push("first_added timestamptz not null default now()");
    lines.push("last_updated timestamptz not null default now()");
  }
  if (!surrogate) lines.push(`primary key (${keyColumns.join(", ")})`);
  const body = lines
    .map((line, index) => {
      if (line.startsWith("--")) return `  ${line}`;
      const rest = lines.slice(index + 1).some((other) => !other.startsWith("--"));
      return `  ${line}${rest ? "," : ""}`;
    })
    .join("\n");
  // Columns added after v13: also added to a table created before them.
  const later = (def.added ?? []).map((header) => `alter table public.${def.table} add column if not exists ${columnName(header)} text;\n`).join("");
  return `-- Tab "${def.name}".\ncreate table if not exists public.${def.table} (\n${body}\n);\n${later}alter table public.${def.table} enable row level security;\n`;
}

export function tablesSql(): string {
  const parts = [
    "-- Funds Database v13 as tables (fdb_*). GENERATED from lib/fdb/tabs.ts by",
    "-- lib/fdb/sql-gen.ts: do not edit by hand.",
    "--",
    "-- One table per workbook tab, one text column per workbook column (every v13",
    "-- cell is text), plus row_order (workbook order), source, added_in,",
    "-- first_added and last_updated on data tabs. Live matching does not read",
    "-- these tables. Service role only: RLS on, no policies.",
    "-- Additive. Safe to re-run. Run before supabase/fdb_functions.sql.",
    "-- Rollback: drop the fdb_ tables (see supabase/fdb_functions.sql).",
    "",
  ];
  for (const table of LOAD_ORDER) {
    const def = TABS.find((entry) => entry.table === table);
    if (!def) throw new Error(table);
    parts.push(tableSql(def));
  }
  parts.push(...INDEXES, "");
  return parts.join("\n");
}

if (process.argv[1]?.endsWith("sql-gen.ts")) process.stdout.write(tablesSql());
