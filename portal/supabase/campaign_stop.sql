-- Stop Campaign: who stopped a live campaign and why (the red button on the
-- client's Live Campaign page and in Rupert's Go Live panel). The stop itself
-- is paused_at, as before; these say who and why. Cleared when Rupert
-- restarts the campaign. Run once in the Supabase SQL editor. Safe to re-run.
alter table public.outreach_campaigns
  add column if not exists stopped_by text check (stopped_by in ('client', 'admin')),
  add column if not exists stop_reason text,
  add column if not exists stop_note text;
comment on column public.outreach_campaigns.stopped_by is 'Who pressed Stop Campaign: client or admin. Null: running, or paused before this existed.';
