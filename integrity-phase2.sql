-- Rey Credit -- Phase 2 financial-integrity migration. Run ONCE in the Supabase SQL Editor, BEFORE deploying the matching code.
-- Safe to run again (idempotent). It only ADDS things: no existing loan, payment or borrower row is changed or deleted.
--
--  * audit_log          who did what, when, old value -> new value, why. APPEND-ONLY: database triggers refuse UPDATE, DELETE and TRUNCATE.
--  * payments.status    'active' | 'reversed'. A wrong payment is reversed (kept, with who/when/why), never deleted.
--  * payments unique receipt per loan (only created when no duplicates exist today; the result tells you)
--  * CHECK constraints  amount > 0, principal > 0, terms > 0, rates and fees >= 0. Added NOT VALID: they apply to NEW rows only,
--                       so old data can never block this migration.

create table if not exists audit_log (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  actor      text not null default 'system',     -- email of the signed-in admin/borrower, or 'system' (cron)
  actor_role text,
  ip         text,
  action     text not null,                      -- e.g. payment.record, payment.reverse, loan.update, config.update
  entity     text not null,                      -- payment | loan | borrower | user | config | bank | profile_request
  entity_id  text,
  loan_id    bigint,                             -- deliberately NOT a foreign key: the log must outlive the rows it describes
  old_value  jsonb,
  new_value  jsonb,
  reason     text
);
create index if not exists idx_audit_log_at     on audit_log (at desc);
create index if not exists idx_audit_log_loan   on audit_log (loan_id);
create index if not exists idx_audit_log_action on audit_log (action);
alter table audit_log enable row level security;

create or replace function audit_log_block() returns trigger language plpgsql as $$
begin
  raise exception 'audit_log is append-only: % is not allowed', tg_op;
end $$;

drop trigger if exists audit_log_no_change   on audit_log;
create trigger audit_log_no_change   before update or delete on audit_log for each row       execute function audit_log_block();
drop trigger if exists audit_log_no_truncate on audit_log;
create trigger audit_log_no_truncate before truncate          on audit_log for each statement execute function audit_log_block();

-- Payments: reversal instead of deletion.
alter table payments add column if not exists status         text not null default 'active';
alter table payments add column if not exists reversed_at    timestamptz;
alter table payments add column if not exists reversed_by    text;
alter table payments add column if not exists reverse_reason text;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'payments_status_check') then
    alter table payments add constraint payments_status_check check (status in ('active','reversed'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'payments_amount_positive') then
    alter table payments add constraint payments_amount_positive check (amount > 0) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'loans_principal_positive') then
    alter table loans add constraint loans_principal_positive check (principal > 0) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'loans_terms_positive') then
    alter table loans add constraint loans_terms_positive check (terms > 0) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'loans_rate_fee_nonnegative') then
    alter table loans add constraint loans_rate_fee_nonnegative check (monthly_rate >= 0 and processing_fee >= 0) not valid;
  end if;
end $$;

-- One receipt number per loan. Only created if no duplicates exist now (it never touches your data).
do $$ begin
  if exists (select 1 from payments where coalesce(receipt_no, '') <> '' and status = 'active' group by loan_id, receipt_no having count(*) > 1) then
    raise notice 'Duplicate receipt numbers exist on some loans, so the unique index was NOT created. The app still blocks new duplicates.';
  else
    create unique index if not exists payments_receipt_unique on payments (loan_id, receipt_no) where coalesce(receipt_no, '') <> '' and status = 'active';
  end if;
end $$;

-- Last statement = the result you will see.
-- Expect: audit_triggers = 2, payment_status_column = 1, constraints = 5, receipt_unique_index = 1 (0 means duplicates exist: see duplicate_receipts).
select
  (select count(*) from pg_trigger   where tgrelid = 'audit_log'::regclass and not tgisinternal)                                              as audit_triggers,
  (select count(*) from information_schema.columns where table_name = 'payments' and column_name = 'status')                                  as payment_status_column,
  (select count(*) from pg_constraint where conname in ('payments_status_check','payments_amount_positive','loans_principal_positive','loans_terms_positive','loans_rate_fee_nonnegative')) as constraints,
  (select count(*) from pg_indexes   where indexname = 'payments_receipt_unique')                                                              as receipt_unique_index,
  (select count(*) from (select 1 from payments where coalesce(receipt_no, '') <> '' and status = 'active' group by loan_id, receipt_no having count(*) > 1) d) as duplicate_receipts;
