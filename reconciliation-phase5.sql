-- Rey Credit -- Phase 5 migration: payment reports to verify (reconciliation).
-- Run ONCE in the Supabase SQL Editor (after notifications-phase4.sql). Safe to run again. It only ADDS things.
--
--  * payment_submissions   money that someone SAYS was paid, waiting for you to check it against your GCash / bank account:
--                            - a borrower reports a payment from the portal (amount, date, reference, optional screenshot), or
--                            - you note a transfer that arrived but isn't matched to a loan yet ("unapplied").
--                          Nothing here changes a balance. Only when you press "Verify and apply" is a real payment recorded
--                          (the normal way, with its receipt). A screenshot is never treated as proof by itself.
--                          Rows are never deleted: they end as applied, rejected (with reason) or cancelled by the borrower.

create table if not exists payment_submissions (
  id             bigint generated always as identity primary key,
  created_at     timestamptz not null default now(),
  source         text not null check (source in ('borrower','admin')),
  borrower_email text not null default '',
  loan_id        bigint,
  amount         numeric(14,2) not null check (amount > 0),
  paid_date      date not null,
  method         text not null default '',
  reference      text not null default '',
  note           text not null default '',
  proof_image    text,                       -- small compressed picture (data URL), shown to the admin only
  status         text not null default 'pending' check (status in ('pending','applied','rejected','cancelled')),
  payment_id     bigint,
  decided_by     text,
  decided_at     timestamptz,
  decision_note  text,
  created_by     text not null default ''
);
create index if not exists idx_payment_submissions_status on payment_submissions (status, created_at desc);
create index if not exists idx_payment_submissions_email on payment_submissions (borrower_email);
alter table payment_submissions enable row level security;

create or replace function payment_submissions_no_delete() returns trigger language plpgsql as $$
begin
  raise exception 'payment_submissions rows are never deleted: reject or cancel instead';
end $$;
drop trigger if exists payment_submissions_block_delete on payment_submissions;
create trigger payment_submissions_block_delete before delete on payment_submissions for each row execute function payment_submissions_no_delete();
drop trigger if exists payment_submissions_block_truncate on payment_submissions;
create trigger payment_submissions_block_truncate before truncate on payment_submissions for each statement execute function payment_submissions_no_delete();

-- Last statement = the result you will see. Expect: submissions_table = 1, delete_triggers = 2.
select
  (select count(*) from information_schema.tables where table_name = 'payment_submissions') as submissions_table,
  (select count(*) from pg_trigger where tgrelid = 'payment_submissions'::regclass and not tgisinternal) as delete_triggers;
