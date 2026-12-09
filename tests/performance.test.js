/** Phase 6: big-book checks. 400 loans, ~4,400 payments, with the database's 1000-rows-per-request cap switched on.
 *  Every report must still count every payment, and the number of database requests must not grow with the number of loans. */
process.env.SESSION_SECRET = "test-secret-test-secret-test-secret-1234";
const Module = require("module");
const bcrypt = require("bcryptjs");
const { makeFakeDb } = require("./fake-supabase.js");

const RealDate = Date;
let clock = new RealDate("2026-10-24T04:00:00Z").getTime();
global.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(clock); } static now() { return clock; } };

const tables = {
  borrowers: [], loans: [], payments: [], email_log: [], rate_limits: [], password_resets: [], audit_log: [], profile_requests: [], cash_entries: [],
  notification_prefs: [], notification_log: [], push_subscriptions: [], payment_submissions: [],
  banks: [{ id: 1, name: "BPI Blue Rewards", statement_day: 25, due_day: 8, due_month: "Next Month" }],
  users: [{ id: 3, email: "boss@x.com", password_hash: bcrypt.hashSync("Str0ng-admin-pass", 4), role: "ADMIN", session_version: 0, active: true }],
  config: [{ key: "PENALTY_RATE", value: "3" }, { key: "COMPANY_NAME", value: "Rey Credit" }],
};
const fakeDb = makeFakeDb(tables);
let calls = 0;
const db = { from(n) { calls++; return fakeDb.from(n); } };
const orig = Module._load;
Module._load = function (request) {
  if (request.endsWith("/supabase") || request === "./supabase") return { db: () => db };
  if (request.endsWith("/mailer") || request === "./mailer") return { sendMail: async () => ({ success: true, id: "rs" }) };
  if (request.endsWith("/pdf-documents") || request === "./pdf-documents") return { renderAgreementPdf: async () => Buffer.from("pdf"), renderSoaPdf: async () => Buffer.from("pdf") };
  return orig.apply(this, arguments);
};
const fns = require("../lib/functions");
const { runWithContext } = require("../lib/context");
let failures = 0;
const check = (label, cond, detail) => { console.log((cond ? "PASS " : "FAIL ") + label + (cond || !detail ? "" : "  -> " + detail)); if (!cond) failures++; };
const adm = (fn) => runWithContext({ actor: "boss@x.com", role: "ADMIN", ip: "9.9.9.9" }, fn);
const measure = async (label, fn) => { calls = 0; const t = RealDate.now(); const r = await adm(fn); const ms = RealDate.now() - t; console.log(`  ${label}: ${calls} database requests, ${ms} ms`); return { r, calls, ms }; };

(async () => {
  const r0 = await adm(() => fns.addNewBorrower({ name: "Seed", email: "seed@x.com", contact: "0917", idNum: "ID", address: "Rizal", ccEmail: "",
    loanName: "Seed loan", loanType: "Cash Loan", principal: 12000, rate: 2, terms: 12, fee: 0, startDate: "2025-10-10", dueDay: 8, partner: "BPI Blue Rewards",
    totalInterest: 2880, totalPayable: 14880, monthlyAmort: 1240, lateFee: 0, lateFeeFrom: "" }));
  check("seed loan created", r0.success, JSON.stringify(r0));
  const seedLoan = tables.loans[0], seedB = tables.borrowers[0];
  const N = 400;
  for (let i = 1; i < N; i++) {
    tables.borrowers.push({ ...seedB, id: 1000 + i, name: `Borrower ${i}`, email: `b${i}@x.com` });
    tables.loans.push({ ...seedLoan, id: 1000 + i, borrower_id: 1000 + i, loan_name: `Loan ${i}` });
  }
  let pid = 1, expected = 0, expectedLast = 0;
  const months = ["November 2025", "December 2025", "January 2026", "February 2026", "March 2026", "April 2026", "May 2026", "June 2026", "July 2026", "August 2026", "September 2026", "October 2026"];
  for (const l of tables.loans) {
    const paidMonths = l.id % 3 === 0 ? 7 : 12;   // a third of the loans stopped paying in June
    for (let m = 0; m < paidMonths; m++) {
      const d = new RealDate(Date.UTC(2025, 10 + m, 7)).toISOString().slice(0, 10);
      tables.payments.push({ id: pid++, loan_id: l.id, for_month: months[m], amount: 1240, paid_date: d, receipt_no: `R${pid}`, method: "GCash", status: "active", created_at: d });
      expected += 1240;
      if (l.id === 1000 + N - 1) expectedLast += 1240;
    }
  }
  check(`the book has ${tables.loans.length} loans and ${tables.payments.length} payments`, tables.payments.length > 4000 && tables.payments.length > 4 * 1000);
  tables.__maxRows = 1000;   // behave like Supabase: at most 1000 rows unless paged

  const list = await measure("admin loan list", () => fns.getAdminBorrowerList());
  check("the loan list shows every loan", list.r.length === N, String(list.r.length));
  const det = await adm(() => fns.getAdminBorrowerDetail(1000 + N - 1));
  check("the last loan (its payments are past row 1000) has all its payments", Math.abs(det.amountPaid - expectedLast) < 0.01, `${det.amountPaid} vs ${expectedLast}`);

  const hist = await measure("collections history", () => fns.getCollectionHistory());
  check("collections history counts every payment", Math.abs(hist.r.lifetime - expected) < 0.5 && hist.r.count === tables.payments.length, `${hist.r.lifetime} vs ${expected}`);
  const cf = await measure("cash flow (since 2025)", () => fns.getCashFlow({ from: "2025-01", to: "2026-10" }));
  check("cash flow collected = every payment", Math.abs(cf.r.totals.collected - expected) < 1, `${cf.r.totals.collected} vs ${expected}`);
  check("cash flow releases = every loan", Math.abs(cf.r.totals.releases - N * 12000) < 1, String(cf.r.totals.releases));
  const dash = await measure("collections dashboard", () => fns.getCollectionsDashboard());
  check("the dashboard sees a third of the loans overdue", dash.r.success && Math.abs(dash.r.kpi.overdueLoans - Math.round(N / 3)) <= 2, String(dash.r.kpi && dash.r.kpi.overdueLoans));
  const scores = await measure("credit scores", () => fns.getCreditScores());
  check("credit scores for every borrower", scores.r.borrowers.length === N);
  const an = await measure("portfolio risk", () => fns.getCreditAnalytics());
  const owing = list.r.filter((x) => Number(String(x.balance).replace(/[^0-9.]/g, "")) > 0).length;
  check("portfolio risk covers every borrower who still owes", an.r.success && an.r.borrowers === owing && owing > 100, `${an.r.borrowers} vs ${owing}`);
  const rep = await measure("reports", () => fns.getAdvancedReport());
  check("reports load", rep.r.success !== false);
  const ex = await measure("payments export", () => fns.exportReport("payments", {}));
  check("the payments export has every payment", ex.r.success && ex.r.rows === tables.payments.length, String(ex.r.rows));

  for (const [label, m] of [["loan list", list], ["collections history", hist], ["cash flow", cf], ["dashboard", dash], ["credit scores", scores], ["portfolio risk", an], ["reports", rep], ["export", ex]]) {
    check(`${label}: database requests don't grow with the number of loans (${m.calls} for ${N} loans)`, m.calls <= 40, String(m.calls));
    check(`${label}: finishes in reasonable time (${m.ms} ms)`, m.ms < 20000, String(m.ms));
  }

  const cfg = await adm(() => fns.getConfig());
  check("with no Portal link saved, emails link to https://reycredits.com", cfg.PORTAL_URL === "https://reycredits.com");
  let st = await adm(() => fns.getSecurityStatus());
  check("...and the status check is happy with it", st.portalUrlOk === true && st.siteUrl === "https://reycredits.com");
  await adm(() => fns.saveConfig({ PORTAL_URL: "https://reycredit-next.vercel.app" }));
  st = await adm(() => fns.getSecurityStatus());
  check("a Portal link on the Vercel address is flagged for the admin", st.portalUrlOk === false && st.portalUrl === "https://reycredit-next.vercel.app");

  console.log(failures ? `\n${failures} FAILED` : "\nall passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error("CRASH", e); process.exit(1); });
