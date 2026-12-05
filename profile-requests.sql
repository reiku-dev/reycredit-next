-- ============================================================
-- REY CREDIT -- profile change requests
-- Paste into the Supabase SQL editor and run once. Safe to run again.
-- A borrower asks to change the details on their profile; the admin approves or declines.
-- Until this table exists the portal Profile tab is read-only and the Requests page shows a notice.
-- ============================================================
create table if not exists profile_requests (
  id           bigserial primary key,
  borrower_id  bigint not null references borrowers(id) on delete cascade,
  email        text not null,                       -- the borrower's sign-in email (lower case)
  changes      jsonb not null,                      -- { "address": { "from": "...", "to": "..." }, ... }
  status       text not null default 'pending' check (status in ('pending','approved','declined','cancelled')),
  note         text default '',                     -- the admin's reason / message to the borrower
  created_at   timestamptz not null default now(),
  decided_at   timestamptz
);
create index if not exists profile_requests_email_idx on profile_requests (email, created_at desc);
create index if not exists profile_requests_status_idx on profile_requests (status);
-- One open request per borrower, enforced by the database too.
create unique index if not exists profile_requests_one_pending on profile_requests (borrower_id) where status = 'pending';
alter table profile_requests enable row level security;
