# Rey Credit — Backup & restore runbook

The database (Supabase Postgres) holds everything that matters: borrowers, loans, payments, the audit log, settings.
The code is in GitHub and can always be redeployed; the **data cannot**. This page is how to keep a copy and how to bring it back.

## 1. What Supabase does for you (check your plan)

| Plan | Automatic daily backups | Kept for |
|---|---|---|
| Free | **None** | — |
| Pro | Yes (Dashboard → Database → Backups; restore with one click) | 7 days |
| Team / Enterprise | Yes | 14 / up to 30 days |

Point-in-time recovery (restore to any minute) is a paid add-on. Supabase's own backups can't be downloaded, so even on Pro keep your own copy (section 2).
**On the Free plan your own copy is the only backup.**

## 2. Make a copy (do this weekly, and always before running any `.sql` file)

**Windows (this PC):**
1. Supabase → your project → **Connect** → *Session pooler* → copy the connection string. It contains the database password: don't save it in a file.
2. Open `cmd` in `C:\reycredit-next` and set it for this window only:
   `set SUPABASE_DB_URL=postgresql://...` (paste)
3. Run `scripts\backup-supabase.cmd`. It writes `roles.sql`, `schema.sql`, `data.sql` to `%USERPROFILE%\ReyCreditBackups\<date-time>\`.
4. In the Supabase SQL Editor run `backup-check.sql` and save the result (a screenshot is fine) in the same folder. Those numbers are how you prove a restore is complete.
5. Close the window (the password disappears with it).

**Second, human-readable copy:** Admin → **Exports** → download Active loans, Completed loans, Payments and waivers, Cash entries, Audit log.
CSV files are *not* a restore source (they don't recreate the database), but they let you see every balance and payment even if everything else is down.

**Where to keep copies:** an encrypted drive or an encrypted cloud folder you control (e.g. a password-protected 7-Zip archive), not GitHub, chat or email.
They contain personal and financial data of borrowers: how long to keep them and who may access them belongs in your privacy notice / retention policy (ask your lawyer).

## 3. Restore (only after a real loss — practise it on a spare project first)

Never restore on top of the live database. Restore into a **new, empty** Supabase project, check it, then switch the app to it.

1. Create a new Supabase project (same region, `ap-southeast-1` Singapore, to match `vercel.json`'s `sin1`).
2. Get its *Session pooler* connection string (as above) and, in `cmd`:
   ```
   set NEW_DB_URL=postgresql://...(new project)
   cd %USERPROFILE%\ReyCreditBackups\<the folder to restore>
   psql --single-transaction --variable ON_ERROR_STOP=1 --file roles.sql --file schema.sql --command "SET session_replication_role = replica" --file data.sql --dbname "%NEW_DB_URL%"
   ```
   `psql` comes with the PostgreSQL client tools (install "Command Line Tools" only, version ≥ your Supabase Postgres version).
   `session_replication_role = replica` stops triggers firing while old rows are loaded; the audit-log protection triggers come back on by themselves afterwards.
3. Run `backup-check.sql` on the new project. **Every number must equal the one you saved with the backup.** If not, stop.
4. Run `run-in-supabase.sql` once on the new project (it only adds what's missing; it is safe on a restored copy).
5. Vercel → Settings → Environment Variables: change `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` to the new project's (names only here; the values are in the new project's Settings → API). Redeploy.
6. Sign in as admin, open 3 loans you know and compare balances with your CSV export. Then tell borrowers nothing changed.

Rollback of step 5: put the old two values back and redeploy.

## 4. Restore drill (every 3 months, ~20 minutes)

Do sections 2 and 3 steps 1–3 with a **spare free project**, compare the numbers, then delete the spare project. A backup that has never been restored is a hope, not a backup.

## 5. Not in the database — keep these safe too

Store in a password manager (names here, never the values):
`SESSION_SECRET`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `CRON_SECRET`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`,
`LENDER_SIGNATURE_DATA_URI` (if you use it), and optional `REQUIRE_SECURITY_MIGRATION`, `ALLOWED_ORIGINS`, `NEXT_PUBLIC_SITE_URL`.
- Losing `SESSION_SECRET`: everyone signs in again (no data lost). Losing the VAPID keys: borrowers must turn phone notifications on again.
- Resend domain (DNS records for reycredits.com) and the Vercel domain settings are configured in those dashboards, not here.

## 6. What protects data between backups

- Payments, cash entries, payment reports and audit rows can't be deleted by the app or the API (database triggers); mistakes are reversed/voided with a reason, so most "oops" moments need no restore at all.
- Every change is in the audit log (Admin → Audit log; exportable).
