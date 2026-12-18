-- Funds Database v13 in the portal: loads, staging, review, versions, and the
-- functions the portal calls. Run AFTER supabase/fdb_tables.sql.
--
-- Nothing here reads or writes the tables live matching uses (fund_db_versions,
-- fund_investments, added_funds, match_*, outreach_*). Every function is
-- security invoker and only the service role may execute it.
--
-- Rules carried by the database itself:
-- * Never delete: deleting from an fdb_ data table is refused, except a
--   duplicate round-investor row during a firm merge (logged).
-- * Audit columns are frozen: an update that changes one is refused.
-- * last_updated is set on every update; added_in and first_added never change.
-- * Every change applied by a publish is written to fdb_change_log.
--
-- Additive. Safe to re-run.
-- Rollback (drops everything of this feature, data included):
--   drop table if exists public.fdb_change_log, public.fdb_conflicts, public.fdb_staged,
--     public.fdb_batches, public.fdb_loads, public.fdb_versions, public.fdb_id_counters,
--     public.fdb_outcomes, public.fdb_match_log, public.fdb_client_comparables,
--     public.fdb_clients, public.fdb_firm_similarity, public.fdb_round_investors,
--     public.fdb_rounds, public.fdb_companies, public.fdb_contacts, public.fdb_firms,
--     public.fdb_readme, public.fdb_changelog cascade;
--   drop function if exists public.fdb_load_rows, public.fdb_export_chunk, public.fdb_counts,
--     public.fdb_integrity, public.fdb_recompute_derived, public.fdb_next_id,
--     public.fdb_sync_counters, public.fdb_apply_batch, public.fdb_resolve_conflict,
--     public.fdb_similarity_write, public.fdb_publish_begin, public.fdb_publish_finish, public.fdb_table_ok,
--     public.fdb_touch, public.fdb_guard_audit, public.fdb_guard_delete, public.fdb_val,
--     public.fdb_set_value, public.fdb_derived_diff cascade;

-- ---------------------------------------------------------------------------
-- Bookkeeping tables

-- One row per database version held in the tables: the v13 load, then each publish.
create table if not exists public.fdb_versions (
  version text primary key check (version ~ '^[0-9]+\.[0-9]+$'),
  seq integer not null unique,
  kind text not null check (kind in ('Load', 'Major', 'Minor')),
  status text not null default 'publishing' check (status in ('publishing', 'published', 'failed')),
  -- The date derived fields (Deals Last 12m) are computed against.
  build_date date not null default current_date,
  what text not null default '',
  -- { tab: rows } after the version.
  counts jsonb not null default '{}'::jsonb,
  -- { integrity: …, applied: …, similarity: … }
  details jsonb not null default '{}'::jsonb,
  -- Storage path of the exported workbook (fund-database bucket).
  file_path text,
  created_by text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
alter table public.fdb_versions enable row level security;

-- One row per uploaded workbook (Upload v13 on Database Versions Controls).
create table if not exists public.fdb_loads (
  id uuid primary key default gen_random_uuid(),
  file_name text not null,
  -- Storage folder holding the file and its parsed pieces.
  folder text not null,
  status text not null default 'uploaded'
    check (status in ('uploaded', 'checked', 'loading', 'loaded', 'verified', 'failed', 'discarded')),
  -- { tab: { rows, pieces: [{ path, from, to }] } }
  plan jsonb not null default '{}'::jsonb,
  -- Section 9 checks on the file, and the comparison with the tables.
  checks jsonb not null default '{}'::jsonb,
  -- Pieces written: [ "Firms:0", … ]
  progress jsonb not null default '[]'::jsonb,
  -- Cell-by-cell comparison of the tables with the file after loading.
  verify jsonb,
  error text,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.fdb_loads enable row level security;

-- A set of staged changes made together (one form in the portal, one AI fill,
-- one client run). Published as a whole.
create table if not exists public.fdb_batches (
  id uuid primary key default gen_random_uuid(),
  -- add_firm, add_contact, add_deal, edit, merge, link, ai_fill, client_run, import
  kind text not null,
  title text not null,
  -- Written to Source on new rows.
  source text not null,
  -- Rupert client the batch was found for (clients.id or a ClientID), when any.
  client_ref text,
  status text not null default 'staged' check (status in ('staged', 'published', 'discarded')),
  published_version text references public.fdb_versions (version),
  -- What the publish did: { inserted, filled, conflicts, skipped, notes }.
  result jsonb,
  created_by text,
  created_at timestamptz not null default now()
);
alter table public.fdb_batches enable row level security;
create index if not exists fdb_batches_status on public.fdb_batches (status, created_at);

-- The staged rows of a batch, applied in seq order.
--   action insert: a new row; values hold its columns (key included).
--   action update: values hold columns for the row named by target_key.
--     mode 'fill' (default): empty fields are filled, a different value goes to review.
--     mode 'set': a person's edit of that field in the portal; it wins and is logged.
--   action link: a name-only round-investor row (target_key = its id) gets values.firm_id.
--   action merge: firm target_key is merged into values.survivor.
create table if not exists public.fdb_staged (
  id bigint generated always as identity primary key,
  batch_id uuid not null references public.fdb_batches (id),
  seq integer not null,
  tab text not null check (tab in ('fdb_firms', 'fdb_contacts', 'fdb_companies', 'fdb_rounds', 'fdb_round_investors',
    'fdb_clients', 'fdb_client_comparables', 'fdb_match_log', 'fdb_outcomes')),
  action text not null check (action in ('insert', 'update', 'link', 'merge')),
  mode text not null default 'fill' check (mode in ('fill', 'set')),
  target_key text,
  "values" jsonb not null default '{}'::jsonb,
  -- Why the value is proposed (AI source, the person's note, …).
  note text,
  status text not null default 'staged' check (status in ('staged', 'applied', 'skipped', 'discarded')),
  outcome text,
  created_at timestamptz not null default now(),
  unique (batch_id, seq)
);
alter table public.fdb_staged enable row level security;
create index if not exists fdb_staged_batch on public.fdb_staged (batch_id, seq);

-- Values a publish did not write because the field already held a different one.
create table if not exists public.fdb_conflicts (
  id bigint generated always as identity primary key,
  batch_id uuid references public.fdb_batches (id),
  staged_id bigint references public.fdb_staged (id),
  version text,
  tab text not null,
  target_key text not null,
  column_name text not null,
  current_value text,
  proposed_value text,
  source text,
  note text,
  -- open: to review. kept: the current value stays. replaced: the proposed value was written.
  status text not null default 'open' check (status in ('open', 'kept', 'replaced')),
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.fdb_conflicts enable row level security;
create index if not exists fdb_conflicts_open on public.fdb_conflicts (status, created_at);

-- Every value a publish or a review wrote: never overwrite silently.
create table if not exists public.fdb_change_log (
  id bigint generated always as identity primary key,
  version text,
  batch_id uuid,
  tab text not null,
  target_key text not null,
  action text not null,
  column_name text,
  old_value text,
  new_value text,
  by_whom text,
  at timestamptz not null default now()
);
alter table public.fdb_change_log enable row level security;
create index if not exists fdb_change_log_target on public.fdb_change_log (tab, target_key);

-- Last number used per ID series. IDs are never reused.
create table if not exists public.fdb_id_counters (
  series text primary key check (series in ('F', 'P', 'C', 'R', 'CL')),
  last_number bigint not null
);
alter table public.fdb_id_counters enable row level security;

-- ---------------------------------------------------------------------------
-- Guards

create or replace function public.fdb_touch() returns trigger language plpgsql as $$
begin
  new.last_updated := now();
  new.first_added := old.first_added;
  new.added_in := old.added_in;
  return new;
end $$;

-- Columns frozen per table: TG_ARGV holds their names.
create or replace function public.fdb_guard_audit() returns trigger language plpgsql as $$
declare
  col text;
  before_value text;
  after_value text;
begin
  foreach col in array TG_ARGV loop
    execute format('select ($1).%I::text, ($2).%I::text', col, col) into before_value, after_value using old, new;
    if before_value is distinct from after_value then
      raise exception 'fdb: % is an audit column and is read only', col;
    end if;
  end loop;
  return new;
end $$;

create or replace function public.fdb_guard_delete() returns trigger language plpgsql as $$
begin
  if TG_TABLE_NAME = 'fdb_round_investors' and current_setting('fdb.allow_merge_delete', true) = 'on' then
    return old;
  end if;
  raise exception 'fdb: rows are never deleted from % (mark them instead)', TG_TABLE_NAME;
end $$;

do $$
declare
  t text;
begin
  foreach t in array array['fdb_firms', 'fdb_contacts', 'fdb_companies', 'fdb_rounds', 'fdb_round_investors',
    'fdb_firm_similarity', 'fdb_clients', 'fdb_client_comparables', 'fdb_match_log', 'fdb_outcomes'] loop
    execute format('drop trigger if exists fdb_touch on public.%I', t);
    execute format('create trigger fdb_touch before update on public.%I for each row execute function public.fdb_touch()', t);
  end loop;
  -- Firm Similarity is regenerated, so its rows may be replaced; every other table keeps its rows.
  foreach t in array array['fdb_firms', 'fdb_contacts', 'fdb_companies', 'fdb_rounds', 'fdb_round_investors',
    'fdb_clients', 'fdb_client_comparables', 'fdb_match_log', 'fdb_outcomes', 'fdb_readme', 'fdb_changelog',
    'fdb_change_log', 'fdb_versions'] loop
    execute format('drop trigger if exists fdb_no_delete on public.%I', t);
    execute format('create trigger fdb_no_delete before delete on public.%I for each row execute function public.fdb_guard_delete()', t);
  end loop;
end $$;

drop trigger if exists fdb_audit on public.fdb_firms;
create trigger fdb_audit before update on public.fdb_firms for each row
  execute function public.fdb_guard_audit('deals_v11_1_text', 'firm_match');
drop trigger if exists fdb_audit on public.fdb_contacts;
create trigger fdb_audit before update on public.fdb_contacts for each row
  execute function public.fdb_guard_audit('firm_match', 'firm_name_contact_row_v11_1', 'stage_contact_row_v11_1', 'website_contact_row_v11_1');
drop trigger if exists fdb_audit on public.fdb_round_investors;
create trigger fdb_audit before update on public.fdb_round_investors for each row
  execute function public.fdb_guard_audit('original_v11_text');

-- ---------------------------------------------------------------------------
-- Allowed tables (every dynamic statement checks against this list).

create or replace function public.fdb_table_ok(p_table text) returns boolean language sql immutable as $$
  select p_table = any (array['fdb_readme', 'fdb_firms', 'fdb_contacts', 'fdb_companies', 'fdb_rounds',
    'fdb_round_investors', 'fdb_firm_similarity', 'fdb_clients', 'fdb_client_comparables', 'fdb_match_log',
    'fdb_outcomes', 'fdb_changelog'])
$$;

-- ---------------------------------------------------------------------------
-- Load: rows of one table as [{ column: text }], row_order included.
-- Re-sending a piece inserts nothing twice (row_order is unique), so a load
-- can resume after a timeout. Returns the number of rows inserted.
create or replace function public.fdb_load_rows(p_table text, p_rows jsonb)
returns integer language plpgsql as $$
declare
  cols text;
  inserted integer;
begin
  if not public.fdb_table_ok(p_table) then raise exception 'fdb: unknown table %', p_table; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then return 0; end if;
  select string_agg(format('%I', key), ', ') into cols
  from jsonb_object_keys(p_rows -> 0) as key;
  -- Every key must be a column of the table.
  if exists (
    select 1 from jsonb_object_keys(p_rows -> 0) as key
    where not exists (select 1 from information_schema.columns c
      where c.table_schema = 'public' and c.table_name = p_table and c.column_name = key)
  ) then
    raise exception 'fdb: piece has a column % does not have', p_table;
  end if;
  execute format(
    'insert into public.%I (%s) select %s from jsonb_populate_recordset(null::public.%I, $1) on conflict (row_order) do nothing',
    p_table, cols, cols, p_table) using p_rows;
  get diagnostics inserted = row_count;
  return inserted;
end $$;

-- Export: rows after p_after (row_order), as arrays aligned to p_columns.
create or replace function public.fdb_export_chunk(p_table text, p_columns text[], p_after integer, p_limit integer)
returns jsonb language plpgsql stable as $$
declare
  list text;
  result jsonb;
begin
  if not public.fdb_table_ok(p_table) then raise exception 'fdb: unknown table %', p_table; end if;
  select string_agg(
    case
      when c.data_type = 'timestamp with time zone' then format('to_char(%I at time zone ''UTC'', ''YYYY-MM-DD'')', c.column_name)
      else format('%I::text', c.column_name)
    end, ', ' order by o.n)
  into list
  from unnest(p_columns) with ordinality as o(name, n)
  join information_schema.columns c on c.table_schema = 'public' and c.table_name = p_table and c.column_name = o.name;
  if list is null or array_length(p_columns, 1) <> (select count(*) from information_schema.columns c
      where c.table_schema = 'public' and c.table_name = p_table and c.column_name = any (p_columns)) then
    raise exception 'fdb: unknown column for %', p_table;
  end if;
  execute format(
    'select jsonb_build_object(''rows'', coalesce(jsonb_agg(jsonb_build_array(%s) order by row_order), ''[]''::jsonb), ''last'', max(row_order))
       from (select * from public.%I where row_order > $1 order by row_order limit $2) t',
    list, p_table) using p_after, least(greatest(p_limit, 1), 20000) into result;
  return result;
end $$;

create or replace function public.fdb_counts() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'README', (select count(*) from public.fdb_readme),
    'Firms', (select count(*) from public.fdb_firms),
    'Contacts', (select count(*) from public.fdb_contacts),
    'Companies', (select count(*) from public.fdb_companies),
    'Rounds', (select count(*) from public.fdb_rounds),
    'Round Investors', (select count(*) from public.fdb_round_investors),
    'Firm Similarity', (select count(*) from public.fdb_firm_similarity),
    'Clients', (select count(*) from public.fdb_clients),
    'Client Comparables', (select count(*) from public.fdb_client_comparables),
    'Match Log', (select count(*) from public.fdb_match_log),
    'Outcomes', (select count(*) from public.fdb_outcomes),
    'Changelog', (select count(*) from public.fdb_changelog))
$$;

-- ---------------------------------------------------------------------------
-- Derived fields (Guide 5.1, 5.3, 5.4). Counts are text; a firm's round
-- counts are blank for 0, Contacts and the Companies / Rounds counts show 0.
-- Deals Last 12m: rounds dated after (build date − 1 year), up to the build date.

create or replace function public.fdb_derived_diff(p_build date)
returns table (tab text, target_key text, column_name text, current_value text, computed_value text)
language sql stable as $$
  with rnd as (
    select r.round_id, r.company_id, r.date,
      case when r.date ~ '^\d{4}-\d{2}-\d{2}$' then r.date::date end as d
    from public.fdb_rounds r
  ),
  firm_rounds as (
    select distinct ri.firm_id, ri.round_id from public.fdb_round_investors ri where ri.firm_id is not null
  ),
  firm_calc as (
    select f.firm_id,
      nullif(count(distinct fr.round_id), 0)::text as rounds_in_db,
      nullif(count(distinct rnd.company_id), 0)::text as companies_in_db,
      max(rnd.date) as last_deal_date,
      nullif(count(distinct fr.round_id) filter (where rnd.d > (p_build - interval '1 year') and rnd.d <= p_build), 0)::text as deals_last_12m,
      nullif((select count(distinct l.round_id) from public.fdb_round_investors l
        where l.firm_id = f.firm_id and l.lead = 'Yes'), 0)::text as leads_in_db,
      (select count(*) from public.fdb_contacts c where c.firm_id = f.firm_id)::text as contacts
    from public.fdb_firms f
    left join firm_rounds fr on fr.firm_id = f.firm_id
    left join rnd on rnd.round_id = fr.round_id
    group by f.firm_id
  ),
  round_calc as (
    select r.round_id,
      count(ri.id) filter (where ri.firm_id is not null)::text as investors_in_db,
      count(ri.id)::text as investors_named
    from public.fdb_rounds r left join public.fdb_round_investors ri on ri.round_id = r.round_id
    group by r.round_id
  ),
  company_calc as (
    select co.company_id,
      (select count(*) from public.fdb_rounds r where r.company_id = co.company_id)::text as rounds,
      (select max(r.date) from public.fdb_rounds r where r.company_id = co.company_id) as last_round_date,
      (select count(distinct ri.firm_id) from public.fdb_rounds r join public.fdb_round_investors ri on ri.round_id = r.round_id
        where r.company_id = co.company_id)::text as investors_in_db,
      (select count(*) from public.fdb_rounds r join public.fdb_round_investors ri on ri.round_id = r.round_id
        where r.company_id = co.company_id)::text as investors_named
    from public.fdb_companies co
  )
  select 'fdb_firms', f.firm_id, x.col, x.cur, x.calc
  from public.fdb_firms f join firm_calc c on c.firm_id = f.firm_id,
  lateral (values
    ('rounds_in_db', f.rounds_in_db, c.rounds_in_db),
    ('companies_in_db', f.companies_in_db, c.companies_in_db),
    ('last_deal_date', f.last_deal_date, c.last_deal_date),
    ('deals_last_12m', f.deals_last_12m, c.deals_last_12m),
    ('leads_in_db', f.leads_in_db, c.leads_in_db),
    ('contacts', f.contacts, c.contacts)) as x(col, cur, calc)
  where x.cur is distinct from x.calc
  union all
  select 'fdb_rounds', r.round_id, x.col, x.cur, x.calc
  from public.fdb_rounds r join round_calc c on c.round_id = r.round_id,
  lateral (values ('investors_in_db', r.investors_in_db, c.investors_in_db),
    ('investors_named', r.investors_named, c.investors_named)) as x(col, cur, calc)
  where x.cur is distinct from x.calc
  union all
  select 'fdb_companies', co.company_id, x.col, x.cur, x.calc
  from public.fdb_companies co join company_calc c on c.company_id = co.company_id,
  lateral (values ('rounds', co.rounds, c.rounds), ('last_round_date', co.last_round_date, c.last_round_date),
    ('investors_in_db', co.investors_in_db, c.investors_in_db),
    ('investors_named', co.investors_named, c.investors_named)) as x(col, cur, calc)
  where x.cur is distinct from x.calc
$$;

-- Writes every derived value that differs from its recomputation; returns how many per table.
create or replace function public.fdb_recompute_derived(p_build date, p_version text default null)
returns jsonb language plpgsql as $$
declare
  rec record;
  counts jsonb := '{}'::jsonb;
  key_col text;
begin
  for rec in select * from public.fdb_derived_diff(p_build) loop
    key_col := case rec.tab when 'fdb_firms' then 'firm_id' when 'fdb_rounds' then 'round_id' else 'company_id' end;
    execute format('update public.%I set %I = $1 where %I = $2', rec.tab, rec.column_name, key_col)
      using rec.computed_value, rec.target_key;
    counts := jsonb_set(counts, array[rec.tab], to_jsonb(coalesce((counts ->> rec.tab)::int, 0) + 1));
  end loop;
  return counts;
end $$;

-- ---------------------------------------------------------------------------
-- Integrity checks (Guide section 9). Returns [{ check, expected, found, ok, sample }].

create or replace function public.fdb_integrity(p_build date) returns jsonb language plpgsql stable as $$
declare
  checks jsonb := '[]'::jsonb;
  n bigint;
  sample jsonb;
begin
  -- IDs unique in their tab: primary keys guarantee it; counted for the record.
  select count(*) into n from (select firm_id from public.fdb_firms group by 1 having count(*) > 1) d;
  checks := checks || jsonb_build_object('check', 'Every ID unique in its tab', 'expected', 0, 'found', n);

  select count(*) into n from (
    select firm_id from public.fdb_contacts where firm_id not in (select firm_id from public.fdb_firms)
    union all select firm_id from public.fdb_round_investors where firm_id is not null and firm_id not in (select firm_id from public.fdb_firms)
    union all select firm_id_a from public.fdb_firm_similarity where firm_id_a not in (select firm_id from public.fdb_firms)
    union all select firm_id_b from public.fdb_firm_similarity where firm_id_b not in (select firm_id from public.fdb_firms)) o;
  checks := checks || jsonb_build_object('check', 'Contacts, Round Investors and Firm Similarity FirmIDs exist in Firms', 'expected', 0, 'found', n);

  select count(*) into n from (
    select company_id from public.fdb_rounds where company_id not in (select company_id from public.fdb_companies)
    union all select round_id from public.fdb_round_investors where round_id not in (select round_id from public.fdb_rounds)) o;
  checks := checks || jsonb_build_object('check', 'Rounds.CompanyID in Companies; Round Investors.RoundID in Rounds', 'expected', 0, 'found', n);

  select count(*) into n from (
    select client_id from public.fdb_client_comparables where client_id not in (select client_id from public.fdb_clients)
    union all select company_id from public.fdb_client_comparables where company_id not in (select company_id from public.fdb_companies)) o;
  checks := checks || jsonb_build_object('check', 'Client Comparables IDs exist in Clients and Companies', 'expected', 0, 'found', n);

  select count(*) into n from (
    select round_id, coalesce(firm_id, 'name:' || lower(firm_name)) from public.fdb_round_investors group by 1, 2 having count(*) > 1) d;
  checks := checks || jsonb_build_object('check', 'Duplicate RoundID + FirmID (or name) in Round Investors', 'expected', 0, 'found', n);

  select count(*), coalesce(jsonb_agg(jsonb_build_array(tab, target_key, column_name, current_value, computed_value)) filter (where rn <= 10), '[]')
  into n, sample
  from (select d.*, row_number() over () as rn from public.fdb_derived_diff(p_build) d) x;
  checks := checks || jsonb_build_object('check', 'Derived fields equal their recomputation', 'expected', 0, 'found', n, 'sample', sample);

  select count(*) into n from public.fdb_rounds
  where (date is not null and (date !~ '^\d{4}-\d{2}-\d{2}$' or date_precision is null or date_precision not in ('Day', 'Month', 'Year')))
     or (date is null and date_precision is not null);
  checks := checks || jsonb_build_object('check', 'Round dates are YYYY-MM-DD with Date Precision set', 'expected', 0, 'found', n);

  select count(*) into n from public.fdb_rounds
  where date ~ '^\d{4}-\d{2}-\d{2}$' and (
    (date_precision = 'Month' and right(date, 2) <> '01') or (date_precision = 'Year' and right(date, 5) <> '01-01'));
  checks := checks || jsonb_build_object('check', 'Month dates on the 1st, Year dates on 1 Jan', 'expected', 0, 'found', n);

  return (select jsonb_agg(c || jsonb_build_object('ok', (c ->> 'found')::bigint = 0)) from jsonb_array_elements(checks) c);
end $$;

-- ---------------------------------------------------------------------------
-- IDs: next free number in a series. F##### P###### C##### R##### CL###.

create or replace function public.fdb_sync_counters() returns void language plpgsql as $$
begin
  insert into public.fdb_id_counters (series, last_number) values
    ('F', coalesce((select max(substring(firm_id from 2)::bigint) from public.fdb_firms where firm_id ~ '^F[0-9]+$'), 0)),
    ('P', coalesce((select max(substring(contact_id from 2)::bigint) from public.fdb_contacts where contact_id ~ '^P[0-9]+$'), 0)),
    ('C', coalesce((select max(substring(company_id from 2)::bigint) from public.fdb_companies where company_id ~ '^C[0-9]+$'), 0)),
    ('R', coalesce((select max(substring(round_id from 2)::bigint) from public.fdb_rounds where round_id ~ '^R[0-9]+$'), 0)),
    ('CL', coalesce((select max(substring(client_id from 3)::bigint) from public.fdb_clients where client_id ~ '^CL[0-9]+$'), 0))
  on conflict (series) do update set last_number = greatest(public.fdb_id_counters.last_number, excluded.last_number);
end $$;

create or replace function public.fdb_next_id(p_series text) returns text language plpgsql as $$
declare
  n bigint;
begin
  update public.fdb_id_counters set last_number = last_number + 1 where series = p_series returning last_number into n;
  if n is null then raise exception 'fdb: no counter for series % (run fdb_sync_counters)', p_series; end if;
  return p_series || lpad(n::text, case p_series when 'P' then 6 when 'CL' then 3 else 5 end, '0');
end $$;

-- ---------------------------------------------------------------------------
-- Applying staged changes.

-- A column's value as text, for the row named by key.
create or replace function public.fdb_val(p_table text, p_key_col text, p_key text, p_col text) returns text
language plpgsql stable as $$
declare
  v text;
begin
  execute format('select %I::text from public.%I where %I = $1', p_col, p_table, p_key_col) into v using p_key;
  return v;
end $$;

create or replace function public.fdb_set_value(p_table text, p_key_col text, p_key text, p_col text, p_value text,
  p_version text, p_batch uuid, p_action text, p_by text) returns void language plpgsql as $$
declare
  old_value text := public.fdb_val(p_table, p_key_col, p_key, p_col);
begin
  if old_value is not distinct from p_value then return; end if;
  execute format('update public.%I set %I = $1 where %I = $2', p_table, p_col, p_key_col) using p_value, p_key;
  insert into public.fdb_change_log (version, batch_id, tab, target_key, action, column_name, old_value, new_value, by_whom)
  values (p_version, p_batch, p_table, p_key, p_action, p_col, old_value, p_value, p_by);
end $$;

-- Applies one staged batch in seq order. Returns { inserted, filled, set, conflicts, skipped, notes }.
create or replace function public.fdb_apply_batch(p_batch uuid, p_version text, p_by text) returns jsonb
language plpgsql as $$
declare
  b public.fdb_batches;
  s public.fdb_staged;
  key_col text;
  key_val text;
  col text;
  val text;
  cur text;
  exists_row boolean;
  next_order integer;
  inserted integer := 0;
  filled integer := 0;
  set_count integer := 0;
  conflicts integer := 0;
  skipped integer := 0;
  notes jsonb := '[]'::jsonb;
  survivor text;
  ri record;
  cols text;
  vals jsonb;
begin
  select * into b from public.fdb_batches where id = p_batch for update;
  if b.id is null or b.status <> 'staged' then raise exception 'fdb: batch % is not staged', p_batch; end if;

  for s in select * from public.fdb_staged where batch_id = p_batch and status = 'staged' order by seq loop
    key_col := case s.tab
      when 'fdb_firms' then 'firm_id' when 'fdb_contacts' then 'contact_id' when 'fdb_companies' then 'company_id'
      when 'fdb_rounds' then 'round_id' when 'fdb_clients' then 'client_id' else 'id' end;

    if s.action = 'insert' then
      key_val := s."values" ->> key_col;
      exists_row := false;
      if key_col <> 'id' and key_val is not null then
        execute format('select exists (select 1 from public.%I where %I = $1)', s.tab, key_col) into exists_row using key_val;
      end if;
      if s.tab = 'fdb_round_investors' then
        -- One row per round per investor.
        select exists (select 1 from public.fdb_round_investors r where r.round_id = s."values" ->> 'round_id'
          and ((s."values" ->> 'firm_id' is not null and r.firm_id = s."values" ->> 'firm_id')
            or (s."values" ->> 'firm_id' is null and r.firm_id is null and lower(r.firm_name) = lower(s."values" ->> 'firm_name'))))
        into exists_row;
        if exists_row then
          -- Already there: only upgrade Lead / Follow-on.
          for ri in select r.id, r.lead, r.follow_on from public.fdb_round_investors r where r.round_id = s."values" ->> 'round_id'
            and ((s."values" ->> 'firm_id' is not null and r.firm_id = s."values" ->> 'firm_id')
              or (s."values" ->> 'firm_id' is null and r.firm_id is null and lower(r.firm_name) = lower(s."values" ->> 'firm_name'))) loop
            if s."values" ->> 'lead' = 'Yes' and ri.lead is distinct from 'Yes' then
              perform public.fdb_set_value('fdb_round_investors', 'id', ri.id::text, 'lead', 'Yes', p_version, p_batch, 'upgrade lead', p_by);
              filled := filled + 1;
            end if;
            if s."values" ->> 'follow_on' = 'Yes' and ri.follow_on is null then
              perform public.fdb_set_value('fdb_round_investors', 'id', ri.id::text, 'follow_on', 'Yes', p_version, p_batch, 'fill', p_by);
              filled := filled + 1;
            end if;
          end loop;
          update public.fdb_staged set status = 'skipped', outcome = 'Already in the round' where id = s.id;
          skipped := skipped + 1;
          continue;
        end if;
      end if;
      if exists_row then
        -- Found: treat as a fill of the existing row.
        s.action := 'update';
        s.target_key := key_val;
      else
        execute format('select coalesce(max(row_order), 0) + 1 from public.%I', s.tab) into next_order;
        vals := (s."values" - 'row_order' - 'added_in' - 'first_added' - 'last_updated' - 'id')
          || jsonb_build_object('row_order', next_order, 'added_in', p_version);
        if not (vals ? 'source') or vals ->> 'source' is null then
          vals := vals || jsonb_build_object('source', b.source);
        end if;
        select string_agg(format('%I', k), ', ') into cols from jsonb_object_keys(vals) k;
        execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1)', s.tab, cols, cols, s.tab)
          using vals;
        insert into public.fdb_change_log (version, batch_id, tab, target_key, action, new_value, by_whom)
        values (p_version, p_batch, s.tab, coalesce(key_val, s.tab || '#' || next_order), 'insert', vals::text, p_by);
        update public.fdb_staged set status = 'applied', outcome = 'Added' where id = s.id;
        inserted := inserted + 1;
        continue;
      end if;
    end if;

    if s.action = 'update' then
      execute format('select exists (select 1 from public.%I where %I::text = $1)', s.tab, key_col) into exists_row using s.target_key;
      if not exists_row then
        update public.fdb_staged set status = 'skipped', outcome = 'Row not found' where id = s.id;
        skipped := skipped + 1;
        continue;
      end if;
      for col, val in select key, value #>> '{}' from jsonb_each(s."values") loop
        if col in (key_col, 'row_order', 'added_in', 'first_added', 'last_updated', 'id') then continue; end if;
        cur := public.fdb_val(s.tab, key_col, s.target_key, col);
        if val is null or val = '' or cur is not distinct from val then continue; end if;
        if cur is null or cur = '' then
          perform public.fdb_set_value(s.tab, key_col, s.target_key, col, val, p_version, p_batch, 'fill', p_by);
          filled := filled + 1;
        elsif s.mode = 'set' then
          perform public.fdb_set_value(s.tab, key_col, s.target_key, col, val, p_version, p_batch, 'set', p_by);
          set_count := set_count + 1;
        else
          insert into public.fdb_conflicts (batch_id, staged_id, version, tab, target_key, column_name, current_value, proposed_value, source, note)
          values (p_batch, s.id, p_version, s.tab, s.target_key, col, cur, val, b.source, s.note);
          conflicts := conflicts + 1;
        end if;
      end loop;
      update public.fdb_staged set status = 'applied', outcome = 'Updated' where id = s.id;
      continue;
    end if;

    if s.action = 'link' then
      -- A name-only investor row gets its firm.
      select * into ri from public.fdb_round_investors where id = s.target_key::bigint;
      if ri.id is null or ri.firm_id is not null then
        update public.fdb_staged set status = 'skipped', outcome = 'Row not found or already linked' where id = s.id;
        skipped := skipped + 1;
        continue;
      end if;
      if exists (select 1 from public.fdb_round_investors where round_id = ri.round_id and firm_id = s."values" ->> 'firm_id') then
        perform public.fdb_set_value('fdb_round_investors', 'id', ri.id::text, 'note',
          coalesce(ri.note || '; ', '') || 'Same investor as ' || (s."values" ->> 'firm_id') || ' in this round', p_version, p_batch, 'link', p_by);
        notes := notes || to_jsonb('Round ' || ri.round_id || ': ' || (s."values" ->> 'firm_id') || ' already in the round; name-only row kept with a note');
      else
        perform public.fdb_set_value('fdb_round_investors', 'id', ri.id::text, 'firm_id', s."values" ->> 'firm_id', p_version, p_batch, 'link', p_by);
        perform public.fdb_set_value('fdb_round_investors', 'id', ri.id::text, 'linked_by', 'Linked on add', p_version, p_batch, 'link', p_by);
      end if;
      update public.fdb_staged set status = 'applied', outcome = 'Linked' where id = s.id;
      continue;
    end if;

    if s.action = 'merge' then
      survivor := s."values" ->> 'survivor';
      if survivor is null or survivor = s.target_key
        or not exists (select 1 from public.fdb_firms where firm_id = survivor)
        or not exists (select 1 from public.fdb_firms where firm_id = s.target_key) then
        update public.fdb_staged set status = 'skipped', outcome = 'Firms not found' where id = s.id;
        skipped := skipped + 1;
        continue;
      end if;
      -- Contacts move.
      for ri in select contact_id from public.fdb_contacts where firm_id = s.target_key loop
        perform public.fdb_set_value('fdb_contacts', 'contact_id', ri.contact_id, 'firm_id', survivor, p_version, p_batch, 'merge', p_by);
      end loop;
      -- Round investors move; a row is removed only where the survivor is already in that round.
      for ri in select id, round_id, lead, follow_on from public.fdb_round_investors where firm_id = s.target_key loop
        if exists (select 1 from public.fdb_round_investors where round_id = ri.round_id and firm_id = survivor) then
          if ri.lead = 'Yes' then
            update public.fdb_round_investors set lead = 'Yes' where round_id = ri.round_id and firm_id = survivor and lead is distinct from 'Yes';
          end if;
          insert into public.fdb_change_log (version, batch_id, tab, target_key, action, old_value, by_whom)
          select p_version, p_batch, 'fdb_round_investors', ri.id::text, 'merge: removed (survivor already in round)', to_jsonb(r)::text, p_by
          from public.fdb_round_investors r where r.id = ri.id;
          perform set_config('fdb.allow_merge_delete', 'on', true);
          delete from public.fdb_round_investors where id = ri.id;
          perform set_config('fdb.allow_merge_delete', 'off', true);
        else
          perform public.fdb_set_value('fdb_round_investors', 'id', ri.id::text, 'firm_id', survivor, p_version, p_batch, 'merge', p_by);
        end if;
      end loop;
      for ri in select id from public.fdb_match_log where firm_id = s.target_key loop
        perform public.fdb_set_value('fdb_match_log', 'id', ri.id::text, 'firm_id', survivor, p_version, p_batch, 'merge', p_by);
      end loop;
      for ri in select id from public.fdb_outcomes where firm_id = s.target_key loop
        perform public.fdb_set_value('fdb_outcomes', 'id', ri.id::text, 'firm_id', survivor, p_version, p_batch, 'merge', p_by);
      end loop;
      -- The survivor's empty fields filled from the other row (audit and derived columns excluded).
      for col in select c.column_name from information_schema.columns c
        where c.table_schema = 'public' and c.table_name = 'fdb_firms' and c.data_type = 'text'
          and c.column_name not in ('firm_id', 'source', 'added_in', 'deals_v11_1_text', 'firm_match', 'rounds_in_db',
            'companies_in_db', 'last_deal_date', 'deals_last_12m', 'leads_in_db', 'contacts', 'changed_in', 'status_note', 'activity_status') loop
        val := public.fdb_val('fdb_firms', 'firm_id', s.target_key, col);
        cur := public.fdb_val('fdb_firms', 'firm_id', survivor, col);
        if val is not null and val <> '' and (cur is null or cur = '') then
          perform public.fdb_set_value('fdb_firms', 'firm_id', survivor, col, val, p_version, p_batch, 'merge fill', p_by);
          filled := filled + 1;
        end if;
      end loop;
      -- The merged-away firm stays, marked.
      perform public.fdb_set_value('fdb_firms', 'firm_id', s.target_key, 'activity_status', 'inactive', p_version, p_batch, 'merge', p_by);
      perform public.fdb_set_value('fdb_firms', 'firm_id', s.target_key, 'status_note', 'Merged into ' || survivor, p_version, p_batch, 'merge', p_by);
      update public.fdb_staged set status = 'applied', outcome = 'Merged into ' || survivor where id = s.id;
      continue;
    end if;
  end loop;

  update public.fdb_batches set status = 'published', published_version = p_version,
    result = jsonb_build_object('inserted', inserted, 'filled', filled, 'set', set_count, 'conflicts', conflicts, 'skipped', skipped, 'notes', notes)
  where id = p_batch;
  return jsonb_build_object('inserted', inserted, 'filled', filled, 'set', set_count, 'conflicts', conflicts, 'skipped', skipped, 'notes', notes);
end $$;

-- Review: keep the current value, or write the proposed one (logged).
create or replace function public.fdb_resolve_conflict(p_id bigint, p_choice text, p_by text) returns void
language plpgsql as $$
declare
  c public.fdb_conflicts;
  key_col text;
begin
  select * into c from public.fdb_conflicts where id = p_id for update;
  if c.id is null or c.status <> 'open' then raise exception 'fdb: conflict % is not open', p_id; end if;
  if p_choice = 'replaced' then
    key_col := case c.tab
      when 'fdb_firms' then 'firm_id' when 'fdb_contacts' then 'contact_id' when 'fdb_companies' then 'company_id'
      when 'fdb_rounds' then 'round_id' when 'fdb_clients' then 'client_id' else 'id' end;
    perform public.fdb_set_value(c.tab, key_col, c.target_key, c.column_name, c.proposed_value, null, c.batch_id, 'review', p_by);
  elsif p_choice <> 'kept' then
    raise exception 'fdb: choice must be kept or replaced';
  end if;
  update public.fdb_conflicts set status = p_choice, decided_by = p_by, decided_at = now() where id = p_id;
end $$;

-- Firm Similarity: replaces the lists of the given firms (A side) with p_rows
-- ([{ firm_id_a, firm_a, firm_id_b, firm_b, score, thematic, network, profile, computed_on }]).
-- Firm Similarity is generated, so its rows are the one thing replaced rather than kept.
create or replace function public.fdb_similarity_write(p_firms text[], p_rows jsonb, p_version text) returns integer
language plpgsql as $$
declare
  next_order integer;
  n integer;
begin
  delete from public.fdb_firm_similarity where firm_id_a = any (p_firms);
  select coalesce(max(row_order), 0) into next_order from public.fdb_firm_similarity;
  insert into public.fdb_firm_similarity (row_order, firm_id_a, firm_a, firm_id_b, firm_b, score, thematic, network, profile,
    computed_on, source, added_in)
  select next_order + e.n::integer, r.firm_id_a, r.firm_a, r.firm_id_b, r.firm_b, r.score, r.thematic, r.network, r.profile,
    r.computed_on, 'computed', p_version
  from jsonb_array_elements(p_rows) with ordinality as e(j, n)
  cross join lateral jsonb_populate_record(null::public.fdb_firm_similarity, e.j) r;
  get diagnostics n = row_count;
  return n;
end $$;

-- ---------------------------------------------------------------------------
-- Versions. A publish: begin (row 'publishing'), apply batches, recompute,
-- check, export, finish (row 'published' + a Changelog row).

create or replace function public.fdb_publish_begin(p_version text, p_kind text, p_build date, p_by text) returns void
language plpgsql as $$
begin
  if exists (select 1 from public.fdb_versions where status = 'publishing') then
    raise exception 'fdb: a publish is already running';
  end if;
  insert into public.fdb_versions (version, seq, kind, status, build_date, created_by)
  values (p_version, coalesce((select max(seq) from public.fdb_versions), 0) + 1, p_kind, 'publishing', p_build, p_by);
end $$;

create or replace function public.fdb_publish_finish(p_version text, p_status text, p_what text, p_file text, p_details jsonb)
returns jsonb language plpgsql as $$
declare
  counts jsonb := public.fdb_counts();
  v public.fdb_versions;
begin
  select * into v from public.fdb_versions where version = p_version for update;
  if v.version is null or v.status <> 'publishing' then raise exception 'fdb: version % is not publishing', p_version; end if;
  update public.fdb_versions set status = p_status, what = p_what, file_path = p_file, details = p_details,
    counts = counts, finished_at = now()
  where version = p_version;
  if p_status = 'published' and v.kind <> 'Load' then
    insert into public.fdb_changelog (row_order, version, date, kind, what, rows_firms, rows_contacts, rows_companies, rows_rounds, rows_round_investors)
    values (coalesce((select max(row_order) from public.fdb_changelog), 0) + 1, p_version, to_char(v.build_date, 'YYYY-MM-DD'),
      case v.kind when 'Major' then 'Major (schema)' else 'Minor (merge)' end, p_what,
      counts ->> 'Firms', counts ->> 'Contacts', counts ->> 'Companies', counts ->> 'Rounds', counts ->> 'Round Investors')
    on conflict (version) do nothing;
  end if;
  return counts;
end $$;

-- ---------------------------------------------------------------------------
-- Only the service role may run these.
do $$
declare
  f text;
begin
  foreach f in array array['fdb_table_ok(text)', 'fdb_load_rows(text, jsonb)', 'fdb_export_chunk(text, text[], integer, integer)',
    'fdb_counts()', 'fdb_derived_diff(date)', 'fdb_recompute_derived(date, text)', 'fdb_integrity(date)', 'fdb_sync_counters()',
    'fdb_next_id(text)', 'fdb_val(text, text, text, text)', 'fdb_set_value(text, text, text, text, text, text, uuid, text, text)',
    'fdb_apply_batch(uuid, text, text)', 'fdb_resolve_conflict(bigint, text, text)', 'fdb_similarity_write(text[], jsonb, text)',
    'fdb_publish_begin(text, text, date, text)', 'fdb_publish_finish(text, text, text, text, jsonb)'] loop
    execute format('revoke all on function public.%s from public', f);
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant execute on function public.%s to service_role', f);
    end if;
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on function public.%s from anon, authenticated', f);
    end if;
  end loop;
end $$;
