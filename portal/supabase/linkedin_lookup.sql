-- LinkedIn lookup (Signal+): the LinkedIn profile of each approved outreach contact, found on the
-- fund's own website. Additive: one new table. Safe to run more than once.
-- Written only by the nightly job and the admin's LinkedIn lookup block (lib/linkedin/lookup-server.ts).
-- Nothing is sent to anyone from here, and the Funds Database (fdb_*) is only read.
-- Needs clients. Run once in the Supabase SQL editor before the first client is on Signal+.
--
-- A contact is named the way outreach_messages names it: client, firm_id and person_key. The
-- message row's own id is not kept, because building the campaign again replaces those rows.

create table if not exists public.linkedin_lookups (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  firm_id text not null,
  person_key text not null,
  -- As they were when looked up, for reading the table.
  fund_name text not null default '',
  contact_name text not null default '',
  -- The Funds Database record the URL was already held on (source 'held'); no foreign key.
  fdb_contact_id text,
  -- Theirs: the address or its label spells their name, the Funds Database held it, or an admin said so.
  linkedin_url text,
  -- Not known to be theirs: waiting for an admin (needs_review), or turned down by one (rejected).
  candidate_url text,
  status text not null check (status in (
    'found',                   -- linkedin_url is set
    'needs_review',            -- candidate_url stands by their name but doesn't spell it; an admin decides
    'on_site_no_link',         -- named on the fund's site, with no link that is surely theirs
    'not_on_team_page',        -- the site was read and doesn't name them
    'site_unreadable',         -- the site, its team page or their own page couldn't be read
    'no_website',              -- no website of the fund's own on record
    'pending_account_search',  -- for the later search through the client's own LinkedIn account
    'rejected',                -- an admin said the profile found isn't theirs (kept in candidate_url); never retried by itself
    'error'
  )),
  source text check (source in ('held', 'fund_website', 'account_search')),
  -- The page the link was read from, or that names them.
  source_page text,
  note text not null default '',
  -- Still at the fund? Read from their profile by a later package.
  mover_status text not null default 'unchecked' check (mover_status in ('unchecked', 'at_fund', 'moved', 'unclear')),
  attempts integer not null default 0,
  checked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (client_id, firm_id, person_key),
  constraint linkedin_lookups_found_has_url check ((status = 'found') = (linkedin_url is not null)),
  constraint linkedin_lookups_candidate_status check (
    (candidate_url is null and status <> 'needs_review')
    or (candidate_url is not null and status in ('needs_review', 'rejected'))
  )
);

-- No policies on purpose: only the service role (admin pages and jobs) reads or writes.
alter table public.linkedin_lookups enable row level security;

-- Rollback (removes the table with everything looked up, confirmed and turned down; nothing else refers to it):
-- drop table if exists public.linkedin_lookups;
