-- War Room: the "Needs attention" lines Rupert cleared.
-- Additive: one new table. Safe to run more than once.
--
-- A line is named by its key (which client or job, which check, in which state). While a key is
-- here the line is left off the list and out of the headline's count; the status grid still shows
-- the check's real state. The page deletes a key once its condition is over, so the same trouble
-- shows again the next time it happens.
--
-- Rollback: drop table public.war_room_cleared;

create table if not exists public.war_room_cleared (
  key text primary key,
  level text not null default '',
  -- What the line said when it was cleared.
  who text not null default '',
  what text not null default '',
  cleared_by uuid,
  cleared_at timestamptz not null default now()
);
-- Read and written with the service role only (admin pages); no policies.
alter table public.war_room_cleared enable row level security;
