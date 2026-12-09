/** Phase 4: borrower notification settings, duplicate-proof scheduled sends, delivery log, borrower documents (statement, agreement, receipt). */
process.env.SESSION_SECRET = "test-secret-test-secret-test-secret-1234";
process.env.NOTICE_SEND_DELAY_MS = "0";
const Module = require("module");
const bcrypt = require("bcryptjs");
const { makeFakeDb } = require("./fake-supabase.js");

const RealDate = Date;
let clock = new RealDate("2026-10-24T04:00:00Z").getTime();
global.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(clock); } static now() { return clock; } };
const setDay = (iso) => { clock = new RealDate(iso + "T04:00:00Z").getTime(); };   // noon in Manila

const tables = {
  borrowers: [], loans: [], payments: [], email_log: [], rate_limits: [], password_resets: [], audit_log: [], profile_requests: [], cash_entries: [],
  notification_prefs: [], notification_log: [], push_subscriptions: [],
  banks: [{ id: 1, name: "BPI Blue Rewards", statement_day: 25, due_day: 8, due_month: "Next Month" }],
  users: [{ id: 3, email: "boss@x.com", password_hash: bcrypt.hashSync("Str0ng-admin-pass", 4), role: "ADMIN", session_version: 0, active: true }],
  config: [{ key: "PENALTY_RATE", value: "3" }, { key: "COMPANY_NAME", value: "Rey Credit" }, { key: "LENDER_NAME", value: "Rey F." },
    { key: "SUPPORT_EMAIL", value: "b@x.com" }, { key: "SUPPORT_PHONE", value: "0968" }, { key: "COMPANY_ADDR", value: "Rizal" }, { key: "LENDER_ADDR", value: "Rizal" }],
};
const fakeDb = makeFakeDb(tables);
let notifyMissing = false;
const missingStub = () => { const e = { message: 'relation "notification_log" does not exist' }; const st = { select: () => st, eq: () => st, in: () => st, order: () => st, limit: () => st, range: () => st, insert: () => st, update: () => st, upsert: () => st, maybeSingle: () => Promise.resolve({ data: null, error: e }), single: () => Promise.resolve({ data: null, error: e }), then: (r) => r({ data: null, error: e }) }; return st; };
const db = { from(n) { if (notifyMissing && (n === "notification_log" || n === "notification_prefs")) return missingStub(); return fakeDb.from(n); } };
const sent = [], pushes = [];
let mailDelay = 0;
const orig = Module._load;
Module._load = function (request) {
  if (request.endsWith("/supabase") || request === "./supabase") return { db: () => db };
  if (request.endsWith("/mailer") || request === "./mailer") return { sendMail: async (m) => { if (mailDelay) await new Promise((r) => setTimeout(r, mailDelay)); sent.push(m); return { success: true, id: "rs" }; } };
  if (request === "./push" || request.endsWith("/push")) return {
    notifyBorrower: async (email, payload) => { pushes.push({ email, ...payload }); return { sent: 1, failed: 0, removed: 0 }; },
    pushConfigured: () => true, vapidPublicKey: () => "k", saveSubscription: async () => ({ ok: true }), removeSubscription: async () => ({ ok: true }), subscriptionState: async () => ({ ok: true, devices: 1, thisDevice: true }),
  };
  return orig.apply(this, arguments);
};
const fns = require("../lib/functions");
const { runWithContext } = require("../lib/context");
let failures = 0;
const check = (label, cond, detail) => { console.log((cond ? "PASS " : "FAIL ") + label + (cond || !detail ? "" : "  -> " + detail)); if (!cond) failures++; };
const adm = (fn) => runWithContext({ actor: "boss@x.com", role: "ADMIN", ip: "9.9.9.9" }, fn);
const as = (email, fn) => runWithContext({ actor: email, role: "BORROWER", ip: "8.8.8.8" }, fn);
const form = (over) => ({ name: "Ally Zzandra", email: "ally@x.com", contact: "0917", idNum: "ID1", address: "Rizal", ccEmail: "",
  loanName: "Credit-To-Cash (20,000)", loanType: "Cash Loan", principal: 20000, rate: 3, terms: 6, fee: 0, startDate: "2026-09-10",
  dueDay: 8, partner: "BPI Blue Rewards", totalInterest: 3600, totalPayable: 23600, monthlyAmort: 3933.33, lateFee: 0, lateFeeFrom: "", ...over });
const reminderMails = () => sent.filter((m) => /remind|due/i.test(m.subject || "") && !/statement/i.test(m.subject || ""));
const logRows = (kind, status) => tables.notification_log.filter((r) => r.kind === kind && (!status || r.status === status));

(async () => {
  let r = await adm(() => fns.addNewBorrower(form()));
  const l1 = r.rowIndex;
  r = await adm(() => fns.addNewBorrower(form({ name: "Ben Cruz", email: "ben@x.com", loanName: "Ben loan" })));
  const l2 = r.rowIndex;
  check("two loans created", !!l1 && !!l2, JSON.stringify(r));
  const detail = await adm(() => fns.getAdminBorrowerDetail(l1));
  const due = new RealDate(detail.nextBillDetails.dueDateObj);
  const dueIso = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, "0")}-${String(due.getDate()).padStart(2, "0")}`;
  const minus = (iso, n) => { const d = new RealDate(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
  check("the test knows the next due date", /^\d{4}-\d{2}-\d{2}$/.test(dueIso), dueIso);

  /* ---- borrower settings ---- */
  r = await as("ally@x.com", () => fns.getNotificationPrefs("ally@x.com"));
  check("with no saved choice everything is on", r.success && r.ready && r.saved === false && Object.values(r.prefs).every((v) => v === true));
  r = await as("ally@x.com", () => fns.saveNotificationPrefs("ally@x.com", { email_reminders: false, push_payments: false, bogus: false, email_announcements: "no" }));
  check("a borrower can turn things off; unknown keys and non-true/false values are ignored", r.success && r.prefs.email_reminders === false && r.prefs.push_payments === false && r.prefs.email_announcements === true && !("bogus" in r.prefs), JSON.stringify(r));
  check("the change is in the audit log with old and new values", tables.audit_log.some((a) => a.action === "notify.prefs" && a.actor === "ally@x.com" && a.old_value.email_reminders === true && a.new_value.email_reminders === false));
  r = await as("ally@x.com", () => fns.getNotificationPrefs("ally@x.com"));
  check("the choice is remembered", r.saved === true && r.prefs.email_reminders === false);
  check("each borrower has their own settings", tables.notification_prefs.length === 1 && (await fns.getNotificationPrefs("ben@x.com")).prefs.email_reminders === true);

  /* ---- scheduled reminders: once per due date per day-before ---- */
  setDay(minus(dueIso, 3));
  sent.length = 0; pushes.length = 0;
  let out = await fns.runDueReminders({ skipAlreadySentToday: true });
  const benMails = () => sent.filter((m) => m.to === "ben@x.com");
  check("3 days before, Ben gets a reminder email", benMails().length === 1, JSON.stringify(out));
  check("Ally turned off reminder emails: no email, but her phone still gets it", sent.filter((m) => m.to === "ally@x.com").length === 0 && pushes.some((p) => p.email === "ally@x.com" && p.kind === "reminder"));
  check("the result says why Ally got no email", out.some((x) => x.loan === l1 && /turned off reminder emails/.test(x.result)));
  const benRow = tables.notification_log.find((x) => x.loan_id === l2 && x.kind === "reminder" && x.channel === "email");
  check("the delivery log has the reminder as sent, with its one-time key", benRow && benRow.status === "sent" && benRow.dedupe_key === `reminder:${l2}:${dueIso}:3` && benRow.trigger_by === "cron", JSON.stringify(benRow));
  check("the phone notification is logged too", tables.notification_log.some((x) => x.channel === "push" && x.kind === "reminder" && x.loan_id === l2 && x.status === "sent"));
  out = await fns.runDueReminders({ skipAlreadySentToday: true });
  check("running the job again the same day sends nothing", benMails().length === 1 && out.every((x) => /Skipped/.test(x.result)), JSON.stringify(out));
  clock += 2 * 3600 * 1000;
  // even if the old "emailed today" check can't see it (email_log cleared), the claim still blocks a second send
  const savedLog = tables.email_log.splice(0);
  out = await fns.runDueReminders({ skipAlreadySentToday: true });
  check("the one-time key blocks a repeat even without the email log", benMails().length === 1);
  tables.email_log.push(...savedLog);

  // two runs at the very same moment (Run button + schedule): only one email
  setDay(minus(dueIso, 2));
  mailDelay = 30;
  await Promise.all([fns.runDueReminders({ skipAlreadySentToday: true }), fns.runDueReminders({ skipAlreadySentToday: true })]);
  mailDelay = 0;
  check("two runs at the same moment send Ben one reminder, not two", benMails().length === 2, String(benMails().length));
  out = await fns.runDueReminders({});
  check("&force=1 (no dedupe) deliberately sends again", benMails().length === 3);

  // a crashed run leaves a pending claim: released after 30 minutes
  setDay(minus(dueIso, 1));
  const key1 = `reminder:${l2}:${dueIso}:1`;
  tables.notification_log.push({ id: 9000, at: new RealDate(clock - 45 * 60000).toISOString(), kind: "reminder", channel: "email", loan_id: l2, recipient: "ben@x.com", dedupe_key: key1, status: "pending", detail: "", trigger_by: "cron" });
  await fns.runDueReminders({ skipAlreadySentToday: true });
  check("a stale pending claim (send crashed) is released and the reminder goes out", benMails().length === 4 && tables.notification_log.find((x) => x.id === 9000).status === "failed");
  // (ids from the job continue after the largest id, so pick one far above)
  const freshId = Math.max(...tables.notification_log.map((x) => x.id)) + 1000;
  tables.notification_log.push({ id: freshId, at: new RealDate(clock - 60000).toISOString(), kind: "reminder", channel: "email", loan_id: l2, recipient: "ben@x.com", dedupe_key: `reminder:${l2}:${dueIso}:0`, status: "pending", detail: "", trigger_by: "cron" });
  setDay(dueIso);
  tables.notification_log.find((x) => x.id === freshId).at = new RealDate(clock - 60000).toISOString();
  const outFresh = await fns.runDueReminders({ skipAlreadySentToday: true });
  check("a fresh pending claim (another run is sending right now) is respected", benMails().length === 4, JSON.stringify(tables.notification_log.filter((x) => String(x.dedupe_key).startsWith("reminder:" + l2))) + JSON.stringify(outFresh) + " " + JSON.stringify(benMails().map((m) => m.subject)));

  /* ---- admin settings ---- */
  r = await adm(() => fns.saveConfig({ REMINDER_DAYS: "abc" }));
  check("bad reminder days are refused", r.success === false && /0 to 10/.test(r.msg));
  r = await adm(() => fns.saveConfig({ REMINDER_DAYS: "1, 7, 1" }));
  check("reminder days are cleaned and sorted", r.success && tables.config.find((c) => c.key === "REMINDER_DAYS").value === "7,1");
  r = await adm(() => fns.saveConfig({ NOTIFY_REMINDERS: "maybe" }));
  check("on/off settings only take on or off", r.success === false);
  setDay(minus(dueIso, 3));
  // a different month's cycle is not involved; day 3 is no longer in the list
  const before3 = benMails().length;
  out = await fns.runDueReminders({ skipAlreadySentToday: true });
  check("with reminder days 7,1, nothing goes out 3 days before", benMails().length === before3, JSON.stringify(out));
  await adm(() => fns.saveConfig({ REMINDER_DAYS: "3,2,1,0", NOTIFY_REMINDERS: "off" }));
  out = await fns.runDueReminders({ skipAlreadySentToday: true });
  check("with scheduled reminders switched off, nothing is sent and the job says why", benMails().length === before3 && /switched off/.test(out[0].result));
  await adm(() => fns.saveConfig({ NOTIFY_REMINDERS: "on" }));
  r = await adm(() => fns.sendDueDateReminder(l2));
  check("the admin's Send reminder button still works when needed", /Reminder sent/.test(r) && benMails().length === before3 + 1);

  /* ---- statements: once a month ---- */
  setDay("2026-10-25");
  const stmts = () => sent.filter((m) => /statement/i.test(m.subject || ""));
  const s0 = stmts().length;
  out = await fns.runMonthlyStatements({ skipAlreadySentToday: true });
  check("on the bank's statement day both loans get a statement", stmts().length === s0 + 2, JSON.stringify(out));
  setDay("2026-10-25"); clock += 3600 * 1000;
  out = await fns.runMonthlyStatements({ skipAlreadySentToday: true });
  check("a second run sends no second statement", stmts().length === s0 + 2 && out.every((x) => /already sent/.test(x.result)));
  check("statements can't be turned off by the borrower (they are account records)", sent.some((m) => m.to === "ally@x.com" && /statement/i.test(m.subject)));
  await adm(() => fns.saveConfig({ NOTIFY_STATEMENTS: "off" }));
  out = await fns.runMonthlyStatements({});
  check("switching scheduled statements off stops the job", stmts().length === s0 + 2 && /switched off/.test(out[0].result));
  await adm(() => fns.saveConfig({ NOTIFY_STATEMENTS: "on" }));

  /* ---- receipts, payment pushes ---- */
  pushes.length = 0;
  r = await adm(() => fns.recordPayment(l1, "October 2026", 3933.33, "10/08/2026", "RC-77", "GCash"));
  check("a payment is recorded", r.success, JSON.stringify(r).slice(0, 200));
  const payId1 = tables.payments.find((p) => p.receipt_no === "RC-77").id;
  check("the receipt email is in the delivery log with the payment's key", logRows("receipt", "sent").some((x) => x.dedupe_key === `receipt:${payId1}` && x.trigger_by === "boss@x.com"));
  check("Ally turned off payment notifications: no push for her payment", !pushes.some((p) => p.email === "ally@x.com" && p.kind === "payment"));
  r = await adm(() => fns.recordPayment(l2, "October 2026", 3933.33, "10/08/2026", "RC-78", "GCash"));
  check("Ben still gets his payment notification", pushes.some((p) => p.email === "ben@x.com" && p.kind === "payment"));
  r = await adm(() => fns.recordPayment(l1, "October 2026", 50, "10/09/2026", "WV-1", "Fee/Interest Waiver"));
  const waiverId = tables.payments.find((p) => p.receipt_no === "WV-1").id;

  /* ---- announcements respect the opt-out ---- */
  await as("ben@x.com", () => fns.saveNotificationPrefs("ben@x.com", { email_announcements: false }));
  const a0 = sent.length;
  r = await adm(() => fns.sendAnnouncement({ subject: "Holiday hours", message: "We are closed on Dec 25.", audience: "everyone" }));
  check("an announcement skips borrowers who turned announcement emails off", r.success && r.optedOut === 1 && r.sent === 1 && sent.slice(a0).every((m) => m.to !== "ben@x.com"), JSON.stringify(r));

  /* ---- delivery log for the admin ---- */
  r = await adm(() => fns.getDeliveryLog({}));
  check("the delivery log lists sends newest first", r.success && r.ready && r.rows.length > 0 && r.rows[0].id > r.rows[r.rows.length - 1].id);
  check("it counts borrowers who turned things off", r.optedOut.email_reminders === 1 && r.optedOut.email_announcements === 1 && r.optedOut.push_payments === 1, JSON.stringify(r.optedOut));
  r = await adm(() => fns.getDeliveryLog({ channel: "push" }));
  check("it can be filtered by channel", r.rows.length > 0 && r.rows.every((x) => x.channel === "push"));
  r = await adm(() => fns.getDeliveryLog({ status: "failed" }));
  check("...and by status (the released stale claim shows as failed)", r.rows.some((x) => /did not finish/.test(x.detail)));

  /* ---- borrower documents ---- */
  r = await as("ally@x.com", () => fns.getMyDocument("ally@x.com", l1, "soa"));
  check("a borrower downloads their statement as a real PDF", r.success && Buffer.from(r.pdfBase64, "base64").slice(0, 5).toString() === "%PDF-" && /^Statement of Account/.test(r.filename), r.msg);
  r = await as("ally@x.com", () => fns.getMyDocument("ally@x.com", l1, "agreement"));
  check("...and their loan agreement", r.success && Buffer.from(r.pdfBase64, "base64").slice(0, 5).toString() === "%PDF-", r.msg);
  r = await as("ally@x.com", () => fns.getMyDocument("ally@x.com", l1, "receipt", payId1));
  check("...and the receipt for one payment", r.success && Buffer.from(r.pdfBase64, "base64").slice(0, 5).toString() === "%PDF-" && /Receipt RC-77/.test(r.filename), r.msg);
  r = await as("ally@x.com", () => fns.getMyDocument("ally@x.com", l2, "soa"));
  check("another borrower's loan: 'not found' (same answer as a loan that doesn't exist)", r.success === false && r.msg === "Document not found.");
  r = await as("ally@x.com", () => fns.getMyDocument("ally@x.com", 99999, "soa"));
  check("a loan that doesn't exist: same message", r.success === false && r.msg === "Document not found.");
  r = await as("ally@x.com", () => fns.getMyDocument("ally@x.com", l1, "receipt", tables.payments.find((p) => p.receipt_no === "RC-78").id));
  check("a receipt from someone else's loan can't be fetched through your own loan", r.success === false && r.msg === "Document not found.");
  r = await as("ally@x.com", () => fns.getMyDocument("ally@x.com", l1, "receipt", waiverId));
  check("a waiver has no receipt", r.success === false && /waiver/.test(r.msg));
  r = await as("ally@x.com", () => fns.getMyDocument("ally@x.com", l1, "../../etc"));
  check("an unknown document kind is refused", r.success === false && /Unknown/.test(r.msg));
  check("downloads are in the audit log", tables.audit_log.filter((a) => a.action === "document.download" && a.actor === "ally@x.com").length === 3);
  // reversed payments disappear from receipts
  await adm(() => fns.reversePayment(tables.payments.find((p) => p.receipt_no === "RC-78").id, "Entered by mistake", "Str0ng-admin-pass"));
  r = await as("ben@x.com", () => fns.getMyDocument("ben@x.com", l2, "receipt", tables.payments.find((p) => p.receipt_no === "RC-78").id));
  check("a reversed payment has no receipt", r.success === false && r.msg === "Document not found.");
  let last; for (let i = 0; i < 45; i++) last = await as("ben@x.com", () => fns.getMyDocument("ben@x.com", 99999, "soa"));
  check("more than 40 downloads an hour are refused", last.success === false && /Too many/.test(last.msg), JSON.stringify(last));

  /* ---- before the SQL is run ---- */
  notifyMissing = true;
  r = await as("ally@x.com", () => fns.getNotificationPrefs("ally@x.com"));
  check("without the tables, settings say not ready and show everything on", r.success && r.ready === false && r.prefs.email_reminders === true);
  r = await as("ally@x.com", () => fns.saveNotificationPrefs("ally@x.com", { email_reminders: false }));
  check("...and saving says to run notifications-phase4.sql", r.success === false && /notifications-phase4\.sql/.test(r.msg), JSON.stringify(r));
  setDay(minus(dueIso, 1));
  tables.email_log.length = 0;
  const m0 = sent.length;
  await fns.runDueReminders({ skipAlreadySentToday: true });
  const m1 = sent.length;
  await fns.runDueReminders({ skipAlreadySentToday: true });
  check("without the tables reminders still go out, and the older once-a-day check still stops repeats", m1 > m0 && sent.length === m1, `${m0} ${m1} ${sent.length}`);
  r = await adm(() => fns.getDeliveryLog({}));
  check("the delivery log says it isn't set up", r.success && r.ready === false);
  notifyMissing = false;

  console.log(failures ? `\n${failures} FAILED` : "\nall passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error("CRASH", e); process.exit(1); });
