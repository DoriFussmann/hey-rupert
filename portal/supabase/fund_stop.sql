-- Fund-level stop (CEO, 2026-12-07): once a fund has really replied (interested, question, not now,
-- pass, opt-out, or not yet labelled), none of its other contacts is added to the campaign.
-- Additive: one column on outreach_messages. Safe to run more than once.
--
-- Rollback: alter table public.outreach_messages drop column fund_stopped_at;

alter table public.outreach_messages
  -- Set on every contact of the fund (for that client) when the fund replied; cleared when the reply
  -- turns out not to stop the fund (wrong person / left, out of office, bounce).
  add column if not exists fund_stopped_at timestamptz;

-- Funds that have already replied.
update public.outreach_messages m
   set fund_stopped_at = r.at
  from (
    select client_id, firm_id, min(received_at) as at
      from public.outreach_replies
     where firm_id <> '' and not auto_reply and not not_investor
       -- Not mail Rupert withheld as someone else's, nor a test run's + address.
       and visibility <> 'withheld' and lead_email !~* '\+[a-z0-9-]*[0-9a-f]{8}@'
       and (label is null or label not in ('wrong_person', 'out_of_office', 'bounce'))
     group by client_id, firm_id
  ) r
 where m.client_id = r.client_id and m.firm_id = r.firm_id and m.fund_stopped_at is null;
