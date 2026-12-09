-- Rey Credit -- Phase 3 migration: cash flow & expenses, and who collected each payment.
-- Run ONCE in the Supabase SQL Editor, BEFORE deploying the matching code. Safe to run again. It only ADDS things.
--
--  * cash_entries       money that is NOT a loan payment or a loan release: owner capital in, owner withdrawals, expenses, other income, other outflows.
--                       Entries are never deleted (a trigger refuses DELETE): a wrong one is VOIDED with who/when/why.
--  * payments.received_by   the signed-in admin who recorded each payment (older payments stay blank = "not recorded").
-- Loan releases and loan payments are NOT copied here: they are read from loans and payments, so they can never disagree.

create table if not exists cash_entries (
  id          bigint generated always as identity primary key,
  entry_date  date not null,
  kind        text not null check (kind in ('capital_in','owner_withdrawal','expense','other_income','other_outflow')),
  category    text not null default '',
  description text not null default '',
  amount      numeric(14,2) not null check (amount > 0),
  reference   text not null default '',          -- receipt / OR / transaction number
  status      text not null default 'active' check (status in ('active','voided')),
  voided_at   timestamptz,
  voided_by   text,
  void_reason text,
  created_by  text not null default 'system',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists idx_cash_entries_date on cash_entries (entry_date desc);
create index if not exists idx_cash_entries_kind on cash_entries (kind);
alter table cash_entries enable row level security;

create or replace function cash_entries_no_delete() returns trigger language plpgsql as $$
begin
  raise exception 'cash_entries rows are never deleted: void the entry instead';
end $$;
drop trigger if exists cash_entries_block_delete   on cash_entries;
create trigger cash_entries_block_delete   before delete   on cash_entries for each row       execute function cash_entries_no_delete();
drop trigger if exists cash_entries_block_truncate on cash_entries;
create trigger cash_entries_block_truncate before truncate on cash_entries for each statement execute function cash_entries_no_delete();

alter table payments add column if not exists received_by text;

-- Last statement = the result you will see. Expect: cash_entries_table = 1, delete_triggers = 2, received_by_column = 1.
select
  (select count(*) from information_schema.tables  where table_name = 'cash_entries')                                  as cash_entries_table,
  (select count(*) from pg_trigger where tgrelid = 'cash_entries'::regclass and not tgisinternal)                      as delete_triggers,
  (select count(*) from information_schema.columns where table_name = 'payments' and column_name = 'received_by')    as received_by_column;
