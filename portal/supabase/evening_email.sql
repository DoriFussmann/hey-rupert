-- Rollback: drop table if exists public.evening_emails;
--
-- Rupert's evening email (CEO, 2026-12-11; lib/outreach/daily-summary-server.ts): one email a weekday
-- covering every live client. One row per Eastern day it was sent: the claim that makes it go once
-- (inserted before sending, deleted if the send fails). Rupert's "send summary now" resends without it.
-- Without this table the email still goes, without the claim, and says so.
--
-- Additive. Safe to re-run. No policies on purpose: only the service role (server code) reads or writes.

create table if not exists public.evening_emails (
  day date primary key,
  sent_at timestamptz not null default now()
);
alter table public.evening_emails enable row level security;
