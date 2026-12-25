-- The client's package: "signal" (email only) or "signal_plus" (email and
-- LinkedIn). The fee of each package is in lib/package.ts. The client chooses
-- it with the Statement of Work and again with the Service Order; an admin can
-- change it on the client page. Every existing client is on Signal.
-- Additive. Run once in the Supabase SQL editor before deploying. Safe to re-run.
--
-- Rollback (every client then reads as Signal; signed Service Orders keep their fee).
-- First deploy with SIGNAL_PLUS_ENABLED = false (lib/package.ts): while it is
-- true, clients can't approve the Statement of Work or sign the Service Order
-- when the package can't be saved.
--   alter table public.clients drop constraint if exists clients_package_check;
--   alter table public.clients drop column if exists package;

alter table public.clients
  add column if not exists package text not null default 'signal';

alter table public.clients drop constraint if exists clients_package_check;
alter table public.clients
  add constraint clients_package_check check (package in ('signal', 'signal_plus'));
