-- Rollback: drop table if exists public.daily_checks;
--
-- War Room, Daily Check (CEO, 2026-12-08): one row per live client and sending day, saved when the
-- Daily Check page is opened or refreshed on that day (upsert on client_id + day). Weekly Readiness
-- step 1 shows the past week's lessons from it ("Lessons from last week"); the page's 5-day strip
-- colours each day by its saved verdict.
--   verdict     ok | watch | problem
--   lessons     ["leads were missing for Monday: list more spares …", …] (for the next weekly)
--   data        the day's numbers and findings as shown (plan, Instantly's limit, sends, bounces, fix now)
--
-- Additive. Safe to re-run. No policies on purpose: only the service role (server code) reads or writes.

create table if not exists public.daily_checks (
  client_id uuid not null references public.clients (id) on delete cascade,
  day date not null,
  verdict text not null,
  lessons jsonb not null default '[]'::jsonb,
  data jsonb not null default '{}'::jsonb,
  checked_at timestamptz not null default now(),
  primary key (client_id, day)
);
create index if not exists daily_checks_day on public.daily_checks (day);
alter table public.daily_checks enable row level security;
