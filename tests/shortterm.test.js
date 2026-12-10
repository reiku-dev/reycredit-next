/** Short-term loans: one payment N days after the start, flat interest for the term, same penalty rate as monthly loans. */
process.env.SESSION_SECRET = "test-secret-test-secret-test-secret-1234";
const Module = require("module");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const bcrypt = require("bcryptjs");
const { makeFakeDb } = require("./fake-supabase.js");

const RealDate = Date;
let clock = new RealDate("2026-12-10T04:00:00Z").getTime();
global.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(clock); } static now() { return clock; } };
const setDay = (iso) => { clock = new RealDate(iso + "T04:00:00Z").getTime(); };

const tables = {
  borrowers: [], loans: [], payments: [], email_log: [], rate_limits: [], password_resets: [], audit_log: [], profile_requests: [], cash_entries: [],
  notification_prefs: [], notification_log: [], push_subscriptions: [], payment_submissions: [],
  banks: [{ id: 1, name: "BPI Blue Rewards", statement_day: 25, due_day: 8, due_month: "Next Month" }],
  users: [{ id: 3, email: "boss@x.com", password_hash: bcrypt.hashSync("Str0ng-admin-pass", 4), role: "ADMIN", session_version: 0, active: true }],
  config: [{ key: "PENALTY_RATE", value: "5" }, { key: "COMPANY_NAME", value: "Rey Credit" }, { key: "LENDER_NAME", value: "Rey F." }, { key: "LENDER_ADDR", value: "Rizal" },
    { key: "SUPPORT_EMAIL", value: "b@x.com" }, { key: "SUPPORT_PHONE", value: "0968" }, { key: "COMPANY_ADDR", value: "Rizal" }],
};
const fakeDb = makeFakeDb(tables);
let columnMissing = false;
const db = { from(n) {
  const q = fakeDb.from(n);
  if (n === "loans" && columnMissing) {
    const sel = q.select.bind(q), upd = q.update.bind(q);
    q.select = (cols, ...rest) => (cols === "term_days" ? { limit: () => Promise.resolve({ data: null, error: { message: 'column loans.term_days does not exist' } }) } : sel(cols, ...rest));
    q.update = (patch) => ("term_days" in (patch || {}) ? { eq: () => Promise.resolve({ data: null, error: { message: 'column "term_days" does not exist' } }) } : upd(patch));
  }
  return q;
} };
const sent = [];
const orig = Module._load;
Module._load = function (request) {
  if (request.endsWith("/supabase") || request === "./supabase") return { db: () => db };
  if (request.endsWith("/mailer") || request === "./mailer") return { sendMail: async (m) => { sent.push(m); return { success: true, id: "rs" }; } };
  return orig.apply(this, arguments);
};
const fns = require("../lib/functions");
const engine = require("../lib/engine");
const math = require("../lib/loan-math");
const pdfs = require("../lib/pdf-documents");
const { runWithContext } = require("../lib/context");
let failures = 0;
const check = (label, cond, detail) => { console.log((cond ? "PASS " : "FAIL ") + label + (cond || !detail ? "" : "  -> " + detail)); if (!cond) failures++; };
const adm = (fn) => runWithContext({ actor: "boss@x.com", role: "ADMIN", ip: "9.9.9.9" }, fn);
// 10,000 for 15 days at 10% flat, ₱100 fee -> interest 1,000, total 11,100
const shortForm = (over) => ({ name: "Sam Short", email: "sam@x.com", contact: "0917", idNum: "ID1", address: "Rizal", ccEmail: "",
  loanName: "Quick cash (10K)", loanType: "Cash Loan", principal: 10000, rate: 10, terms: 1, termDays: 15, fee: 100, startDate: "2026-12-01",
  dueDay: 0, partner: "", totalInterest: 1000, totalPayable: 11100, monthlyAmort: 11000, lateFee: 0, lateFeeFrom: "", ...over });

(async () => {
  /* ---- shared maths ---- */
  const f = math.loanPreview({ principal: 10000, rate: 10, terms: 1, fee: 100 });
  check("flat interest for the term: 10% of 10,000 = 1,000; total 11,100", f.interest === 1000 && f.total === 11100 && f.amort === 11000);
  check("due date = start + days (across a month end)", math.dueAfterDays("2026-12-20", 15) === "2027-01-04" && math.dueAfterDays("2026-02-20", 10) === "2026-03-02");
  check("term text", math.termText(1, 15) === "15 days (one payment)" && math.termText(6, null) === "6 months" && math.termText(1, 1) === "1 day (one payment)" && math.termText(1, 0) === "1 month");
  check("10% for 15 days is the same as 20% a month", math.monthlyEquivalentRate(10, 15) === 20 && math.monthlyEquivalentRate(5, 30) === 5);

  /* ---- engine: a fixed due date, monthly loans untouched ---- */
  const base = { startDate: new Date(2026, 11, 1), totalPayable: 11100, terms: 1, monthlyAmort: 11000, processingFee: 100, bank: null, dueDay: 1 };
  const shortLoan = { ...base, fixedFirstDue: new Date(2026, 11, 16) };
  let b = engine.buildSchedule(shortLoan, [], 5);
  check("one bill, due on the fixed date (Dec 16), for the whole amount", b.schedule.length === 1 && b.schedule[0].dueDate === "12/16/2026" && b.schedule[0].bill === 11100, JSON.stringify(b.schedule.map((r) => [r.dueDate, r.bill])));
  const monthly = engine.buildSchedule(base, [], 5);
  check("the same loan WITHOUT a fixed date still follows the monthly rule (due Jan 1)", monthly.schedule[0].dueDate === "01/01/2027");
  b = engine.buildSchedule(shortLoan, [{ month: "December 2026", amount: 11100, date: new Date(2026, 11, 15), receiptNo: "A1" }], 5);
  check("paid in full before the due date: closed, no penalty", engine.balanceFrom(b.schedule) === 0 && (b.schedule[0].penalty || 0) === 0);
  b = engine.buildSchedule(shortLoan, [{ month: "November 2026", amount: 11100, date: new Date(2026, 11, 10), receiptNo: "A1" }], 5);
  check("a payment labelled with another month still lands on the single due date (no shifted schedule)", b.schedule[0].dueDate === "12/16/2026" && engine.balanceFrom(b.schedule) === 0, JSON.stringify(b.schedule.map((r) => [r.dueDate, r.bill, r.paid, r.outstanding, r.status])) + " bal " + engine.balanceFrom(b.schedule));
  const cross = { ...base, startDate: new Date(2026, 11, 20), fixedFirstDue: new Date(2027, 0, 4) };
  b = engine.buildSchedule(cross, [{ month: "December 2026", amount: 11100, date: new Date(2026, 11, 28), receiptNo: "X1" }], 5);
  check("a loan that crosses the month end (due Jan 4) accepts a payment labelled December", b.schedule[0].dueDate === "01/04/2027" && engine.balanceFrom(b.schedule) === 0);
  setDay("2027-01-20");
  b = engine.buildSchedule(shortLoan, [], 5);
  const pen = b.schedule.reduce((a, r) => a + (r.penalty || 0), 0);
  check("unpaid after the due date: the normal penalty rate applies (5% of 11,100 = 555 on the due date)", b.schedule[0].penalty === 555, JSON.stringify(b.schedule.map((r) => [r.dueDate, r.bill, r.penalty])));
  check("...and keeps running monthly from the due date while unpaid (Jan 16)", b.schedule.length >= 2 && b.schedule[1].dueDate === "01/16/2027" && pen > 555);
  setDay("2026-12-10");

  /* ---- server: create, validate, show ---- */
  let r = await adm(() => fns.addNewBorrower(shortForm({ termDays: 40 })));
  check("more than 31 days is refused (that's a monthly loan)", r.success === false && /1 to 31 days/.test(r.msg));
  r = await adm(() => fns.addNewBorrower(shortForm({ terms: 3, totalInterest: 3000, totalPayable: 13100, monthlyAmort: 4333.33 })));
  check("a short-term loan with more than one payment is refused", r.success === false && /single payment/.test(r.msg));
  r = await adm(() => fns.addNewBorrower(shortForm({ totalPayable: 99999 })));
  check("totals that don't match flat-for-the-term maths are refused", r.success === false && /don't match/.test(r.msg));
  columnMissing = true;
  r = await adm(() => fns.addNewBorrower(shortForm()));
  check("before shortterm-loans.sql is run, a short-term loan is refused with what to do (nothing saved)", r.success === false && /shortterm-loans\.sql/.test(r.msg) && tables.loans.length === 0 && tables.borrowers.length === 0, JSON.stringify(r));
  columnMissing = false;
  r = await adm(() => fns.addNewBorrower(shortForm()));
  check("a short-term loan is saved", r.success, JSON.stringify(r));
  const id = r.rowIndex;
  const row = tables.loans.find((l) => l.id === id);
  check("stored as one payment with term_days = 15", row.terms === 1 && row.term_days === 15 && row.total_payable === 11100 && row.total_interest === 1000);
  const d = await adm(() => fns.getAdminBorrowerDetail(id));
  check("the loan shows due 12/16/2026, the whole 11,100", d.nextDueDate === "12/16/2026" && d.termDays === 15 && d.termText === "15 days (one payment)" && Math.abs(d.balance - 11100) < 0.01, JSON.stringify({ n: d.nextDueDate, t: d.termText, b: d.balance }));
  const welcome = sent.find((m) => m.to === "sam@x.com");
  check("the welcome email went out", !!welcome);
  check("the audit log has term_days", tables.audit_log.some((a) => a.action === "loan.create" && a.new_value.loan.term_days === 15));

  // the agreement says "one payment" and the date, not "monthly installments"
  const loanRow = await (async () => { const l = tables.loans.find((x) => x.id === id); return { ...l, borrowers: tables.borrowers.find((x) => x.id === l.borrower_id) }; })();
  const buf = await pdfs.renderAgreementPdf({ COMPANY_NAME: "Rey Credit", LENDER_NAME: "Rey F.", LENDER_ADDR: "Rizal", SUPPORT_PHONE: "0968", SUPPORT_EMAIL: "b@x.com", COMPANY_ADDR: "Rizal", PENALTY_RATE: "5" }, loanRow, null);
  let text = "";
  try { const fp = path.join(os.tmpdir(), "st-agreement.pdf"); fs.writeFileSync(fp, buf); text = execFileSync("pdftotext", ["-layout", fp, "-"]).toString(); } catch (e) { text = ""; }
  if (text) {
    check("the agreement says one payment after 15 days, due December 16, 2026", /one \(1\) payment, 15 days after the start date/.test(text) && /December 16, 2026/.test(text) && !/equal monthly installments/.test(text), text.slice(0, 400));
    check("the agreement shows the flat interest for the term", /Interest for the 15-day term \(flat\)/.test(text));
  } else check("agreement PDF renders (pdftotext not installed, text not checked)", buf.slice(0, 5).toString() === "%PDF-");

  // pay it
  setDay("2026-12-16");
  r = await adm(() => fns.recordPayment(id, "December 2026", 11100, "12/15/2026", "GC-1", "GCash"));
  const paid = await adm(() => fns.getAdminBorrowerDetail(id));
  check("paid in full on time: balance 0", r.success && paid.balance === 0, JSON.stringify(r).slice(0, 120));

  /* ---- edit: monthly -> short-term needs a reason and is audited ---- */
  r = await adm(() => fns.addLoanToExistingBorrower({ ...shortForm({ termDays: 0, terms: 3, rate: 3, fee: 0, totalInterest: 900, totalPayable: 10900, monthlyAmort: 3633.33, loanName: "Monthly 10K", dueDay: 5 }) }));
  check("a monthly loan can still be added for the same borrower (no term_days)", r.success && !tables.loans.find((l) => l.id === r.rowIndex).term_days, JSON.stringify(r));
  const mid = r.rowIndex;
  r = await adm(() => fns.updateBorrower(mid, shortForm({ loanName: "Monthly 10K", termDays: 7, rate: 5, fee: 0, totalInterest: 500, totalPayable: 10500, monthlyAmort: 10500 })));
  check("switching a loan to short-term needs a written reason", r.success === false && /reason/.test(r.msg) && /term days/.test(r.msg), JSON.stringify(r));
  r = await adm(() => fns.updateBorrower(mid, { ...shortForm({ loanName: "Monthly 10K", termDays: 7, rate: 5, fee: 0, totalInterest: 500, totalPayable: 10500, monthlyAmort: 10500 }), reason: "Borrower asked for 7 days" }));
  const ml = tables.loans.find((l) => l.id === mid);
  check("...with a reason it is saved and audited as a terms change", r.success && ml.term_days === 7 && ml.terms === 1 && tables.audit_log.some((a) => a.action === "loan.terms_change" && a.new_value.loan.term_days === 7), JSON.stringify(r));
  r = await adm(() => fns.updateBorrower(mid, { ...shortForm({ loanName: "Monthly 10K", termDays: 0, terms: 3, rate: 3, fee: 0, totalInterest: 900, totalPayable: 10900, monthlyAmort: 3633.33, dueDay: 5 }), reason: "Back to monthly" }));
  check("...and can go back to monthly (term_days cleared)", r.success && tables.loans.find((l) => l.id === mid).term_days === null, JSON.stringify(r));

  console.log(failures ? `\n${failures} FAILED` : "\nall passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error("CRASH", e); process.exit(1); });
