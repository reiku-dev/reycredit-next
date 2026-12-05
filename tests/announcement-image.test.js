/** Announcements can carry one picture (e.g. a screenshot of the notifications bell): only https links or a path on
 *  the portal's own site, placed where the admin puts {picture}, otherwise after the message. */
process.env.NOTICE_SEND_DELAY_MS = "0";
const Module = require("module");
const { makeFakeDb } = require("./fake-supabase.js");
const tables = {
  borrowers: [{ id: 1, name: "Maria", email: "maria@x.com", contact: "", address: "", valid_id: "", cc_email: "" }],
  banks: [], loans: [{ id: 10, borrower_id: 1, loan_name: "Loan", loan_type: "Cash Loan", start_date: "2026-08-20", principal: 1000, terms: 3, monthly_rate: 0, processing_fee: 0, total_interest: 0, total_payable: 3000, monthly_amort: 1000, bank_id: null, due_day: 8, closed: false }],
  payments: [], users: [], email_log: [],
  config: [{ key: "PENALTY_RATE", value: "3" }, { key: "COMPANY_NAME", value: "Rey Credit" }, { key: "SUPPORT_EMAIL", value: "b@x.com" }, { key: "SUPPORT_PHONE", value: "0968" }, { key: "COMPANY_ADDR", value: "Rizal" }, { key: "PORTAL_URL", value: "https://reycredits.com/" }],
};
const fakeDb = makeFakeDb(tables);
const sent = [];
const orig = Module._load;
Module._load = function (request) {
  if (request.endsWith("/supabase") || request === "./supabase") return { db: () => fakeDb };
  if (request.endsWith("/mailer") || request === "./mailer") return { sendMail: async (m) => { sent.push(m); return { success: true, id: "x" }; } };
  return orig.apply(this, arguments);
};
const fns = require("../lib/functions");
let failures = 0;
const check = (label, cond, detail) => { console.log((cond ? "PASS " : "FAIL ") + label + (cond || !detail ? "" : "  -> " + detail)); if (!cond) failures++; };
const base = { audience: "everyone", subject: "Notifications", message: "First paragraph.\n\nSecond paragraph.", button: true };

(async () => {
  let r = await fns.previewAnnouncement(base);
  check("no picture: no screenshot in the email", r.success && !/alt="Screenshot"/.test(r.html));
  r = await fns.previewAnnouncement({ ...base, image: "/announcements/notifications-bell.png" });
  check("a site path becomes a full https address on the portal", r.success && r.html.includes('src="https://reycredits.com/announcements/notifications-bell.png"'), r.msg);
  check("without {picture} the picture comes after the message, before the button", r.html.indexOf("Second paragraph.") < r.html.indexOf('alt="Screenshot"') && r.html.indexOf('alt="Screenshot"') < r.html.indexOf("Open my portal"));
  r = await fns.previewAnnouncement({ ...base, message: "First paragraph.\n\n{picture}\n\nSecond paragraph.", image: "https://example.com/a.png" });
  check("{picture} puts it exactly there", r.success && r.html.indexOf("First paragraph.") < r.html.indexOf('alt="Screenshot"') && r.html.indexOf('alt="Screenshot"') < r.html.indexOf("Second paragraph."));
  check("...and it appears once", (r.html.match(/alt="Screenshot"/g) || []).length === 1);
  r = await fns.previewAnnouncement({ ...base, message: "{picture}\n\n{picture}\n\nText", image: "https://example.com/a.png" });
  check("two {picture} lines still show it once", (r.html.match(/alt="Screenshot"/g) || []).length === 1);
  r = await fns.previewAnnouncement({ ...base, message: "Hello\n\n{picture}" });
  check("{picture} with no picture chosen shows nothing (and no stray text)", r.success && !/alt="Screenshot"/.test(r.html) && !/\{picture\}/.test(r.html));
  for (const bad of ["http://example.com/a.png", "javascript:alert(1)", "data:image/png;base64,AAAA", "//evil.example/a.png", "/../secret.png", 'https://x.com/a.png" onerror="alert(1)', "ftp://x/y.png"]) {
    const x = await fns.previewAnnouncement({ ...base, image: bad });
    check(`rejects ${bad.slice(0, 30)}`, x.success === false && /picture link/i.test(x.msg), JSON.stringify(x).slice(0, 120));
  }
  const test = await fns.sendAnnouncement({ ...base, image: "/announcements/notifications-bell.png", testTo: "me@x.com" });
  check("the test email carries the picture too", test.success && sent[sent.length - 1].html.includes("notifications-bell.png"));
  const real = await fns.sendAnnouncement({ ...base, image: "/announcements/notifications-bell.png" });
  check("the real send carries it", real.success && real.sent === 1 && sent[sent.length - 1].html.includes("notifications-bell.png"));
  console.log(failures ? failures + " failed" : "all passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
