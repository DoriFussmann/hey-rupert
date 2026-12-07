-- Reply gate, part 3 (the client's email): which replies the client has been emailed about.
-- Additive: one column on outreach_replies. Safe to run more than once.
--
-- Rollback: alter table public.outreach_replies drop column client_notified_at;

alter table public.outreach_replies
  -- When the client's "new in your Investor Inbox" email went out with this reply in it (Investor
  -- Inbox replies) or counted in it (Other Replies).
  add column if not exists client_notified_at timestamptz;

-- Replies passed to the client before the email existed: never put in a first email.
update public.outreach_replies
   set client_notified_at = coalesce(decided_at, received_at)
 where visibility in ('released', 'other') and client_notified_at is null and received_at < '2026-12-07T20:00:00Z';
