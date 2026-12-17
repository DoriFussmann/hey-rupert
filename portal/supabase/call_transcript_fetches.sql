-- Google Meet transcript fetch: one row per sales call the automatic fetch
-- has tried (lib/calls/meet-fetch.ts, cron /api/cron/meet-transcripts).
--
-- Why: after a call ends, its Google Meet transcript is read from the host
-- account and saved in call_transcripts (source 'google_meet'). A call is
-- tried every 30 minutes until the transcript is there; this table counts the
-- tries that found nothing and records when the fetch gave up (8 empty tries,
-- a transcript that can't be used, or more than 29 days after the call), so
-- the prospect page can say "Waiting for the Google Meet transcript (checked
-- …)" or "Not found in Google Meet: <reason>". "Not ready yet" (Meet still
-- writing the file) is recorded but not counted.
--
-- Run once in the Supabase SQL editor BEFORE deploying. Without it the fetch
-- still works but doesn't track tries (it keeps trying each due call until
-- day 29) and says so in its log. Additive: no existing table or row is
-- changed. Safe to re-run. Needs prospects.sql (prospect_calls).
--
-- Rollback:
--   drop table if exists public.call_transcript_fetches;
--
-- No policies on purpose: only the service role (server code) reads or writes.

create table if not exists public.call_transcript_fetches (
  prospect_call_id uuid primary key references public.prospect_calls(id) on delete cascade,
  -- Tries that found nothing or failed (not counting "not ready yet").
  attempts int not null default 0 check (attempts >= 0),
  last_attempt_at timestamptz,
  -- What the last try found, in words (never transcript text).
  last_result text,
  -- Set when the fetch stopped trying this call; Check Now on the page tries again.
  gave_up_at timestamptz
);

alter table public.call_transcript_fetches enable row level security;
