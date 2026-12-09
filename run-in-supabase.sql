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
