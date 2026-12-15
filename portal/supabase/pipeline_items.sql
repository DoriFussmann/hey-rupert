-- Pipeline: notes and follow-ups on the people Rupert is selling to, from the
-- first email or booked call to a signed and paid Service Order.
--
-- A person is a row of public.prospects (before the onboarding link) or of
-- public.clients (after it). One table holds both kinds of entry for both:
--   note       something that happened or was said, with its date.
--   follow_up  a day to get back to them and the next step. A person has at
--              most one open follow-up (done_at is null); setting a new one
--              closes the one before.
--
-- Run once in the Supabase SQL editor BEFORE deploying: the admin home page
-- reads this table. Additive: no existing table or row is changed. Safe to
-- re-run. Needs prospects.sql and prospects_potential.sql.
--
-- Rollback:
--   drop table if exists public.pipeline_items;
-- (prospects.potential_note and prospects.check_back_on are left as they were,
-- so the Potential panel of the version before reads what it always read.)
--
-- No policies on purpose: only the service role (server code) reads or writes.

create table if not exists public.pipeline_items (
  id uuid primary key default gen_random_uuid(),
  prospect_id uuid references public.prospects(id) on delete cascade,
  client_id uuid references public.clients(id) on delete cascade,
  kind text not null check (kind in ('note', 'follow_up')),
  -- A note's text, or a follow-up's next step.
  body text,
  -- Follow-ups: the day to get back to them, in the admin's time zone.
  due_on date,
  -- Follow-ups set by the app name the rule: 'link_sent' (the standard nudge
  -- after the onboarding link). Null when a person set it.
  auto text,
  -- Follow-ups: when it was closed (done, or replaced by the next one).
  done_at timestamptz,
  created_by text,
  created_at timestamptz not null default now(),
  constraint pipeline_items_person check ((prospect_id is not null) <> (client_id is not null)),
  constraint pipeline_items_due check (kind <> 'follow_up' or due_on is not null)
);

create index if not exists pipeline_items_prospect on public.pipeline_items (prospect_id, created_at desc) where prospect_id is not null;
create index if not exists pipeline_items_client on public.pipeline_items (client_id, created_at desc) where client_id is not null;
-- One open follow-up per person.
create unique index if not exists pipeline_items_open_prospect on public.pipeline_items (prospect_id) where kind = 'follow_up' and done_at is null and prospect_id is not null;
create unique index if not exists pipeline_items_open_client on public.pipeline_items (client_id) where kind = 'follow_up' and done_at is null and client_id is not null;

alter table public.pipeline_items enable row level security;

-- Starting entries, written once (each insert skips a person who has any entry).

-- Potential prospects: their check-back day and note become the open follow-up.
insert into public.pipeline_items (prospect_id, kind, body, due_on, created_by)
select p.id, 'follow_up', nullif(btrim(p.potential_note), ''), p.check_back_on, 'migration'
from public.prospects p
where p.status = 'potential'
  and p.check_back_on is not null
  and p.client_id is null
  and not exists (select 1 from public.pipeline_items i where i.prospect_id = p.id);

-- A potential prospect with a note and no day keeps the note.
insert into public.pipeline_items (prospect_id, kind, body, created_by)
select p.id, 'note', btrim(p.potential_note), 'migration'
from public.prospects p
where p.status = 'potential'
  and p.check_back_on is null
  and nullif(btrim(p.potential_note), '') is not null
  and p.client_id is null
  and not exists (select 1 from public.pipeline_items i where i.prospect_id = p.id);

-- People who have the onboarding link and haven't signed and paid: the
-- standard nudge, 7 days after the link went out.
insert into public.pipeline_items (client_id, kind, body, due_on, auto, created_by)
select c.id, 'follow_up', null, (c.created_at at time zone 'America/Los_Angeles')::date + 7, 'link_sent', 'migration'
from public.clients c
where c.archived_at is null
  and coalesce(c.is_test_pilot, false) = false
  and coalesce(c.is_match_sandbox, false) = false
  and not (c.service_order_agreed_at is not null and c.payment_received_at is not null)
  and not exists (select 1 from public.pipeline_items i where i.client_id = c.id);
