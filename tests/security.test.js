/** Phase 1 security: revocable sessions, per-account + per-IP lockout, no account enumeration, one-time reset links
 *  (no PIN or password is ever emailed), re-authentication for admin account changes, request checks. */
process.env.SESSION_SECRET = "test-secret-test-secret-test-secret-1234";
const Module = require("module");
const fs = require("fs");
const bcrypt = require("bcryptjs");
const { SignJWT } = require("jose");
const { makeFakeDb } = require("./fake-supabase.js");

const RealDate = Date;
let clock = new RealDate("2026-10-24T04:00:00Z").getTime();
global.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(clock); } static now() { return clock; } };
const advance = (min) => { clock += min * 60000; };

const tables = {
  borrowers: [{ id: 1, name: "Old Borrower", email: "old@x.com", contact: "", address: "", valid_id: "", cc_email: "" },
              { id: 2, name: "Good Borrower", email: "good@x.com", contact: "", address: "", valid_id: "", cc_email: "" }],
  loans: [], payments: [], email_log: [], rate_limits: [], password_resets: [], audit_log: [], cash_entries: [], notification_prefs: [], notification_log: [], payment_submissions: [],
  banks: [{ id: 1, name: "BPI Blue Rewards", statement_day: 25, due_day: 8, due_month: "Next Month" }],
  users: [
    { id: 1, email: "old@x.com", password_hash: bcrypt.hashSync("1234", 4), role: "BORROWER", session_version: 0, active: true },
    { id: 2, email: "good@x.com", password_hash: bcrypt.hashSync("7391", 4), role: "BORROWER", session_version: 0, active: true },
    { id: 3, email: "boss@x.com", password_hash: bcrypt.hashSync("Str0ng-admin-pass", 4), role: "ADMIN", session_version: 0, active: true },
    { id: 4, email: "second@x.com", password_hash: bcrypt.hashSync("Second-admin-pass-1", 4), role: "ADMIN", session_version: 0, active: true },
  ],
  config: [{ key: "PENALTY_RATE", value: "3" }, { key: "COMPANY_NAME", value: "Rey Credit" }, { key: "LENDER_NAME", value: "Rey F." },
    { key: "SUPPORT_EMAIL", value: "b@x.com" }, { key: "SUPPORT_PHONE", value: "0968" }, { key: "COMPANY_ADDR", value: "Rizal" }, { key: "LENDER_ADDR", value: "Rizal" },
    { key: "PORTAL_URL", value: "https://reycredits.com" }, { key: "GCASH_ACCOUNT", value: "0968" }, { key: "BPI_ACCOUNT", value: "065" }, { key: "MARIBANK_ACCOUNT", value: "171" }, { key: "OFFICE_HOURS", value: "Mon-Sat" }],
};
const fakeDb = makeFakeDb(tables);
let limiterTableMissing = false;
const db = { from(name) {
  if ((name === "rate_limits") && limiterTableMissing) throw new Error('relation "rate_limits" does not exist');
  return fakeDb.from(name);
} };
const sent = [];
const orig = Module._load;
Module._load = function (request) {
  if (request.endsWith("/supabase") || request === "./supabase") return { db: () => db };
  if (request.endsWith("/mailer") || request === "./mailer") return { sendMail: async (m) => { sent.push(m); return { success: true, id: "rs" }; } };
  if (request.endsWith("/pdf-documents") || request === "./pdf-documents") return { renderAgreementPdf: async () => Buffer.from("pdf") };
  return orig.apply(this, arguments);
};
const fns = require("../lib/functions");
const { runWithContext } = require("../lib/context");
const sec = require("../lib/security");
const { sessionFromToken } = require("../lib/auth");

let failures = 0;
const check = (label, cond, detail) => { console.log((cond ? "PASS " : "FAIL ") + label + (cond || !detail ? "" : "  -> " + detail)); if (!cond) failures++; };
const as = (ip, fn, actor) => runWithContext({ ip, actor, role: actor ? "ADMIN" : undefined }, fn);
const form = (over) => ({ name: "Ally Zzandra", email: "ally@x.com", contact: "0917", idNum: "ID1", address: "Rizal", ccEmail: "",
  loanName: "Credit-To-Cash (20,000)", loanType: "Cash Loan", principal: 20000, rate: 3, terms: 6, fee: 0, startDate: "2026-06-10",
  dueDay: 8, partner: "BPI Blue Rewards", totalInterest: 3600, totalPayable: 23600, monthlyAmort: 3933.33, lateFee: 0, lateFeeFrom: "", ...over });
const tokenOf = (html) => (String(html).match(/\/reset#t=([A-Za-z0-9_-]+)/) || [])[1];
const signToken = (u, sv) => new SignJWT({ email: u.email, role: u.role, sub: u.email, sv }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("1h").sign(new TextEncoder().encode(process.env.SESSION_SECRET));
const user = (email) => tables.users.find((u) => u.email === email);

(async () => {
  /* ---- 1. new borrower: no password or PIN is ever created or emailed ---- */
  const r0 = await as("1.1.1.1", () => fns.addNewBorrower(form()));
  const ally = user("ally@x.com");
  check("a new borrower is saved and told a set-password link was sent", r0.success && r0.setupSent === true && !("pin" in r0), JSON.stringify(r0));
  check("their login starts with a password nobody knows", !!ally && !bcrypt.compareSync("1234", ally.password_hash) && ally.password_hash.length > 20);
  const welcome = sent.filter((m) => /Welcome/.test(m.subject)).pop();
  const setupToken = welcome && tokenOf(welcome.html);
  check("the welcome email has a one-time link and no PIN", !!setupToken && !/Your PIN|letter-spacing:4px/.test(welcome.html), welcome && welcome.html.slice(0, 80));
  const stored = tables.password_resets[0];
  check("only a hash of the token is stored", !!stored && stored.token_hash.length === 64 && !JSON.stringify(tables.password_resets).includes(setupToken));
  const logged = tables.email_log.filter((l) => l.email_type === "welcome").pop();
  check("the email log never keeps the token", !!logged && !String(logged.body_html || "").includes(setupToken));

  /* ---- 2. completing the link: strength rules, single use, expiry ---- */
  let r = await as("2.2.2.2", () => fns.completePasswordReset(setupToken, "short"));
  check("a weak password is refused and the link stays usable", r.success === false && /at least 8/.test(r.msg) && !tables.password_resets[0].used_at);
  r = await as("2.2.2.2", () => fns.completePasswordReset(setupToken, "11111111"));
  check("an obvious password is refused", r.success === false && /too easy/.test(r.msg));
  r = await as("2.2.2.2", () => fns.completePasswordReset(setupToken, "Zebra-new-pass-9"));
  check("a good password sets it", r.success === true && bcrypt.compareSync("Zebra-new-pass-9", user("ally@x.com").password_hash));
  r = await as("2.2.2.2", () => fns.completePasswordReset(setupToken, "Another-pass-77"));
  check("the same link cannot be used twice", r.success === false && /not valid any more/.test(r.msg) && bcrypt.compareSync("Zebra-new-pass-9", user("ally@x.com").password_hash));
  r = await as("3.3.3.3", () => fns.validateLogin("ally@x.com", "Zebra-new-pass-9"));
  check("they can then sign in", r.success === true && r.role === "BORROWER");

  await as("4.4.4.4", () => fns.resetPasswordToDefault("good@x.com"));
  const tk = tokenOf(sent[sent.length - 1].html);
  advance(61);
  r = await as("4.4.4.4", () => fns.completePasswordReset(tk, "Plum-new-pass-1"));
  check("a reset link expires after 1 hour", r.success === false && bcrypt.compareSync("7391", user("good@x.com").password_hash));
  advance(120);   // let the reset-request limits pass again

  /* ---- 3. forgot password: link not PIN, no enumeration, limits ---- */
  const adminBefore = user("boss@x.com").password_hash, sentBefore = sent.length;
  r = await as("5.5.5.5", () => fns.resetPasswordToDefault("boss@x.com"));
  const rGhost = await as("5.5.5.5", () => fns.resetPasswordToDefault("ghost@x.com"));
  check("an admin is never reset by email; same answer as an unknown address", r.success && rGhost.success && r.msg === rGhost.msg && sent.length === sentBefore && user("boss@x.com").password_hash === adminBefore);
  r = await as("5.5.5.5", () => fns.resetPasswordToDefault("good@x.com"));
  const m = sent[sent.length - 1];
  check("a borrower is emailed a link, never a PIN or password", r.success && m.to === "good@x.com" && !!tokenOf(m.html) && !/\b\d{4}\b<\/div>/.test(m.html) && bcrypt.compareSync("7391", user("good@x.com").password_hash));
  const prev = tokenOf(m.html);
  advance(1);
  const olderRows = tables.password_resets.filter((p) => p.email === "good@x.com");
  await as("5.5.5.6", () => fns.resetPasswordToDefault("good@x.com"));
  check("asking again makes the earlier link stop working", olderRows.length >= 1 && (await as("9.9.9.9", () => fns.completePasswordReset(prev, "Plum-new-pass-1"))).success === false);
  await as("5.5.5.7", () => fns.resetPasswordToDefault("good@x.com"));
  r = await as("5.5.5.8", () => fns.resetPasswordToDefault("good@x.com"));
  check("more than 3 reset links an hour for one account is refused", r.success === false && /Too many reset requests/.test(r.msg));
  const rl = tables.email_log.filter((l) => l.email_type === "reset_link").pop();
  check("a reset email is logged without its body", !!rl && !rl.body_html);
  advance(61);
  let ipHits = 0;
  for (let i = 0; i < 12; i++) { const x = await as("6.6.6.6", () => fns.resetPasswordToDefault(`nobody${i}@x.com`)); if (x.success === false) ipHits++; }
  check("one IP address cannot spray reset requests either", ipHits >= 2, String(ipHits));

  /* ---- 4. login lockout ---- */
  advance(120);
  for (let i = 1; i <= 4; i++) { r = await as("7.7.7.7", () => fns.validateLogin("good@x.com", "0000")); if (i === 4) check("4 wrong attempts: still just 'wrong password'", r.success === false && !r.locked); }
  r = await as("7.7.7.7", () => fns.validateLogin("good@x.com", "0000"));
  check("the 5th wrong attempt locks the account for 15 minutes", r.success === false && r.locked === true && /15 minutes/.test(r.msg), JSON.stringify(r));
  r = await as("8.8.8.8", () => fns.validateLogin("good@x.com", "7391"));
  check("while locked, even the right PIN from another IP is refused", r.success === false && r.locked === true);
  advance(16);
  r = await as("8.8.8.8", () => fns.validateLogin("good@x.com", "7391"));
  check("after the lock expires the right PIN works (old 4-digit PINs keep working)", r.success === true);
  for (let i = 0; i < 5; i++) await as("8.8.8.8", () => fns.validateLogin("good@x.com", "0000"));
  r = await as("8.8.8.8", () => fns.validateLogin("good@x.com", "7391"));
  advance(16);
  const stillLocked = await as("8.8.8.8", () => fns.validateLogin("good@x.com", "7391"));
  check("a repeat lockout lasts longer (1 hour, not 15 minutes)", r.locked === true && stillLocked.locked === true && /minutes/.test(stillLocked.msg) && /\b(4[0-9]|5[0-9]|60) minutes/.test(stillLocked.msg), stillLocked.msg);
  advance(60);

  // no enumeration
  let wrongReal, wrongGhost;
  wrongReal = await as("10.0.0.1", () => fns.validateLogin("old@x.com", "nope"));
  wrongGhost = await as("10.0.0.2", () => fns.validateLogin("ghost2@x.com", "nope"));
  check("wrong password for a real vs an unknown email gives the identical answer", JSON.stringify(wrongReal) === JSON.stringify(wrongGhost), JSON.stringify([wrongReal, wrongGhost]));
  for (let i = 0; i < 4; i++) await as("10.0.0.2", () => fns.validateLogin("ghost2@x.com", "nope"));
  const ghostLock = await as("10.0.0.2", () => fns.validateLogin("ghost2@x.com", "nope"));
  for (let i = 0; i < 4; i++) await as("10.0.0.1", () => fns.validateLogin("old@x.com", "nope"));
  const realLock = await as("10.0.0.1", () => fns.validateLogin("old@x.com", "nope"));
  check("an unknown email locks out exactly like a real one", ghostLock.locked === true && realLock.locked === true && ghostLock.msg === realLock.msg, JSON.stringify([ghostLock, realLock]));

  // per-IP
  advance(2000);
  let ipLocked = false;
  for (let i = 0; i < 25; i++) { const x = await as("11.11.11.11", () => fns.validateLogin(`victim${i}@x.com`, "guess")); if (x.locked) { ipLocked = true; break; } }
  check("one IP address trying many accounts gets locked", ipLocked);
  r = await as("11.11.11.11", () => fns.validateLogin("boss@x.com", "Str0ng-admin-pass"));
  check("...even with a correct admin password while locked", r.locked === true);
  r = await as("12.12.12.12", () => fns.validateLogin("boss@x.com", "Str0ng-admin-pass"));
  check("a different IP is not affected; admin sign-in works", r.success === true && r.role === "ADMIN");
  check("a sign-in result never carries anything beyond email/role/session version", Object.keys(r).sort().join() === "email,role,success,sv");
  check("oversized or non-string input is just refused", (await as("13.13.13.13", () => fns.validateLogin("a@x.com", "x".repeat(500)))).success === false && (await as("13.13.13.13", () => fns.validateLogin({ $ne: 1 }, "x"))).success === false);

  /* ---- 5. sessions can be revoked ---- */
  const bossRow = user("boss@x.com");
  let tok = await signToken(bossRow, 0);
  check("a valid session token is accepted", !!(await sessionFromToken(tok)));
  check("a tampered token is rejected", (await sessionFromToken(tok.slice(0, -3) + "abc")) === null && (await sessionFromToken("junk")) === null && (await sessionFromToken(undefined)) === null);
  check("a token claiming a role the account does not have is rejected", (await sessionFromToken(await signToken({ email: "good@x.com", role: "ADMIN" }, 0))) === null);
  const goodTok = await signToken(user("good@x.com"), 0);
  r = await as("14.14.14.14", () => fns.changeUserPassword("good@x.com", "Plum-new-pass-1", "7391"), "good@x.com");
  check("changing your own password works with your current one", r === "Success", String(r));
  check("...and signs out every older session of that account", (await sessionFromToken(goodTok)) === null && user("good@x.com").session_version === 1);
  check("...while a session made after the change works", !!(await sessionFromToken(await signToken(user("good@x.com"), 1))));
  r = await as("14.14.14.14", () => fns.changeUserPassword("good@x.com", "Third-pass-123", "wrong"), "good@x.com");
  check("the current password is required", /current password is wrong/.test(String(r)));
  r = await as("14.14.14.14", () => fns.changeUserPassword("good@x.com", "abc", "Plum-new-pass-1"), "good@x.com");
  check("a weak new password is refused", /at least 8/.test(String(r)));
  for (let i = 0; i < 5; i++) r = await as("14.14.14.14", () => fns.changeUserPassword("good@x.com", "Fourth-pass-12", "bad"), "good@x.com");
  r = await as("14.14.14.14", () => fns.changeUserPassword("good@x.com", "Fourth-pass-12", "Plum-new-pass-1"), "good@x.com");
  check("guessing the current password is rate limited", /Too many/.test(String(r)), String(r));
  advance(20);

  const t4 = await signToken(user("second@x.com"), 0);
  r = await as("15.15.15.15", () => fns.updateUserAdmin(4, { active: false }), "boss@x.com");
  check("admin changes need the admin's own password", r.success === false && /Enter your password/.test(r.msg));
  r = await as("15.15.15.15", () => fns.updateUserAdmin(4, { active: false, confirmPassword: "wrong" }), "boss@x.com");
  check("a wrong confirmation is refused", r.success === false && /not right/.test(r.msg));
  r = await runWithContext({ ip: "x" }, () => fns.updateUserAdmin(4, { active: false, confirmPassword: "Str0ng-admin-pass" }));
  check("with no signed-in caller nothing is allowed", r.success === false);
  r = await as("15.15.15.15", () => fns.updateUserAdmin(4, { role: "SUPERUSER", confirmPassword: "Str0ng-admin-pass" }), "boss@x.com");
  check("an unknown role is refused", r.success === false && /ADMIN or BORROWER/.test(r.msg));
  r = await as("15.15.15.15", () => fns.updateUserAdmin(4, { password: "short", confirmPassword: "Str0ng-admin-pass" }), "boss@x.com");
  check("an admin password needs 12+ characters", r.success === false && /at least 12/.test(r.msg));
  r = await as("15.15.15.15", () => fns.updateUserAdmin(3, { active: false, confirmPassword: "Str0ng-admin-pass" }), "boss@x.com");
  check("you cannot deactivate yourself", r.success === false && /your own account/.test(r.msg));
  r = await as("15.15.15.15", () => fns.updateUserAdmin(4, { active: false, confirmPassword: "Str0ng-admin-pass" }), "boss@x.com");
  check("deactivating another admin works and signs them out at once", r.success === true && (await sessionFromToken(t4)) === null && user("second@x.com").active === false);
  r = await as("15.15.15.15", () => fns.validateLogin("second@x.com", "Second-admin-pass-1"));
  check("a deactivated account cannot sign in", r.success === false);
  r = await as("15.15.15.15", () => fns.updateUserAdmin(1, { role: "ADMIN", confirmPassword: "Str0ng-admin-pass" }), "boss@x.com");
  check("promoting a borrower works (and signs them out)", r.success === true && user("old@x.com").role === "ADMIN" && user("old@x.com").session_version === 1);
  user("old@x.com").role = "BORROWER"; user("old@x.com").session_version = 0;
  r = await as("15.15.15.15", () => fns.updateUserAdmin(3, { role: "BORROWER", confirmPassword: "Str0ng-admin-pass" }), "boss@x.com");
  check("an admin cannot demote themselves either", r.success === false && /your own account/.test(r.msg));
  user("second@x.com").active = true;

  /* ---- 6. weak default passwords ---- */
  const a = await fns.auditWeakPasswords();
  check("finds the borrower still on 1234", a.success && a.count === 1 && a.users[0].email === "old@x.com", JSON.stringify(a));
  r = await as("16.16.16.16", () => fns.resetWeakPasswords("nope"), "boss@x.com");
  check("securing weak accounts needs the admin's password", r.success === false && user("old@x.com") && bcrypt.compareSync("1234", user("old@x.com").password_hash));
  const n0 = sent.length;
  r = await as("16.16.16.16", () => fns.resetWeakPasswords("Str0ng-admin-pass"), "boss@x.com");
  const wm = sent[sent.length - 1];
  check("the old 1234 stops working at once and the borrower gets a link, not a PIN", r.success && r.changed === 1 && r.emailed === 1 && sent.length === n0 + 1 && wm.to === "old@x.com" && !!tokenOf(wm.html) && !bcrypt.compareSync("1234", user("old@x.com").password_hash));
  check("nobody is left on 1234", (await fns.auditWeakPasswords()).count === 0);

  /* ---- 7. limiter table missing ---- */
  limiterTableMissing = true; sec.resetLimiterForTests();
  r = await as("17.17.17.17", () => fns.validateLogin("boss@x.com", "Str0ng-admin-pass"));
  check("without the migration sign-in still works (limits fall back to this server's memory)", r.success === true && sec.limiterDegraded() === true);
  for (let i = 0; i < 5; i++) r = await as("17.17.17.18", () => fns.validateLogin("good@x.com", "bad"));
  check("...and the fallback still locks after 5 wrong passwords", r.locked === true);
  process.env.REQUIRE_SECURITY_MIGRATION = "1";
  r = await as("17.17.17.19", () => fns.validateLogin("boss@x.com", "Str0ng-admin-pass"));
  check("with REQUIRE_SECURITY_MIGRATION=1 sign-in refuses to run without the migration", r.success === false && /temporarily unavailable/.test(r.msg));
  delete process.env.REQUIRE_SECURITY_MIGRATION; limiterTableMissing = false; sec.resetLimiterForTests();
  const st = await fns.getSecurityStatus();
  check("the status check reports a complete setup", st.success && st.ok === true && st.missing.length === 0, JSON.stringify(st));
  limiterTableMissing = true;
  const st2 = await fns.getSecurityStatus();
  check("...and names what is missing", st2.ok === false && st2.missing.includes("rate_limits"));
  limiterTableMissing = false;

  /* ---- 8. request checks, password rules, config keys ---- */
  const H = (o) => ({ get: (k) => o[k.toLowerCase()] ?? null });
  check("same-origin JSON POST is allowed", sec.sameOriginOk(H({ "content-type": "application/json", origin: "https://reycredits.com", host: "reycredits.com" })));
  check("a POST from another site is blocked", !sec.sameOriginOk(H({ "content-type": "application/json", origin: "https://evil.example", host: "reycredits.com" })));
  check("sign-out from our own page works without a JSON body", sec.sameOriginOk(H({ origin: "https://reycredits.com", host: "reycredits.com", "sec-fetch-site": "same-origin" }), { requireJson: false }));
  check("...but another site still can't sign people out", !sec.sameOriginOk(H({ origin: "https://evil.example", host: "reycredits.com" }), { requireJson: false }) && !sec.sameOriginOk(H({ "sec-fetch-site": "cross-site", host: "reycredits.com" }), { requireJson: false }));
  check("cross-site fetch metadata is blocked", !sec.sameOriginOk(H({ "content-type": "application/json", "sec-fetch-site": "cross-site", host: "reycredits.com" })));
  check("a plain form post (not JSON) is blocked", !sec.sameOriginOk(H({ "content-type": "text/plain", origin: "https://reycredits.com", host: "reycredits.com" })));
  check("the www and vercel hosts work when they are the host being visited", sec.sameOriginOk(H({ "content-type": "application/json", origin: "https://www.reycredits.com", host: "www.reycredits.com" })));
  check("client IP comes from the platform headers", sec.clientIp(H({ "x-vercel-forwarded-for": "1.2.3.4" })) === "1.2.3.4" && sec.clientIp(H({})) === "unknown");
  check("password rules: borrower 8, admin 12, no common or same-character passwords", sec.checkPassword("Abcdef1!", { role: "BORROWER" }) === null && !!sec.checkPassword("Abcdef1!", { role: "ADMIN" }) && !!sec.checkPassword("password", { role: "BORROWER" }) && !!sec.checkPassword("aaaaaaaaaa", { role: "BORROWER" }) && !!sec.checkPassword("rey.flores99", { email: "rey.flores99@x.com" }));
  r = await fns.saveConfig({ "bad key; drop": "x" });
  check("settings with odd key names are refused", r.success === false);
  r = await fns.saveConfig({ SUPPORT_PHONE: "0917" });
  check("normal settings still save", r.success === true);

  const route = fs.readFileSync(__dirname + "/../app/api/rpc/route.ts", "utf8");
  check("the RPC route exposes only sign-in, forgot-password and finish-reset without a session", /PUBLIC_FNS = new Set\(\["validateLogin", "resetPasswordToDefault", "completePasswordReset"\]\)/.test(route));
  check("the RPC route checks the origin and never takes the IP or caller from the body", /sameOriginOk\(req\.headers\)/.test(route) && /runWithContext\(ctx/.test(route) && /args\[0\], args\[1\]/.test(route));

  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
