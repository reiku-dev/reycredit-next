/** Phase 5: payment reports to verify (never auto-applied) and credit analytics (guidance only). */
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
  config: [{ key: "PENALTY_RATE", value: "3" }, { key: "COMPANY_NAME", value: "Rey Credit" }, { key: "SUPPORT_EMAIL", value: "owner@x.com" }],
};
const fakeDb = makeFakeDb(tables);
let subsMissing = false;
const stub = () => { const e = { message: 'relation "payment_submissions" does not exist' }; const st = { select: () => st, eq: () => st, in: () => st, order: () => st, limit: () => st, range: () => st, insert: () => st, update: () => st, maybeSingle: () => Promise.resolve({ data: null, error: e }), single: () => Promise.resolve({ data: null, error: e }), then: (r) => r({ data: null, error: e }) }; return st; };
const db = { from(n) { if (subsMissing && n === "payment_submissions") return stub(); return fakeDb.from(n); } };
const sent = [];
const orig = Module._load;
Module._load = function (request) {
  if (request.endsWith("/supabase") || request === "./supabase") return { db: () => db };
  if (request.endsWith("/mailer") || request === "./mailer") return { sendMail: async (m) => { sent.push(m); return { success: true, id: "rs" }; } };
  if (request === "./push" || request.endsWith("/push")) return { notifyBorrower: async () => ({ sent: 0, failed: 0, removed: 0 }), pushConfigured: () => false, vapidPublicKey: () => "", saveSubscription: async () => ({ ok: true }), removeSubscription: async () => ({ ok: true }), subscriptionState: async () => ({ ok: true, devices: 0 }) };
  if (request.endsWith("/pdf-documents") || request === "./pdf-documents") return { renderAgreementPdf: async () => Buffer.from("pdf"), renderSoaPdf: async () => Buffer.from("pdf") };
  return orig.apply(this, arguments);
};
const fns = require("../lib/functions");
const { runWithContext } = require("../lib/context");
let failures = 0;
const check = (label, cond, detail) => { console.log((cond ? "PASS " : "FAIL ") + label + (cond || !detail ? "" : "  -> " + detail)); if (!cond) failures++; };
const adm = (fn, who = "boss@x.com") => runWithContext({ actor: who, role: "ADMIN", ip: "9.9.9.9" }, fn);
const as = (email, fn) => runWithContext({ actor: email, role: "BORROWER", ip: "8.8.8.8" }, fn);
const form = (over) => ({ name: "Ally Zzandra", email: "ally@x.com", contact: "0917", idNum: "ID1", address: "Rizal", ccEmail: "",
  loanName: "Credit-To-Cash (20,000)", loanType: "Cash Loan", principal: 20000, rate: 3, terms: 6, fee: 0, startDate: "2026-06-10",
  dueDay: 8, partner: "BPI Blue Rewards", totalInterest: 3600, totalPayable: 23600, monthlyAmort: 3933.33, lateFee: 0, lateFeeFrom: "", ...over });
// a tiny real PNG (1x1)
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

(async () => {
  let r = await adm(() => fns.addNewBorrower(form()));
  const l1 = r.rowIndex;
  r = await adm(() => fns.addNewBorrower(form({ name: "Ben Cruz", email: "ben@x.com", loanName: "Ben loan", startDate: "2026-09-10" })));
  const l2 = r.rowIndex;
  check("loans created", !!l1 && !!l2);
  const payCount = () => tables.payments.length;

  /* ---- borrower reports a payment ---- */
  const bad = async (d, re, label) => { const n = tables.payment_submissions.length; const x = await as("ally@x.com", () => fns.submitPaymentProof("ally@x.com", d)); check(label, x.success === false && re.test(x.msg) && tables.payment_submissions.length === n, JSON.stringify(x)); };
  const good = { loanId: l1, amount: 3933.33, date: "2026-10-20", method: "GCash", reference: "GC-123456", note: "July bill", image: PNG };
  await bad({ ...good, amount: 0 }, /amount/, "a zero amount is refused");
  await bad({ ...good, amount: "x" }, /amount/, "text as an amount is refused");
  await bad({ ...good, date: "2026-11-30" }, /future/, "a future date is refused");
  await bad({ ...good, date: "2026-02-31" }, /date/, "an impossible date is refused");
  await bad({ ...good, date: "2025-01-01" }, /6 months/, "a very old date is refused");
  await bad({ ...good, method: "Bitcoin" }, /how you paid/, "an unknown method is refused");
  await bad({ ...good, reference: "" }, /reference/, "a transfer without a reference number is refused");
  await bad({ ...good, loanId: l2 }, /Loan not found/, "reporting on someone else's loan is refused");
  await bad({ ...good, image: "data:image/png;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==" }, /not a picture/, "a fake 'picture' (script text labelled as PNG) is refused");
  await bad({ ...good, image: "data:text/html;base64,PGgxPg==" }, /JPG, PNG or WebP/, "a non-image data URL is refused");
  await bad({ ...good, image: "data:image/png;base64," + "A".repeat(900000) }, /too large/, "an oversized picture is refused");
  r = await as("ally@x.com", () => fns.submitPaymentProof("ally@x.com", good));
  check("a valid report is saved as pending", r.success && tables.payment_submissions.length === 1 && tables.payment_submissions[0].status === "pending" && tables.payment_submissions[0].borrower_email === "ally@x.com", JSON.stringify(r));
  check("...and NOTHING changes on the loan (no payment recorded)", payCount() === 0);
  check("the owner gets an email to verify it", sent.some((m) => m.to === "owner@x.com" && /Payment to verify/.test(m.subject)));
  check("the report is in the audit log, without the picture", tables.audit_log.some((a) => a.action === "submission.create" && a.new_value.has_image === true && !JSON.stringify(a).includes("iVBOR")));
  r = await as("ally@x.com", () => fns.submitPaymentProof("ally@x.com", { ...good, reference: "gc-123456" }));
  check("reporting the same reference twice is refused", r.success === false && /already reported/.test(r.msg));
  r = await as("ally@x.com", () => fns.getMyPaymentSubmissions("ally@x.com"));
  check("the borrower sees their report as waiting, without the picture data", r.success && r.items.length === 1 && r.items[0].status === "pending" && r.items[0].hasImage === true && !("image" in r.items[0]) && r.items[0].loanName === "Credit-To-Cash (20,000)");
  r = await as("ben@x.com", () => fns.getMyPaymentSubmissions("ben@x.com"));
  check("another borrower doesn't see it", r.items.length === 0);

  /* ---- admin list, with checks in words ---- */
  r = await adm(() => fns.listPaymentSubmissions({ status: "pending" }));
  const item = r.items[0];
  check("the admin sees the report with the loan's current bill", r.success && r.counts.pending === 1 && item.borrowerName === "Ally Zzandra" && item.suggestedMonth && item.billDue > 0, JSON.stringify(item).slice(0, 300));
  check("the list never includes the picture itself (loaded on demand)", !JSON.stringify(r).includes("iVBOR"));
  check("checks explain that a screenshot alone is not proof", item.checks.some((c) => /screenshot can be edited/i.test(c.text)));
  r = await adm(() => fns.getSubmissionImage(item.id));
  check("the admin can open the picture", r.success && r.image.startsWith("data:image/png"));
  r = await adm(() => fns.countPaymentSubmissions());
  check("a count for the menu badge", r.count === 1);

  /* ---- applying needs a person to confirm the money arrived ---- */
  r = await adm(() => fns.applyPaymentSubmission(item.id, { month: item.suggestedMonth }));
  check("applying without confirming the money arrived is refused", r.success === false && /confirm you saw/.test(r.msg) && payCount() === 0);
  r = await adm(() => fns.applyPaymentSubmission(item.id, { month: item.suggestedMonth, verified: "yes" }));
  check("only a real true counts as confirmed", r.success === false && payCount() === 0);
  r = await adm(() => fns.applyPaymentSubmission(item.id, { verified: true, month: "" }));
  check("a month is required", r.success === false && /month/.test(r.msg) && tables.payment_submissions[0].status === "pending");
  r = await adm(() => fns.applyPaymentSubmission(item.id, { verified: true, month: item.suggestedMonth, loanId: l2 }));
  check("it can't be applied to another borrower's loan", r.success === false && /different borrower/.test(r.msg) && payCount() === 0);
  r = await adm(() => fns.applyPaymentSubmission(item.id, { verified: true, month: item.suggestedMonth }));
  check("applying records a real payment with the reported reference", r.success && payCount() === 1 && tables.payments[0].receipt_no === "GC-123456" && tables.payments[0].amount === 3933.33 && String(tables.payments[0].paid_date).startsWith("2026-10-20"), JSON.stringify(r));
  const sub = tables.payment_submissions[0];
  check("the report is marked applied, linked to the payment, with who verified it", sub.status === "applied" && sub.payment_id === tables.payments[0].id && sub.decided_by === "boss@x.com");
  check("the borrower gets the normal receipt", sent.some((m) => m.to === "ally@x.com" && /receipt|payment/i.test(m.subject)));
  check("applying is audited (who verified, what was recorded)", tables.audit_log.some((a) => a.action === "submission.apply" && a.new_value.verified_by === "boss@x.com" && a.new_value.payment_id === tables.payments[0].id));
  r = await adm(() => fns.applyPaymentSubmission(item.id, { verified: true, month: item.suggestedMonth }));
  check("applying twice is refused (no double payment)", r.success === false && /already applied/.test(r.msg) && payCount() === 1);

  // two admins at the same moment
  r = await as("ally@x.com", () => fns.submitPaymentProof("ally@x.com", { ...good, reference: "GC-777777", amount: 1000 }));
  const id2 = r.id;
  const [a1, a2] = await Promise.all([
    adm(() => fns.applyPaymentSubmission(id2, { verified: true, month: "November 2026" })),
    adm(() => fns.applyPaymentSubmission(id2, { verified: true, month: "November 2026" }), "helper@x.com"),
  ]);
  check("two admins applying the same report at once: only one payment", [a1, a2].filter((x) => x.success).length === 1 && payCount() === 2, JSON.stringify([a1, a2]));

  // a report whose reference is already a payment: warned, and the payment guard refuses it (report goes back to pending)
  r = await as("ben@x.com", () => fns.submitPaymentProof("ben@x.com", { loanId: l2, amount: 500, date: "2026-10-21", method: "Cash", reference: "" }));
  check("cash can be reported without a reference", r.success, JSON.stringify(r));
  await adm(() => fns.recordPayment(l2, "October 2026", 600, "10/21/2026", "BPI-55", "BPI"));
  r = await as("ben@x.com", () => fns.submitPaymentProof("ben@x.com", { loanId: l2, amount: 600, date: "2026-10-21", method: "BPI", reference: "BPI-55" }));
  check("a borrower can't report a reference that is already recorded on their loan", r.success === false && /already recorded/.test(r.msg));
  r = await adm(() => fns.addUnappliedPayment({ loanId: l2, amount: 600, date: "2026-10-21", method: "BPI", reference: "BPI-55" }));
  const dupId = r.id;
  r = await adm(() => fns.listPaymentSubmissions({ status: "pending" }));
  const dup = r.items.find((x) => x.id === dupId);
  check("the admin is warned the reference is already a payment (would count twice)", dup && dup.checks.some((c) => c.level === "bad" && /count the money twice/.test(c.text)));
  r = await adm(() => fns.applyPaymentSubmission(dupId, { verified: true, month: "October 2026" }));
  check("...and applying it anyway is refused by the payment guard; the report stays pending", r.success === false && /already recorded/.test(r.msg) && tables.payment_submissions.find((x) => x.id === dupId).status === "pending");

  /* ---- unapplied money with no loan yet ---- */
  r = await adm(() => fns.addUnappliedPayment({ amount: 2500, date: "2026-10-22", method: "GCash", reference: "GC-UNKNOWN-1", note: "From 0917..." }));
  const unId = r.id;
  check("money that arrived but isn't matched to a loan can be noted", r.success && tables.payment_submissions.find((x) => x.id === unId).loan_id === null);
  r = await adm(() => fns.listPaymentSubmissions({ status: "pending" }));
  check("it shows as 'not matched to a loan yet'", r.items.find((x) => x.id === unId).checks.some((c) => /Not matched/.test(c.text)));
  r = await adm(() => fns.applyPaymentSubmission(unId, { verified: true, month: "October 2026" }));
  check("it can't be applied until a loan is chosen", r.success === false && /Choose the loan/.test(r.msg));
  r = await adm(() => fns.applyPaymentSubmission(unId, { verified: true, month: "October 2026", loanId: l2 }));
  check("once the admin chooses the loan, it applies", r.success && tables.payment_submissions.find((x) => x.id === unId).loan_id === l2, JSON.stringify(r));

  /* ---- reject and cancel ---- */
  r = await as("ally@x.com", () => fns.submitPaymentProof("ally@x.com", { ...good, reference: "GC-FAKE-1", amount: 999 }));
  const rejId = r.id;
  r = await adm(() => fns.rejectPaymentSubmission(rejId, "no"));
  check("rejecting needs a reason", r.success === false);
  sent.length = 0;
  r = await adm(() => fns.rejectPaymentSubmission(rejId, "Not found in our GCash history"));
  check("a rejected report is kept with the reason, and the borrower is emailed", r.success && tables.payment_submissions.find((x) => x.id === rejId).status === "rejected" && sent.some((m) => m.to === "ally@x.com" && /Not found in our GCash history/.test(m.html)));
  r = await as("ally@x.com", () => fns.getMyPaymentSubmissions("ally@x.com"));
  check("the borrower sees why it was rejected", r.items.find((x) => x.id === rejId).note === "Not found in our GCash history");
  r = await as("ally@x.com", () => fns.submitPaymentProof("ally@x.com", { ...good, reference: "GC-FAKE-1", amount: 999 }));
  check("after a rejection the borrower can report it again with the same reference", r.success);
  const cId = r.id;
  r = await as("ben@x.com", () => fns.cancelPaymentSubmission("ben@x.com", cId));
  check("another borrower can't cancel it", r.success === false);
  r = await as("ally@x.com", () => fns.cancelPaymentSubmission("ally@x.com", cId));
  check("the borrower can cancel their own waiting report", r.success && tables.payment_submissions.find((x) => x.id === cId).status === "cancelled");
  r = await adm(() => fns.applyPaymentSubmission(cId, { verified: true, month: "October 2026" }));
  check("a cancelled report can't be applied", r.success === false && /already cancelled/.test(r.msg));
  check("no function deletes a report", !Object.keys(fns).some((k) => /delete.*submission/i.test(k)));

  // limits: 5 waiting at once
  for (let i = 0; i < 5; i++) await as("ben@x.com", () => fns.submitPaymentProof("ben@x.com", { loanId: l2, amount: 10 + i, date: "2026-10-20", method: "GCash", reference: "LIM-" + i }));
  r = await as("ben@x.com", () => fns.submitPaymentProof("ben@x.com", { loanId: l2, amount: 99, date: "2026-10-20", method: "GCash", reference: "LIM-9" }));
  check("at most 5 reports waiting per borrower", r.success === false && /5 reports/.test(r.msg), JSON.stringify(r));

  /* ---- before the SQL ---- */
  subsMissing = true;
  r = await as("ally@x.com", () => fns.submitPaymentProof("ally@x.com", { ...good, reference: "NEW-1" }));
  check("without the table the portal says to message the receipt instead", r.success === false && /isn't available yet/.test(r.msg));
  r = await adm(() => fns.listPaymentSubmissions({}));
  check("the admin list says not set up", r.success && r.ready === false);
  subsMissing = false;

  /* ---- credit analytics ---- */
  r = await adm(() => fns.getCreditAnalytics());
  check("analytics load", r.success, JSON.stringify(r).slice(0, 200));
  check("PAR buckets are nested (PAR1 >= PAR30 >= PAR60 >= PAR90)", r.par.d1.amount >= r.par.d30.amount && r.par.d30.amount >= r.par.d60.amount && r.par.d60.amount >= r.par.d90.amount);
  check("exposure by grade adds up to the money outstanding", Math.abs(r.grades.reduce((a, g) => a + g.balance, 0) - r.outstanding) < 0.05);
  check("every watch-list borrower has a reason in words", r.watch.every((w) => w.flags.length && w.flags.every((f) => typeof f.text === "string" && f.text.length > 5)));
  check("analytics never approve or reject: no decision field", !/approve|reject|"decision"/i.test(JSON.stringify(r)));
  check("Ally (overdue since June with little paid) is on the watch list", r.watch.some((w) => w.email === "ally@x.com" && w.flags.some((f) => /Overdue/.test(f.text))), JSON.stringify(r.watch.map((w) => [w.email, w.flags])));

  console.log(failures ? `\n${failures} FAILED` : "\nall passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error("CRASH", e); process.exit(1); });
