-- Rollback: drop table if exists public.readiness_pushes; alter table public.outreach_messages drop column if exists planned_send_day;
--
-- Weekly Readiness, Part B: the weekly push (step 17) and the nightly job standing down for a
-- client whose week was pushed. Needs readiness_guided.sql (applied 2026-12-05).
--
-- outreach_messages.planned_send_day  the day the weekly push planned this contact's first email
--                    for (campaign timezone). A plan: Instantly decides the real day within its daily
--                    limit. Null for every contact pushed any other way (the nightly push, a Swap):
--                    their day is still worked out from pushed_at (live.ts firstEmailDay).
-- readiness_pushes   one row per target week and client: the push claim (running_since, set only
--                    while null or stale, so a double click, two tabs or a retry can't push twice) and
--                    what went (pushed_count, result). pushed_count > 0 is the "weekly mode" the
--                    nightly job reads: it adds no new contacts for that client in that week.
--
-- Additive. Safe to re-run. No policies on purpose: only the service role (server code) reads or writes.

alter table public.outreach_messages add column if not exists planned_send_day date;

create table if not exists public.readiness_pushes (
  week_start date not null,
  client_id uuid not null references public.clients (id) on delete cascade,
  running_since timestamptz,
  pushed_count int not null default 0,
  first_pushed_at timestamptz,
  last_pushed_at timestamptz,
  pushed_by text,
  result jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (week_start, client_id)
);
alter table public.readiness_pushes enable row level security;
