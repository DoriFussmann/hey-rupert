-- Matching Only clients: a prospect or partner Rupert only wants to match.
-- The admin uploads their files, builds the company profile and runs the
-- matching. No emails, no documents, no invoice.
-- A Matching Only client is also a test pilot (is_test_pilot, emails_paused),
-- so everything that already leaves test pilots out leaves these out too.
-- Additive. Run once in the Supabase SQL editor before deploying. Safe to re-run.
-- Needs portal/supabase/test_pilot.sql (is_test_pilot) to have run first.
--
-- Rollback (existing Matching Only clients then read as test pilots):
--   alter table public.clients drop column if exists is_match_only;

alter table public.clients
  add column if not exists is_match_only boolean not null default false;
