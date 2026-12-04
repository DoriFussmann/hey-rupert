-- Rollback: drop table if exists public.weekly_readiness;
--
-- Weekly Readiness (lib/outreach/readiness*.ts, /admin/readiness): per live client and target
-- week (Monday), the result of each readiness step (plan, verify, instantly, inbox, campaign,
-- copy, bounce) and the overall state. Written by the Saturday run, the Monday pre-flight and the
-- admin's Run check buttons; one upsert after each step, so the page fills in step by step.
-- steps: { "<step id>": { "state", "value", "detail", "ranAt", "data"? } }.
-- overall: Ready, Needs you, Blocked, Not checked.
--
-- Additive. Safe to re-run. No policies on purpose: only the service role (server code) reads or writes.

create table if not exists public.weekly_readiness (
  week_start date not null,
  client_id uuid not null references public.clients (id) on delete cascade,
  steps jsonb not null default '{}'::jsonb,
  overall text,
  updated_at timestamptz not null default now(),
  primary key (week_start, client_id)
);
alter table public.weekly_readiness enable row level security;
