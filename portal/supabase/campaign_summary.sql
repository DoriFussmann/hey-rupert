-- Rollback:
--   alter table public.outreach_campaigns drop column if exists summary_note;
--   alter table public.outreach_replies drop constraint if exists outreach_replies_client_status_check;
--   update public.outreach_replies set client_status = 'replied' where client_status in ('in_discussions', 'due_diligence', 'term_sheet');
--   alter table public.outreach_replies add constraint outreach_replies_client_status_check check (client_status in ('new', 'replied', 'meeting', 'closed'));
--
-- Campaign Summary (CEO, 2026-12-21; replaces the Engagement Tracker). Additive:
--   1. Three more stages a client can set on a reply: In Discussions, Due Diligence, Term Sheet
--      (the check constraint is widened; no row changes).
--   2. outreach_campaigns.summary_note: Rupert's "Worth Knowing" note, shown to the client on the tab.
-- Safe to re-run.

alter table public.outreach_campaigns add column if not exists summary_note text;

alter table public.outreach_replies drop constraint if exists outreach_replies_client_status_check;
alter table public.outreach_replies add constraint outreach_replies_client_status_check
  check (client_status in ('new', 'replied', 'in_discussions', 'meeting', 'due_diligence', 'term_sheet', 'closed'));
