-- Reply gate, part 2 (the client's Investor Inbox): what the client did with a reply.
-- Additive: two columns on outreach_replies. Safe to run more than once.
--
-- Rollback: alter table public.outreach_replies drop column client_status, drop column client_status_at;

alter table public.outreach_replies
  -- Set by the client on a reply in their Investor Inbox: answered it, booked a meeting, or closed it.
  add column if not exists client_status text not null default 'new',
  add column if not exists client_status_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'outreach_replies_client_status_check') then
    alter table public.outreach_replies add constraint outreach_replies_client_status_check
      check (client_status in ('new', 'replied', 'meeting', 'closed'));
  end if;
end;
$$;
