-- Rey Credit -- backup check. Run it on the LIVE database and on the RESTORED copy: every number must match.
-- Read-only (only SELECTs). Tables that don't exist yet in your database show as NULL.
select
  (select count(*) from borrowers)                                                     as borrowers,
  (select count(*) from loans)                                                         as loans,
  (select coalesce(sum(principal), 0) from loans)                                      as total_principal,
  (select count(*) from payments)                                                      as payments_all,
  (select coalesce(sum(amount), 0) from payments where coalesce(status, 'active') = 'active') as payments_active_total,
  (select count(*) from users)                                                         as sign_in_accounts,
  (select count(*) from config)                                                        as settings,
  (select count(*) from banks)                                                         as banks,
  to_regclass('public.audit_log')           is not null                                as has_audit_log,
  (select count(*) from pg_catalog.pg_tables where schemaname = 'public')              as public_tables;
