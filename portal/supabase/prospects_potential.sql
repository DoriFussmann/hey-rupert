-- Potential Prospects to Follow Up: people to check on later who haven't had
-- a call (an email exchange, a call that fell through, an old Statement of
-- Work). They are rows of public.prospects with status 'potential', a note
-- and a day to check back. Booking a call moves them to 'call_booked' as for
-- anyone else. Run once in the Supabase SQL editor BEFORE deploying: the
-- portal reads the two new columns. Additive and safe to re-run. Needs
-- prospects.sql.

alter table public.prospects add column if not exists potential_note text;
alter table public.prospects add column if not exists check_back_on date;

alter table public.prospects drop constraint if exists prospects_status_check;
alter table public.prospects
  add constraint prospects_status_check
  check (status in ('call_booked', 'call_done', 'follow_up', 'not_a_fit', 'no_show', 'cancelled', 'converted', 'potential'));

create index if not exists prospects_potential on public.prospects (check_back_on) where status = 'potential';
