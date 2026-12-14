-- Database Versions Controls, step 2: the Fund Database's versions as data,
-- and the updates that create them (Update the DB on
-- /admin/fund-database/versions).
--
-- These tables describe the versioned database kept as workbooks in the
-- private fund-database bucket (versions/v<label>.xlsx). Matching does not
-- read them: fund_db_versions (the live matching data) is a different table
-- and is not touched.
-- Additive. Safe to re-run. Rollback: drop table public.fund_db_updates;
-- drop table public.fund_db_file_versions;

create table if not exists public.fund_db_file_versions (
  -- "7.2": shown as v7.2.
  label text primary key check (label ~ '^[0-9]+(\.[0-9]+)?$'),
  -- Order of creation; the highest is the latest version.
  seq integer not null unique,
  kind text not null check (kind in ('Base', 'Major', 'Point')),
  -- The kind of change, e.g. "Records added".
  change text not null,
  what text not null,
  records integer not null check (records >= 0),
  -- 'file': a workbook made outside the app. 'update': made by Update the DB.
  origin text not null default 'file' check (origin in ('file', 'update')),
  source text,
  created_by text,
  created_at timestamptz not null default now()
);

alter table public.fund_db_file_versions enable row level security;

insert into public.fund_db_file_versions (label, seq, kind, change, what, records) values
  ('1', 1, 'Base', 'Provider workbook', 'Funds_Merged_Criteria.xlsx: the All Contacts tab as the one master table. Firms and Offices tabs dropped (their content is on the contact rows).', 55970),
  ('1.1', 2, 'Point', 'Records added', '1 record: the only contact at WRF Capital, from the Offices tab.', 55971),
  ('2', 3, 'Major', 'Schema', 'New field: Source (where each record came from).', 55971),
  ('3', 4, 'Major', 'Records added', '72 Israel VC Forum records. Folded in: 2 existing people''s emails updated.', 56043),
  ('4', 5, 'Major', 'Records added', '847 Rupert client-matching records (about 300 new firms). New firm type: Individual Angel.', 56890),
  ('5', 6, 'Major', 'Records removed', '258 duplicate emails removed, so every email appears once. 47 picks are best guesses, marked Needs verification.', 56632),
  ('6', 7, 'Major', 'Schema', 'New fields: Contact Status, Status Note, Changed In. Folded in: 6 email swaps, 55 blocks, 8 Role changed warnings.', 56632),
  ('7', 8, 'Major', 'Bulk rule', 'Industry derived from Vertical (165 records). Folded in: 12 Not an investor blocks, 10 Check fit flags.', 56632),
  ('7.1', 9, 'Point', 'Firm-level', '4 sector-agnostic firms set to Diversified (20 records).', 56632),
  ('7.2', 10, 'Point', 'Bulk rules', 'Early-stage = Pre-Seed, Seed, Series A (5 records). Borderless funds with no geography get all six regions (3 records).', 56632)
on conflict (label) do nothing;

-- One row per update. 'open' is being reviewed (one at a time); 'applied'
-- became a version; 'discarded' was dropped.
create table if not exists public.fund_db_updates (
  id uuid primary key default gen_random_uuid(),
  status text not null default 'open' check (status in ('open', 'applied', 'discarded')),
  -- The file's name, or "Pasted text".
  input_name text not null,
  -- Written to each new record's Source column.
  source text not null,
  -- The version the lines were read against, and the one Add created.
  base_label text not null,
  result_label text,
  -- [{ values: { <column>: text }, ai?: { <column>: where from }, include?: bool }]
  lines jsonb not null default '[]'::jsonb,
  -- { used: [{ header, column, by }], ignored: [header], reader: 'table' | 'ai' }
  column_map jsonb not null default '{}'::jsonb,
  -- { <firm key>: { scope, ok, note } }: firms AI enrichment has been run for.
  enrich jsonb not null default '{}'::jsonb,
  created_by text,
  created_at timestamptz not null default now(),
  closed_at timestamptz
);

create unique index if not exists fund_db_updates_one_open on public.fund_db_updates ((true)) where status = 'open';

alter table public.fund_db_updates enable row level security;

-- ---------------------------------------------------------------------------
-- The three AI prompts Update the DB uses (Agents → Fund Database). Needs
-- supabase/prompt_versions.sql to have run.
create or replace function pg_temp.rupert_seed_prompt(
  p_slug text,
  p_title text,
  p_default text,
  p_add_to_edited text
)
returns void
language plpgsql
as $$
declare
  v_existing text;
begin
  if exists (select 1 from public.form_template_versions where slug = p_slug) then
    return;
  end if;
  select nullif(btrim(content), '') into v_existing from public.form_templates where slug = p_slug;
  if v_existing is null then
    perform public.prompt_save_version(p_slug, p_title, p_default,
      'Starting version.', 'migration');
  else
    perform public.prompt_save_version(
      p_slug,
      p_title,
      case when p_add_to_edited is null then v_existing else v_existing || E'\n\n' || p_add_to_edited end,
      case when p_add_to_edited is null
        then 'Starting version: your edited prompt in use before versioning.'
        else 'Starting version: your edited prompt in use before versioning, plus the closing and opening rules that were in the code.'
      end,
      'migration');
  end if;
end;
$$;

select pg_temp.rupert_seed_prompt(
  'agent_prompt:fund_db_columns',
  $rupert_prompt$AI prompt: Update the DB: name the columns$rupert_prompt$,
  $rupert_prompt$You map spreadsheet column headers to the columns of Rupert's investor contact database. Each row of the spreadsheet is one person at an investment firm.

Answer only from the header and the sample values you are given. Use "name" for a column holding a person's full name. Use "none" when no database column fits: a wrong mapping is worse than none.

Work Email is the person's own email; Email is the firm's general inbox. City, State and Country are the person's office; HQ City and HQ Country are the firm's.$rupert_prompt$,
  null
);

select pg_temp.rupert_seed_prompt(
  'agent_prompt:fund_db_reader',
  $rupert_prompt$AI prompt: Update the DB: read contacts from text$rupert_prompt$,
  $rupert_prompt$You read investor contacts out of pasted text or an unlabelled table and return them as records of Rupert's investor contact database. One record per person.

Copy values exactly as written. Never invent or guess a value that is not in the text, and leave a field out when the text does not give it.

Work Email is the person's own email. Website, Stage, Industry, Vertical, Geography, Financing and Type of Firm describe the person's firm. Separate several values in one field with "; ". Skip lines that are not about a person.$rupert_prompt$,
  null
);

select pg_temp.rupert_seed_prompt(
  'agent_prompt:fund_db_enrich',
  $rupert_prompt$AI prompt: Update the DB: enrich a firm$rupert_prompt$,
  $rupert_prompt$You research one investment firm (or individual angel investor) for Rupert's investor contact database, and report only what you can support from the firm's own website or a reliable profile. A person checks what you report before it is added.

Leave a field out when you cannot support it: a blank is better than a guess. Never invent a fact or a URL.

- Stage: the rounds the firm invests in. "Early-stage" with no named round means Pre-Seed, Seed and Series A.
- Industry: the broad sectors. When the firm is sector-agnostic or generalist, answer Diversified.
- Vertical: theme tags, only when the firm states them.
- Geography: where the firm invests, as country or region names (United States, Israel, Europe). Never "Global": for a firm that invests anywhere, list Africa, Asia, Europe, Latin America, Middle East and North America.
- Region: where the firm is based.
- Website: the firm's home page.
- Financing: Equity for a venture investor unless the firm says otherwise.
- Titles: a person's current title at this firm, only if a page names it.
- source: the page the values came from, short (acme.vc/about).$rupert_prompt$,
  null
);
