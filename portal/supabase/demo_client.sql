-- The demo client: one client row holding a fully seeded, fake live campaign,
-- shown to prospects on sales calls. Nothing may ever act on it: no scheduled
-- job, no email, no call to Instantly, Stripe or Hunter (portal/lib/demo.ts,
-- portal/lib/demo-server.ts), and it is left out of the admin's lists and stats.
-- A demo client is always also a test pilot with its emails paused
-- (is_test_pilot, emails_paused), so everything that already leaves test pilots
-- out leaves it out too. Its campaign ids start with "demo-".
-- Additive. Run once in the Supabase SQL editor. Safe to re-run; the portal
-- works without it (no client is then a demo client).
-- Needs portal/supabase/test_pilot.sql (is_test_pilot) to have run first.
--
-- Rollback (first delete the demo client: without this column it reads as a
-- test pilot, and the jobs that include test pilots would act on it):
--   alter table public.clients drop column if exists is_demo;

alter table public.clients
  add column if not exists is_demo boolean not null default false;
