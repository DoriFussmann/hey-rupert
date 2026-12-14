-- Email fingerprints on contacts (2026-12-14).
--
-- Whether a contact is approved is "its approval was for exactly this email text": the app compares
-- approved_hash with a fingerprint of the emails it reads. So every page that asks had to read every
-- contact's email text, about half of a client's 4-7 MB of contacts.
--
-- This keeps the fingerprint of the CURRENT text on the row, so a reader can leave the text out:
--   emails_hash   the app's emailsHash() of the row's emails, or NULL when not worked out yet
--   emails_count  how many of the row's emails have a body, or NULL
--   emails_rev    counts changes to the emails; lets the app store a fingerprint only for the text it read
--
-- The database never works a fingerprint out (the app's function is the only one). It only forgets
-- it: any insert, and any update that changes the emails, sets both back to NULL. A NULL makes the
-- reader fall back to reading the text, which is what every reader did before. So a writer nobody
-- thought of can make a page slower, never wrong.
--
-- Additive: three columns, one trigger function, two triggers, two functions. Nothing existing changes.
--
-- Rollback:
--   drop trigger if exists outreach_messages_emails_inserted on public.outreach_messages;
--   drop trigger if exists outreach_messages_emails_changed on public.outreach_messages;
--   drop function if exists public.outreach_messages_emails_touched();
--   drop function if exists public.set_email_fingerprints(jsonb);
--   drop function if exists public.outreach_messages_slim(uuid, integer, integer);
--   alter table public.outreach_messages drop column if exists emails_hash, drop column if exists emails_count, drop column if exists emails_rev;

alter table public.outreach_messages
  add column if not exists emails_rev integer not null default 0,
  add column if not exists emails_hash text,
  add column if not exists emails_count integer;

create or replace function public.outreach_messages_emails_touched()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- A new row never arrives with a fingerprint: one copied from another row would be for other text.
    new.emails_rev := 0;
    new.emails_hash := null;
    new.emails_count := null;
  elsif new.emails is distinct from old.emails then
    new.emails_rev := old.emails_rev + 1;
    new.emails_hash := null;
    new.emails_count := null;
  else
    -- The text is the same: whatever the statement carried for these (a whole row written back), keep what is stored.
    new.emails_rev := old.emails_rev;
    new.emails_hash := old.emails_hash;
    new.emails_count := old.emails_count;
  end if;
  return new;
end;
$$;

drop trigger if exists outreach_messages_emails_inserted on public.outreach_messages;
create trigger outreach_messages_emails_inserted
  before insert on public.outreach_messages
  for each row execute function public.outreach_messages_emails_touched();

-- Only statements that name the emails: the many small updates (sent, opened, checked) don't run it.
drop trigger if exists outreach_messages_emails_changed on public.outreach_messages;
create trigger outreach_messages_emails_changed
  before update of emails on public.outreach_messages
  for each row execute function public.outreach_messages_emails_touched();

-- Stores fingerprints the app worked out: [{ "id", "rev", "hash", "count" }]. A row whose emails
-- changed since the app read them (another rev), or that already has one, is left alone.
-- Returns how many rows were set.
create or replace function public.set_email_fingerprints(p_rows jsonb)
returns integer
language sql
security invoker
set search_path = ''
as $$
  with input as (
    select * from jsonb_to_recordset(p_rows) as r(id uuid, rev integer, hash text, count integer)
  ),
  done as (
    update public.outreach_messages m
       set emails_hash = i.hash, emails_count = i.count
      from input i
     where m.id = i.id and m.emails_rev = i.rev and m.emails_hash is null
       and i.hash is not null and i.count is not null
    returning 1
  )
  select count(*)::integer from done;
$$;

-- A client's contacts without the email text, in the order the app reads them. Every other column,
-- including ones added later. Paged: the API returns at most 1000 rows a call.
create or replace function public.outreach_messages_slim(p_client uuid, p_offset integer default 0, p_limit integer default 1000)
returns setof jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select to_jsonb(m) - 'emails'
    from public.outreach_messages m
   where m.client_id = p_client
   order by m.tier asc, m.fund_name asc, m.position asc, m.id asc
   offset greatest(p_offset, 0)
   limit least(greatest(p_limit, 0), 1000);
$$;

-- The app's server key only, like the table itself.
revoke all on function public.set_email_fingerprints(jsonb) from public, anon, authenticated;
revoke all on function public.outreach_messages_slim(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.set_email_fingerprints(jsonb) to service_role;
grant execute on function public.outreach_messages_slim(uuid, integer, integer) to service_role;
