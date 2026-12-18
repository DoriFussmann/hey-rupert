-- Co-investors on recorded investments: the other investors found in the same
-- round of the same company (Matching → Step 2/3 research), whether or not they
-- are in the Fund Database. Additive. Safe to re-run. Production already has it.
alter table public.fund_investments add column if not exists co_investors text[] not null default '{}';
