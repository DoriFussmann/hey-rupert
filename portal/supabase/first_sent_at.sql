-- The day Instantly actually sent each contact's first email (webhook, step 1). The weekly push loads
-- a week of leads at once and Instantly picks which goes when, so planned_send_day is only an
-- estimate: about a third of weekly-pushed leads went a day or two early or late (Dec 10, 2026).
-- Rupert dates follow-ups, "started today" and each day's room from this once it is known
-- (live.ts firstDayOf). A send from before the latest push_at (an address re-pushed after a
-- bounce) is the old sequence's and is ignored (live.ts sentSincePush).
alter table outreach_messages add column if not exists first_sent_at timestamptz;
comment on column outreach_messages.first_sent_at is 'When Instantly sent the first email (step 1) for the contact''s current push. Set by the webhook; beats planned_send_day once known.';

-- Backfill from the webhook's events: the first step-1 send at the contact's current address since its latest push.
update outreach_messages m
set first_sent_at = fs.first_sent
from (
  select m2.id, min(e.received_at) as first_sent
  from outreach_messages m2
  join outreach_events e
    on e.client_id = m2.client_id
   and lower(e.lead_email) = lower(m2.person->>'email')
   and e.event_type = 'email_sent'
   and e.step = 1
   and e.received_at >= m2.pushed_at
  where m2.pushed_at is not null
  group by m2.id
) fs
where m.id = fs.id and m.first_sent_at is null;
