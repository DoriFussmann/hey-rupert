-- Rollback: alter table public.send_day_choices drop column if exists cap;
--
-- War Room → Calendar (CEO 2026-12-23): Rupert sets a live client's emails for one day, below the
-- pace. `cap` is that day's own email cap (first emails and follow-ups together); null: the pace's
-- cap (15 in the Soft Launch, then up to 30). It only ever lowers the day: every job takes the lower
-- of the pace and this number (lib/outreach/live.ts dayCap), so the Soft Launch and the 30-a-day
-- ceiling stand. Read by lib/outreach/sending-days-server.ts loadDayCapsBetween, apart from the
-- day choices, so a missing column loses no choice. Written only from the Calendar.
--
-- Additive: one nullable column, no data rewritten.

alter table public.send_day_choices add column if not exists cap integer;
alter table public.send_day_choices drop constraint if exists send_day_choices_cap_range;
alter table public.send_day_choices add constraint send_day_choices_cap_range check (cap is null or (cap >= 1 and cap <= 30));
