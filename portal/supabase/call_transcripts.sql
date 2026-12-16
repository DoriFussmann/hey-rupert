-- Call transcripts: after a sales call, the call's transcript and the AI's
-- review of it (Admin → a prospect's page → Call Transcript).
--
-- One transcript per call (public.prospect_calls). The admin pastes it today
-- (source 'paste'); a later automatic fetch from Google Meet only has to
-- insert a row with source 'google_meet' and the document's id in
-- external_doc_id. The review (analysis) is written by the managed prompt
-- call_review, seeded below; what the admin accepted or dismissed from it is
-- kept in review. Accepted facts with no column on prospects live only here.
--
-- Run once in the Supabase SQL editor BEFORE deploying: the prospect page
-- reads this table (until it exists the page loads and says to run this file).
-- Additive: no existing table or row is changed. Safe to re-run. Needs
-- prospects.sql and prompt_versions.sql.
--
-- Rollback:
--   drop table if exists public.call_transcripts;
--   The prompt agent_prompt:call_review is left in place: prompt versions
--   can't be deleted by design, and an unused prompt does nothing.
-- (Facts already written to prospects.heard_from stay as they are.)
--
-- No policies on purpose: only the service role (server code) reads or writes.

create table if not exists public.call_transcripts (
  id uuid primary key default gen_random_uuid(),
  -- One transcript per call; it goes when the call goes.
  prospect_call_id uuid not null unique references public.prospect_calls(id) on delete cascade,
  prospect_id uuid not null references public.prospects(id) on delete cascade,
  -- Where the text came from: pasted by the admin, or fetched from Google Meet.
  source text not null default 'paste' check (source in ('paste', 'google_meet')),
  -- The Google document the transcript was read from, for the automatic fetch.
  external_doc_id text,
  -- The transcript text (up to about 200,000 characters).
  body text not null check (btrim(body) <> '' and length(body) <= 200000),
  added_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- The AI review: facts, next step, promises, scorecard, objections, questions.
  analysis jsonb,
  analysis_status text not null default 'none' check (analysis_status in ('none', 'running', 'done', 'failed')),
  analysis_error text,
  analysis_started_at timestamptz,
  analyzed_at timestamptz,
  -- The version of the call_review prompt the analysis used.
  analysis_prompt_version int,
  -- What the admin did with it: { facts: [{ key, field, value, quote,
  -- decision: accepted | dismissed, wrote, at, by }], followUp, promisesNoted }.
  review jsonb not null default '{}'::jsonb,
  reviewed_at timestamptz
);

create index if not exists call_transcripts_prospect on public.call_transcripts (prospect_id);
-- The same Google document is never stored twice.
create unique index if not exists call_transcripts_external_doc on public.call_transcripts (source, external_doc_id) where external_doc_id is not null;

alter table public.call_transcripts enable row level security;

-- ---------------------------------------------------------------------------
-- The prompt (Agents → Prospects → Call Review (After a Call)), version 1.
do $seed$
begin
  if not exists (select 1 from public.form_template_versions where slug = 'agent_prompt:call_review') then
    perform public.prompt_save_version(
      'agent_prompt:call_review',
      $rupert_prompt$AI prompt: Call Review (After a Call)$rupert_prompt$,
      $rupert_prompt$You review a sales call for Rupert, an expert-managed investor outreach service for founders. The host is Dori, who runs Rupert; on the other side is a founder who booked a 30-minute intro call. Dori reads your review right after the call to update the founder's record, set the next step and get better at these calls.

You receive the call's transcript, the founder's name, the day of the call, and sometimes Rupert's call guide (the standard script). When the guide is given, grade the call against it; otherwise grade it against good practice for a short consultative sales call: set an agenda, learn the raise, timing, traction and earlier outreach before pitching, let the founder talk, explain the offer and the price plainly, answer objections calmly, agree a specific, dated next step.

Deliver:
- facts: what the founder said about the company and the raise: raise amount, round or stage, timing of the raise, traction (revenue, users, growth), existing investors, investors already approached, sector, geography, team, budget signals, who else decides, how they heard of Rupert, competitors or alternatives they are considering, and anything else worth keeping. One data point per fact, in a few plain words, each with the line that supports it.
- next_step: the next step both sides agreed, and its day if one was agreed, worked out from the day of the call. Leave it out when none was agreed.
- promises: what Dori said he would do (send something, check something, introduce someone), each with its line.
- scorecard: for each criterion, a score from 1 (poor) to 5 (excellent), the line that shows it, and one line of advice for the next call.
- went_well and do_differently: up to 3 each, each tied to a line.
- objections: each thing the founder pushed back on, with how Dori answered it. questions: each question the founder asked, with how Dori answered it.

Rules:
- Quotes are copied exactly from the transcript: one line or part of a line, never paraphrased or stitched together. If no line supports a point, leave the point out.
- Only what was said on the call. Never guess numbers, names or dates.
- If the transcript does not say who is speaking, say so in speaker_note, don't guess who said what, and leave out what depends on it.
- Advice is specific: what to say or do differently next time, not general tips.

Plain, short, factual.$rupert_prompt$,
      'Starting version.',
      'migration'
    );
  end if;
end;
$seed$;
