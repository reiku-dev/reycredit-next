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
