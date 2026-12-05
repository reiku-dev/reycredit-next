/** Web Push: borrowers subscribe, and the server notifies them when a statement, reminder, new loan, payment,
 *  waiver or announcement happens. Uses the fake database and a fake web-push (nothing leaves the machine). */
const Module = require("module");
const { makeFakeDb } = require("./fake-supabase.js");

const RealDate = Date;
const fixed = new RealDate("2026-11-18T01:38:00Z").getTime();
global.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(fixed); } static now() { return fixed; } };

const tables = {
  borrowers: [
    { id: 1, name: "Maria Santos", email: "maria@example.com", contact: "", address: "", valid_id: "", cc_email: "" },
    { id: 2, name: "Pedro Reyes", email: "pedro@example.com", contact: "", address: "", valid_id: "", cc_email: "" },
  ],
  banks: [{ id: 1, name: "Bank", statement_day: 18, due_day: 20, due_month: "Same Month" }],
  loans: [
    { id: 1, borrower_id: 1, loan_name: "Credit-to-Cash (20K)", loan_type: "Cash Loan", start_date: "2026-10-18", principal: 20000, terms: 10, monthly_rate: 2.9, processing_fee: 0, total_interest: 5800, total_payable: 25800, monthly_amort: 2580, bank_id: 1, due_day: 20 },
    { id: 2, borrower_id: 2, loan_name: "Item Loan", loan_type: "Item Loan", start_date: "2026-10-18", principal: 10000, terms: 5, monthly_rate: 2.9, processing_fee: 0, total_interest: 1450, total_payable: 11450, monthly_amort: 2290, bank_id: 1, due_day: 20 },
  ],
  payments: [], users: [], email_log: [], push_subscriptions: [],
  config: [{ key: "PENALTY_RATE", value: "3" }, { key: "COMPANY_NAME", value: "Rey Credit" }, { key: "SUPPORT_EMAIL", value: "b@x.com" }, { key: "PORTAL_URL", value: "https://x" }],
};
const fakeDb = makeFakeDb(tables);
const mails = [], pushes = [];
let pushBehaviour = () => ({ ok: true });
const fakeWebPush = {
  setVapidDetails() {},
  async sendNotification(sub, body, opts) {
    pushes.push({ endpoint: sub.endpoint, body: JSON.parse(body), opts });
    const b = pushBehaviour(sub);
    if (!b.ok) { const e = new Error("push failed"); e.statusCode = b.status; throw e; }
    return { statusCode: 201 };
  },
};
const orig = Module._load;
Module._load = function (request) {
  if (request.endsWith("/supabase") || request === "./supabase") return { db: () => fakeDb };
  if (request.endsWith("/mailer") || request === "./mailer") return { sendMail: async (m) => { mails.push(m); return { success: true, id: "x" }; } };
  if (request.endsWith("/pdf-documents") || request === "./pdf-documents") return { renderSoaPdf: async () => Buffer.from("pdf"), renderAgreementPdf: async () => Buffer.from("pdf") };
  if (request === "web-push") return fakeWebPush;
  return orig.apply(this, arguments);
};
const fns = require("../lib/functions");

let failures = 0;
const check = (label, cond, detail) => { console.log((cond ? "PASS " : "FAIL ") + label + (cond || !detail ? "" : "  -> " + detail)); if (!cond) failures++; };
const sub = (n) => ({ endpoint: `https://push.example.com/send/device-${n}-abcdefghijklmnop`, keys: { p256dh: "B" + "p".repeat(60), auth: "a".repeat(22) } });
const last = () => pushes[pushes.length - 1];
const to = (n) => pushes.filter((p) => p.endpoint.includes(`device-${n}-`));

(async () => {
  // 1. Not configured: everything is a quiet no-op and nothing breaks.
  delete process.env.VAPID_PUBLIC_KEY; delete process.env.VAPID_PRIVATE_KEY;
  let st = await fns.getPushStatus("maria@example.com");
  check("without VAPID keys the portal is told push is not configured", st.success && st.configured === false && st.publicKey === "");
  let r = await fns.recordPayment(1, "October 2026", 2580, "11/17/2026", "RC-OFF", "Cash");
  check("payment still saves when push is not configured", r.success && pushes.length === 0, JSON.stringify([r.msg, pushes.length]));

  // 2. Configured: subscribing.
  process.env.VAPID_PUBLIC_KEY = "BPublicKeyForTests"; process.env.VAPID_PRIVATE_KEY = "privateKeyForTests"; process.env.VAPID_SUBJECT = "mailto:rey@example.com";
  st = await fns.getPushStatus("maria@example.com", sub(1).endpoint);
  check("configured: gives the browser the public key", st.configured && st.publicKey === "BPublicKeyForTests" && st.thisDevice === false && st.devices === 0, JSON.stringify(st));
  check("rejects a non-https endpoint", (await fns.savePushSubscription("maria@example.com", { endpoint: "http://evil.example/x", keys: sub(1).keys })).success === false);
  check("rejects a subscription without keys", (await fns.savePushSubscription("maria@example.com", { endpoint: sub(1).endpoint })).success === false);
  check("rejects junk", (await fns.savePushSubscription("maria@example.com", "hello")).success === false);
  check("saves a valid subscription", (await fns.savePushSubscription("maria@example.com", sub(1), "Mozilla/5.0 Android")).success === true && tables.push_subscriptions.length === 1);
  await fns.savePushSubscription("maria@example.com", sub(1), "Mozilla/5.0 Android");
  check("subscribing the same device twice keeps one row", tables.push_subscriptions.length === 1);
  await fns.savePushSubscription("maria@example.com", sub(2), "iPhone");
  st = await fns.getPushStatus("maria@example.com", sub(1).endpoint);
  check("status: this device is on, 2 devices in total", st.thisDevice === true && st.devices === 2, JSON.stringify(st));
  await fns.savePushSubscription("pedro@example.com", sub(3), "Pixel");

  // 3. A payment notifies Maria's devices only.
  pushes.length = 0;
  r = await fns.recordPayment(1, "November 2026", 1000, "11/18/2026", "RC-1001", "GCash");
  check("payment: both of Maria's devices notified, nobody else", r.success && pushes.length === 2 && to(1).length === 1 && to(2).length === 1 && to(3).length === 0, JSON.stringify(pushes.map((p) => p.endpoint)));
  check("payment text names the amount, month, loan, balance and receipt", /Payment received/.test(last().body.title) && /1,000\.00/.test(last().body.body) && /November 2026/.test(last().body.body) && /Credit-to-Cash/.test(last().body.body) && /RC-1001/.test(last().body.body) && /Remaining balance/.test(last().body.body), JSON.stringify(last().body));
  check("tapping it opens the portal", last().body.url === "/portal");
  check("a day of delivery is allowed (TTL)", last().opts.TTL === 86400);

  // 4. Waiver: a push only when something was actually forgiven.
  pushes.length = 0;
  r = await fns.recordPayment(1, "November 2026", 500, "11/18/2026", "WV-1", "Fee/Interest Waiver");
  check("waiver that forgives a charge pushes 'Charges waived' with the amount actually forgiven", r.success && r.waiver && r.waived > 0 && pushes.length === 2 && /Charges waived/.test(last().body.title) && last().body.body.includes("77.40") && /not a payment/i.test(last().body.body), JSON.stringify([r.waived, last() && last().body]));
  pushes.length = 0;
  r = await fns.recordPayment(1, "November 2026", 500, "11/18/2026", "WV-2", "Fee/Interest Waiver");
  check("a second waiver with nothing left to forgive sends no push", r.success && r.waived === 0 && pushes.length === 0, JSON.stringify([r.waived, pushes.length]));

  // 5. Statement and reminder.
  pushes.length = 0;
  await fns.sendMonthlyStatement(1);
  check("statement push says the statement is ready with the balance", pushes.length === 2 && /statement of account is ready/i.test(last().body.title) && /balance/i.test(last().body.body) && /₱/.test(last().body.body), JSON.stringify(last() && last().body));
  check("statement push tag is per loan, so it replaces the old one", last().body.tag === "statement-1");
  pushes.length = 0;
  await fns.sendDueDateReminder(1);
  check("reminder push: due soon, with amount and loan", pushes.length === 2 && /Payment due/.test(last().body.title) && /Credit-to-Cash/.test(last().body.body), JSON.stringify(last() && last().body));

  // 6. New loan on an existing borrower.
  pushes.length = 0;
  r = await fns.addLoanToExistingBorrower({ email: "maria@example.com", loanType: "Item Loan", loanName: "Phone Loan", principal: 12000, rate: 2.9, terms: 6, fee: 0, startDate: "2026-11-18", dueDay: 20, partner: "Bank", totalInterest: 2088, totalPayable: 14088, monthlyAmort: 2348 });
  check("new loan added", r.success === true, JSON.stringify(r));
  check("new loan push: title, loan name and monthly amount", pushes.length === 2 && /new loan/i.test(last().body.title) && /Phone Loan/.test(last().body.body) && /2,348/.test(last().body.body), JSON.stringify(last() && last().body));

  // 7. Announcement: test sends no push; the real one does; sending again skips people who got it.
  pushes.length = 0;
  await fns.sendAnnouncement({ subject: "Holiday hours", message: "We are closed\n on Dec 25.", audience: "everyone", testTo: "rey@example.com" });
  check("announcement test sends no push", pushes.length === 0);
  process.env.NOTICE_SEND_DELAY_MS = "0";
  r = await fns.sendAnnouncement({ subject: "Holiday hours", message: "We are closed\n on Dec 25.", audience: "everyone" });
  check("announcement push: subject as title, flattened message as body", r.success && /Holiday hours/.test(last().body.title) && last().body.body === "We are closed on Dec 25.", JSON.stringify(last() && last().body));
  check("announcement reached Maria (2 devices) and Pedro (1)", to(1).length === 1 && to(2).length === 1 && to(3).length === 1, String(pushes.length));
  pushes.length = 0;
  await fns.sendAnnouncement({ subject: "Holiday hours", message: "We are closed\n on Dec 25.", audience: "everyone" });
  check("sending the same announcement again pushes nobody twice", pushes.length === 0);

  // 8. Test push, unsubscribing, and dead devices.
  pushes.length = 0;
  r = await fns.sendTestPush("pedro@example.com");
  check("test push goes to the caller's own devices only", r.success && r.sent === 1 && pushes.length === 1 && to(3).length === 1);
  r = await fns.sendTestPush("nobody@example.com");
  check("test push with no device says so", r.success === false && /turn notifications on/i.test(r.msg));
  await fns.removePushSubscription("pedro@example.com", sub(1).endpoint);
  check("one borrower cannot remove another's device", tables.push_subscriptions.some((s) => s.endpoint === sub(1).endpoint));
  await fns.removePushSubscription("pedro@example.com", sub(3).endpoint);
  check("a borrower can remove their own device", !tables.push_subscriptions.some((s) => s.endpoint === sub(3).endpoint));

  pushes.length = 0;
  pushBehaviour = (s) => (s.endpoint === sub(2).endpoint ? { ok: false, status: 410 } : { ok: true });
  r = await fns.recordPayment(1, "December 2026", 100, "11/18/2026", "RC-2", "Cash");
  check("a dead device (410) is removed, the other keeps working", r.success && !tables.push_subscriptions.some((s) => s.endpoint === sub(2).endpoint) && tables.push_subscriptions.some((s) => s.endpoint === sub(1).endpoint));
  pushBehaviour = () => ({ ok: false, status: 500 });
  r = await fns.recordPayment(1, "December 2026", 100, "11/18/2026", "RC-3", "Cash");
  check("a push service error never breaks saving the payment", r.success === true);
  check("...and the device is kept for next time", tables.push_subscriptions.some((s) => s.endpoint === sub(1).endpoint));
  pushBehaviour = () => ({ ok: true });

  // 9. A phone used by another account follows whoever turned it on last.
  await fns.savePushSubscription("pedro@example.com", sub(1), "shared phone");
  check("a device re-enabled by another account moves to that account", tables.push_subscriptions.find((s) => s.endpoint === sub(1).endpoint).email === "pedro@example.com");
  pushes.length = 0;
  await fns.recordPayment(1, "January 2027", 100, "11/18/2026", "RC-4", "Cash");
  check("...so Maria's payment no longer goes to it", pushes.length === 0, JSON.stringify(pushes.map((p) => p.endpoint)));

  console.log(failures ? failures + " failed" : "all passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
