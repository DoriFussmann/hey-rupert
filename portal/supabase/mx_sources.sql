-- The new matching engine: outside sources of deals (CEO, 19 Dec 2026).
-- A local copy of each source's rounds, so step 3 can look a comparable up by
-- name (the sources have no company search) and the backtest can read dated
-- rounds without calling out. These are copies of public data, not master
-- data: facts reach the Funds Database only through its flows (addDeal) when
-- Rupert's team confirms a run's Step 3.
-- First source: Tech.eu Funding Explorer (CC BY 4.0, attribute
-- "Tech.eu Funding Explorer"). Run once in the Supabase SQL editor. Safe to re-run.
-- Additive only.
--
-- Rollback: drop table if exists public.mx_ext_rounds, public.mx_ext_sync;

create table if not exists public.mx_ext_rounds (
  source text not null,                 -- 'techeu'
  ext_round_id text not null,
  ext_company_id text,
  company_name text not null,
  company_key text not null,            -- normalized name (lib/mx/sources/techeu.ts companyKey)
  company_country text,
  company_sectors text[] not null default '{}',
  date date,
  stage text,
  raw_round_type text,
  amount_eur numeric,
  investors text[] not null default '{}',
  source_url text,
  confidence text,
  page_url text,
  fetched_at timestamptz not null default now(),
  primary key (source, ext_round_id)
);
create index if not exists mx_ext_rounds_company on public.mx_ext_rounds (source, company_key);
create index if not exists mx_ext_rounds_date on public.mx_ext_rounds (source, date desc);

-- Where each source's sync stopped (cursor), so a sync resumes and pulls nothing twice.
create table if not exists public.mx_ext_sync (
  source text primary key,
  cursor text,
  changes_since timestamptz,
  full_started_at timestamptz,         -- when the first full sync began (the changes feed starts there)
  rows integer not null default 0,
  last_run timestamptz,
  last_error text
);

alter table public.mx_ext_rounds enable row level security;
alter table public.mx_ext_sync enable row level security;
