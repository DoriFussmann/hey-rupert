-- Rollback: alter table public.readiness_leads drop column if exists replaces_message_id, drop column if exists kind;
--
-- Weekly Readiness, lead prep (CEO, 2026-12-06): the Replacements step. Needs readiness_guided.sql.
--
-- readiness_leads.kind                 'listed' (step 7's list; also what a row without a value means)
--                                      or 'replacement' (added by Replacements).
-- readiness_leads.replaces_message_id  for a replacement: the lead it replaces (that lead ended not
--                                      verified, with no one else at its fund to Swap in). A replacement
--                                      that fails is replaced in turn, so chains are possible.
-- The "not reached" reason is the failed lead's existing `reason` (e.g. "... No one else at this fund
-- to Swap in."); the funds not reached are worked out from these rows, not stored apart.
--
-- Additive. Safe to re-run. Rows written before this file keep NULL in both columns and read as listed.

alter table public.readiness_leads add column if not exists kind text;
alter table public.readiness_leads add column if not exists replaces_message_id uuid;
-- Unique: a failed lead gets one replacement, even if two runs pick at the same moment.
create unique index if not exists readiness_leads_replaces on public.readiness_leads (week_start, replaces_message_id) where replaces_message_id is not null;
