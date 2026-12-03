-- Newsletter: settings (audience, voice, ending), sources to scan and the
-- idea bank. See lib/newsletter/core.ts.
-- Run once in the Supabase SQL editor before deploying. Safe to re-run.
--
-- newsletter_settings  one row per key: audience, voice, ending. Each value is
--                      {"text": "..."}. No row means the default in
--                      lib/newsletter/defaults.ts applies.
-- newsletter_sources   sites to scan for topics. Empty until the admin saves
--                      the suggested list (done in code, not seeded here).
-- newsletter_ideas     the idea bank. sources is an array of
--                      {"kind": "link"|"text", "url"?, "title"?, "text"?}.
--
-- No policies on purpose: only the service role (server code) reads or writes.

create table if not exists public.newsletter_settings (
  key text primary key,
  value jsonb not null,
  updated_by text,
  updated_at timestamptz not null default now()
);
alter table public.newsletter_settings enable row level security;

create table if not exists public.newsletter_sources (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  url text not null,
  enabled boolean not null default true,
  last_scanned_at timestamptz,
  last_error text,
  created_at timestamptz not null default now()
);
create unique index if not exists newsletter_sources_url_key on public.newsletter_sources (lower(url));
alter table public.newsletter_sources enable row level security;

create table if not exists public.newsletter_ideas (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  notes text not null default '',
  audience text,
  status text not null default 'open' check (status in ('open', 'used', 'dismissed')),
  origin text not null default 'manual' check (origin in ('manual', 'scan', 'suggested')),
  score int check (score between 0 and 100),
  score_reason text,
  sources jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists newsletter_ideas_status_created_idx on public.newsletter_ideas (status, created_at desc);
alter table public.newsletter_ideas enable row level security;
