-- ============================================================
-- REY CREDIT -- ALL database updates in one file.
-- Paste this whole file into Supabase > SQL Editor > New query > Run.
-- Safe to run more than once: it only adds what is missing and never deletes data.
-- (A brand new database needs supabase-schema.sql run first.)
-- ============================================================

-- >>>>>>>>>> email-log-schema.sql
-- ============================================================
-- REY CREDIT -- Email log table
-- Paste into the Supabase SQL editor and run once.
-- Keeps its own record of every email the app sends, independent of
-- Resend's own 30-day dashboard retention and reachable without leaving
-- the app.
-- ============================================================
create table if not exists email_log (
  id          bigint generated always as identity primary key,
  loan_id     bigint references loans(id) on delete set null,
  borrower_name text default '',
  to_email    text not null,
  cc_email    text default '',
  email_type  text not null,     -- welcome | new_loan | statement | reminder | receipt | reset_pin
  subject     text default '',
  status      text not null check (status in ('sent','failed')),
  error_message text default '',
  resend_id   text default '',
  created_at  timestamptz not null default now()
);

create index if not exists idx_email_log_created on email_log(created_at desc);
create index if not exists idx_email_log_loan on email_log(loan_id);

alter table email_log enable row level security;

-- >>>>>>>>>> email-log-body.sql
-- ============================================================
-- REY CREDIT -- keep the email body in the Email log
-- Paste into the Supabase SQL editor and run once.
-- Adds two columns so the Email log page can show exactly what was sent.
-- Only emails sent AFTER this is run (and the update deployed) have a body.
-- ============================================================
alter table email_log add column if not exists body_html text;
alter table email_log add column if not exists attachment_names text default '';

-- >>>>>>>>>> bank-cost.sql
-- ============================================================
-- REY CREDIT -- what the bank / credit card charges YOU for each loan (admin only)
-- Paste into the Supabase SQL editor and run once.
--   bank_monthly  the monthly amount you pay the bank for this loan
--   bank_fee      one-time fee the bank charged you (0 if none)
--   bank_terms    how many months you pay the bank (blank = same as the loan's terms)
-- Borrowers never see these; they are used only for your profit figures.
-- ============================================================
alter table loans add column if not exists bank_monthly numeric(12,2) not null default 0;
alter table loans add column if not exists bank_fee numeric(12,2) not null default 0;
alter table loans add column if not exists bank_terms int;

-- >>>>>>>>>> late-fee.sql
-- ============================================================
-- REY CREDIT -- flat late payment fee, stored per loan
-- Paste into the Supabase SQL editor and run once.
--   late_fee       flat peso amount charged for every cycle not settled by its due date
--                  (0 = no late fee; this is what the loan's agreement will state)
--   late_fee_from  optional: only cycles due on/after this date are charged, so a fee
--                  agreed today is not applied to months that were already past
-- ============================================================
alter table loans add column if not exists late_fee numeric(12,2) not null default 0;
alter table loans add column if not exists late_fee_from date;

-- >>>>>>>>>> login-lockout.sql
-- Sign-in protection. Run once in the Supabase SQL Editor.
--  * 5 wrong passwords lock an account for 15 minutes
--  * "Forgot password" is limited to 3 requests an hour per account
-- Until this table exists the app still works, but without the lockout.
create table if not exists login_attempts (
  email              text primary key,
  failures           int not null default 0,
  last_failure       timestamptz,
  locked_until       timestamptz,
  resets             int not null default 0,
  reset_window_start timestamptz
);
alter table login_attempts enable row level security;

-- ============================================================
-- penalty-rate: each loan can carry its own monthly penalty %
-- (empty = follows the company default in Settings)
-- ============================================================
alter table loans add column if not exists penalty_rate numeric(5,2);

-- ============================================================
-- push-notifications: phones/browsers that turned on notifications
-- ============================================================
create table if not exists push_subscriptions (
  id          bigserial primary key,
  email       text not null,
  endpoint    text not null unique,
  p256dh      text not null,
  auth        text not null,
  user_agent  text,
  created_at  timestamptz not null default now(),
  last_ok_at  timestamptz
);
create index if not exists push_subscriptions_email_idx on push_subscriptions (email);
alter table push_subscriptions enable row level security;

-- ============================================================
-- profile-requests: borrowers ask to change their profile, admin approves
-- ============================================================
create table if not exists profile_requests (
  id           bigserial primary key,
  borrower_id  bigint not null references borrowers(id) on delete cascade,
  email        text not null,
  changes      jsonb not null,
  status       text not null default 'pending' check (status in ('pending','approved','declined','cancelled')),
  note         text default '',
  created_at   timestamptz not null default now(),
  decided_at   timestamptz
);
create index if not exists profile_requests_email_idx on profile_requests (email, created_at desc);
create index if not exists profile_requests_status_idx on profile_requests (status);
create unique index if not exists profile_requests_one_pending on profile_requests (borrower_id) where status = 'pending';
alter table profile_requests enable row level security;

-- ============================================================
-- security-phase1.sql: revocable sessions, rate limits, one-time reset links
-- ============================================================
alter table users add column if not exists session_version int     not null default 0;
alter table users add column if not exists active          boolean not null default true;

create table if not exists rate_limits (
  key          text primary key,
  hits         int not null default 0,
  window_start timestamptz,
  locked_until timestamptz,
  strikes      int not null default 0,
  last_lock    timestamptz
);
alter table rate_limits enable row level security;

create table if not exists password_resets (
  id          bigint generated always as identity primary key,
  user_id     bigint not null references users(id) on delete cascade,
  email       text not null,
  token_hash  text not null unique,
  purpose     text not null default 'reset' check (purpose in ('reset','setup')),
  expires_at  timestamptz not null,
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists idx_password_resets_user on password_resets(user_id);
alter table password_resets enable row level security;

-- Result you will see (last statement): expect tables_without_rls = 0, users_new_columns = 2, new_tables = 2.
select
  (select count(*) from pg_tables where schemaname = 'public' and not rowsecurity)                                       as tables_without_rls,
  (select count(*) from information_schema.columns where table_name = 'users' and column_name in ('session_version','active')) as users_new_columns,
  (select count(*) from information_schema.tables  where table_name in ('rate_limits','password_resets'))                as new_tables;

-- ============================================================
-- integrity-phase2.sql: audit log, payment reversal, constraints
-- ============================================================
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

-- ============================================================================
-- cashflow-phase3.sql: cash flow & expenses, who collected each payment
-- ============================================================================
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

-- ============================================================================
-- notifications-phase4.sql: notification settings, duplicate-proof sending, delivery log
-- ============================================================================
-- Rey Credit -- Phase 4 migration: notification settings, duplicate-proof sending, delivery log.
-- Run ONCE in the Supabase SQL Editor (after cashflow-phase3.sql). Safe to run again. It only ADDS things.
--
--  * notification_prefs   each borrower's choices (reminder emails, announcement emails, and which phone notifications they want).
--                         No row = everything on (the behaviour before this version).
--  * notification_log     every automatic email and every phone notification: what, to whom, when, sent / failed / skipped and why.
--                         The scheduled job claims a "dedupe key" here BEFORE sending (e.g. reminder for loan 12, due 2026-12-08, 3 days before),
--                         and the unique index below makes a second claim of the same key impossible, so two runs at the same moment,
--                         a retry, or the Run button can never send the same reminder or statement twice.

create table if not exists notification_prefs (
  email               text primary key,
  email_reminders     boolean not null default true,
  email_announcements boolean not null default true,
  push_reminders      boolean not null default true,
  push_statements     boolean not null default true,
  push_payments       boolean not null default true,
  push_updates        boolean not null default true,
  updated_at          timestamptz not null default now()
);
alter table notification_prefs enable row level security;

create table if not exists notification_log (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  kind        text not null,                   -- reminder, statement, receipt, payment, waiver, new_loan, announcement, profile, test ...
  channel     text not null check (channel in ('email','push')),
  loan_id     bigint,
  recipient   text not null default '',
  dedupe_key  text,
  status      text not null check (status in ('pending','sent','failed','skipped')),
  detail      text not null default '',
  trigger_by  text not null default 'system'   -- 'cron' or the admin who pressed the button
);
create index if not exists idx_notification_log_at on notification_log (at desc);
create index if not exists idx_notification_log_loan on notification_log (loan_id);
-- One live claim per key: a pending or sent row blocks another; a failed one does not (so a failure can be retried).
create unique index if not exists notification_log_dedupe on notification_log (dedupe_key) where dedupe_key is not null and status in ('pending','sent');
alter table notification_log enable row level security;

-- Last statement = the result you will see. Expect: prefs_table = 1, log_table = 1, dedupe_index = 1.
select
  (select count(*) from information_schema.tables where table_name = 'notification_prefs') as prefs_table,
  (select count(*) from information_schema.tables where table_name = 'notification_log')   as log_table,
  (select count(*) from pg_indexes where indexname = 'notification_log_dedupe')              as dedupe_index;

-- ============================================================================
-- reconciliation-phase5.sql: payment reports to verify
-- ============================================================================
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

-- ============================================================================
-- shortterm-loans.sql: short-term loans (one payment after N days)
-- ============================================================================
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
