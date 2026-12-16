-- Conversion estimates: the admin's estimate, in percent, of how likely each
-- person in the Sales Pipeline is to become a client (signed and paid), kept
-- so the admin home can show how good the estimates turned out to be.
--
-- A person is a row of public.prospects (before the onboarding link) or of
-- public.clients (after it). When the link goes out, the prospect's estimates
-- move to the client (followUpAfterLinkSent in lib/pipeline/server.ts).
-- Every change of an estimate is a NEW row: the history is the point, and the
-- scorecard is judged on the first estimate. Nothing is updated in place
-- except that move.
--
-- Run once in the Supabase SQL editor BEFORE deploying: the admin home page
-- reads this table (before it is run the page loads and says to run this
-- file). Additive: no existing table or row is changed. Safe to re-run.
-- Needs prospects.sql.
--
-- Rollback:
--   drop table if exists public.conversion_estimates;
--
-- No policies on purpose: only the service role (server code) reads or writes.

create table if not exists public.conversion_estimates (
  id uuid primary key default gen_random_uuid(),
  prospect_id uuid references public.prospects(id) on delete cascade,
  client_id uuid references public.clients(id) on delete cascade,
  percent smallint not null check (percent between 0 and 100),
  created_by text,
  created_at timestamptz not null default now(),
  constraint conversion_estimates_person check ((prospect_id is not null) <> (client_id is not null))
);

create index if not exists conversion_estimates_prospect on public.conversion_estimates (prospect_id, created_at desc) where prospect_id is not null;
create index if not exists conversion_estimates_client on public.conversion_estimates (client_id, created_at desc) where client_id is not null;

alter table public.conversion_estimates enable row level security;
