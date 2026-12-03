-- Newsletter Send step: contacts with tags, one row per email sent for an
-- issue, and the one-click feedback. See lib/newsletter/send.ts and
-- send-server.ts. Needs newsletter.sql and newsletter_issues.sql first.
-- Additive. Run once in the Supabase SQL editor before deploying. Safe to re-run.
--
-- newsletter_contacts  everyone the newsletter can go to. tags: client,
--                      onboarding, prospect, subscriber. status: pending (asked
--                      on the site, not confirmed yet), subscribed,
--                      unsubscribed, bounced. token: the random secret in the
--                      confirm, unsubscribe and feedback links (made in code,
--                      64 hex characters).
-- newsletter_sends     one row per recipient of an issue. The unique
--                      (issue_id, contact_id) is what makes sending an issue
--                      twice to one person impossible: the row is written
--                      before the email goes out.
-- newsletter_feedback  "Useful" / "Not useful", one answer per issue and contact.
-- newsletter_settings  gains from_name, postal_address and reminder_sent_on
--                      (the day the Wednesday reminder last went out).
--
-- No policies on purpose: only the service role (server code) reads or writes.
--
-- Rollback:
--   drop table if exists public.newsletter_feedback;
--   drop table if exists public.newsletter_sends;
--   drop table if exists public.newsletter_contacts;
--   alter table public.newsletter_issues
--     drop column if exists article_url,
--     drop column if exists sent_at,
--     drop column if exists scheduled_for;
--   delete from public.newsletter_settings where key in ('from_name', 'postal_address', 'reminder_sent_on');
--   (The lowercasing of email addresses is not undone: it changes no address's meaning.)

create table if not exists public.newsletter_contacts (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  name text,
  tags text[] not null default '{}',
  status text not null default 'subscribed' check (status in ('pending', 'subscribed', 'unsubscribed', 'bounced')),
  source text not null default 'system' check (source in ('system', 'website', 'manual')),
  token text not null unique,
  confirm_sent_at timestamptz,
  -- Confirmation emails sent while unconfirmed (at most 2, lib/newsletter/contacts-run.ts).
  confirm_count int not null default 0,
  confirmed_at timestamptz,
  unsubscribed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists newsletter_contacts_email_key on public.newsletter_contacts (lower(email));
alter table public.newsletter_contacts enable row level security;

-- For a table made by an earlier version of this file.
alter table public.newsletter_contacts add column if not exists confirm_count int not null default 0;

-- Addresses are stored trimmed and lowercase and looked up exactly (the code
-- does the same before every lookup and insert). The unique index above is
-- on lower(email), so no two rows can collide here.
update public.newsletter_contacts set email = lower(btrim(email)) where email <> lower(btrim(email));

create table if not exists public.newsletter_sends (
  id uuid primary key default gen_random_uuid(),
  issue_id uuid not null references public.newsletter_issues(id) on delete cascade,
  -- restrict: a send record can never lose its owner (contacts are never deleted from the admin).
  contact_id uuid references public.newsletter_contacts(id) on delete restrict,
  email text not null,
  resend_id text,
  status text not null check (status in ('queued', 'sent', 'scheduled', 'failed', 'cancelled')),
  error text,
  scheduled_for timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (issue_id, contact_id)
);
-- For a table made by an earlier version of this file (on delete set null): the same rule.
alter table public.newsletter_sends drop constraint if exists newsletter_sends_contact_id_fkey;
alter table public.newsletter_sends
  add constraint newsletter_sends_contact_id_fkey foreign key (contact_id) references public.newsletter_contacts(id) on delete restrict;

create index if not exists newsletter_sends_resend_id_idx on public.newsletter_sends (resend_id) where resend_id is not null;
alter table public.newsletter_sends enable row level security;

create table if not exists public.newsletter_feedback (
  id uuid primary key default gen_random_uuid(),
  issue_id uuid not null references public.newsletter_issues(id) on delete cascade,
  contact_id uuid not null references public.newsletter_contacts(id) on delete cascade,
  value text not null check (value in ('useful', 'not_useful')),
  created_at timestamptz not null default now(),
  unique (issue_id, contact_id)
);
alter table public.newsletter_feedback enable row level security;

alter table public.newsletter_issues
  add column if not exists article_url text,
  add column if not exists sent_at timestamptz,
  add column if not exists scheduled_for timestamptz;
