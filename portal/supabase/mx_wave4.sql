-- New matching engine: Wave 4 (profile matches), CEO 2026-12-30.
-- A fund that fits the client's stage, sector and geography with no link to a
-- comparable is on the list as Wave 4, always sent last. The two wave checks
-- allowed 1 to 3 only. Widening a check: no row changes, nothing is rewritten.
--
-- Rollback (only once no row holds wave 4):
--   alter table public.mx_candidates drop constraint mx_candidates_wave_check, add constraint mx_candidates_wave_check check (wave between 1 and 3);
--   alter table public.mx_plan drop constraint mx_plan_wave_check, add constraint mx_plan_wave_check check (wave between 1 and 3);

alter table public.mx_candidates drop constraint if exists mx_candidates_wave_check;
alter table public.mx_candidates add constraint mx_candidates_wave_check check (wave between 1 and 4);
alter table public.mx_plan drop constraint if exists mx_plan_wave_check;
alter table public.mx_plan add constraint mx_plan_wave_check check (wave between 1 and 4);
