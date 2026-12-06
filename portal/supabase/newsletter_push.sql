-- Newsletter: Push to Night Ventures. The issue flow becomes 1 Sources,
-- 2 Your View, 3 Draft, 4 Publish, 5 Send. In step 4 the admin pushes the
-- finished letter to Night Ventures (TNV), which reads it once from the
-- public route GET /api/newsletter/export?t=<token> and saves it as a draft
-- article. See lib/newsletter/push.ts and push-run.ts.
--
-- Additive. Run once in the Supabase SQL editor before deploying, after
-- newsletter_issues.sql and newsletter_flow.sql. Safe to re-run.
--
-- newsletter_exports  one row per push link. token_hash is the SHA-256 (hex)
--                     of the 64-character random token; the token itself is
--                     never stored. Valid until expires_at (ten minutes) and
--                     single-use: used_at is set by one conditional update
--                     when TNV reads the letter. A new push removes the
--                     issue's older unused rows. Deleted with its issue.
-- newsletter_issues   pushed_at: when the letter was last pushed.
--                     pushed_basis: a fingerprint of the article as pushed,
--                     so the page can say when it was edited since (and the
--                     export serves only that version).
--                     step: now 1 to 5 (the check constraint is replaced).
--
-- Row level security on, no policies on purpose: only the service role
-- (server code) reads or writes.
--
-- Rollback:
--   drop table if exists public.newsletter_exports;
--   alter table public.newsletter_issues
--     drop column if exists pushed_at,
--     drop column if exists pushed_basis;
--   update public.newsletter_issues set step = 4 where step = 5;
--   alter table public.newsletter_issues drop constraint if exists newsletter_issues_step_check;
--   alter table public.newsletter_issues add constraint newsletter_issues_step_check check (step between 1 and 4);

create table if not exists public.newsletter_exports (
  token_hash text primary key,
  issue_id uuid not null references public.newsletter_issues(id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists newsletter_exports_issue_idx on public.newsletter_exports (issue_id);

alter table public.newsletter_exports enable row level security;

alter table public.newsletter_issues
  add column if not exists pushed_at timestamptz,
  add column if not exists pushed_basis text not null default '';

-- Five steps: drop and re-add the check (idempotent: it ends the same on every run).
alter table public.newsletter_issues drop constraint if exists newsletter_issues_step_check;
alter table public.newsletter_issues add constraint newsletter_issues_step_check check (step between 1 and 5);
