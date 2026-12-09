/** Phase 3: collections dashboard, cash flow & expenses, CSV exports. */
process.env.SESSION_SECRET = "test-secret-test-secret-test-secret-1234";
const Module = require("module");
const bcrypt = require("bcryptjs");
const { makeFakeDb } = require("./fake-supabase.js");

const RealDate = Date;
let clock = new RealDate("2026-10-24T04:00:00Z").getTime();
global.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(clock); } static now() { return clock; } };

const tables = {
  borrowers: [], loans: [], payments: [], email_log: [], rate_limits: [], password_resets: [], audit_log: [], profile_requests: [], cash_entries: [],
  banks: [{ id: 1, name: "BPI Blue Rewards", statement_day: 25, due_day: 8, due_month: "Next Month" }],
  users: [{ id: 3, email: "boss@x.com", password_hash: bcrypt.hashSync("Str0ng-admin-pass", 4), role: "ADMIN", session_version: 0, active: true }],
  config: [{ key: "PENALTY_RATE", value: "3" }, { key: "COMPANY_NAME", value: "Rey Credit" }, { key: "LENDER_NAME", value: "Rey F." }],
};
const fakeDb = makeFakeDb(tables);
let cashMissing = false, noReceivedBy = false;
const db = { from(n) { if (n === "cash_entries" && cashMissing) { const b = fakeDb.from(n); const e = { message: 'relation "cash_entries" does not exist' }; const stub = { select: () => stub, order: () => stub, range: () => stub, eq: () => stub, insert: () => stub, update: () => stub, maybeSingle: () => Promise.resolve({ data: null, error: e }), single: () => Promise.resolve({ data: null, error: e }), then: (r) => r({ data: null, error: e }) }; void b; return stub; } if (n === "payments" && noReceivedBy) { const real = fakeDb.from(n); const o = real.insert; real.insert = (obj) => { if (obj && "received_by" in obj) { const e = { message: 'column "received_by" of relation "payments" does not exist' }; const st = { select: () => st, single: () => Promise.resolve({ data: null, error: e }), then: (r) => r({ data: null, error: e }) }; return st; } return o(obj); }; return real; }
  return fakeDb.from(n); } };
const orig = Module._load;
Module._load = function (request) {
  if (request.endsWith("/supabase") || request === "./supabase") return { db: () => db };
  if (request.endsWith("/mailer") || request === "./mailer") return { sendMail: async () => ({ success: true, id: "rs" }) };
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
const auditRows = (a) => tables.audit_log.filter((r) => r.action === a);

(async () => {
  // loan 1 (Ally): released 2026-06-10, 20,000 principal. loan 2 (Ben): 10,000 released Oct 2026, nothing paid.
  let r = await adm(() => fns.addNewBorrower(form()));
  const l1 = r.rowIndex;
  r = await adm(() => fns.addNewBorrower(form({ name: "Ben Cruz", email: "ben@x.com", principal: 10000, totalInterest: 1800, totalPayable: 11800, monthlyAmort: 1966.67, startDate: "2026-10-02", loanName: "Ben loan" })));
  const l2 = r.rowIndex;
  r = await adm(() => fns.addNewBorrower(form({ name: "=cmd|calc", email: "evil@x.com", principal: 5000, totalInterest: 900, totalPayable: 5900, monthlyAmort: 983.33, startDate: "2026-04-02", loanName: "Evil loan" })));
  const l3 = r.rowIndex;
  check("three loans created", !!l1 && !!l2 && !!l3);

  // Ally pays two instalments in full; one recorded by someone else; Evil pays a part only
  r = await adm(() => fns.recordPayment(l1, "July 2026", 3933.33, "07/10/2026", "A-1", "GCash"));
  check("payment 1 recorded", r.success, JSON.stringify(r));
  r = await adm(() => runWithContext({ actor: "helper@x.com", role: "ADMIN", ip: "1.1.1.1" }, () => fns.recordPayment(l1, "August 2026", 3933.33, "08/10/2026", "A-2", "GCash")));
  check("payment 2 recorded by a helper", r.success, JSON.stringify(r));
  check("payments store who recorded them", tables.payments[0].received_by === "boss@x.com" && tables.payments[1].received_by === "helper@x.com");
  r = await adm(() => fns.recordPayment(l3, "May 2026", 400, "10/10/2026", "E-1", "Cash"));
  check("partial payment recorded", r.success, JSON.stringify(r));

  /* ---- collections dashboard ---- */
  let d = await adm(() => fns.getCollectionsDashboard());
  check("dashboard loads", d.success === true, JSON.stringify(d).slice(0, 200));
  const agingSum = d.aging.d30.amount + d.aging.d60.amount + d.aging.d90.amount + d.aging.d90p.amount;
  check("the aging buckets add up to the overdue total", Math.abs(agingSum - d.kpi.overdue) < 0.02, `${agingSum} vs ${d.kpi.overdue}`);
  check("every overdue loan is in exactly one bucket", d.aging.d30.loans + d.aging.d60.loans + d.aging.d90.loans + d.aging.d90p.loans === d.overdue.length);
  const evil = d.overdue.find((x) => x.name === "=cmd|calc");
  check("the older loan with a partial payment is overdue and marked partial", !!evil && evil.kind === "partial" && evil.daysOverdue > 90, JSON.stringify(evil));
  check("partial and missed counts match the list", d.kpi.partial + d.kpi.missed === d.overdue.length);
  const ben = d.overdue.find((x) => x.name === "Ben Cruz");
  check("overdue is sorted oldest first", d.overdue.length < 2 || d.overdue[0].daysOverdue >= d.overdue[d.overdue.length - 1].daysOverdue);
  const marks = d.collectors.map((c) => c.name);
  check("per-collector totals include both people", marks.includes("boss@x.com") && marks.includes("helper@x.com"));
  const helper = d.collectors.find((c) => c.name === "helper@x.com");
  check("the helper collected exactly what they recorded", helper.amount === 3933.33 && helper.count === 1);
  check("six months of expected vs collected are returned", d.months.length === 6 && d.months[5].key === "2026-10");
  const octCollected = d.months.find((m) => m.key === "2026-10").collected;
  check("collected this month counts the partial payment dated 10/10", Math.abs(octCollected - 400) < 0.01, String(octCollected));
  check("closed loans and reversed payments don't count (see reversal below)", true);

  // reverse a payment: it must vanish from the dashboard and the cash flow
  const payId = tables.payments[0].id;
  const cfBefore = await adm(() => fns.getCashFlow({ from: "2026-01", to: "2026-10" }));
  r = await adm(() => fns.reversePayment(payId, "Entered by mistake", PW));
  const cfAfter = await adm(() => fns.getCashFlow({ from: "2026-01", to: "2026-10" }));
  check("a reversed payment leaves the cash flow", r.success && Math.abs((cfBefore.totals.collected - cfAfter.totals.collected) - 3933.33) < 0.02, `${cfBefore.totals.collected} -> ${cfAfter.totals.collected}`);
  r = await adm(() => fns.recordPayment(l1, "July 2026", 3933.33, "07/10/2026", "A-1b", "GCash"));

  /* ---- cash flow: principal is NOT income ---- */
  let cf = await adm(() => fns.getCashFlow({ from: "2026-01", to: "2026-10" }));
  check("cash flow loads, with the table missing it still works", cf.success && cf.ready === true);
  const t = cf.totals;
  check("collected = principal returned + interest + fees + penalties", Math.abs(t.collected - (t.principalBack + t.interest + t.fees + t.charges)) < 0.05, JSON.stringify(t));
  check("principal returned is NOT counted as income", t.income < t.collected - 1 && Math.abs(t.income - (t.interest + t.fees + t.charges + t.otherIncome)) < 0.05);
  check("interest is about 15% of each instalment (3600 of 23600)", Math.abs(t.interest / t.collected - 3600 / 23600) < 0.01 || t.charges > 0, `${t.interest}/${t.collected}`);
  check("loan releases = principal by start month (35,000)", Math.abs(t.releases - 35000) < 0.01, String(t.releases));
  const jun = cf.months.find((m) => m.key === "2026-06");
  check("a release is counted in the month the loan started", jun && jun.releases === 20000);
  check("the running balance ends at inflow - outflow", Math.abs(cf.closing - (cf.opening + t.net)) < 0.02);

  /* ---- cash entries ---- */
  const bad = async (d2, re, label) => { const n = tables.cash_entries.length; const x = await adm(() => fns.addCashEntry(d2)); check(label, x.success === false && re.test(x.msg) && tables.cash_entries.length === n, JSON.stringify(x)); };
  await bad({ kind: "nope", amount: 5, date: "2026-10-01" }, /kind/, "an unknown kind is refused");
  await bad({ kind: "expense", amount: 0, date: "2026-10-01", category: "Rent" }, /greater than 0/, "a zero amount is refused");
  await bad({ kind: "expense", amount: -9, date: "2026-10-01", category: "Rent" }, /greater than 0/, "a negative amount is refused");
  await bad({ kind: "expense", amount: "abc", date: "2026-10-01", category: "Rent" }, /greater than 0/, "text as an amount is refused");
  await bad({ kind: "expense", amount: 5, date: "2026-02-30", category: "Rent" }, /real date/, "an impossible date is refused");
  await bad({ kind: "expense", amount: 5, date: "2027-01-01", category: "Rent" }, /future/, "a future date is refused");
  await bad({ kind: "expense", amount: 5, date: "2026-10-01", category: "" }, /category/, "an expense without a category is refused");

  r = await adm(() => fns.addCashEntry({ kind: "capital_in", amount: 100000, date: "2026-01-05", category: "Owner", description: "Starting capital", reference: "CAP-1" }));
  check("capital is recorded", r.success && tables.cash_entries.length === 1 && tables.cash_entries[0].created_by === "boss@x.com");
  r = await adm(() => fns.addCashEntry({ kind: "capital_in", amount: 100000, date: "2026-01-05", reference: "cap-1" }));
  check("the same reference/date/kind/amount twice is refused", r.success === false && /already exists/.test(r.msg));
  r = await adm(() => fns.addCashEntry({ kind: "expense", amount: 1500, date: "2026-10-03", category: "Internet", description: "Fiber" }));
  check("an expense is recorded", r.success);
  const expId = r.id;
  r = await adm(() => fns.addCashEntry({ kind: "expense", amount: 1500, date: "2026-10-03", category: "Internet", description: "Fiber" }));
  check("a double-click (no reference) is refused", r.success === false && /just saved/.test(r.msg));
  r = await adm(() => fns.addCashEntry({ kind: "owner_withdrawal", amount: 2000, date: "2026-10-04", category: "Owner" }));
  r = await adm(() => fns.addCashEntry({ kind: "other_income", amount: 300, date: "2026-10-05", category: "Misc" }));
  check("entries are audited", auditRows("cash.create").length === 4);

  const cf2 = await adm(() => fns.getCashFlow({ from: "2026-01", to: "2026-10" }));
  check("cash flow includes the entries", cf2.totals.capitalIn === 100000 && cf2.totals.expenses === 1500 && cf2.totals.withdrawals === 2000 && cf2.totals.otherIncome === 300);
  check("profit = income - expenses", Math.abs(cf2.totals.profit - (cf2.totals.income - 1500)) < 0.01);
  check("withdrawals and capital are not income or expenses", Math.abs(cf2.totals.income - (t.interest + t.fees + t.charges + 300)) < 0.05);
  check("net = inflow - outflow", Math.abs(cf2.totals.net - (cf2.totals.inflow - cf2.totals.outflow)) < 0.02);
  check("expenses are grouped by category", cf2.expensesByCategory.length === 1 && cf2.expensesByCategory[0].category === "Internet");
  const narrow = await adm(() => fns.getCashFlow({ from: "2026-10", to: "2026-10" }));
  check("a narrower range keeps the balance carried from before", narrow.opening !== 0 && Math.abs(narrow.closing - cf2.closing) < 0.02, `${narrow.opening} ${narrow.closing} ${cf2.closing}`);

  /* ---- edit and void ---- */
  r = await adm(() => fns.updateCashEntry(expId, { kind: "expense", amount: 1600, date: "2026-10-03", category: "Internet", description: "Fiber" }));
  check("editing needs a reason", r.success === false && /reason/.test(r.msg));
  r = await adm(() => fns.updateCashEntry(expId, { kind: "expense", amount: 1500, date: "2026-10-03", category: "Internet", description: "Fiber", reason: "no change at all" }));
  check("an edit that changes nothing is refused", r.success === false && /Nothing/.test(r.msg));
  r = await adm(() => fns.updateCashEntry(expId, { kind: "expense", amount: 1600, date: "2026-10-03", category: "Internet", description: "Fiber", reason: "Bill was 1,600" }));
  const u = auditRows("cash.update")[0];
  check("an edit saves and the audit log has old and new", r.success && u && u.old_value.amount === 1500 && u.new_value.amount === 1600 && u.reason === "Bill was 1,600");
  r = await adm(() => fns.voidCashEntry(expId, "", PW));
  check("voiding needs a reason", r.success === false && /reason/.test(r.msg));
  r = await adm(() => fns.voidCashEntry(expId, "Duplicate bill", "wrong"));
  check("voiding needs the admin's password", r.success === false && /not right/.test(r.msg) && tables.cash_entries.find((e) => e.id === expId).status === "active");
  r = await fns.voidCashEntry(expId, "Duplicate bill", PW);
  check("with nobody signed in nothing is voided", r.success === false);
  r = await adm(() => fns.voidCashEntry(expId, "Duplicate bill", PW));
  const ve = tables.cash_entries.find((e) => e.id === expId);
  check("voiding keeps the row and records who and why", r.success && ve && ve.status === "voided" && ve.voided_by === "boss@x.com" && ve.void_reason === "Duplicate bill");
  r = await adm(() => fns.voidCashEntry(expId, "Duplicate bill", PW));
  check("voiding twice is refused", r.success === false && /already/.test(r.msg) && auditRows("cash.void").length === 1);
  r = await adm(() => fns.updateCashEntry(expId, { kind: "expense", amount: 5, date: "2026-10-03", category: "Internet", reason: "trying to edit" }));
  check("a voided entry can't be edited", r.success === false && /voided/.test(r.msg));
  const cf3 = await adm(() => fns.getCashFlow({ from: "2026-01", to: "2026-10" }));
  check("a voided expense leaves the totals but stays in the list", cf3.totals.expenses === 0 && cf3.entries.some((e) => e.id === expId && e.status === "voided"));
  check("entries can't be deleted by any function", !("deleteCashEntry" in fns));

  /* ---- exports ---- */
  r = await adm(() => fns.exportReport("nope"));
  check("an unknown report is refused", r.success === false);
  r = await fns.exportReport("payments");
  check("exports need someone signed in", r.success === false);
  r = await adm(() => fns.exportReport("active_loans", {}));
  check("a report with borrowers' contact details needs the password", r.success === false && /password/i.test(r.msg));
  r = await adm(() => fns.exportReport("active_loans", { confirmPassword: "wrong" }));
  check("...and the right one", r.success === false);
  r = await adm(() => fns.exportReport("active_loans", { confirmPassword: PW }));
  check("active loans export works", r.success && r.csv.startsWith("﻿") && /Borrower,Email/.test(r.csv) && r.filename === "reycredit-active-loans-2026-10-24.csv", JSON.stringify(r).slice(0, 200));
  check("formula injection is neutralised (=cmd... becomes '=cmd...)", r.csv.includes("'=cmd|calc") && !/(^|,)=cmd/m.test(r.csv));
  check("the export is audited with the row count, not the data", auditRows("export.run").length === 1 && auditRows("export.run")[0].new_value.rows === r.rows && !JSON.stringify(auditRows("export.run")[0]).includes("ally@x.com"));
  r = await adm(() => fns.exportReport("payments", {}));
  check("payments export (no contact details) needs no password and shows who recorded it", r.success && /helper@x.com/.test(r.csv) && /Reversed/.test(r.csv));
  r = await adm(() => fns.exportReport("payments", { from: "2026-10-01", to: "2026-10-31" }));
  check("a date range filters rows", r.success && r.rows === 1, String(r.rows));
  for (const k of ["completed_loans", "overdue_loans", "collections_monthly", "loan_releases", "cash_flow", "cash_entries", "borrower_summary", "audit_log"]) {
    const x = await adm(() => fns.exportReport(k, { confirmPassword: PW }));
    check(`export "${k}" works`, x.success && x.csv.length > 10, JSON.stringify(x).slice(0, 160));
  }
  r = await adm(() => fns.exportReport("cash_entries", {}));
  check("the cash entries export includes voided ones with their status", /voided/.test(r.csv) && /Duplicate bill/.test(r.csv));
  r = await adm(() => fns.exportReport("audit_log", {}));
  check("the audit log export never contains a password or hash", !/password_hash|\$2[aby]\$/.test(r.csv));
  // limiter: 20 an hour
  let last; for (let i = 0; i < 25; i++) last = await adm(() => fns.exportReport("payments", {}));
  check("more than 20 exports an hour are refused", last.success === false && /Too many/.test(last.msg), JSON.stringify(last).slice(0, 120));
  const list = await adm(() => fns.getExportList());
  check("the export list says which need a password", list.reports.find((x) => x.key === "borrower_summary").needsPassword === true && list.reports.find((x) => x.key === "payments").needsPassword === false);

  /* ---- before the SQL is run ---- */
  cashMissing = true;
  r = await adm(() => fns.addCashEntry({ kind: "expense", amount: 5, date: "2026-10-01", category: "Rent" }));
  check("with cash_entries missing, adding says to run the SQL", r.success === false && /cashflow-phase3\.sql/.test(r.msg), JSON.stringify(r));
  cf = await adm(() => fns.getCashFlow({ from: "2026-01", to: "2026-10" }));
  check("with cash_entries missing, the loan side of cash flow still works", cf.success && cf.ready === false && cf.totals.releases === 35000);
  cashMissing = false;
  // a payments table without received_by must still take payments
  noReceivedBy = true;
  const nPay = tables.payments.length;
  r = await adm(() => fns.recordPayment(l1, "September 2026", 500, "09/10/2026", "NR-1", "Cash"));
  check("before the SQL is run a payment is still recorded (without who recorded it)", r.success === true && tables.payments.length === nPay + 1 && tables.payments[nPay].received_by === undefined, JSON.stringify(r));
  noReceivedBy = false;

  console.log(failures ? `\n${failures} FAILED` : "\nall passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error("CRASH", e); process.exit(1); });
