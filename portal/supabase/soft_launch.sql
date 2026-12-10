-- Rollback: drop table if exists public.soft_launch_reviews;
--   (The approved day itself lives in outreach_campaigns.settings->'full_pace_from'. Dropping the table
--   leaves it, so approved clients stay at full pace. To take every approval back as well, which drops
--   those clients to 15 a day from their next evening push:
--   update public.outreach_campaigns set settings = settings - 'full_pace_from' where settings ? 'full_pace_from';)
--
-- The Soft Launch gate (CEO, 2026-12-10; lib/outreach/soft-launch*.ts). Each client's first 10 sending
-- days are the Soft Launch at 15 a day; the pace stays at 15 until Rupert approves Go Live.
--
-- soft_launch_reviews   one row per client: Rupert's two independent approvals (Go Live; the client's
--                       summary email) with who and when, his note to the client, and the claims that
--                       make each email go once: the day-5 check and day-9 gate emails to Rupert, and
--                       the client's summary email (claimed before sending, given back if it fails).
--   full_pace_from      a copy of the first full-pace day at approval, for the record. The pace rule
--                       reads outreach_campaigns.settings->>'full_pace_from' (set and cleared with it):
--                       every pace caller already reads settings.
--
-- Without this table: nothing can be approved (the cap stays at 15 after day 10), no Soft Launch email
-- is sent, and the War Room's Soft Launch tab says to run this file.
--
-- Additive. Safe to re-run. No policies on purpose: only the service role (server code) reads or writes.

create table if not exists public.soft_launch_reviews (
  client_id uuid primary key references public.clients (id) on delete cascade,
  go_live_approved_at timestamptz,
  go_live_approved_by text,
  full_pace_from date,
  summary_approved_at timestamptz,
  summary_approved_by text,
  client_note text not null default '',
  check_sent_at timestamptz,
  gate_sent_at timestamptz,
  client_email_sent_at timestamptz,
  client_email_variant text check (client_email_variant in ('live', 'continuing')),
  updated_at timestamptz not null default now()
);
alter table public.soft_launch_reviews enable row level security;
