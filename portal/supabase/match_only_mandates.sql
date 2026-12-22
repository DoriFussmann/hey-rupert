-- Dedicated Funds for Matching Only clients (22 Dec 2026): the Mandate Match
-- boxes the admin ticks on the client page, from what the client told us
-- (values: lib/fdb/mandates.ts). Funds whose mandate covers a ticked box show
-- as their own group in the published match.
-- Additive. Run once in the Supabase SQL editor before deploying. Safe to re-run.
-- Needs portal/supabase/match_only.sql and portal/supabase/mandate_match.sql to have run first.
--
-- Rollback (the ticked boxes are lost; what was already published stays):
--   alter table public.clients drop column if exists mandate_boxes;

alter table public.clients
  add column if not exists mandate_boxes text[] not null default '{}';
