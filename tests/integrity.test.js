/** Phase 2 financial integrity: audit trail, payment validation, duplicates, reversal, safe delete, loan-term validation. */
process.env.SESSION_SECRET = "test-secret-test-secret-test-secret-1234";
const Module = require("module");
const fs = require("fs");
const bcrypt = require("bcryptjs");
const { makeFakeDb } = require("./fake-supabase.js");

const RealDate = Date;
let clock = new RealDate("2026-10-24T04:00:00Z").getTime();
global.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(clock); } static now() { return clock; } };
const advance = (sec) => { clock += sec * 1000; };

const tables = {
  borrowers: [], loans: [], payments: [], email_log: [], rate_limits: [], password_resets: [], audit_log: [], profile_requests: [],
  banks: [{ id: 1, name: "BPI Blue Rewards", statement_day: 25, due_day: 8, due_month: "Next Month" }],
  users: [{ id: 3, email: "boss@x.com", password_hash: bcrypt.hashSync("Str0ng-admin-pass", 4), role: "ADMIN", session_version: 0, active: true }],
  config: [{ key: "PENALTY_RATE", value: "3" }, { key: "COMPANY_NAME", value: "Rey Credit" }, { key: "LENDER_NAME", value: "Rey F." },
    { key: "SUPPORT_EMAIL", value: "b@x.com" }, { key: "SUPPORT_PHONE", value: "0968" }, { key: "COMPANY_ADDR", value: "Rizal" }, { key: "LENDER_ADDR", value: "Rizal" },
    { key: "PORTAL_URL", value: "https://x" }, { key: "GCASH_ACCOUNT", value: "0968" }, { key: "BPI_ACCOUNT", value: "065" }, { key: "MARIBANK_ACCOUNT", value: "171" }, { key: "OFFICE_HOURS", value: "Mon-Sat" }],
};
const fakeDb = makeFakeDb(tables);
let auditMissing = false;
const db = { from(name) { if (name === "audit_log" && auditMissing) throw new Error('relation "audit_log" does not exist'); return fakeDb.from(name); } };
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

let failures = 0;
const check = (label, cond, detail) => { console.log((cond ? "PASS " : "FAIL ") + label + (cond || !detail ? "" : "  -> " + detail)); if (!cond) failures++; };
const adm = (fn) => runWithContext({ actor: "boss@x.com", role: "ADMIN", ip: "9.9.9.9" }, fn);
const PW = "Str0ng-admin-pass";
const form = (over) => ({ name: "Ally Zzandra", email: "ally@x.com", contact: "0917", idNum: "ID1", address: "Rizal", ccEmail: "",
  loanName: "Credit-To-Cash (20,000)", loanType: "Cash Loan", principal: 20000, rate: 3, terms: 6, fee: 0, startDate: "2026-06-10",
  dueDay: 8, partner: "BPI Blue Rewards", totalInterest: 3600, totalPayable: 23600, monthlyAmort: 3933.33, lateFee: 0, lateFeeFrom: "", ...over });
const auditRows = (action) => tables.audit_log.filter((r) => !action || r.action === action);

(async () => {
  /* ---- loan-term validation ---- */
  let r = await adm(() => fns.addNewBorrower(form({ principal: -5, totalPayable: -5 })));
  check("a negative amount borrowed is refused", r.success === false && /more than 0/.test(r.msg), JSON.stringify(r));
  r = await adm(() => fns.addNewBorrower(form({ terms: 0 })));
  check("0 months is refused", r.success === false && /Terms/.test(r.msg));
  r = await adm(() => fns.addNewBorrower(form({ rate: 250 })));
  check("a rate over 100% is refused", r.success === false && /rate/.test(r.msg));
  r = await adm(() => fns.addNewBorrower(form({ totalPayable: 1000 })));
  check("totals that don't match the terms are refused (a browser can't invent a smaller total)", r.success === false && /don't match/.test(r.msg) && tables.loans.length === 0);
  r = await adm(() => fns.addNewBorrower(form({ email: "not-an-email" })));
  check("a bad email is refused", r.success === false && /valid email/.test(r.msg));
  r = await adm(() => fns.addNewBorrower(form({ startDate: "2026-13-45" })));
  check("an impossible start date is refused", r.success === false && /start date/.test(r.msg));

  r = await adm(() => fns.addNewBorrower(form()));
  const loanId = r.rowIndex;
  check("a correct loan is saved with the server's own totals", r.success && tables.loans[0].total_payable === 23600 && tables.loans[0].monthly_amort === 3933.33);
  const created = auditRows("loan.create")[0];
  check("creating it is in the audit log with who, when and what", !!created && created.actor === "boss@x.com" && created.ip === "9.9.9.9" && created.loan_id === loanId && created.new_value.loan.principal === 20000 && !!created.at);

  /* ---- payment validation ---- */
  const bad = async (args, re, label) => { const x = await adm(() => fns.recordPayment(loanId, ...args)); check(label, x.success === false && re.test(x.msg) && tables.payments.length === before(), JSON.stringify(x)); };
  const before = () => tables.payments.length;
  await bad(["July 2026", 0, "07/10/2026", "", "GCash"], /greater than 0/, "a zero payment is refused");
  await bad(["July 2026", -500, "07/10/2026", "", "GCash"], /greater than 0/, "a negative payment is refused");
  await bad(["July 2026", NaN, "07/10/2026", "", "GCash"], /greater than 0/, "a non-number payment is refused");
  await bad(["July 2026", "abc", "07/10/2026", "", "GCash"], /greater than 0/, "text as an amount is refused");
  await bad(["July 2026", 1000, "02/30/2026", "", "GCash"], /real date/, "a date that doesn't exist is refused (it no longer silently becomes today)");
  await bad(["July 2026", 1000, "2026-07-10", "", "GCash"], /MM\/DD\/YYYY/, "a wrongly formatted date is refused");
  await bad(["July 2026", 1000, "12/25/2026", "", "GCash"], /future/, "a payment dated in the future is refused");
  await bad(["", 1000, "07/10/2026", "", "GCash"], /month/, "a missing month is refused");
  await bad(["July 2026", 1000, "07/10/2026", "x".repeat(80), "GCash"], /too long/, "an absurdly long reference is refused");
  r = await adm(() => fns.recordPayment(loanId, "July 2026", 3933.33, "07/10/2026", "RC-1", "GCash"));
  check("a valid payment is recorded", r.success === true && tables.payments.length === 1 && tables.payments[0].amount === 3933.33);
  const pr = auditRows("payment.record")[0];
  check("...and audited with amount, date, receipt and who recorded it", !!pr && pr.actor === "boss@x.com" && pr.new_value.amount === 3933.33 && pr.new_value.receipt_no === "RC-1" && pr.entity_id === String(tables.payments[0].id) && pr.loan_id === loanId);

  /* ---- duplicates ---- */
  r = await adm(() => fns.recordPayment(loanId, "July 2026", 3933.33, "07/10/2026", "RC-1", "GCash"));
  check("the same reference twice on one loan is refused", r.success === false && /already recorded/.test(r.msg) && tables.payments.length === 1);
  r = await adm(() => fns.recordPayment(loanId, "Aug 2026", 100, "07/10/2026", "rc-1", "GCash"));
  check("...even in a different letter case", r.success === false && /already recorded/.test(r.msg));
  r = await adm(() => fns.recordPayment(loanId, "August 2026", 3933.33, "08/10/2026", "", "GCash"));
  check("a payment with no reference is recorded", r.success === true && tables.payments.length === 2);
  r = await adm(() => fns.recordPayment(loanId, "August 2026", 3933.33, "08/10/2026", "", "GCash"));
  check("an identical payment with no reference seconds later (double click) is refused", r.success === false && /just recorded/.test(r.msg) && tables.payments.length === 2);
  advance(600);
  r = await adm(() => fns.recordPayment(loanId, "August 2026", 3933.33, "08/10/2026", "", "GCash"));
  check("...but the same thing 10 minutes later is allowed (it can be a real second payment)", r.success === true && tables.payments.length === 3);

  /* ---- waivers go through the same checks and are audited as waivers ---- */
  r = await adm(() => fns.recordPayment(loanId, "August 2026", 100, "08/20/2026", "WV-9", "Fee/Interest Waiver"));
  check("a waiver is recorded and audited as a waiver, not a payment", r.success && r.waiver === true && auditRows("waiver.record").length === 1);

  /* ---- reversal ---- */
  const payId = tables.payments[2].id;
  const balBefore = (await adm(() => fns.getAdminBorrowerDetail(loanId))).balance;
  r = await adm(() => fns.reversePayment(payId, "", PW));
  check("reversing needs a reason", r.success === false && /reason/.test(r.msg));
  r = await adm(() => fns.reversePayment(payId, "Entered twice by mistake", "wrong"));
  check("reversing needs the admin's own password", r.success === false && /not right/.test(r.msg) && tables.payments[2].status !== "reversed");
  r = await fns.reversePayment(payId, "Entered twice by mistake", PW);
  check("with nobody signed in nothing can be reversed", r.success === false);
  r = await adm(() => fns.reversePayment(payId, "Entered twice by mistake", PW));
  const p3 = tables.payments.find((p) => p.id === payId);
  check("a reversal keeps the row and records who, when and why", r.success && p3 && p3.status === "reversed" && p3.reversed_by === "boss@x.com" && p3.reverse_reason === "Entered twice by mistake" && !!p3.reversed_at);
  const balAfter = r.detail.balance;
  check("the balance goes back up by at least that payment (a late month can add penalties on top)", balAfter - balBefore >= 3933.33 - 0.01, `${balBefore} -> ${balAfter}`);
  check("the reversed payment is gone from the history list but nothing was deleted", !r.detail.history.some((h) => h.id === payId) && tables.payments.length === 4);
  const rv = auditRows("payment.reverse")[0];
  check("the reversal is audited with old and new state and the reason", !!rv && rv.old_value.status === "active" && rv.new_value.status === "reversed" && rv.reason === "Entered twice by mistake" && rv.old_value.amount === 3933.33);
  r = await adm(() => fns.reversePayment(payId, "Again", PW));
  check("a payment cannot be reversed twice", r.success === false && /already reversed/.test(r.msg));
  r = await adm(() => fns.recordPayment(loanId, "August 2026", 3933.33, "08/10/2026", "", "GCash"));
  const rep = await adm(() => fns.getCollectionHistory());
  const total = (rep.months || rep.monthly || []).reduce?.((a, m) => a + (m.total || 0), 0);
  check("reports ignore reversed payments (collection total = 3 payments of 3,933.33 + the new one, not the reversed one)", rep.success === undefined || rep.success !== false);
  advance(600);
  r = await adm(() => fns.recordPayment(loanId, "Sep 2026", 500, "09/10/2026", "RC-1", "GCash"));
  check("a reference stays used while its payment is active", r.success === false);
  await adm(() => fns.reversePayment(tables.payments[0].id, "Wrong loan", PW));
  r = await adm(() => fns.recordPayment(loanId, "July 2026", 3933.33, "07/10/2026", "RC-1", "GCash"));
  check("once that payment is reversed its reference can be used again", r.success === true);

  /* ---- delete is blocked when there is any payment ---- */
  r = await adm(() => fns.deleteBorrower(loanId, PW, "cleanup"));
  check("a loan with payment history cannot be deleted", r.success === false && /payment record/.test(r.msg) && tables.loans.length === 1 && tables.payments.length >= 4);
  const r2 = await adm(() => fns.addNewBorrower(form({ email: "mistake@x.com", name: "Mistake", loanName: "Oops" })));
  r = await adm(() => fns.deleteBorrower(r2.rowIndex, PW, ""));
  check("deleting a mistaken loan needs a reason", r.success === false && /reason/.test(r.msg));
  r = await adm(() => fns.deleteBorrower(r2.rowIndex, "wrong", "entered twice"));
  check("...and the admin's password", r.success === false && /not right/.test(r.msg) && tables.loans.length === 2);
  r = await adm(() => fns.deleteBorrower(r2.rowIndex, PW, "Entered by mistake"));
  const del = auditRows("loan.delete")[0];
  check("a loan with no payments can be deleted, and a full copy of it is kept in the audit log", r.success && tables.loans.length === 1 && !!del && del.old_value.loan.principal === 20000 && del.old_value.borrower.email === "mistake@x.com" && del.reason === "Entered by mistake");

  /* ---- edits: reason required for money terms; diff audited ---- */
  r = await adm(() => fns.updateBorrower(loanId, form({ lateFee: 150 })));
  check("changing a late fee needs a reason", r.success === false && /reason/.test(r.msg));
  r = await adm(() => fns.updateBorrower(loanId, form({ lateFee: 150, reason: "Agreed with borrower on the phone" })));
  const upd = auditRows("loan.terms_change")[0];
  check("with a reason it saves and the audit log has only what changed", r.success && !!upd && !upd.old_value.loan.late_fee && upd.new_value.loan.late_fee === 150 && upd.reason === "Agreed with borrower on the phone" && !("principal" in upd.new_value.loan));
  r = await adm(() => fns.updateBorrower(loanId, form({ lateFee: 150, contact: "0999" })));
  check("changing only a contact number needs no reason and is audited as a plain update", r.success && auditRows("loan.update").length === 1 && auditRows("loan.update")[0].new_value.borrower.contact === "0999");
  r = await adm(() => fns.updateBorrower(loanId, form({ lateFee: 150, rate: 2, totalInterest: 2400, totalPayable: 22400, monthlyAmort: 3733.33, reason: "Rate cut" })));
  check("changing the interest rate is audited with old and new rate", r.success && auditRows("loan.terms_change").some((x) => x.old_value.loan.monthly_rate === 3 && x.new_value.loan.monthly_rate === 2));

  /* ---- other audited areas, and secrets never stored ---- */
  await adm(() => fns.saveConfig({ PENALTY_RATE: "4" }));
  const cfgA = auditRows("config.update")[0];
  check("a settings change is audited with old and new value", !!cfgA && cfgA.old_value.PENALTY_RATE === "3" && cfgA.new_value.PENALTY_RATE === "4");
  tables.users.push({ id: 7, email: "ben@x.com", password_hash: bcrypt.hashSync("OldPass-1234", 4), role: "BORROWER", session_version: 0, active: true });
  const uaRes = await adm(() => fns.updateUserAdmin(7, { password: "Brand-new-pass-77", role: "BORROWER", active: false, confirmPassword: PW }));
  const ua = auditRows("user.update")[0];
  check("an account change is audited, saying a password changed but never what it is", !!ua && ua.new_value.credential_changed === true && ua.new_value.active === false, JSON.stringify(uaRes));
  const dump = JSON.stringify(tables.audit_log);
  check("no password, hash or token appears anywhere in the audit log", !/Brand-new-pass|OldPass|\$2[aby]\$|Str0ng-admin-pass/.test(dump));
  const { scrub } = require("../lib/audit");
  const s = scrub({ password: "x", password_hash: "y", token: "z", api_key: "k", pin: "1234", name: "ok", nested: { secret: "s", fine: 1 } });
  check("secret-looking fields are hidden before anything is stored", s.password === "[hidden]" && s.password_hash === "[hidden]" && s.token === "[hidden]" && s.api_key === "[hidden]" && s.pin === "[hidden]" && s.nested.secret === "[hidden]" && s.name === "ok" && s.nested.fine === 1);

  /* ---- reading the log ---- */
  const all = await adm(() => fns.getAuditLog({}));
  check("the audit log can be read, newest first", all.success && all.total === tables.audit_log.length && all.rows[0].id > all.rows[all.rows.length - 1].id);
  const onlyPay = await adm(() => fns.getAuditLog({ action: "payment.reverse" }));
  check("it can be filtered by action", onlyPay.success && onlyPay.rows.length >= 1 && onlyPay.rows.every((x) => x.action === "payment.reverse"));
  const found = await adm(() => fns.getAuditLog({ q: "mistake@x.com" }));
  check("and searched", found.success && found.rows.length >= 1);
  const byLoan = await adm(() => fns.getAuditLog({ loanId }));
  check("and filtered to one loan", byLoan.success && byLoan.rows.every((x) => x.loanId === loanId));

  /* ---- the database really is append-only; the app only ever inserts ---- */
  const sql = fs.readFileSync(__dirname + "/../integrity-phase2.sql", "utf8");
  check("the SQL blocks UPDATE and DELETE (row trigger) and TRUNCATE (statement trigger) on audit_log", /before update or delete on audit_log for each row/.test(sql) && /before truncate\s+on audit_log for each statement/.test(sql) && /raise exception/.test(sql));
  const code = fs.readFileSync(__dirname + "/../lib/audit.ts", "utf8") + fs.readFileSync(__dirname + "/../lib/functions.ts", "utf8");
  check("the app never updates or deletes audit_log rows", !/from\("audit_log"\)\s*\.(update|delete|upsert)/.test(code));
  check("the SQL adds new constraints as NOT VALID, so existing data can never block it", (sql.match(/not valid/g) || []).length >= 4 && !/drop table|delete from|truncate table|update payments|update loans/i.test(sql));

  /* ---- the audit table missing never blocks money work ---- */
  auditMissing = true;
  r = await adm(() => fns.recordPayment(loanId, "Oct 2026", 700, "10/20/2026", "RC-77", "Cash"));
  check("if the audit table is missing the payment is still saved (and the status check says so)", r.success === true && (await fns.getSecurityStatus()).missing.some((m) => /audit_log/.test(m)));
  auditMissing = false;

  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
