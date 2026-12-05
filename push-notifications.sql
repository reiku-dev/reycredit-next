-- ============================================================
-- REY CREDIT -- push notifications (Web Push)
-- Paste into the Supabase SQL editor and run once. Safe to run again.
-- One row per phone/browser that a borrower turned notifications on for.
-- Until this table exists the app works as before, just without push.
-- ============================================================
create table if not exists push_subscriptions (
  id          bigserial primary key,
  email       text not null,                 -- the borrower's sign-in email (lower case)
  endpoint    text not null unique,          -- the browser's push address
  p256dh      text not null,                 -- encryption keys the browser handed us
  auth        text not null,
  user_agent  text,
  created_at  timestamptz not null default now(),
  last_ok_at  timestamptz                    -- last time a push was accepted for this device
);
create index if not exists push_subscriptions_email_idx on push_subscriptions (email);
-- Same lock-down as the other tables: only the server (service role) can touch it.
alter table push_subscriptions enable row level security;
