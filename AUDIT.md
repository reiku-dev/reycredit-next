# Rey Credit — Audit, Security Hardening & Plan

Status of this document: **Phase 1 (critical security) and Phase 2 (financial integrity) are implemented and tested. Phases 3–6 are planned, not built.**
Nothing is deployed by me; you push when you approve. Phase 2 needs `integrity-phase2.sql` run in Supabase first (see §10).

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
| S9 | Next.js 14.2.5 with many published advisories (incl. critical middleware authorization bypass — not exploitable here because the app has no middleware, but the version was unsafe). | High | **Fixed to 14.2.35** (last 14.x). The advisories still listed by `npm audit` for Next need 15.5.x / 16 (a **major** upgrade). See §6. |
| S10 | Other dependencies: undici, ws, cross-spawn, resend's tree, supabase-js (low). | Medium | **Fixed** with a non-breaking `npm audit fix`, resend 4.8.0, supabase-js 2.120.0. Remaining: Next (major), zod (major; used for form validation only, DoS-class advisory), PostCSS nested inside Next. |
| S11 | `saveConfig` accepted any key and unlimited value length. | Low | **Fixed** (key format + length). |
| S12 | Raw `e.message` from the server is returned to the browser for failed RPCs (can leak SQL/constraint text). Sign-in no longer does. | Low | Open → Phase 2 (generic message + server log). |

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

## 5. Tests actually run (this delivery)

| Check | Result |
|---|---|
| `npm run typecheck` | clean (0 errors) |
| `npm test` | exit 0 — all 26 test files, 575 PASS, 0 FAIL (new `integrity.test.js`: 56 checks; `security.test.js`: 68) |
| `npm run build` | succeeded (Next 14.2.35) |
| `npm run test:browser` | exit 0, "all passed" (103 checks; includes `/reset`, reversing a payment and the audit log screen) |
| `npm audit --omit=dev` | 5 remaining (Next major, zod major, 2 low in supabase auth-js, PostCSS inside Next) — see §6 |

Not tested: a real Supabase database, real email delivery, and Vercel itself — the tests use an in-memory fake database and a fake mailer.
The `security-phase1.sql` migration was **not executed** against a real Postgres here; it is plain, idempotent DDL, but run it in a staging copy or read it first.

## 6. Remaining risks / decisions for you

1. **Next.js 15.5.x / 16 upgrade** is what clears the rest of `npm audit` for Next. It is a major upgrade (React 19, async request APIs) and should be its own reviewed branch.
   Most of those advisories concern features this app does not use (image optimizer, middleware, server actions, rewrites).
2. **zod 4** is a major upgrade tied to `react-hook-form` resolvers; the advisory is memory exhaustion on huge arrays and zod only validates forms here.
3. **script-src CSP** needs nonces (middleware) — deferred; the other headers are in.
4. **Admin password reset** is intentionally manual (Supabase table editor or Change password after signing in). Keep a second admin account as a spare.
5. **Rate limiter without the migration** is per-server only. Run the SQL **before** deploying.
6. Borrowers still on weak PINs they chose themselves cannot be detected (only hashes are stored); lockout escalation is the protection.
7. Phase 2 findings F1–F7 above are real and open.
8. Philippine **Data Privacy Act (RA 10173)** and lending-company regulation (SEC / Lending Company Regulation Act) obligations — e.g. NPC registration, breach-notification process, data-sharing agreements, retention periods — need review by a lawyer. This document makes no compliance claim.

## 7. Manual actions (yours — I did not do any of these)

**Supabase**
1. Open a backup first (Database → Backups, or `pg_dump`).
2. SQL Editor → run `security-phase1.sql` (or the combined `run-in-supabase.sql`). Expected last result: `tables_without_rls = 0`, `users_new_columns = 2`, `new_tables = 2`.

**Vercel** (environment variable **names** only)
- Already needed: `SESSION_SECRET` (32+ random chars), `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `CRON_SECRET`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`.
- New, optional: `REQUIRE_SECURITY_MIGRATION=1` (set **after** the SQL is run: sign-in refuses to run without the shared limiter), `ALLOWED_ORIGINS` (comma-separated extra origins; normally unneeded because the request's own host is accepted), `NEXT_PUBLIC_SITE_URL` (fallback for emailed links if Settings → Portal link is empty; default `https://reycredits.com`).
- Settings → **Portal link** should be `https://reycredits.com` so emailed links use the canonical domain.

**DNS**: nothing changed or needed for Phase 1.

## 8. Deployment checklist (do in this order)

1. Run `security-phase1.sql` in Supabase (backup first). 2. Merge the branch / push → Vercel builds. 3. Open the app: no red "Security setup" banner should show in the admin.
4. Sign in as admin (you'll be asked for your password again only for account changes). 5. Settings → Sign-ins → "Email reset link" for a test borrower; open the link from the email; set a password; sign in.
6. Check a wrong-password lockout on a test account. 7. Optionally set `REQUIRE_SECURITY_MIGRATION=1`.
Rollback: redeploy the previous Vercel deployment. The SQL is additive, so the old code keeps working with the new columns/tables present.

## 9. Plan for the remaining phases

- **Phase 2 — financial integrity:** DONE (§10).
- **Phase 3 — collections, cash flow, reports:** DONE (§11). Original plan: AR-aging buckets (0-30/31-60/61-90/90+), expected vs actual, due today/week, per-collector; capital/releases/expenses ledger (principal repayment never counted as income); admin-only CSV/Excel exports (audit-logged).
- **Phase 4 — borrower portal & notifications:** DONE (§12). Original plan: receipts, downloadable statements, notification settings + delivery log + duplicate prevention.
- **Phase 5 — reconciliation & credit analytics:** manual-verification payment matching (never auto-confirm from a screenshot), explained risk indicators, no auto approve/reject.
- **Phase 6 — domain, performance, backup docs:** canonical `https://reycredits.com` metadata / canonical / Open Graph, www consistency, Vercel URL kept as fallback, query efficiency, backup & restore runbook, final regression.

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

Tests actually run: `npx tsc --noEmit` clean; `npm test` 652 PASS / 0 FAIL (27 files, new `cashflow.test.js` 78 checks); `next build` OK; browser test 114 PASS / 0 FAIL (dashboard, add/void entry with wrong then right password, both export types).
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
