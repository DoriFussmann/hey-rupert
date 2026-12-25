-- Carrying what live (legacy) matching learns into the Funds Database
-- (CEO, 24 Dec 2026). One row per thing to carry: an investor live matching
-- added (added_funds) or a round it recorded (fund_investments, grouped per
-- company and round). The row holds the record as the Funds Database's Add a
-- Firm / Add a Deal would take it, what was looked up for its missing fields,
-- and where it stands. Nothing here is master data: a row reaches the fdb_
-- tables only through the fdb flows (staged, then published).
-- Run once in the Supabase SQL editor before deploying. Safe to re-run.
-- Additive only: no existing table is changed; live matching never reads it.
--
-- Rollback (nothing depends on it):
--   drop table if exists public.fdb_carry;

create table if not exists public.fdb_carry (
  id uuid primary key default gen_random_uuid(),
  client_id uuid references public.clients(id) on delete set null,
  kind text not null check (kind in ('firm', 'deal')),
  -- firm: added_funds.id. deal: client | company | round type | amount.
  source_key text not null,
  label text not null,
  record jsonb not null,
  -- What was looked up for the missing fields, with its source.
  found jsonb not null default '{}'::jsonb,
  missing text[] not null default '{}',
  -- ready: complete. needs: something missing, not looked up yet. held: can't
  -- go in (still missing, or needs a person). staged: sent to fdb staging.
  -- in_db: already in the Funds Database. sending: claimed by a running Send.
  status text not null check (status in ('ready', 'needs', 'held', 'sending', 'staged', 'in_db')),
  note text,
  batch_ids uuid[] not null default '{}',
  researched_at timestamptz,
  staged_at timestamptz,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (kind, source_key)
);

create index if not exists fdb_carry_client_idx on public.fdb_carry (client_id, status);

-- Service role only, like the other fdb_ tables.
alter table public.fdb_carry enable row level security;
