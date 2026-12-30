-- The new matching engine (Rupert Matching Build Brief, 18 Dec 2026).
-- A client run's working data: one run, its comparables, its candidate funds,
-- its sending plan and an event log. Master facts (funds, contacts, companies,
-- deals) live in the Funds Database (fdb_*) and are written only through the
-- fdb flows; these tables link to them by ID and never copy master data.
-- Run once in the Supabase SQL editor before deploying. Safe to re-run.
-- Additive only: no existing table is changed. Current clients are unaffected:
-- the engine flag defaults to 'current' for every client without a row.
--
-- Rollback (only while nothing depends on it):
--   drop table if exists public.mx_log, public.mx_plan, public.mx_candidates,
--     public.mx_comparables, public.mx_runs, public.mx_engine_flags;

-- Which engine a client is on. No row = 'current' (today's matching).
-- 'shadow' = the new engine may run alongside; its output is compared, never
-- shown to the client or sent. 'new' = the client uses the new engine.
create table if not exists public.mx_engine_flags (
  client_id uuid primary key references public.clients(id) on delete cascade,
  engine text not null default 'current' check (engine in ('current', 'shadow', 'new')),
  set_by text,
  set_at timestamptz not null default now(),
  note text
);

-- One row per run. steps: { "1": { status, confirmed_by, confirmed_at, batch_ids[], published_version }, ... }
-- profile: the client's profile as the run read it (the master stays in the live profile tables).
-- config: the scoring values used (lib/mx/scoring.ts), so a run can be re-scored and compared.
create table if not exists public.mx_runs (
  id uuid primary key default gen_random_uuid(),
  client_id uuid references public.clients(id) on delete set null,
  mode text not null default 'shadow' check (mode in ('shadow', 'live', 'backtest')),
  profile jsonb not null,
  profile_version text,
  fdb_version text,
  config jsonb not null,
  config_version text not null,
  steps jsonb not null default '{}'::jsonb,
  status text not null default 'open' check (status in ('open', 'confirmed', 'superseded', 'failed')),
  -- Backtest only: the cut-off date and the round hidden from the run.
  backtest jsonb,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists mx_runs_client on public.mx_runs (client_id, created_at desc);

-- One row per run and comparable company (step 2).
create table if not exists public.mx_comparables (
  run_id uuid not null references public.mx_runs(id) on delete cascade,
  company_id text not null,
  tier smallint not null check (tier between 1 and 4),
  why text not null,
  status text not null default 'active' check (status in ('active', 'acquired', 'shut_down')),
  source text not null check (source in ('database', 'research', 'client')),
  removed boolean not null default false,
  added_at timestamptz not null default now(),
  primary key (run_id, company_id)
);

-- One row per run and fund (steps 4 to 8).
-- found: [{ how: 'deal'|'sibling'|'coinvestor'|'client_named'|'mandate'|'profile', source_firm_ids[], round_ids[], score }]
-- parts: the score's parts (evidence per round, multipliers) so the score can be explained and re-run.
-- filters: { geography, stage, sector, financing, fund_of_funds, cheque: 'pass'|'fail'|'unknown' }
-- conflict: { kind: 'removed'|'follower', reason, competitor, company_id, round_id, role: 'lead'|'board', date }
create table if not exists public.mx_candidates (
  run_id uuid not null references public.mx_runs(id) on delete cascade,
  firm_id text not null,
  found jsonb not null default '[]'::jsonb,
  parts jsonb not null default '{}'::jsonb,
  filters jsonb not null default '{}'::jsonb,
  flags text[] not null default '{}',
  excluded_by text,
  conflict jsonb,
  brought_back boolean not null default false,
  removed_by_client boolean not null default false,
  client_named boolean not null default false,
  score numeric,
  shown_score smallint,
  rank integer,
  wave smallint check (wave between 1 and 4),
  contact_id text,
  contact_status text check (contact_status in ('chosen', 'no_contact', 'pending')),
  reasons text[] not null default '{}',
  updated_at timestamptz not null default now(),
  primary key (run_id, firm_id)
);
create index if not exists mx_candidates_rank on public.mx_candidates (run_id, rank);

-- One row per run, fund and planned email (step 9).
create table if not exists public.mx_plan (
  run_id uuid not null references public.mx_runs(id) on delete cascade,
  firm_id text not null,
  contact_id text,
  kind text not null check (kind in ('first', 'follow_up')),
  planned_on date not null,
  month smallint not null,
  wave smallint not null check (wave between 1 and 4),
  primary key (run_id, firm_id, kind)
);
create index if not exists mx_plan_day on public.mx_plan (run_id, planned_on);

-- Events: step, action, counts (for the backtest and debugging).
create table if not exists public.mx_log (
  id bigint generated always as identity primary key,
  run_id uuid references public.mx_runs(id) on delete cascade,
  step smallint,
  action text not null,
  counts jsonb not null default '{}'::jsonb,
  detail jsonb,
  by text,
  at timestamptz not null default now()
);
create index if not exists mx_log_run on public.mx_log (run_id, at);

-- No policies on purpose: only the service role (server code) reads or writes.
alter table public.mx_engine_flags enable row level security;
alter table public.mx_runs enable row level security;
alter table public.mx_comparables enable row level security;
alter table public.mx_candidates enable row level security;
alter table public.mx_plan enable row level security;
alter table public.mx_log enable row level security;
