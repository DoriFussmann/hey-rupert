-- Mandate Match (22 Dec 2026): what production needs BEFORE the deploy of PR #398.
-- Additive: three empty columns on fdb_firms, one new function, and the two
-- functions the change touches (fdb_apply_batch: the merge rule for the mandate
-- fields; fdb_search_firms: the mandate filter). Taken from fdb_tables.sql and
-- fdb_functions.sql, which stay the source: re-running those two files does the same.
-- Safe to run twice.
--
-- Rollback: drop function public.fdb_firms_with_mandate(text[]); re-create
-- fdb_apply_batch and fdb_search_firms from the previous fdb_functions.sql;
-- alter table public.fdb_firms drop column mandate, drop column mandate_strength, drop column mandate_sectors.

alter table public.fdb_firms add column if not exists mandate text;

alter table public.fdb_firms add column if not exists mandate_strength text;

alter table public.fdb_firms add column if not exists mandate_sectors text;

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
  merged integer := 0;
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

    -- A round date must be a real date with its precision.
    if s.tab = 'fdb_rounds' and s."values" ? 'date' and s."values" ->> 'date' is not null
      and (public.fdb_safe_date(s."values" ->> 'date') is null or coalesce(s."values" ->> 'date_precision', '') not in ('Day', 'Month', 'Year')) then
      update public.fdb_staged set status = 'skipped', outcome = 'Not a real date: ' || (s."values" ->> 'date') where id = s.id;
      skipped := skipped + 1;
      notes := notes || to_jsonb('Skipped: ' || (s."values" ->> 'date') || ' is not a real date');
      continue;
    end if;
    -- A partner that is not a contact is left out, not refused.
    if s.tab = 'fdb_round_investors' and s."values" ->> 'partner_contact_id' is not null
      and not exists (select 1 from public.fdb_contacts where contact_id = s."values" ->> 'partner_contact_id') then
      s."values" := s."values" - 'partner_contact_id';
      notes := notes || to_jsonb('Partner ContactID not found, left empty');
    end if;
    -- A parent that is not there (its batch was discarded): the row is skipped, with the reason.
    if s.action = 'insert' and (
      (s.tab = 'fdb_contacts' and not exists (select 1 from public.fdb_firms where firm_id = s."values" ->> 'firm_id'))
      or (s.tab = 'fdb_rounds' and not exists (select 1 from public.fdb_companies where company_id = s."values" ->> 'company_id'))
      or (s.tab = 'fdb_round_investors' and (not exists (select 1 from public.fdb_rounds where round_id = s."values" ->> 'round_id')
        or (s."values" ->> 'firm_id' is not null and not exists (select 1 from public.fdb_firms where firm_id = s."values" ->> 'firm_id'))))) then
      update public.fdb_staged set status = 'skipped', outcome = 'Its firm, company or round is not in the database' where id = s.id;
      skipped := skipped + 1;
      notes := notes || to_jsonb('Skipped a ' || s.tab || ' row: its firm, company or round is not in the database');
      continue;
    end if;
    if s.action = 'link' and not exists (select 1 from public.fdb_firms where firm_id = s."values" ->> 'firm_id') then
      update public.fdb_staged set status = 'skipped', outcome = 'Firm not in the database' where id = s.id;
      skipped := skipped + 1;
      continue;
    end if;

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
        -- The firm is in the round already as a name-only row of the same name: that row is linked instead.
        if not exists_row and s."values" ->> 'firm_id' is not null then
          select r.id into ri from public.fdb_round_investors r
          where r.round_id = s."values" ->> 'round_id' and r.firm_id is null and lower(r.firm_name) = lower(s."values" ->> 'firm_name') limit 1;
          if ri.id is not null then
            perform public.fdb_set_value('fdb_round_investors', 'id', ri.id::text, 'firm_id', s."values" ->> 'firm_id', p_version, p_batch, 'link', p_by);
            perform public.fdb_set_value('fdb_round_investors', 'id', ri.id::text, 'linked_by', 'Linked on add', p_version, p_batch, 'link', p_by);
            exists_row := true;
          end if;
        end if;
        if exists_row then
          -- Already there: only upgrade Lead / Follow-on.
          for ri in select r.id, r.lead, r.follow_on, r.board_seat from public.fdb_round_investors r where r.round_id = s."values" ->> 'round_id'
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
            if s."values" ->> 'board_seat' = 'Yes' and ri.board_seat is null then
              perform public.fdb_set_value('fdb_round_investors', 'id', ri.id::text, 'board_seat', 'Yes', p_version, p_batch, 'fill', p_by);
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
        elsif s.mode = 'append' then
          if not (lower(val) = any (select lower(trim(v)) from unnest(string_to_array(cur, ';')) v)) then
            perform public.fdb_set_value(s.tab, key_col, s.target_key, col, cur || '; ' || val, p_version, p_batch, 'append', p_by);
            filled := filled + 1;
          end if;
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
      for ri in select id, round_id, lead, follow_on, board_seat, partner_contact_id, note, original_v11_text, firm_name
        from public.fdb_round_investors where firm_id = s.target_key loop
        if exists (select 1 from public.fdb_round_investors where round_id = ri.round_id and firm_id = survivor) then
          -- The survivor's row keeps what the removed row knew: lead, follow-on, partner, and a note with its text.
          perform public.fdb_context(p_version, p_batch, 'merge', p_by);
          update public.fdb_round_investors set
            lead = case when ri.lead = 'Yes' then 'Yes' else lead end,
            follow_on = coalesce(follow_on, ri.follow_on),
            board_seat = case when ri.board_seat = 'Yes' then 'Yes' else board_seat end,
            partner_contact_id = coalesce(partner_contact_id, ri.partner_contact_id),
            note = nullif(concat_ws('; ', note, ri.note,
              'Merged from ' || ri.firm_name || coalesce(' (v11 text: ' || ri.original_v11_text || ')', '')), '')
          where round_id = ri.round_id and firm_id = survivor;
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
            'companies_in_db', 'last_deal_date', 'deals_last_12m', 'leads_in_db', 'contacts', 'changed_in', 'status_note', 'activity_status',
            'financing_type', 'invests_in_funds', 'sectors_from_deals', 'verticals_from_deals') loop
        val := public.fdb_val('fdb_firms', 'firm_id', s.target_key, col);
        cur := public.fdb_val('fdb_firms', 'firm_id', survivor, col);
        -- Mandate, its strength and its sectors are one unit: the survivor takes the other
        -- row's strength and sectors only with its mandate, never beside a mandate of its own.
        if col in ('mandate_strength', 'mandate_sectors')
          and coalesce(public.fdb_val('fdb_firms', 'firm_id', survivor, 'mandate'), '') <> ''
          and public.fdb_val('fdb_firms', 'firm_id', survivor, 'mandate')
            is distinct from public.fdb_val('fdb_firms', 'firm_id', s.target_key, 'mandate') then
          continue;
        end if;
        if val is not null and val <> '' and (cur is null or cur = '') then
          perform public.fdb_set_value('fdb_firms', 'firm_id', survivor, col, val, p_version, p_batch, 'merge fill', p_by);
          filled := filled + 1;
        end if;
      end loop;
      -- The merged-away firm stays, marked.
      perform public.fdb_set_value('fdb_firms', 'firm_id', s.target_key, 'activity_status', 'inactive', p_version, p_batch, 'merge', p_by);
      perform public.fdb_set_value('fdb_firms', 'firm_id', s.target_key, 'status_note', 'Merged into ' || survivor, p_version, p_batch, 'merge', p_by);
      update public.fdb_staged set status = 'applied', outcome = 'Merged into ' || survivor where id = s.id;
      merged := merged + 1;
      continue;
    end if;
  end loop;

  update public.fdb_batches set status = 'published', published_version = p_version,
    result = jsonb_build_object('inserted', inserted, 'filled', filled, 'set', set_count, 'conflicts', conflicts, 'skipped', skipped, 'merged', merged, 'notes', notes)
  where id = p_batch;
  return jsonb_build_object('inserted', inserted, 'filled', filled, 'set', set_count, 'conflicts', conflicts, 'skipped', skipped, 'merged', merged, 'notes', notes);
end $$;

create or replace function public.fdb_search_firms(p_query text, p_filters jsonb, p_limit integer, p_offset integer)
returns jsonb language sql stable as $$
  with q as (select nullif(lower(trim(coalesce(p_query, ''))), '') as q),
  hits as (
    select f.*, (select count(*) from public.fdb_contacts c where c.firm_id = f.firm_id) as n_contacts
    from public.fdb_firms f, q
    where (q.q is null or lower(f.firm_name) like '%' || q.q || '%' or f.website_domain like '%' || q.q || '%' or lower(f.firm_id) = q.q)
      and (p_filters ->> 'type' is null or f.type_of_firm = p_filters ->> 'type')
      and (p_filters ->> 'region' is null or f.region = p_filters ->> 'region')
      and (p_filters ->> 'hqCountry' is null or f.hq_country = p_filters ->> 'hqCountry')
      and (p_filters ->> 'source' is null or f.source = p_filters ->> 'source')
      and (p_filters ->> 'stage' is null or ('; ' || f.stage || ';') like '%; ' || (p_filters ->> 'stage') || ';%')
      and (p_filters ->> 'industry' is null or ('; ' || f.industry_self_declared || ';') like '%; ' || (p_filters ->> 'industry') || ';%')
      and (p_filters ->> 'websiteCheck' is null or split_part(f.website_check, ':', 1) = p_filters ->> 'websiteCheck')
      and (p_filters ->> 'financingType' is null or f.financing_type = p_filters ->> 'financingType')
      -- Mandate Match: 'any' = every firm with a mandate; otherwise one value of the list.
      and (p_filters ->> 'mandate' is null or (p_filters ->> 'mandate' = 'any' and coalesce(f.mandate, '') <> '')
        or ('; ' || f.mandate || ';') like '%; ' || (p_filters ->> 'mandate') || ';%')
      -- The Needs Contacts queue: no usable contact (an email and no Contact Status), not merged away or inactive.
      and (p_filters ->> 'needsContacts' is null or (coalesce(f.activity_status, '') <> 'inactive'
        and not exists (select 1 from public.fdb_contacts c where c.firm_id = f.firm_id and c.contact_status is null and c.work_email is not null)))
      and (p_filters ->> 'deals' is null or (p_filters ->> 'deals' = 'yes') = (f.rounds_in_db is not null))
  ),
  filtered as (
    select * from hits where p_filters ->> 'contacts' is null or (p_filters ->> 'contacts' = 'yes') = (n_contacts > 0)
  )
  select jsonb_build_object(
    'total', (select count(*) from filtered),
    'rows', coalesce((select jsonb_agg(jsonb_build_object('id', firm_id, 'name', firm_name, 'domain', website_domain, 'type', type_of_firm,
        'hq', concat_ws(', ', hq_city, hq_country), 'stage', stage, 'contacts', n_contacts, 'rounds', coalesce(rounds_in_db, '0'),
        'lastDeal', last_deal_date, 'statusNote', status_note, 'activity', activity_status, 'financingType', financing_type,
        'source', source) order by exact desc, firm_name)
      from (select filtered.*, (lower(firm_name) = (select q from q)) as exact from filtered
        order by exact desc, firm_name limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0)) page), '[]'::jsonb))
$$;

create or replace function public.fdb_firms_with_mandate(p_mandates text[]) returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(f.firm_id order by f.firm_id), '[]'::jsonb)
  from public.fdb_firms f
  where coalesce(f.mandate, '') <> ''
    and coalesce(f.status_note, '') not like 'Merged into %'
    and coalesce(f.activity_status, '') <> 'inactive'
    and exists (select 1 from unnest(string_to_array(f.mandate, ';')) m
      where lower(btrim(m)) in (select lower(btrim(w)) from unnest(p_mandates) w))
$$;

revoke all on function public.fdb_firms_with_mandate(text[]) from public;
revoke all on function public.fdb_firms_with_mandate(text[]) from anon, authenticated;
grant execute on function public.fdb_firms_with_mandate(text[]) to service_role;
