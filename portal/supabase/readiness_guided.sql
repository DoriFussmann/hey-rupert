-- Rollback: drop table if exists public.readiness_leads; drop table if exists public.readiness_weeks;
--
-- Weekly Readiness, guided flow (lib/outreach/readiness-flow.ts, /admin/readiness). Needs
-- weekly_readiness.sql (applied 2026-12-04); per-client step results stay there, under the keys
-- s1 … s19 in weekly_readiness.steps.
--
-- readiness_weeks  one row per target week (Monday): the flow's state.
--   current_step   the first step not confirmed yet (kept for reading; the code derives it).
--   confirmed      { "<step>": { "at", "by" } }: who confirmed each step and when.
--   ran            { "<step>": { "at", "by" } }: who last ran (or re-did) each step and when.
--   held           [client id, …]: clients held out of this week.
--   results        { "<step>": { … } }: week-level results (the calendar, the scope list, the
--                  email preview and when it was sent).
-- readiness_leads  one row per week and lead (outreach_messages.id): the week's lead list (step 7)
--                  and where each lead is in the web, Hunter and Swap stages (steps 8 to 10), so the
--                  page can show live progress and a run can stop and resume. A lead's final
--                  pass or fail is saved on outreach_messages exactly as the nightly check saves it.
--
-- Additive. Safe to re-run. No policies on purpose: only the service role (server code) reads or writes.

create table if not exists public.readiness_weeks (
  week_start date primary key,
  current_step int not null default 1,
  confirmed jsonb not null default '{}'::jsonb,
  ran jsonb not null default '{}'::jsonb,
  held jsonb not null default '[]'::jsonb,
  results jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.readiness_weeks enable row level security;

create table if not exists public.readiness_leads (
  week_start date not null,
  message_id uuid not null,
  client_id uuid not null references public.clients (id) on delete cascade,
  position int not null default 0,
  person text not null default '',
  fund text not null default '',
  email text not null default '',
  verified_before boolean not null default false,
  web_state text,
  hunter_state text,
  swap_state text,
  -- The web search's steps, held for the Hunter stage; the lookup flag; reuse of a fresh Hunter result.
  web_steps jsonb,
  lookup boolean not null default false,
  reuse_mailbox boolean not null default false,
  reason text,
  how text,
  replacement jsonb,
  cost jsonb,
  updated_at timestamptz not null default now(),
  primary key (week_start, message_id)
);
create index if not exists readiness_leads_week_client on public.readiness_leads (week_start, client_id, position);
alter table public.readiness_leads enable row level security;
