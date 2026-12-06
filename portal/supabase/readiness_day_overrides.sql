-- Rollback: drop table if exists public.readiness_day_overrides;
--
-- Weekly Readiness step 3: a client's confirmed day choices for a week, read by the live jobs
-- (lib/outreach/holidays.ts offDayFor via sending-days-server.ts): sending = false makes a weekday
-- an off day for that client, exactly like a federal holiday (the holiday guard pauses its
-- campaigns, the evening push and same-day Swaps skip it); sending = true makes a holiday a normal
-- sending day for that client. Only days that differ from the default are stored, and only while
-- step 3 of that week is confirmed: un-confirming it deletes the week's rows. The admin's unconfirmed
-- choices live in readiness_weeks.results (not here), so nothing takes effect before Confirm.
--
-- Additive. Safe to re-run. No policies on purpose: only the service role (server code) reads or writes.

create table if not exists public.readiness_day_overrides (
  client_id uuid not null references public.clients (id) on delete cascade,
  day date not null,
  week_start date not null,
  sending boolean not null,
  created_at timestamptz not null default now(),
  primary key (client_id, day)
);
create index if not exists readiness_day_overrides_week on public.readiness_day_overrides (week_start);
alter table public.readiness_day_overrides enable row level security;
