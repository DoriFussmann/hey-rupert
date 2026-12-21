-- The Funds Database publish: the derived-fields recompute in pieces.
-- fdb_recompute_derived does every derived value in one statement; filling a
-- new derived column for every firm (11,140 values on 20 Dec 2026) runs past
-- the API's 8-second statement timeout, and each retry starts over. This adds
-- fdb_recompute_derived_piece: the same work, at most p_limit values per call,
-- each call its own statement. lib/fdb/publish.ts calls it until a call writes
-- fewer than p_limit. Additive: the original function is kept as it is.
--
-- Rollback: drop function if exists public.fdb_recompute_derived_piece(date, text, integer);

create or replace function public.fdb_recompute_derived_piece(p_build date, p_version text, p_limit integer)
returns jsonb language plpgsql as $$
declare
  rec record;
  counts jsonb := '{}'::jsonb;
  key_col text;
begin
  perform public.fdb_context(p_version, null, 'derived', 'publish');
  -- Name copies on linking tables follow their ID (Guide 8.6 step 2); cheap, idempotent.
  update public.fdb_round_investors i set firm_name = f.firm_name from public.fdb_firms f where f.firm_id = i.firm_id and i.firm_name <> f.firm_name;
  update public.fdb_rounds r set company_name = c.company_name from public.fdb_companies c where c.company_id = r.company_id and r.company_name <> c.company_name;
  update public.fdb_round_investors i set company_name = r.company_name from public.fdb_rounds r where r.round_id = i.round_id and i.company_name is distinct from r.company_name;
  update public.fdb_firm_similarity s set firm_a = f.firm_name from public.fdb_firms f where f.firm_id = s.firm_id_a and s.firm_a is distinct from f.firm_name;
  update public.fdb_firm_similarity s set firm_b = f.firm_name from public.fdb_firms f where f.firm_id = s.firm_id_b and s.firm_b is distinct from f.firm_name;
  update public.fdb_client_comparables cc set company = c.company_name from public.fdb_companies c where c.company_id = cc.company_id and cc.company is distinct from c.company_name;
  for rec in select * from public.fdb_derived_diff(p_build) limit greatest(1, p_limit) loop
    key_col := case rec.tab when 'fdb_firms' then 'firm_id' when 'fdb_rounds' then 'round_id' else 'company_id' end;
    execute format('update public.%I set %I = $1 where %I = $2', rec.tab, rec.column_name, key_col)
      using rec.computed_value, rec.target_key;
    counts := jsonb_set(counts, array[rec.tab], to_jsonb(coalesce((counts ->> rec.tab)::int, 0) + 1));
  end loop;
  return counts;
end $$;

-- Only the service role may run it (as the other fdb_* functions).
revoke all on function public.fdb_recompute_derived_piece(date, text, integer) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.fdb_recompute_derived_piece(date, text, integer) to service_role;
  end if;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.fdb_recompute_derived_piece(date, text, integer) from anon, authenticated;
  end if;
end $$;
