# Rey Credit — Audit, hardening and build report (final)

Status: **all six phases are implemented and tested** (security, financial integrity, collections/cash flow/exports, borrower portal and
notifications, payment verification and credit analytics, domain/performance/backups). Nothing was deployed by me, no DNS was changed and
no production data was touched: every database change is an additive `.sql` file you run yourself.

**In one page**
- *Security:* revocable sessions, rate-limited sign-in with escalating lockouts, one-time reset links instead of emailed PINs, re-authentication for sensitive actions, same-origin checks, security headers (§2, §3).
- *Money:* server-computed loan totals, validated payments, duplicate guard, reversal instead of deletion, append-only audit log, written reasons for money-term changes (§2, §10).
- *Operations:* collections dashboard with AR aging, cash flow where principal is never income, audited CSV exports (§11); borrower PDFs, notification choices, duplicate-proof reminders, delivery log (§12); manual payment verification and explained portfolio risk (§13).
- *Site:* one address, https://reycredits.com, with canonical/Open Graph tags, www → apex redirect, the Vercel address kept as a working fallback, reports that stay correct past Supabase's 1000-row limit, and a backup/restore runbook (§14, `BACKUP.md`).
- *Open items* you need to decide or do are in §6 (risks) and §7 (manual actions). Legal points are flagged for a lawyer; **nothing here claims legal compliance**.

---------------------------------------------------------------------------------------------------------------------

## 1. What was inspected

Whole repo: `lib/auth.ts`, `lib/functions.ts` (every RPC), `app/api/{rpc,cron,logout}`, layouts, `lib/supabase.ts`, `lib/mailer.ts`,
all `*.sql` files, `next.config.js`, `vercel.json`, `package.json` + `npm audit`, the email templates, the engine's public behaviour,
and every client import of server-only modules.

Architecture in one paragraph: Next.js 14 App Router; one RPC endpoint (`/api/rpc`) dispatches to every function exported from
`lib/functions.ts`, each classified as public / borrower-own-data / admin-only; the browser never talks to Supabase — all DB access uses the
service-role key on the server; sessions are an httpOnly JWT cookie.

## 2. Findings

Severity is my judgement for a small lender holding borrowers' personal and loan data.

### Security (Phase 1 — fixed in this delivery)

| # | Finding | Severity | Status |
|---|---|---|---|
| S1 | Sessions could not be revoked. A stolen or old cookie stayed valid for 14 days, even after a password change, role change or deletion. Admin sessions lasted 14 days. | High | **Fixed.** Cookie carries `session_version`; every request is checked against the DB (account exists, active, same role, same version). Password change / reset / role / email / deactivation signs the account out everywhere. Admin session 8 h, borrower 7 days. |
| S2 | `updateUserAdmin` accepted any role string, any password (even 1 character), no re-authentication, no protection against removing the last admin. | High | **Fixed.** Needs the admin's own password again; role whitelisted; password rules; cannot demote/deactivate yourself; guards the last active admin. |
| S3 | Login lockout silently did nothing if its table was missing, and was keyed by email only (no IP). | High | **Fixed.** Shared `rate_limits` table: 5 wrong passwords lock an account, 20 lock an IP. Repeat lockouts escalate (15 min → 1 h → 4 h → 16 h → 24 h), which is what makes the existing 4-digit PINs safe to keep. If the table is missing the app falls back to per-server memory, logs loudly and shows a red banner to the admin; with `REQUIRE_SECURITY_MIGRATION=1` it refuses to sign anyone in instead. |
| S4 | Account enumeration: the "locked" message and the lock itself only happened for real accounts; password checks were faster for unknown emails. | Medium | **Fixed.** Unknown emails are counted, locked and answered identically; a dummy bcrypt check keeps timing similar. |
| S5 | Passwords were emailed in plain text: the forgot-password email, the welcome email and the "replace weak password" email all contained a PIN, and the admin saw the new borrower's PIN on screen. | High | **Fixed.** Nobody is ever sent or shown a password. Reset and first-time setup send a one-time link (random 256-bit token, stored only as a SHA-256 hash, expires in 1 h / 72 h, works once, claimed atomically, an older link dies when a newer one is issued). The token sits after `#` in the URL so it never reaches server logs; the email log scrubs it. |
| S6 | `changeUserPassword` needed no current password and accepted 4 characters. | High | **Fixed.** Current password required (rate-limited), new password ≥ 8 chars (admin ≥ 12), not common / repeated / containing the email name; other devices are signed out. **Existing 4-digit PINs keep working**; the rule applies only to new passwords. |
| S7 | No CSRF / Origin check on the cookie-authenticated POST routes; body parsed whatever the content type. (`SameSite=Lax` already limited the risk.) | Medium | **Fixed.** Same-origin JSON only (`Origin`, `Sec-Fetch-Site`, content-type checks); 1 MB body limit; ≤ 12 arguments. |
| S8 | No security headers. | Medium | **Fixed.** HSTS, `nosniff`, `X-Frame-Options: DENY`, `frame-ancestors 'none'`, Referrer-Policy, Permissions-Policy, COOP, `Cache-Control: no-store` on `/api/*`. A script-src CSP is **not** added (Next inline scripts need a nonce setup; see §6). |
| S9 | Next.js 14.2.5 with many published advisories (incl. critical middleware authorization bypass — not exploitable here because the app had no middleware — Phase 6 adds one that only redirects www and marks non-canonical hosts noindex, and does no authorization — but the version was unsafe). | High | **Fixed to 14.2.35** (last 14.x). The advisories still listed by `npm audit` for Next need 15.5.x / 16 (a **major** upgrade). See §6. |
| S10 | Other dependencies: undici, ws, cross-spawn, resend's tree, supabase-js (low). | Medium | **Fixed** with a non-breaking `npm audit fix`, resend 4.8.0, supabase-js 2.120.0. Remaining: Next (major), zod (major; used for form validation only, DoS-class advisory), PostCSS nested inside Next. |
| S11 | `saveConfig` accepted any key and unlimited value length. | Low | **Fixed** (key format + length). |
| S12 | Raw `e.message` from the server is returned to the browser for failed RPCs (can leak SQL/constraint text). | Low | **Fixed in Phase 2**: unexpected errors return a plain message; details go to the server log. |

Checked and found **OK**: borrower RPCs overwrite the email argument with the session's email (no IDOR) — covered by `tests/profile-requests-access.test.js`;
every other RPC is admin-only by default (a new function is admin-only unless added to a list); `__proto__`-style function names are refused;
the service-role key is only imported from `lib/supabase.ts` (server) and there are no `NEXT_PUBLIC_` secrets; all 12 tables have RLS enabled with no policies
(the anon/authenticated roles can read nothing; `security-phase1.sql` ends with a query that confirms `tables_without_rls = 0`); cron is Bearer-protected.

### Financial integrity (Phase 2 — fixed in the second delivery)

| # | Finding | Severity | Status |
|---|---|---|---|
| F1 | No audit trail anywhere. | High | **Fixed.** Append-only `audit_log` (DB triggers refuse UPDATE/DELETE/TRUNCATE). Records loan create/edit/terms change/delete, payments, waivers, reversals, bank cost, settings, banks, borrower profile changes, account changes, password changes/resets, reset links issued. Each row: actor, role, IP, time, action, record id, loan id, old → new (only the fields that changed), reason. Passwords, hashes, tokens, PINs and keys are never stored (scrubbed in code, tested). Viewer: Admin → Audit log. |
| F2 | `recordPayment` did no validation. | High | **Fixed.** Amount > 0 and finite, ≤ 100M, rounded to centavos; date must be a real `MM/DD/YYYY` (no more silent "today"), not in the future; month/reference/method length limits. |
| F3 | No duplicate-payment protection. | High | **Fixed.** A reference can't be reused on the same loan (case-insensitive; also a DB unique index when no duplicates exist today); an identical payment with no reference within 2 minutes (double-click) is refused. |
| F4 | No way to edit, reverse or delete a payment. | High | **Fixed (reverse, not delete).** "Reverse" on the Payments tab: needs a reason + your password; the row is kept (`status = reversed`, who, when, why), disappears from balance, schedule, statements, reports. Atomic (can't be reversed twice). There is deliberately no payment *edit*: reverse and re-enter, so both steps are on record. |
| F5 | `deleteBorrower` cascaded away all payment history. | High | **Fixed.** A loan with ANY payment record can no longer be deleted. A loan without payments (entered by mistake) can be deleted with a reason + your password, and a full copy goes to the audit log. |
| F6 | No CHECK constraints on money/terms. | Medium | **Fixed** as `NOT VALID` constraints (apply to new rows; cannot be blocked by old data). Also validated in the app: amount borrowed > 0, terms 1–120 whole months, rate 0–100, fee ≤ principal, real start date, due day 1–31. |
| F7 | `users.email` / `borrowers.email` linked by text. | Low | Open (no FK change made; would need a data migration). |
| F8 | **The server trusted browser-computed totals** (total interest, total payable, monthly amortization). | High | **Fixed.** The server recomputes them from principal, rate, terms and fee with the same formula as the form and stores its own numbers; a request whose totals don't match is refused. |
| F9 | Changing rate, penalty, late fee, principal, terms or dates left no explanation. | Medium | **Fixed.** Those changes now require a written reason (field added to Edit loan) and are logged as `loan.terms_change`. |

Calculations and rounding: the engine was **not** changed. All existing engine, schedule, penalty, waiver and statement tests still pass. Balances after a reversal are
recomputed from the remaining payments, so the balance, schedule and reports can't disagree with the payment list (tested). Rounding: money is rounded to centavos
at the points the engine already did; new code rounds with the same `round2`. No rounding bug was found.

`lib/engine.ts` was **not changed**. Its behaviour is covered by the existing engine and flow tests, which still pass.

## 3. What Phase 1 changed (files)

New: `lib/security.ts`, `lib/context.ts`, `security-phase1.sql`, `app/reset/page.tsx`, `features/auth/reset-password.tsx`, `AUDIT.md`.
Rewritten: `lib/auth.ts`, `app/api/rpc/route.ts`, `tests/security.test.js` (old one asserted PIN emails).
Changed: `lib/functions.ts` (login/reset/user-admin/welcome/config), `lib/email-templates.ts` (`resetLinkEmail`, `welcomeEmail`; `resetPinEmail` removed),
`app/api/logout/route.ts`, `app/api/cron/route.ts` (daily cleanup), `next.config.js`, `components/app/admin-shell.tsx` (setup banner),
`features/admin/settings.tsx` (confirm-password dialog, deactivate/activate), `features/admin/new-borrower.tsx`, `features/portal/portal.tsx` (current password),
`features/auth/sign-in.tsx`, `features/admin/email-log.tsx`, `run-in-supabase.sql`, `package.json` / lockfile, tests + test harness (`fake-supabase.js`, browser mock).

Database (additive only; no row is changed or deleted): `users.session_version`, `users.active`, tables `rate_limits`, `password_resets` — all with RLS on.

## 4. Behaviour changes you will notice

- **Forgot password** now emails a link (valid 1 hour, once). Admin accounts still cannot be reset by email.
- **New borrower**: no PIN is shown or emailed; the welcome email has a "Set my password" link (72 h). "Resend welcome" on a loan issues a fresh link.
- **Settings → Sign-ins**: changing a password, deactivating/activating an account and "Secure weak accounts" ask for **your own password**. The old "weak 1234" action now disables that password immediately and emails a link.
- **Borrower → Change password** asks for the current password/PIN and needs 8+ characters.
- **Admin is signed out after 8 hours** (borrowers after 7 days). Everyone with an old cookie keeps working until it expires or is revoked.
- Existing borrowers with 4-digit PINs: unchanged and still work.

## 5. Tests actually run (final, Phase 6 delivery)

| Check | Result |
|---|---|
| `npx tsc --noEmit` | clean (0 errors) |
| `npm test` | exit 0 — **30 test files, 807 PASS lines, 0 FAIL** (includes `security` 68, `integrity` 56, `cashflow` 77, `notifications` 52, `reconciliation` 59, `performance` 31, `site` 11, plus every pre-existing engine/schedule/penalty/waiver/statement test) |
| `next build` | succeeded (Next 14.2.35; middleware 26.7 kB) |
| `python3 tests/browser/ui.test.py` (real Chromium against the built app) | exit 0 — **143 checks PASS, 0 FAIL** (now includes clicking Sign out as borrower and admin) |
| `npm audit --omit=dev` | 3 remaining, all need major upgrades: Next (critical, fixed only in 15.5+/16), PostCSS inside Next (high), zod (high) — see §6 |

What these tests do **not** cover: a real Supabase database (they use an in-memory fake that behaves like the Supabase client, including the
1000-row cap and the unique index used for duplicate-proof sending), real email delivery through Resend, real phone notifications, Vercel's
servers and the live domain. **None of the `.sql` files has been run against a real Postgres by me.** They are plain, idempotent, additive DDL,
each ending with a verification query; read them or run them on a copy first (`BACKUP.md` §4 shows how to make one).

## 6. Remaining risks / decisions for you

1. **Next.js major upgrade (15.5+/16).** `npm audit` lists a critical advisory for Next 14.x. The ones published so far concern features this app
   uses lightly or not at all (image optimizer, server actions, rewrites); the app now has a small middleware (www redirect + noindex) which does
   **no** authorization, so the known middleware-auth-bypass class does not apply. Still: plan the upgrade (React 19, async request APIs) as its
   own reviewed change, tested with the same suites.
2. **zod 4** (major; form validation only; advisory is memory use on huge arrays). **PostCSS** is inside Next and goes with the Next upgrade.
3. **No script-src Content-Security-Policy** (needs per-request nonces). Other headers are on.
4. **Admin password reset is manual** by design (no email reset for admins). Keep a second admin account as a spare.
5. **Supabase plan.** On the Free plan there are **no automatic backups**; your weekly copy (`BACKUP.md`) is the only one. Consider Pro (7-day daily backups).
6. **Screenshots of payments** are stored in the database (compressed). They are personal/financial data: set a retention period.
7. **Weak PINs chosen earlier** by borrowers can't be detected (only hashes are stored); escalating lockouts are the protection.
8. **F7** (`users.email` ↔ `borrowers.email` linked by text, no foreign key) is still open; changing it needs a data migration.
9. **Per-collector totals** show who *recorded* a payment in the app, not who physically received the cash.
10. **Receipt PDF** is a computer-generated acknowledgement; whether you must also issue BIR-registered official receipts is for your accountant.
11. **Legal review needed (not legal advice):** Philippine Data Privacy Act (RA 10173) — privacy notice, NPC registration if applicable,
    breach-notification process, retention periods for IDs/screenshots/backups, borrower rights requests; lending regulation (Lending Company
    Regulation Act / SEC rules, Truth in Lending disclosures, fair debt-collection rules for reminders); which messages a borrower may opt out of;
    use of credit scores in lending decisions; the wording of the Privacy and Interest & charges pages and the loan agreement.
12. **Audit viewer / delivery log** list the latest 1000 rows each (Supabase's per-request cap); the audit-log **export** includes everything.

## 7. Manual actions (yours — I did none of these)

**Supabase — SQL Editor, in this order** (each file is safe to run again; or run the combined `run-in-supabase.sql` once). Make a backup first.
1. `security-phase1.sql` → expect `tables_without_rls = 0`, `users_new_columns = 2`, `new_tables = 2` *(you ran this)*
2. `integrity-phase2.sql` → audit log, payment reversal, constraints
3. `cashflow-phase3.sql` → expect `1, 2, 1`
4. `notifications-phase4.sql` → expect `1, 1, 1`
5. `reconciliation-phase5.sql` → expect `1, 2`
Phase 6 needs **no SQL**. Until a file is run, the app keeps working and the admin shows a banner naming what is missing.

**Vercel → Environment Variables** (names only):
- Required: `SESSION_SECRET` (32+ random characters), `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `CRON_SECRET`.
- For phone notifications: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`.
- Optional: `REQUIRE_SECURITY_MIGRATION=1` (after step 1 above), `NEXT_PUBLIC_SITE_URL` (only to override `https://reycredits.com`, e.g. staging), `ALLOWED_ORIGINS`, `LENDER_SIGNATURE_DATA_URI`, `NOTICE_SEND_DELAY_MS`.

**Vercel → Domains** (no DNS change needed, DNS stays as it is):
- `reycredits.com` = the production domain. If `www.reycredits.com` is listed, it may stay attached: the app now answers it with a permanent redirect to `https://reycredits.com` (keeps path). You may also set "Redirect to reycredits.com" in Vercel's domain settings; both together are fine.
- Keep the `*.vercel.app` address: it still works as a fallback and is marked `noindex` so search engines only list reycredits.com.

**Admin app:**
- Settings → Company → **Portal link** = `https://reycredits.com` (a yellow banner appears if it is anything else; empty now falls back to reycredits.com).
- Settings → Notifications: check the reminder days (default 3,2,1,0 = unchanged).
- Optional: Google Search Console → add `reycredits.com` → submit `https://reycredits.com/sitemap.xml`.

**Ongoing:** weekly backup (`scripts\backup-supabase.cmd`, `BACKUP.md`), quarterly restore drill.

## 8. Deployment checklist (in this order)

1. Back up the database (`BACKUP.md` §2).
2. Run any of the SQL files in §7 not yet run; check each verification result.
3. Push to `main` → Vercel builds. Wait for "Ready".
4. Open `https://reycredits.com` → sign in as admin. No yellow/red banner should show (if one does, it names what to do).
5. Smoke test (5 minutes): open a loan → Record payment on a test loan → receipt email arrives → Reverse it (reason + password) → Audit log shows both.
   Collections → Dashboard; Cash flow; Exports → Payments CSV; Verify payments; Credit scores → Portfolio risk.
6. As a test borrower: portal → Statement (PDF) downloads; How to pay → report a small test payment → it shows "Checking" → reject it in Verify payments → borrower gets the email.
7. `https://www.reycredits.com/privacy` should land on `https://reycredits.com/privacy`.
8. Next day, Email log → Delivery log: the 9:00 AM (01:00 UTC) job's reminders show once, never twice.
Rollback: Vercel → Deployments → previous deployment → "Promote". The SQL is additive, so older code keeps working with it.

## 9. Phases

- **Phase 1 — critical security:** DONE (§2–§4).
- **Phase 2 — financial integrity:** DONE (§10).
- **Phase 3 — collections dashboard, cash flow & expenses, reports/exports:** DONE (§11).
- **Phase 4 — borrower portal, statements/receipts, notification settings, delivery log:** DONE (§12).
- **Phase 5 — payment reconciliation (manual verification) and credit analytics (guidance only):** DONE (§13).
- **Phase 6 — canonical domain, performance, backup/restore, final testing:** DONE (§14).

## 10. Phase 2 details

New: `integrity-phase2.sql`, `lib/audit.ts`, `app/admin/audit/page.tsx`, `features/admin/audit-log.tsx`, `tests/integrity.test.js`.
Changed: `lib/functions.ts` (`recordPayment`, `reversePayment`, `deleteBorrower`, `updateBorrower`, loan validation, audit calls, `getAuditLog`, status check), `app/api/rpc/route.ts`
(unexpected errors now return a plain message to the browser and the detail goes to the server log — closes S12), `features/admin/loan-dialogs.tsx` (reason field, delete and reverse dialogs),
`features/admin/loan-page.tsx` (Reverse button), `components/app/admin-shell.tsx` (Audit log link), `lib/types.ts`, test harness, `run-in-supabase.sql`.

Database (additive only, no row changed or deleted): table `audit_log` + 2 triggers; `payments.status / reversed_at / reversed_by / reverse_reason`; 5 constraints (4 `NOT VALID`);
unique index on (loan, receipt) for active payments — **skipped automatically if duplicate receipts already exist** (the SQL result tells you; the app still blocks new duplicates).

Behaviour changes you will notice:
- Recording a payment with a bad amount/date, a reused reference, or a double click is refused with a plain message.
- Edit loan has a **Reason for the change** box; it is required only when money terms change.
- Payments tab has a **Reverse** button. Delete loan is blocked when the loan has payments.
- Admin → **Audit log**.
- If `integrity-phase2.sql` has not been run, payments and edits still work (nothing is blocked), a red banner says what is missing, and **Reverse** shows "run integrity-phase2.sql first".

Not done / honest limits:
- A database administrator with direct table-owner access could still drop the audit triggers. The triggers stop the app, API keys and the SQL editor's normal `delete`/`update`, not someone who deliberately removes them.
- Existing payments recorded before this version have no audit history (the log starts when the migration is run).
- The audit viewer searches the latest 2,000 records.
- CSV/Excel export of the audit log comes with the reports work in Phase 3.

## 11. Phase 3 details: collections dashboard, cash flow & expenses, exports

New: `cashflow-phase3.sql`, `features/admin/collections-dashboard.tsx`, `features/admin/cashflow.tsx`, `features/admin/exports.tsx`, `app/admin/cashflow/page.tsx`, `app/admin/exports/page.tsx`, `tests/cashflow.test.js`.
Changed: `lib/functions.ts` (`getCollectionsDashboard`, `getCashFlow`, `addCashEntry`, `updateCashEntry`, `voidCashEntry`, `exportReport`, `getExportList`; `recordPayment` now stores who recorded the payment; status check),
`features/admin/collections.tsx` (Dashboard tab; the old view is the "Payments received" tab), `components/app/admin-shell.tsx` (Cash flow, Exports links; banner text), `features/admin/audit-log.tsx` (Cash flow / Exports filters), test harness, `run-in-supabase.sql`.
`lib/engine.ts` is **unchanged**; every figure comes from the engine's own `liveLoanFigures`.

Database (additive only): table `cash_entries` (RLS on, DELETE/TRUNCATE refused by trigger), `payments.received_by`.

What it does:
- **Collections dashboard:** expected vs collected this month and for 6 months, overdue total, due today / next 7 days, partial vs missed, AR aging (1-30 / 31-60 / 61-90 / 90+ days), per-collector totals, bank and search filters. Each loan's whole overdue amount goes in the bucket of its oldest unpaid due date, so the buckets always add up to the overdue total (checked by a test).
  *Partial* = paid something since the oldest unpaid due date; *missed* = nothing since.
- **Cash flow:** monthly money in and out, running balance, income statement. Loan payments and releases are read from the loans, never retyped. Only the interest, fees and penalties inside a payment are income: **principal returned, capital added and owner withdrawals are not income** (tested). Waivers and reversed payments never count. Cash basis: a payment counts in the month received, a release in the month the loan started.
- **Entries:** capital, expenses, owner withdrawals, other income/outflow. Editing needs a reason; **voiding** needs a reason and your password; nothing is deleted. All three are in the audit log.
- **Exports (CSV, opens in Excel):** active, completed and overdue loans, payments, collections by month, releases, cash flow, cash entries, borrower summary, audit log. Admin only, audit-logged (report, row count, date range; never the data), 20 per hour, and reports with borrowers' contact details need your password. Cells that start with = + - @ are neutralised against spreadsheet formula injection. Excel-native .xlsx is not offered: CSV only.

Limits (honest):
- The cash balance starts at zero on the first month of the range, so add your starting capital as an entry for it to equal real cash. It is a bookkeeping view, not a bank reconciliation (that is Phase 5).
- Payments recorded before this version show as "Not recorded" in the collector table.
- Per-collector is who *recorded* the payment in the app, not who physically received the cash.
- The dashboard reads every loan on each load; fine at the current size, to be revisited in Phase 6.
- Exported files with personal details are only as safe as where you put them. Data Privacy Act obligations (consent, retention, breach notice) are for your lawyer; nothing here claims compliance.

Tests actually run: `npx tsc --noEmit` clean; `npm test` 652 PASS / 0 FAIL (27 files, new `cashflow.test.js` 77 checks); `next build` OK; browser test 114 PASS / 0 FAIL (dashboard, add/void entry with wrong then right password, both export types).
Manual: run `cashflow-phase3.sql` in Supabase (the app works without it; the banner tells you what is missing, and adding entries says to run it).

## 12. Phase 4 details: borrower documents, notification settings, duplicate-proof sending, delivery log

New: `notifications-phase4.sql`, `features/portal/documents.tsx`, `features/admin/notifications-admin.tsx`, `tests/notifications.test.js`.
Changed: `lib/functions.ts` (`getMyDocument`, `getNotificationPrefs`, `saveNotificationPrefs`, `getDeliveryLog`; reminders/statements claim a one-time key; reminder emails and announcements respect borrower choices; every phone notification goes through the borrower's choices and the delivery log; receipt emails logged; new settings `NOTIFY_REMINDERS`, `NOTIFY_STATEMENTS`, `REMINDER_DAYS` with validation), `lib/pdf-documents.ts` (payment receipt PDF), `app/api/rpc/route.ts` (3 borrower functions), portal (`features/portal/portal.tsx`), Settings → Notifications tab, Email log → Delivery log tab, announcements result, test harness, `run-in-supabase.sql`.
`lib/engine.ts` unchanged.

Database (additive only): tables `notification_prefs` and `notification_log` (RLS on) and a partial unique index `notification_log_dedupe`.

Behaviour:
- **Borrower portal:** each loan has *Statement (PDF)* and *Loan agreement (PDF)*; each payment has a receipt download. The server checks the loan belongs to the signed-in borrower (another borrower's loan and a non-existent loan give the same "Document not found"), refuses receipts for waivers and reversed payments, limits downloads to 40/hour, and writes `document.download` to the audit log.
- **Borrower choices (Profile → Notifications):** reminder emails, announcement emails, and four kinds of phone notifications. No saved choice = everything on (same as before). Statements, receipts, loan documents and late-fee notices are always emailed because they are records of the account. If the admin presses *Send reminder* for a borrower who turned reminder emails off, the email is still not sent and the result says so.
- **Duplicate prevention:** each scheduled reminder has a key (loan + due date + days-before) and each statement a key (loan + month). The job claims the key in the database *before* sending; the unique index lets only one claim through, so the Run button, a retry, or two runs at the same moment cannot send twice (tested with two simultaneous runs). A claim stuck for 30 minutes (crashed send) is released. `&force=1` still sends deliberately. Before the SQL is run, the older "once a day" check still applies.
- **Admin:** Settings → Notifications switches scheduled reminders/statements on or off and sets the reminder days (default 3,2,1,0 = unchanged). Email log → Delivery log shows every scheduled email and phone notification with sent / failed / skipped and why, plus how many borrowers turned each thing off.

Limits (honest):
- The receipt PDF is a computer-generated acknowledgement of payment. Whether you must also issue a BIR-registered official receipt is a question for your accountant / lawyer; this does not replace one.
- Opt-outs for reminders/announcements: confirm with your lawyer which messages a borrower may refuse under your loan agreement and the Data Privacy Act; the always-sent list above is a sensible default, not legal advice.
- Phone notifications that reach no device are not logged (to keep the log readable); email results are also in the Emails tab.
- The receipt shows the balance as of the day it is downloaded, not the balance right after that payment.

Tests actually run: `npx tsc --noEmit` clean; `npm test` 704 PASS / 0 FAIL (28 files, new `notifications.test.js` 52 checks, real PDF rendering for statement, agreement and receipt); `next build` OK; browser test 122 PASS / 0 FAIL (portal downloads, notification switch, Settings reminder days, Delivery log).
Manual: run `notifications-phase4.sql` in Supabase. The app works without it (everything on, delivery log says "not set up").

## 13. Phase 5 details: payment reports to verify, portfolio credit risk

New: `reconciliation-phase5.sql`, `features/portal/report-payment.tsx`, `features/admin/reconciliation.tsx`, `app/admin/reconciliation/page.tsx`, `features/admin/credit-analytics.tsx`, `tests/reconciliation.test.js`, `tests/browser/proof.png`.
Changed: `lib/functions.ts` (`submitPaymentProof`, `getMyPaymentSubmissions`, `cancelPaymentSubmission`, `listPaymentSubmissions`, `countPaymentSubmissions`, `getSubmissionImage`, `addUnappliedPayment`, `applyPaymentSubmission`, `rejectPaymentSubmission`, `getCreditAnalytics`; status check), `lib/email-templates.ts` (2 emails), `app/api/rpc/route.ts` (3 borrower functions), portal How to pay, admin menu (Verify payments + badge), Credit scores (Portfolio risk tab), test harness, `run-in-supabase.sql`.
`lib/engine.ts` unchanged (the existing score is reused, not changed).

Database (additive only): table `payment_submissions` (RLS on, DELETE/TRUNCATE refused by trigger).

**Reconciliation — never automatic:**
- A borrower reports a payment (loan, amount, date, method, reference, optional screenshot). It is stored as *pending* and **nothing changes on the loan**. You get an email.
- You can also note money that arrived but isn't matched to a loan ("Add money received").
- Each report shows checks in words: reference already recorded (would count twice), same reference on another report, amount vs the bill due, paid before the loan started, loan already paid, no reference, no screenshot, and always: *a screenshot can be edited — confirm the money is in your account*.
- **Verify and apply** stays disabled until you tick "I checked our GCash / bank account and this money is there"; the server also refuses without it. It then records the payment through the normal Record payment path (same validation, duplicate guard, receipt email, audit). Two admins pressing at once can't both apply it. If the payment is refused (e.g. duplicate reference), the report goes back to pending.
- Reject needs a reason; the borrower is emailed it. Borrowers can cancel their own waiting report. Nothing is ever deleted.
- Limits: screenshots must be a real JPG/PNG/WebP (checked by content), shrunk in the browser, max ~600 KB; 5 waiting reports per borrower, 10 per day; a reference already on the loan can't be reported.

**Credit analytics — guidance only:** Credit scores → Portfolio risk shows money outstanding, PAR 1/30/60/90 (share of the balance in loans overdue by more than N days), money owed by score grade, top-5 concentration, largest balances, and a watch list where each borrower has the reason in words (days overdue, slipping, repeated partial payments, many loans at once, large share of the book, grade E). It never approves, declines or changes anything, and says so on screen. "How the score works" explains the weights.

Limits (honest):
- Screenshots are kept in the database (compressed). They contain personal and financial data: covered by your privacy notice and retention policy — confirm with your lawyer how long to keep them.
- Matching a transfer to a loan is manual; there is no bank or GCash feed (none exists for personal accounts without a partner agreement).
- Using scores in lending decisions may carry fair-treatment and data-privacy obligations; check with your lawyer.

Tests actually run: `npx tsc --noEmit` clean; `npm test` 763 PASS / 0 FAIL (29 files, new `reconciliation.test.js` 59 checks); `next build` OK; browser test 130 PASS / 0 FAIL (borrower reports with a screenshot, admin opens it, apply disabled until confirmed, one real payment recorded, Portfolio risk tab). Two older browser checks were updated because How to pay now lists loan names in the report form.
Manual: run `reconciliation-phase5.sql` in Supabase. Until then the portal says "message us your receipt" and the admin page says what to run.

## 14. Phase 6 details: one address, performance, backups

New: `lib/site.ts` (the site's address in one place), `middleware.ts`, `app/robots.ts`, `app/sitemap.ts`, `public/og.png` (1200×630 share picture),
`BACKUP.md`, `backup-check.sql`, `scripts/backup-supabase.cmd`, `tests/performance.test.js`, `tests/site.test.js`.
Changed: `app/layout.tsx` (metadataBase, canonical, Open Graph, Twitter card), `app/privacy` and `app/disclosure` (own canonical), admin and
portal layouts (`noindex`), `lib/functions.ts` (Portal link fallback, status check, paged reads, batched credit scores), admin banner, test harness.
`lib/engine.ts` unchanged.

**Canonical domain https://reycredits.com**
- Emails, set-password links, canonical tags, Open Graph, sitemap and robots.txt all use `siteUrl()` = `https://reycredits.com` (override only with a valid https `NEXT_PUBLIC_SITE_URL`).
- An empty Settings → Portal link now falls back to it (before, emails could get a dead button); a Portal link on another host shows a banner.
- `www.reycredits.com` → **308** redirect to `https://reycredits.com`, same path and query (POSTs stay POSTs).
- The `*.vercel.app` address and previews keep working (fallback) and send `X-Robots-Tag: noindex, nofollow`. Admin and portal pages are `noindex` everywhere; robots.txt blocks `/admin`, `/portal`, `/api`, `/reset`.
- DNS was not touched.

**Performance and a correctness bug found on the way**
- **Found:** Supabase returns at most **1000 rows per request** unless asked for more, silently. The batch reads behind the loan list, reports,
  collections, cash flow, credit scores, exports and the scheduled reminders read all payments in one request. Once the book passes 1000 payments
  (e.g. 85 loans × 12 months), those screens would have quietly ignored the rest: wrong balances on lists, wrong totals, missed reminders, with no error.
  Single-loan pages (which read one loan's payments) were not affected.
- **Fixed:** all of those reads now page through every row (`selectAll`), payments are fetched in groups of 150 loans, and put back in date order.
  The test `performance.test.js` builds 400 loans / 4,400+ payments with the 1000-row cap switched on and checks that every screen and export counts every payment.
- Credit scores went from one database request per loan to one for all loans. Measured on that 400-loan book (in-memory, so it shows request
  counts more than real timing): 5–18 requests per screen regardless of the number of loans, each well under a second.

**Backups:** see `BACKUP.md` — weekly copy with the Supabase CLI (Windows script included), a read-only check query to prove a restore is complete,
restore into a new project then switch two Vercel variables, a quarterly restore drill, and what lives outside the database.

Tests actually run: see §5 (final numbers).

## 15. Fix after Phase 6: Sign out did nothing (bug introduced in Phase 1)

Reported by you: pressing **Sign out** went straight back to the portal.
Cause: the Phase 1 same-origin check (S7) made every POST require a JSON content type, including `/api/logout`; the Sign out button sent no
content type, so the server refused it (403), the session cookie stayed, and the app's jump to `/` sent you back into the portal. The browser
tests never pressed Sign out, so this was missed.
Fix: `/api/logout` still only accepts calls from the site's own pages (Origin / Sec-Fetch-Site), but no longer needs a JSON body; the button
sends JSON anyway, checks the answer, does a full page load to the sign-in page, and says "Couldn't sign out" instead of silently bouncing if it
ever fails. New checks: `security.test.js` (+2) and the browser test now signs out as a borrower and as an admin and confirms the cookie is gone
and `/portal` / `/admin` ask for a new sign-in. No other call had the same problem (`/api/rpc` already sends JSON).

## 16. New feature: short-term loans (one payment after a few days)

Asked for: loans paid back after a number of days, less than a month. Your choices: **flat % for the whole term**, **one payment on the due date**,
**same penalty rate as monthly loans**.

How it works:
- Loan form → *How it is paid back* → **Short-term: one payment after a few days** → *Pay back after (days)*, 1–31. The rate field becomes
  *Interest for the whole term (%)*. Example: ₱10,000, 15 days, 10% → interest ₱1,000, one payment of ₱11,000 (+ any processing fee) due start + 15 days.
- Stored as `terms = 1` plus `loans.term_days`. The server recomputes the totals with the same formula and refuses mismatches, more than 31 days,
  or a short-term loan with more than one payment. Changing a loan between monthly and short-term needs a written reason (audit `loan.terms_change`).
- After the due date, an unpaid balance is charged the normal penalty rate (the loan's own or the company default) on the due date, then monthly
  from the due date while it stays unpaid — the same rule monthly loans use.
- Agreement PDF: "one (1) payment, N days after the start date", the due date, and "Interest for the N-day term (flat)". New-loan email, statement,
  admin loan page and portal show "15 days (one payment)", "Amount due" and the due date instead of monthly wording.
- The form shows the **monthly equivalent** (10% for 15 days = 20% a month) and a **warning** when a loan of ₱10,000 or less is above 6% a month,
  the SEC nominal-interest ceiling for small loans of up to 4 months. It warns; it does not block. **Check with your lawyer.**

Engine change (`lib/engine.ts`, the first one in this project): an optional `fixedFirstDue` on a loan. When it is absent — every monthly loan — the
code path is exactly the old one; all existing engine/schedule/penalty tests still pass unchanged. When present: the single bill falls on that date,
the "move the first bill earlier for an early month label" rule is skipped, and a payment labelled for the due month or any earlier month counts
toward that one bill (so a loan from Dec 20 due Jan 4 accepts a payment labelled "December").

Database: `shortterm-loans.sql` adds `loans.term_days` (nullable) and a NOT VALID check (1–31 days, terms = 1). Until it is run, saving a
short-term loan is refused with that instruction and nothing is saved; monthly loans are unaffected.

Tests actually run: `tests/shortterm.test.js` (27 checks: maths, engine fixed date vs monthly rule, cross-month label, penalty after due, server
validation, missing-column refusal, agreement text via pdftotext, payment closes it, monthly↔short-term edit with reason); full `npm test`
834 PASS / 0 FAIL; `next build` OK; browser 147 PASS / 0 FAIL (creates a short-term loan through the form, sees the SEC warning, opens the loan).

For your lawyer: the SEC circular for small loans (now SEC MC 14, s. 2025, effective April 1, 2026 per news reports: 6%/month nominal,
12%/month effective, 5%/month late-payment cap, loans ≤ ₱10,000 up to 4 months) — whether it applies to you, and the "SEC MC 3, s. 2022"
reference still written on the Interest & charges page, which is the older circular.
