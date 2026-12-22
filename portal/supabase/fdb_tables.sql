-- Funds Database v13 as tables (fdb_*). GENERATED from lib/fdb/tabs.ts by
-- lib/fdb/sql-gen.ts: do not edit by hand.
--
-- One table per workbook tab, one text column per workbook column (every v13
-- cell is text), plus row_order (workbook order), source, added_in,
-- first_added and last_updated on data tabs. Live matching does not read
-- these tables. Service role only: RLS on, no policies.
-- Additive. Safe to re-run. Run before supabase/fdb_functions.sql.
-- Rollback: drop the fdb_ tables (see supabase/fdb_functions.sql).

-- Tab "README".
create table if not exists public.fdb_readme (
  id bigint generated always as identity primary key,
  -- Position in the workbook; new rows go after the last.
  row_order integer not null unique,
  tab text,
  one_row_per text,
  notes text
);
alter table public.fdb_readme enable row level security;

-- Tab "Firms".
create table if not exists public.fdb_firms (
  -- Position in the workbook; new rows go after the last.
  row_order integer not null unique,
  firm_id text not null,
  firm_name text not null,
  website_domain text,
  type_of_firm text,
  region text,
  year_founded text,
  stage text,
  financing text,
  industry_self_declared text,
  vertical_self_declared text,
  geography text,
  website text,
  linkedin text,
  x_twitter text,
  hq_city text,
  hq_country text,
  business_model text,
  cheque_min_gbp text,
  cheque_max_gbp text,
  leads_rounds text,
  avg_deals_per_year text,
  last_fund_size text,
  last_fund_announced text,
  headcount text,
  activity_status text,
  fund_description text,
  portfolio_sectors text,
  notable_co_investors text,
  similar_firms text,
  fundfinder_profile text,
  fundfinder_validated text,
  website_check text,
  website_checked_on text,
  source text not null,
  notes text,
  status_note text,
  rounds_in_db text,
  companies_in_db text,
  last_deal_date text,
  deals_last_12m text,
  leads_in_db text,
  contacts text,
  changed_in text,
  deals_v11_1_text text,
  firm_match text,
  financing_type text,
  invests_in_funds text,
  sectors_from_deals text,
  verticals_from_deals text,
  mandate text,
  mandate_strength text,
  mandate_sectors text,
  -- The version in which the row entered the tables.
  added_in text not null,
  first_added timestamptz not null default now(),
  last_updated timestamptz not null default now(),
  primary key (firm_id)
);
alter table public.fdb_firms add column if not exists financing_type text;
alter table public.fdb_firms add column if not exists invests_in_funds text;
alter table public.fdb_firms add column if not exists sectors_from_deals text;
alter table public.fdb_firms add column if not exists verticals_from_deals text;
alter table public.fdb_firms add column if not exists mandate text;
alter table public.fdb_firms add column if not exists mandate_strength text;
alter table public.fdb_firms add column if not exists mandate_sectors text;
alter table public.fdb_firms enable row level security;

-- Tab "Contacts".
create table if not exists public.fdb_contacts (
  -- Position in the workbook; new rows go after the last.
  row_order integer not null unique,
  contact_id text not null,
  firm_id text not null references public.fdb_firms (firm_id),
  principal_contact text,
  office_lead_contact text,
  prefix text,
  first_name text,
  middle_initial text,
  last_name text,
  suffix text,
  title text,
  is_partner text,
  work_email text,
  work_phone text,
  office_type text,
  address_1 text,
  address_2 text,
  city text,
  state text,
  zip text,
  country text,
  phone text,
  fax text,
  email text,
  contact_linkedin text,
  email_check text,
  email_checked_on text,
  person_research text,
  firm_match text,
  source text not null,
  contact_status text,
  status_note text,
  notes text,
  changed_in text,
  firm_name_contact_row_v11_1 text,
  stage_contact_row_v11_1 text,
  website_contact_row_v11_1 text,
  -- The version in which the row entered the tables.
  added_in text not null,
  first_added timestamptz not null default now(),
  last_updated timestamptz not null default now(),
  primary key (contact_id)
);
alter table public.fdb_contacts enable row level security;

-- Tab "Companies".
create table if not exists public.fdb_companies (
  -- Position in the workbook; new rows go after the last.
  row_order integer not null unique,
  company_id text not null,
  company_name text not null,
  name_variants text,
  rounds text,
  last_round_date text,
  investors_in_db text,
  investors_named text,
  website_domain text,
  description text,
  sector text,
  vertical text,
  niche text,
  buyer text,
  business_model text,
  hq_country text,
  status text,
  source text not null,
  ai_filled text,
  -- The version in which the row entered the tables.
  added_in text not null,
  first_added timestamptz not null default now(),
  last_updated timestamptz not null default now(),
  primary key (company_id)
);
alter table public.fdb_companies add column if not exists ai_filled text;
alter table public.fdb_companies enable row level security;

-- Tab "Rounds".
create table if not exists public.fdb_rounds (
  -- Position in the workbook; new rows go after the last.
  row_order integer not null unique,
  round_id text not null,
  company_id text not null references public.fdb_companies (company_id),
  company_name text,
  date text,
  date_precision text,
  round_type text not null,
  amount text,
  currency text,
  amount_gbp text,
  investors_in_db text,
  investors_named text,
  source text not null,
  -- The version in which the row entered the tables.
  added_in text not null,
  first_added timestamptz not null default now(),
  last_updated timestamptz not null default now(),
  primary key (round_id)
);
alter table public.fdb_rounds enable row level security;

-- Tab "Round Investors".
create table if not exists public.fdb_round_investors (
  id bigint generated always as identity primary key,
  -- Position in the workbook; new rows go after the last.
  row_order integer not null unique,
  round_id text not null references public.fdb_rounds (round_id),
  company_name text,
  firm_id text references public.fdb_firms (firm_id),
  firm_name text not null,
  lead text,
  follow_on text,
  partner_contact_id text references public.fdb_contacts (contact_id),
  source text not null,
  linked_by text,
  original_v11_text text,
  note text,
  board_seat text,
  -- The version in which the row entered the tables.
  added_in text not null,
  first_added timestamptz not null default now(),
  last_updated timestamptz not null default now()
);
alter table public.fdb_round_investors add column if not exists board_seat text;
alter table public.fdb_round_investors enable row level security;

-- Tab "Firm Similarity".
create table if not exists public.fdb_firm_similarity (
  -- Position in the workbook; new rows go after the last.
  row_order integer not null unique,
  firm_id_a text not null references public.fdb_firms (firm_id),
  firm_a text,
  firm_id_b text not null references public.fdb_firms (firm_id),
  firm_b text,
  score text,
  thematic text,
  network text,
  profile text,
  computed_on text,
  source text not null default 'v13 workbook',
  -- The version in which the row entered the tables.
  added_in text not null,
  first_added timestamptz not null default now(),
  last_updated timestamptz not null default now(),
  primary key (firm_id_a, firm_id_b)
);
alter table public.fdb_firm_similarity enable row level security;

-- Tab "Clients".
create table if not exists public.fdb_clients (
  -- Position in the workbook; new rows go after the last.
  row_order integer not null unique,
  client_id text not null,
  company text,
  stage text,
  round_size text,
  hq text,
  markets text,
  sectors text,
  needs_lead text,
  exclusions text,
  source text,
  -- The version in which the row entered the tables.
  added_in text not null,
  first_added timestamptz not null default now(),
  last_updated timestamptz not null default now(),
  primary key (client_id)
);
alter table public.fdb_clients enable row level security;

-- Tab "Client Comparables".
create table if not exists public.fdb_client_comparables (
  -- Position in the workbook; new rows go after the last.
  row_order integer not null unique,
  client_id text not null references public.fdb_clients (client_id),
  client text,
  company_id text not null references public.fdb_companies (company_id),
  company text,
  tier text,
  exited text,
  why text,
  last_round text,
  last_round_date text,
  source text not null default 'v13 workbook',
  -- The version in which the row entered the tables.
  added_in text not null,
  first_added timestamptz not null default now(),
  last_updated timestamptz not null default now(),
  primary key (client_id, company_id)
);
alter table public.fdb_client_comparables enable row level security;

-- Tab "Match Log".
create table if not exists public.fdb_match_log (
  id bigint generated always as identity primary key,
  -- Position in the workbook; new rows go after the last.
  row_order integer not null unique,
  client_id text not null references public.fdb_clients (client_id),
  firm_id text not null references public.fdb_firms (firm_id),
  rank text,
  band text,
  list text,
  score text,
  thesis text,
  evidence text,
  lookalike text,
  network text,
  activity text,
  role_fit text,
  conflict text,
  reason text,
  run_date text,
  source text not null default 'v13 workbook',
  -- The version in which the row entered the tables.
  added_in text not null,
  first_added timestamptz not null default now(),
  last_updated timestamptz not null default now()
);
alter table public.fdb_match_log enable row level security;

-- Tab "Outcomes".
create table if not exists public.fdb_outcomes (
  id bigint generated always as identity primary key,
  -- Position in the workbook; new rows go after the last.
  row_order integer not null unique,
  client_id text not null references public.fdb_clients (client_id),
  firm_id text not null references public.fdb_firms (firm_id),
  status text,
  date text,
  note text,
  source text not null default 'v13 workbook',
  -- The version in which the row entered the tables.
  added_in text not null,
  first_added timestamptz not null default now(),
  last_updated timestamptz not null default now()
);
alter table public.fdb_outcomes enable row level security;

-- Tab "Changelog".
create table if not exists public.fdb_changelog (
  -- Position in the workbook; new rows go after the last.
  row_order integer not null unique,
  version text not null,
  date text,
  kind text,
  what text,
  rows_firms text,
  rows_contacts text,
  rows_companies text,
  rows_rounds text,
  rows_round_investors text,
  primary key (version)
);
alter table public.fdb_changelog enable row level security;

create index if not exists fdb_firms_domain on public.fdb_firms (website_domain);
create index if not exists fdb_firms_name on public.fdb_firms (lower(firm_name));
create index if not exists fdb_contacts_firm on public.fdb_contacts (firm_id);
create index if not exists fdb_contacts_email on public.fdb_contacts (lower(work_email));
create index if not exists fdb_companies_name on public.fdb_companies (lower(company_name));
create index if not exists fdb_companies_domain on public.fdb_companies (website_domain);
create index if not exists fdb_rounds_company on public.fdb_rounds (company_id);
create index if not exists fdb_round_investors_round on public.fdb_round_investors (round_id);
create index if not exists fdb_round_investors_firm on public.fdb_round_investors (firm_id);
-- One row per round per investor: by FirmID, or by name for a name-only investor.
create unique index if not exists fdb_round_investors_one_firm on public.fdb_round_investors (round_id, firm_id) where firm_id is not null;
create unique index if not exists fdb_round_investors_one_name on public.fdb_round_investors (round_id, lower(firm_name)) where firm_id is null;
create index if not exists fdb_firm_similarity_b on public.fdb_firm_similarity (firm_id_b);
create index if not exists fdb_match_log_client on public.fdb_match_log (client_id, firm_id);
create index if not exists fdb_outcomes_client on public.fdb_outcomes (client_id, firm_id);
