-- Inbox warm-up is the client's choice, off by default (Go Live, step 1).
-- On: the inbox joins the sending platform's warm-up network and exchanges a
-- few automated emails a day with other inboxes. Off: it doesn't.
-- This is not the sending pace of the first weeks, which applies to everyone.
-- Run once in the Supabase SQL editor. Safe to run more than once.
alter table public.outreach_campaigns add column if not exists warmup_enabled boolean;
comment on column public.outreach_campaigns.warmup_enabled is 'The client chose inbox warm-up in the sending platform. Null or false: off.';

-- Inboxes connected before this switch existed had warm-up turned on
-- automatically: record that, so the portal shows what is true in Instantly.
-- Only on the first run (rows this script hasn't touched yet).
update public.outreach_campaigns
   set warmup_enabled = (inbox_connected_at is not null)
 where warmup_enabled is null;

alter table public.outreach_campaigns alter column warmup_enabled set default false;
