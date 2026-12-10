-- Rey Credit -- short-term loans: one payment after a number of days (1 to 31) instead of monthly instalments.
-- Run ONCE in the Supabase SQL Editor. Safe to run again. It only ADDS a column; existing loans are not changed
-- (empty term_days = a normal monthly loan, exactly as before).

alter table loans add column if not exists term_days integer;

do $$ begin
  alter table loans add constraint loans_term_days_range check (term_days is null or (term_days between 1 and 31 and terms = 1)) not valid;
exception when duplicate_object then null; end $$;

-- Last statement = the result you will see. Expect: term_days_column = 1, short_term_loans = 0 (until you add one).
select
  (select count(*) from information_schema.columns where table_name = 'loans' and column_name = 'term_days') as term_days_column,
  (select count(*) from loans where term_days is not null) as short_term_loans;
