/** Profile change requests: a borrower asks, the admin approves or declines. Uses the fake database and a fake mailer. */
const Module = require("module");
const { makeFakeDb } = require("./fake-supabase.js");

const tables = {
  borrowers: [
    { id: 1, name: "Maria Santos", email: "maria@example.com", contact: "0917 000 0001", address: "12 Rizal St", valid_id: "ID-111", cc_email: "" },
    { id: 2, name: "Pedro Reyes", email: "pedro@example.com", contact: "", address: "", valid_id: "", cc_email: "" },
  ],
  banks: [], loans: [], payments: [], users: [], email_log: [], push_subscriptions: [], profile_requests: [],
  config: [{ key: "COMPANY_NAME", value: "Rey Credit" }, { key: "SUPPORT_EMAIL", value: "lender@reycredit.test" }, { key: "PORTAL_URL", value: "https://x" }],
};
const realDb = makeFakeDb(tables);
let missingTable = false;
const fakeDb = {
  from(name) {
    if (name === "profile_requests" && missingTable) {
      const err = { message: 'relation "public.profile_requests" does not exist' };
      const b = new Proxy({}, { get: (_t, prop) => (prop === "then" ? (res) => res({ data: null, error: err, count: null }) : prop === "maybeSingle" || prop === "single" ? () => Promise.resolve({ data: null, error: err }) : () => b) });
      return b;
    }
    return realDb.from(name);
  },
};
const mails = [], pushes = [];
const fakeWebPush = { setVapidDetails() {}, async sendNotification(sub, body) { pushes.push({ endpoint: sub.endpoint, body: JSON.parse(body) }); return { statusCode: 201 }; } };
const orig = Module._load;
Module._load = function (request) {
  if (request.endsWith("/supabase") || request === "./supabase") return { db: () => fakeDb };
  if (request.endsWith("/mailer") || request === "./mailer") return { sendMail: async (m) => { mails.push(m); return { success: true, id: "x" }; } };
  if (request.endsWith("/pdf-documents") || request === "./pdf-documents") return { renderSoaPdf: async () => Buffer.from("pdf"), renderAgreementPdf: async () => Buffer.from("pdf") };
  if (request === "web-push") return fakeWebPush;
  return orig.apply(this, arguments);
};
process.env.VAPID_PUBLIC_KEY = "BPublicKeyForTests"; process.env.VAPID_PRIVATE_KEY = "privateKeyForTests"; process.env.VAPID_SUBJECT = "mailto:rey@example.com";
const fns = require("../lib/functions");

let failures = 0;
const check = (label, cond, detail) => { console.log((cond ? "PASS " : "FAIL ") + label + (cond || !detail ? "" : "  -> " + detail)); if (!cond) failures++; };
const M = "maria@example.com";
const borrower = (id) => tables.borrowers.find((b) => b.id === id);

(async () => {
  let r = await fns.getBorrowerPersonalDetails(M);
  check("the profile shows the CC email too", r.success && r.ccEmail === "" && r.contactNumber === "0917 000 0001", JSON.stringify(r));

  // --- validation ---
  check("nothing changed -> refused, nothing stored", (await fns.submitProfileRequest(M, { address: "12 Rizal St", name: "  Maria   Santos " })).success === false && tables.profile_requests.length === 0);
  check("empty request is refused", (await fns.submitProfileRequest(M, {})).success === false);
  check("the sign-in email can't be requested", (await fns.submitProfileRequest(M, { email: "other@example.com" })).success === false);
  check("a name can't be blank", (await fns.submitProfileRequest(M, { name: "   " })).success === false);
  check("a bad CC email is refused", (await fns.submitProfileRequest(M, { ccEmail: "not-an-email" })).success === false);
  check("two CC emails in one field are refused", (await fns.submitProfileRequest(M, { ccEmail: "a@x.com, b@x.com" })).success === false);
  check("a bad phone number is refused", (await fns.submitProfileRequest(M, { contactNumber: "call me <b>" })).success === false);
  check("an over-long address is refused", (await fns.submitProfileRequest(M, { address: "x".repeat(251) })).success === false);
  check("an unknown field is refused", (await fns.submitProfileRequest(M, { role: "ADMIN" })).success === false);
  check("a stranger's email is refused", (await fns.submitProfileRequest("ghost@example.com", { address: "x" })).success === false);
  check("none of the refused requests were stored", tables.profile_requests.length === 0);

  // --- submit ---
  mails.length = 0;
  r = await fns.submitProfileRequest(M, { address: "  45  Mabini   Ave ", contactNumber: "0917 000 0001", ccEmail: "wife@example.com" });
  check("a real change is accepted", r.success === true, JSON.stringify(r));
  const row = tables.profile_requests[0];
  check("only the changed fields are stored, cleaned, with their old value", row && Object.keys(row.changes).sort().join() === "address,ccEmail" && row.changes.address.to === "45 Mabini Ave" && row.changes.address.from === "12 Rizal St" && row.changes.ccEmail.to === "wife@example.com" && row.status === "pending", JSON.stringify(row));
  check("the borrower's record is NOT changed yet", borrower(1).address === "12 Rizal St" && borrower(1).cc_email === "");
  check("the lender is emailed about it", mails.length === 1 && mails[0].to === "lender@reycredit.test" && /Maria Santos/.test(mails[0].subject) && /45 Mabini Ave/.test(mails[0].html), JSON.stringify(mails.map((m) => [m.to, m.subject])));
  check("that email is logged as type profile", tables.email_log.some((e) => e.email_type === "profile" && e.to_email === "lender@reycredit.test"));
  check("a second request while one is waiting is refused", (await fns.submitProfileRequest(M, { validId: "ID-222" })).success === false && tables.profile_requests.length === 1);

  // --- what the borrower sees ---
  let mine = await fns.getProfileRequests(M);
  check("borrower sees the pending request", mine.success && mine.enabled && mine.pending && mine.pending.changes.length === 2 && mine.recent.length === 0, JSON.stringify(mine));
  let theirs = await fns.getProfileRequests("pedro@example.com");
  check("another borrower sees nothing of it", theirs.success && theirs.pending === null && theirs.recent.length === 0);

  // --- cancel ---
  check("someone else can't cancel it", (await fns.cancelProfileRequest("pedro@example.com", row.id)).success === false && row.status === "pending");
  check("the owner can cancel it", (await fns.cancelProfileRequest(M, row.id)).success === true && row.status === "cancelled");
  check("cancelling twice fails", (await fns.cancelProfileRequest(M, row.id)).success === false);
  check("a cancelled request can't be approved", (await fns.decideProfileRequest(row.id, true)).success === false && borrower(1).address === "12 Rizal St");
  check("after cancelling she may send a new one", (await fns.submitProfileRequest(M, { address: "45 Mabini Ave", ccEmail: "wife@example.com", name: "Maria S. Santos" })).success === true);

  // --- admin list ---
  let list = await fns.listProfileRequests();
  const req = list.pending[0];
  check("admin sees it with the borrower's name and a diff", list.success && list.pending.length === 1 && req.borrowerName === "Maria Santos" && req.changes.length === 3, JSON.stringify(list));
  check("the CC email change is flagged sensitive", req.changes.find((c) => c.key === "ccEmail").sensitive === true && !req.changes.find((c) => c.key === "address").sensitive);
  check("not stale while the details are unchanged", req.changes.every((c) => !c.stale));
  check("admin count is 1", (await fns.countProfileRequests()).count === 1);

  // --- decline ---
  mails.length = 0; pushes.length = 0;
  await fns.savePushSubscription(M, { endpoint: "https://push.example.com/send/maria-device-abcdefghij", keys: { p256dh: "B" + "p".repeat(60), auth: "a".repeat(22) } }, "Pixel");
  r = await fns.decideProfileRequest(req.id, false, "Please send a photo of your ID first.");
  check("decline works", r.success === true && tables.profile_requests.find((x) => x.id === req.id).status === "declined");
  check("declining changes nothing on the borrower", borrower(1).address === "12 Rizal St" && borrower(1).name === "Maria Santos" && borrower(1).cc_email === "");
  check("the borrower is emailed the reason", mails.length === 1 && mails[0].to === M && /Please send a photo of your ID first/.test(mails[0].html) && /not approved/i.test(mails[0].html));
  check("and gets a push", pushes.length === 1 && /not approved/i.test(pushes[0].body.title) && /photo of your ID/.test(pushes[0].body.body), JSON.stringify(pushes));
  mine = await fns.getProfileRequests(M);
  check("the borrower sees the decision and the note", mine.pending === null && mine.recent.some((x) => x.status === "declined" && x.note === "Please send a photo of your ID first."));
  check("deciding twice fails", (await fns.decideProfileRequest(req.id, true)).success === false && borrower(1).address === "12 Rizal St");
  check("admin count is back to 0", (await fns.countProfileRequests()).count === 0);

  // --- approve ---
  await fns.submitProfileRequest(M, { address: "45 Mabini Ave", name: "Maria S. Santos", ccEmail: "wife@example.com" });
  const req2 = (await fns.listProfileRequests()).pending[0];
  // the admin edits her address meanwhile -> the old value in the request is out of date
  borrower(1).address = "99 Luna St";
  const stale = (await fns.listProfileRequests()).pending[0];
  check("an edit made meanwhile is flagged as stale", stale.changes.find((c) => c.key === "address").stale === true && stale.changes.find((c) => c.key === "name").stale === false);
  mails.length = 0; pushes.length = 0;
  r = await fns.decideProfileRequest(req2.id, true, "");
  check("approve works", r.success === true, JSON.stringify(r));
  check("approval writes exactly the requested fields", borrower(1).address === "45 Mabini Ave" && borrower(1).name === "Maria S. Santos" && borrower(1).cc_email === "wife@example.com" && borrower(1).email === M && borrower(1).contact === "0917 000 0001" && borrower(1).valid_id === "ID-111", JSON.stringify(borrower(1)));
  check("nobody else was touched", borrower(2).name === "Pedro Reyes" && borrower(2).address === "");
  check("approval email goes to her, with the new CC", mails.length === 1 && mails[0].to === M && mails[0].cc === "wife@example.com" && /Maria S\. Santos/.test(mails[0].html) && /updated/i.test(mails[0].subject), JSON.stringify(mails.map((m) => [m.to, m.cc, m.subject])));
  check("approval push", pushes.length === 1 && /updated/i.test(pushes[0].body.title));
  mine = await fns.getProfileRequests(M);
  check("borrower sees it approved", mine.pending === null && mine.recent.some((x) => x.status === "approved"));
  check("details now show the new values", (await fns.getBorrowerPersonalDetails(M)).address === "45 Mabini Ave");

  // --- safety: stored text can't inject markup into the emails ---
  await fns.submitProfileRequest("pedro@example.com", { address: "<script>alert(1)</script> Blk 2" });
  mails.length = 0;
  const preq = (await fns.listProfileRequests()).pending[0];
  await fns.decideProfileRequest(preq.id, true, "<img src=x onerror=alert(1)>");
  check("addresses and notes are escaped in the email", mails.length === 1 && !/<script>|<img src=x/.test(mails[0].html) && /&lt;script&gt;/.test(mails[0].html));

  // --- a request for a deleted borrower can't be approved ---
  await fns.submitProfileRequest(M, { validId: "ID-999" });
  const lost = tables.profile_requests.find((x) => x.status === "pending");
  tables.borrowers = tables.borrowers.filter((b) => b.id !== 1);
  check("a missing borrower is handled", (await fns.decideProfileRequest(lost.id, true)).success === false);

  // --- setup not done yet ---
  missingTable = true;
  r = await fns.getProfileRequests("pedro@example.com");
  check("without the table the borrower view says editing is off, no crash", r.success && r.enabled === false && r.pending === null, JSON.stringify(r));
  r = await fns.submitProfileRequest("pedro@example.com", { address: "somewhere" });
  check("without the table a request says what to run", r.success === false && /profile-requests\.sql/.test(r.msg), JSON.stringify(r));
  r = await fns.listProfileRequests();
  check("without the table the admin page gets enabled:false", r.success && r.enabled === false);
  check("without the table the badge count is just 0", (await fns.countProfileRequests()).count === 0);

  console.log(failures ? `\n${failures} FAILED` : "\nAll profile-request checks passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
