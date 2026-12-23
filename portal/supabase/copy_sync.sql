-- Email copy ↔ Instantly (CEO, 2026-12-22): the portal controls the campaigns' text. Additive.
-- Safe to run more than once.
--
-- 1) copy_sync_log: every check, push and import between the Email Copy step and Instantly, with
--    both sides per email as they were read (`result`), so the last state can be shown without
--    asking Instantly again and a push can be traced. Admin-only: RLS on, no policies (service role).
create table if not exists public.copy_sync_log (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  kind text not null check (kind in ('check', 'push', 'import')),
  copy_version integer,
  identical boolean,
  differing integer not null default 0,
  actor text,
  result jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists copy_sync_log_client_idx on public.copy_sync_log (client_id, created_at desc);
alter table public.copy_sync_log enable row level security;

-- 2) outreach_refresh_emails: once Instantly holds the copy the client confirmed, the contacts not
--    yet in Instantly get their emails written again from it, many rows a call. Only rows of the
--    client that were never pushed are touched; an approved row keeps its approval with the new
--    text's hash, and one approved by the client's confirmation names the version it now carries.
--    p_rows: [{ "id": uuid, "emails": [...], "approved_hash": text }]
create or replace function public.outreach_refresh_emails(p_client uuid, p_rows jsonb, p_approved_by text)
returns integer
language sql
security invoker
set search_path = ''
as $$
  with r as (
    select (x->>'id')::uuid as id, x->'emails' as emails, x->>'approved_hash' as approved_hash
      from jsonb_array_elements(p_rows) x
  ), u as (
    update public.outreach_messages m
       set emails = r.emails,
           approved_hash = case when m.status = 'approved' then r.approved_hash else m.approved_hash end,
           approved_by = case when m.status = 'approved' and m.approved_by like 'client confirmation (copy v%' then p_approved_by else m.approved_by end
      from r
     where m.id = r.id and m.client_id = p_client and m.pushed_at is null
    returning 1
  )
  select count(*)::integer from u;
$$;
revoke all on function public.outreach_refresh_emails(uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.outreach_refresh_emails(uuid, jsonb, text) to service_role;

-- Rollback:
-- drop function if exists public.outreach_refresh_emails(uuid, jsonb, text);
-- drop table if exists public.copy_sync_log;
