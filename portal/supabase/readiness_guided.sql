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
--                  email preview), each lead stage's last chunk ("chunk<step>": when, how many
--                  leads it changed) and running claims ("claims": { "<step>": at }).
--   version        bumped on every change (optimistic concurrency).
--   summary_sent_at, summary_sends: step 19's once-per-week send claim, and how many went.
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
  -- Bumped on every change: a change is written only if nobody else wrote in between.
  version int not null default 0,
  -- Step 19: claimed (set while null) just before the email is sent, so it goes once; cleared when a re-do un-confirms 19.
  summary_sent_at timestamptz,
  summary_sends int not null default 0,
  updated_at timestamptz not null default now()
);
-- For a readiness_weeks created by an earlier version of this file.
alter table public.readiness_weeks add column if not exists version int not null default 0;
alter table public.readiness_weeks add column if not exists summary_sent_at timestamptz;
alter table public.readiness_weeks add column if not exists summary_sends int not null default 0;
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

-- Step 7 shows how long ago a lead was verified (2026-12-06).
alter table public.readiness_leads add column if not exists verified_at timestamptz;
