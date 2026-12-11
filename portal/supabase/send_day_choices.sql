-- Rollback: drop table if exists public.send_day_choices;
--
-- War Room → This Week (the Send Day Guard, CEO 2026-12-11): Rupert switches a live client off (or
-- back on) for a weekday of this week or next, even after that week's leads were pushed. One row per
-- client and day that Rupert changed there; sending = false makes the day an off day for that client
-- (the Send Day Guard pauses its campaigns at 10:00 UTC, the evening push and same-day Swaps skip it,
-- the pace doesn't count it), sending = true makes it a sending day (a holiday too, or a day Weekly
-- Readiness step 3 turned off).
--
-- Read together with readiness_day_overrides (Weekly Readiness step 3) by
-- lib/outreach/sending-days-server.ts loadDayChoices: a row here wins over step 3's for the same
-- client and day, and counts as soon as it is written, whatever the week's Weekly Readiness state.
-- Weekly Readiness never writes or deletes rows here, so re-doing or un-confirming step 3, Start over
-- or holding a client out leaves them in place. A row is rewritten only from This Week.
--
-- Additive. Safe to re-run. No policies on purpose: only the service role (server code) reads or writes.
-- Until this file is applied, reads fail quietly (no This Week choices) and This Week's Submit says so.

create table if not exists public.send_day_choices (
  client_id uuid not null references public.clients (id) on delete cascade,
  day date not null,
  sending boolean not null,
  set_by text,
  set_at timestamptz not null default now(),
  primary key (client_id, day)
);
create index if not exists send_day_choices_day on public.send_day_choices (day);
alter table public.send_day_choices enable row level security;
