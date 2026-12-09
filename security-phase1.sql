-- Rey Credit -- Phase 1 security migration. Run ONCE in the Supabase SQL Editor, BEFORE deploying the matching code.
-- Safe to run again (every statement is idempotent). It only ADDS columns and tables; no existing row is changed or deleted.
--
--  * users.session_version  signing out an account everywhere (password change, role change, deactivation)
--  * users.active           deactivate an account without deleting the borrower
--  * rate_limits            wrong-password and reset-request limits per account and per IP address (shared by all servers)
--  * password_resets        one-time set-password links (only a hash of the token is stored)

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

-- Last statement = the result you will see. Expect: tables_without_rls = 0 and both new tables/columns present.
select
  (select count(*) from pg_tables where schemaname = 'public' and not rowsecurity)                                       as tables_without_rls,
  (select count(*) from information_schema.columns where table_name = 'users' and column_name in ('session_version','active')) as users_new_columns,
  (select count(*) from information_schema.tables  where table_name in ('rate_limits','password_resets'))                as new_tables;
