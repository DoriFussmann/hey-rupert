-- Bounces: why an email bounced, and each fund domain's mail server (security gateway).
-- Additive. Safe to run more than once.
--
-- 1) contact_delivery (shared by every client) keeps Instantly's bounce type ("hard"/"soft") and
--    reason ("invalid_recipient", "policy_blocked", ...; often absent) from the email_bounced webhook.
--    The firm block (lib/outreach/firm-block.ts) reads the reason: an address reason is not counted
--    against the firm. The code works without these columns (writes without them) until this runs.
alter table public.contact_delivery
  add column if not exists bounce_type text,
  add column if not exists bounce_reason text;

-- 2) mail_servers: each fund domain's MX hosts, the mailbox provider and any security gateway
--    (lib/outreach/mail-server.ts classifyMx), cached for 30 days. Flag only: Weekly Readiness shows
--    the gateway; nothing is failed or blocked on it. Admin-only: RLS on, no policies (service role).
create table if not exists public.mail_servers (
  domain text primary key,
  mx text[] not null default '{}',
  provider text,
  gateway text,
  checked_at timestamptz not null default now()
);
alter table public.mail_servers enable row level security;

-- 3) A manual override of the firm block per domain: 'allow' = never blocked, 'block' = always
--    blocked (even with a delivery or no bounce on record), null = the rule decides. Set in SQL, e.g.
--    insert into public.mail_servers (domain, block_override) values ('bvp.com', 'allow')
--      on conflict (domain) do update set block_override = excluded.block_override;
alter table public.mail_servers
  add column if not exists block_override text check (block_override in ('allow', 'block'));

-- Rollback:
-- alter table public.mail_servers drop column if exists block_override;
-- drop table if exists public.mail_servers;
-- alter table public.contact_delivery drop column if exists bounce_reason, drop column if exists bounce_type;
