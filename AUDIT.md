# Rey Credit — Audit, Security Hardening & Plan

Status of this document: **Phase 1 (critical security) is implemented and tested. Phases 2–6 are planned, not built.**
Nothing here has been deployed. Work on a separate branch (`security-phase1`) and deploy only after you approve.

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

### Financial integrity (Phase 2 — found, **not yet fixed**)

| # | Finding | Severity |
|---|---|---|
| F1 | **No audit trail anywhere.** Loan edits, payments, waivers, rate/penalty changes, borrower edits, role changes, config changes and exports leave no record of who/when/old/new. | High |
| F2 | `recordPayment` does no validation: zero/negative/NaN amounts, an unparseable date silently becomes today, free-text method. | High |
| F3 | No duplicate-payment protection: `receipt_no` is not unique; a double-click or retry records the payment twice. The insert, the email and the push are not one unit. | High |
| F4 | There is **no way to edit, reverse or delete a payment from the app** (only by hand in Supabase, with no trail). A mistaken payment can only be fixed by editing the database. | High |
| F5 | `deleteBorrower` deletes the loan and cascades its **entire payment history** irreversibly, with no balance check and no record. | High |
| F6 | DB has no CHECK constraints on money/terms (amount > 0, terms > 0, rate ≥ 0, principal > 0). | Medium |
| F7 | `users.email` and `borrowers.email` are linked by text, not a foreign key; an email change touches both in separate statements. | Low |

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
| `npm test` | exit 0 — all 25 test files, 0 FAIL lines (`security.test.js` rewritten: 68 checks) |
| `npm run build` | succeeded (Next 14.2.35) |
| `npm run test:browser` | exit 0, "all passed" (99 checks; includes the new `/reset` page) |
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

## 9. Plan for the remaining phases (not started)

- **Phase 2 — financial integrity:** append-only `audit_log` (DB triggers block UPDATE/DELETE; actor, action, record, old/new, reason, never secrets); payment validation; unique receipt per loan + idempotency key; admin **reverse** (not delete) payment with reason; soft-delete / archive instead of cascade delete; CHECK constraints; generic server errors.
- **Phase 3 — collections, cash flow, reports:** AR-aging buckets (0-30/31-60/61-90/90+), expected vs actual, due today/week, per-collector; capital/releases/expenses ledger (principal repayment never counted as income); admin-only CSV/Excel exports (audit-logged).
- **Phase 4 — borrower portal & notifications:** receipts, downloadable statements, notification settings + delivery log + duplicate prevention.
- **Phase 5 — reconciliation & credit analytics:** manual-verification payment matching (never auto-confirm from a screenshot), explained risk indicators, no auto approve/reject.
- **Phase 6 — domain, performance, backup docs:** canonical `https://reycredits.com` metadata / canonical / Open Graph, www consistency, Vercel URL kept as fallback, query efficiency, backup & restore runbook, final regression.
