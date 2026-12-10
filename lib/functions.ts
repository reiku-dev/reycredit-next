/*  ============================================================
    RPC function registry — one function per old Code.gs entry point,
    now backed by Supabase instead of a spreadsheet.
    Every function here has the exact name the front-end already calls,
    so /public/index.html needed zero changes beyond the RPC transport.
    ============================================================ */
import { annualFromMonthly, effectiveMonthlyRate } from "./disclosure";
import type { Config, LoanRow, BorrowerRow, LoanWithBorrower, BankInfo, EngineLoan, EnginePayment, PaymentRow, ScheduleRow, MailAttachment } from "./types";
import { db } from "./supabase";
import { hashPassword, verifyPassword } from "./auth";
import { getContext } from "./context";
import { siteUrl } from "./site";
import { audit, diff } from "./audit";
import { dueAfterDays, MAX_TERM_DAYS, termText, loanPreview } from "./loan-math";
import { RULES, checkPassword, hashToken, limitClear, limitHit, limitStatus, newToken, securityReady } from "./security";
import { notifyBorrower as pushToDevices, pushConfigured, vapidPublicKey, saveSubscription, removeSubscription, subscriptionState, type PushPayload } from "./push";
import {
  MONTHS, round2, day0, today, fmtDate, peso, monthsBetween,
  buildSchedule, balanceFrom, remainingFrom, nextBillFrom, statusFrom, statusLabel, owedToday,
  liveLoanFigures, scoreBorrower, lendingGuide, monthKeyFrom, isWaiver,
} from "./engine";

// sendMail, email-templates, documents (HTML) and pdf-documents are required
// lazily, inside the specific functions that use them, rather than up here.
// Most RPC calls -- signing in, listing borrowers, credit scores, reports --
// never touch email or PDF generation at all, so loading the Resend SDK and
// the PDF renderer (which pulls in @react-pdf/renderer and ~50KB of embedded
// logo/signature image data) for every single cold start was pure overhead
// on the majority of requests. A lazy require() only pays that cost on the
// requests that actually need it, and only once per warm instance after that
// (Node caches the module after its first load).

/** Emails are stored lowercase and matched exactly. A pattern match would treat % and _ as
 *  wildcards, so john_doe@x.com would also match johnXdoe@x.com. */
const norm = (e: any) => String(e || "").trim().toLowerCase();

/**
 * Records every email the app sends — independent of Resend's own 30-day
 * dashboard retention, and reachable from inside the app via
 * getEmailLog() instead of needing to open Resend at all. Never allowed to
 * throw: a logging failure must not take down the email it is logging.
 */
async function logEmail({ loanId, borrowerName, to, cc, type, subject, result, html, attachments }: { loanId?: number | null; borrowerName?: string; to?: string; cc?: string | null; type: string; subject?: string; result: { success: boolean; id?: string; msg?: string }; html?: string; attachments?: MailAttachment[] | string[] }) {
  try {
    const row: Record<string, any> = {
      loan_id: loanId || null, borrower_name: borrowerName || "", to_email: to || "",
      cc_email: cc || "", email_type: type, subject: subject || "",
      status: result.success ? "sent" : "failed", error_message: result.success ? "" : (result.msg || ""),
      resend_id: result.id || "",
    };
    // The body is kept so the Email log can show exactly what was sent. A password-reset email
    // carries a live link, so its body is never stored.
    const keepBody = html && type !== "reset_pin" && type !== "reset_link";
    const withBody = { ...row };
    // A set-password link carries a live one-time token; keep the email as sent but never the token itself.
    if (keepBody) withBody.body_html = String(html).replace(/(\/reset#t=)[A-Za-z0-9_-]+/g, "$1\u2022\u2022\u2022\u2022");
    if (attachments && attachments.length) withBody.attachment_names = attachments.map((a: any) => a.filename).join(" | ");
    const { error } = await db().from("email_log").insert(withBody);
    // Until email-log-body.sql has been run the new columns don't exist; still record the send.
    if (error && withBody !== row && /body_html|attachment_names|column/i.test(error.message || "")) {
      await db().from("email_log").insert(row);
    }
  } catch (e) { /* logging never blocks the actual send */ }
}

/* ---------------- config ---------------- */
const DEFAULT_CONFIG = {
  COMPANY_NAME: "Rey Credit", LENDER_NAME: "Your Name",
  SUPPORT_EMAIL: "billing@example.com", SUPPORT_PHONE: "09XXXXXXXXX",
  COMPANY_ADDR: "Your city, Province", LENDER_ADDR: "Your street, city, Province",
  LOGO_URL: "", LENDER_SIG_URL: "",
  PORTAL_URL: "", DOMAIN_URL: "", GCASH_ACCOUNT: "09XXXXXXXXX",
  BPI_ACCOUNT: "", MARIBANK_ACCOUNT: "",
  PENALTY_RATE: "3", LATE_FEE_DEFAULT: "0", OFFICE_HOURS: "Mon – Sat, 8AM – 5PM",
  SEC_REG_NO: "", // optional: SEC registration / Certificate of Authority number, shown in footers
  SEASONAL_THEME: "on", // "off" stops the sign-in screen from dressing up for holidays
  NOTIFY_REMINDERS: "on", // "off" stops the scheduled due-date reminders (the Send reminder button still works)
  NOTIFY_STATEMENTS: "on", // "off" stops the scheduled monthly statements
  REMINDER_DAYS: "3,2,1,0", // days before the due date a reminder goes out (0 = on the due date)
};

async function getConfig() {
  const { data, error } = await db().from("config").select("key,value");
  if (error) throw new Error(error.message);
  const cfg: Config = { ...DEFAULT_CONFIG };
  for (const row of data || []) if (row.value != null) cfg[row.key] = row.value;
  // an empty Portal link would give emails a dead button: fall back to the site's address
  if (!String(cfg.PORTAL_URL || "").trim()) cfg.PORTAL_URL = siteUrl();
  return cfg;
}
async function saveConfig(patch: any) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return { success: false, msg: "Nothing to save." };
  for (const k of Object.keys(patch)) {
    if (!/^[A-Z][A-Z0-9_]{1,60}$/.test(k)) return { success: false, msg: `"${k.slice(0, 40)}" is not a valid setting name.` };
    if (String(patch[k] ?? "").length > 4000) return { success: false, msg: `The value for ${k} is too long.` };
  }
  if ("REMINDER_DAYS" in patch) {
    const parts = String(patch.REMINDER_DAYS).split(/[,\s]+/).filter(Boolean);
    if (!parts.length || parts.length > 6 || parts.some((x) => !/^\d+$/.test(x) || Number(x) > 10)) return { success: false, msg: "Reminder days must be up to 6 whole numbers from 0 to 10, like 3,1,0." };
    patch = { ...patch, REMINDER_DAYS: Array.from(new Set(parts.map(Number))).sort((a, b) => b - a).join(",") };
  }
  for (const k of ["NOTIFY_REMINDERS", "NOTIFY_STATEMENTS"]) if (k in patch && !["on", "off"].includes(String(patch[k]))) return { success: false, msg: `${k} must be on or off.` };
  const rows = Object.keys(patch).map((key) => ({ key, value: String(patch[key] ?? "") }));
  const before = await getConfig().catch(() => ({} as Config));
  const { error } = await db().from("config").upsert(rows, { onConflict: "key" });
  if (error) return { success: false, msg: error.message };
  const dd = diff(before, Object.fromEntries(rows.map((r) => [r.key, r.value])), rows.map((r) => r.key));
  if (dd.changed.length) await audit({ action: "config.update", entity: "config", entityId: dd.changed.join(","), old: dd.old, neu: dd.neu });
  return { success: true };
}
async function resetConfigToDefaults() {
  const rows = Object.keys(DEFAULT_CONFIG).map((key) => ({ key, value: (DEFAULT_CONFIG as Config)[key] }));
  const before = await getConfig().catch(() => ({} as Config));
  const { error } = await db().from("config").upsert(rows, { onConflict: "key" });
  if (error) return { success: false, msg: error.message };
  const dd = diff(before, DEFAULT_CONFIG as Config);
  await audit({ action: "config.reset_to_defaults", entity: "config", old: dd.old, neu: dd.neu, reason: "Settings reset to defaults" });
  return { success: true, cfg: DEFAULT_CONFIG };
}

/* ---------------- banks ---------------- */
async function getBankList() {
  const { data, error } = await db().from("banks").select("*").order("name");
  if (error) throw new Error(error.message);
  return (data || []).map((b: any) => ({ row: b.id, bank: b.name, statementDay: b.statement_day, dueDay: b.due_day, dueMonth: b.due_month }));
}
async function addBankEntry(d: any) {
  const { error } = await db().from("banks").insert({
    name: d.bank, statement_day: Number(d.statementDay) || 1, due_day: Number(d.dueDay) || 1, due_month: d.dueMonth || "Next Month",
  });
  return error ? { success: false, msg: error.message } : { success: true };
}
async function updateBankEntry(row: any, d: any) {
  const { data: was } = await db().from("banks").select("*").eq("id", row).maybeSingle();
  const { error } = await db().from("banks").update({
    name: d.bank, statement_day: Number(d.statementDay) || 1, due_day: Number(d.dueDay) || 1, due_month: d.dueMonth || "Next Month",
  }).eq("id", row);
  if (error) return { success: false, msg: error.message };
  const dd = diff(was, { name: d.bank, statement_day: Number(d.statementDay) || 1, due_day: Number(d.dueDay) || 1, due_month: d.dueMonth || "Next Month" }, ["name", "statement_day", "due_day", "due_month"]);
  if (dd.changed.length) await audit({ action: "bank.update", entity: "bank", entityId: row, old: dd.old, neu: dd.neu });
  return { success: true };
}
async function deleteBankEntry(row: any) {
  const { data: was } = await db().from("banks").select("*").eq("id", row).maybeSingle();
  const { error } = await db().from("banks").delete().eq("id", row);
  if (error) return { success: false, msg: error.message };
  await audit({ action: "bank.delete", entity: "bank", entityId: row, old: was });
  return { success: true };
}
async function bankByName(name: string) {
  if (!name) return null;
  const { data } = await db().from("banks").select("*").eq("name", name).maybeSingle();
  if (!data) return null;
  return { id: data.id, statementDay: data.statement_day, dueDay: data.due_day, sameMonth: (data.due_month || "").toLowerCase().includes("same") };
}

/* ---------------- users / auth ---------------- */

/*
 * Sign-in protection (details in lib/security.ts and security-phase1.sql):
 *  - 5 wrong passwords lock ONE ACCOUNT, 20 wrong passwords lock ONE IP ADDRESS. Locks last 15 minutes, then 1 h, 4 h, 16 h, 24 h
 *    for repeat offenders, which is what makes old 4-digit PINs safe to keep.
 *  - Unknown emails are counted and answered exactly like real ones, so the lockout cannot be used to find out who has an account.
 *  - Nobody is ever emailed a password or PIN. Resets and first-time setup send a link with a random one-time token that is
 *    stored only as a hash, expires, and works once.
 *  - Changing a password, changing a role/email, or deactivating an account signs that account out everywhere (session_version).
 */
const RESET_LINK_MINUTES = 60, SETUP_LINK_MINUTES = 72 * 60;
const LOCKED_MSG = (m: number) => `Too many wrong attempts. Try again in ${m} minute${m === 1 ? "" : "s"}, or use Forgot password.`;
let _dummyHash = "";
/** A password check always costs the same time, whether or not the account exists. */
const dummyHash = () => _dummyHash || (_dummyHash = hashPassword(require("crypto").randomBytes(16).toString("hex")));
const randomUnusableHash = () => hashPassword(require("crypto").randomBytes(32).toString("hex"));

async function userByEmail(email: string) {
  const { data } = await db().from("users").select("*").eq("email", norm(email)).maybeSingle();
  return data || null;
}
/** Signs the account out everywhere. Tolerates the column not existing yet (security-phase1.sql not run). */
async function revokeSessions(userId: any) {
  try {
    const { data: u } = await db().from("users").select("*").eq("id", userId).maybeSingle();
    if (!u) return;
    const { error } = await db().from("users").update({ session_version: (Number(u.session_version) || 0) + 1 }).eq("id", userId);
    if (error) console.error("[security] could not revoke sessions: " + error.message + " (run security-phase1.sql)");
  } catch (e) { console.error("[security] could not revoke sessions: " + (e && e.message)); }
}

async function validateLogin(email: string, pass: string) {
  if (typeof email !== "string" || typeof pass !== "string" || !email || !pass || email.length > 254 || pass.length > 200) return { success: false };
  const e = norm(email);
  const ip = getContext().ip || "unknown";
  if (!(await securityReady())) return { success: false, msg: "Sign-in is temporarily unavailable. Please try again later." };
  const acctKey = `login:acct:${e}`, ipKey = `login:ip:${ip}`;
  const [a, i] = await Promise.all([limitStatus(acctKey), limitStatus(ipKey)]);
  if (a.locked || i.locked) return { success: false, locked: true, msg: LOCKED_MSG(Math.max(a.minutes, i.minutes)) };

  const user = await userByEmail(e);
  const good = verifyPassword(pass, user ? user.password_hash : dummyHash()) && !!user && user.active !== false;
  if (!good) {
    const [ra, ri] = await Promise.all([limitHit(acctKey, RULES.loginAcct), limitHit(ipKey, RULES.loginIp)]);
    if (ra.locked || ri.locked) return { success: false, locked: true, msg: LOCKED_MSG(Math.max(ra.minutes, ri.minutes)) };
    return { success: false };
  }
  await limitClear(acctKey);
  return { success: true, email: user.email, role: user.role, sv: Number(user.session_version) || 0 };
}

/** Asks a signed-in person to type their own password again before something sensitive. */
async function reauthenticate(actorEmail: string | undefined, password: any): Promise<string | null> {
  if (!actorEmail) return "Not allowed.";
  if (typeof password !== "string" || !password) return "Enter your password to confirm.";
  const key = `reauth:acct:${actorEmail}`;
  const st = await limitStatus(key);
  if (st.locked) return `Too many wrong passwords. Try again in ${st.minutes} minute${st.minutes === 1 ? "" : "s"}.`;
  const u = await userByEmail(actorEmail);
  if (!u || u.active === false || !verifyPassword(password, u.password_hash)) {
    await limitHit(key, RULES.reauth);
    return "That password is not right.";
  }
  await limitClear(key);
  return null;
}

async function changeUserPassword(email: string, newPass: string, currentPass?: string) {
  if (!email) return "Error: No email provided.";
  const user = await userByEmail(email);
  if (!user) return "Error: Account not found.";
  const bad = await reauthenticate(user.email, currentPass);
  if (bad) return "Error: " + (bad === "That password is not right." ? "Your current password is wrong." : bad);
  const weak = checkPassword(newPass, user);
  if (weak) return "Error: " + weak;
  if (verifyPassword(newPass, user.password_hash)) return "Error: Choose a different password than your current one.";
  const { error } = await db().from("users").update({ password_hash: hashPassword(newPass) }).eq("id", user.id);
  if (error) return "Error: " + error.message;
  await revokeSessions(user.id);   // every other device is signed out; the route re-signs this one
  await audit({ action: "user.password_change", entity: "user", entityId: user.id, neu: { email: user.email, by: "account owner" } });
  return "Success";
}

/** Creates a one-time link token for an account (older unused ones stop working). Returns the token, or null if it could not be saved. */
async function issueLinkToken(user: any, purpose: "reset" | "setup", minutes: number): Promise<string | null> {
  try {
    const { data: old } = await db().from("password_resets").select("*").eq("user_id", user.id);
    const nowIso = new Date().toISOString();
    for (const r of old || []) if (!r.used_at) await db().from("password_resets").update({ used_at: nowIso }).eq("id", r.id);
    const { token, hash } = newToken();
    const { error } = await db().from("password_resets").insert({
      user_id: user.id, email: user.email, token_hash: hash, purpose,
      expires_at: new Date(Date.now() + minutes * 60000).toISOString(), created_at: nowIso,
    });
    if (error) throw new Error(error.message);
    return token;
  } catch (err) {
    console.error("[security] could not create a reset token: " + (err && err.message) + " (run security-phase1.sql)");
    return null;
  }
}
const siteBase = (cfg: Config) => String(cfg.PORTAL_URL || siteUrl()).trim().replace(/\/+$/, "");
/** The link goes after "#" so the token is never sent to a server, a log or a referrer. */
const linkFor = (cfg: Config, token: string) => `${siteBase(cfg)}/reset#t=${token}`;

const RESET_SENT = { success: true, msg: "If that email has an account, a reset link is on its way." };
async function resetPasswordToDefault(email: string) {
  if (typeof email !== "string" || !email.trim() || email.length > 254) return { success: false, msg: "Enter your email address." };
  const e = norm(email);
  const ip = getContext().ip || "unknown";
  const [a, i] = await Promise.all([limitStatus(`reset:acct:${e}`), limitStatus(`reset:ip:${ip}`)]);
  if (a.locked || i.locked) return { success: false, msg: "Too many reset requests. Please try again later." };
  // Counted for every address, real or not, so the answer never depends on whether the account exists.
  await Promise.all([limitHit(`reset:acct:${e}`, RULES.resetAcct), limitHit(`reset:ip:${ip}`, RULES.resetIp)]);
  const user = await userByEmail(e);
  // Admin passwords are never reset by email (anyone who knew the address could otherwise go after the admin login).
  // The owner changes it in the Supabase table editor, or signs in and uses Change password.
  if (!user || user.role === "ADMIN" || user.active === false) return RESET_SENT;
  await sendAccessLink(user, { purpose: "reset" });
  return RESET_SENT;
}

/** Emails a one-time set-your-password link. The link, not a password, is all that is ever sent. */
async function sendAccessLink(user: any, { purpose, forced }: { purpose: "reset" | "setup"; forced?: boolean }) {
  const minutes = purpose === "setup" || forced ? SETUP_LINK_MINUTES : RESET_LINK_MINUTES;
  const token = await issueLinkToken(user, purpose, minutes);
  if (!token) return { sent: false, link: null as string | null };
  await audit({ action: "user.reset_link_issued", entity: "user", entityId: user.id, neu: { email: user.email, purpose, valid_minutes: minutes } });
  const { data: borrower } = await db().from("borrowers").select("name").eq("email", user.email).maybeSingle();
  const cfg = await getConfig();
  const link = linkFor(cfg, token);
  try {
    const { sendMail } = (require("./mailer") as typeof import("./mailer"));
    const templates = (require("./email-templates") as typeof import("./email-templates"));
    const mail = templates.resetLinkEmail(cfg, { name: borrower?.name, email: user.email, link, forced, hours: Math.round(minutes / 60) });
    const result = await sendMail({ to: user.email, subject: mail.subject, html: mail.html, fromName: cfg.COMPANY_NAME });
    await logEmail({ borrowerName: borrower?.name, to: user.email, type: "reset_link", subject: mail.subject, result });
    return { sent: !!(result && result.success), link };
  } catch (err) { return { sent: false, link }; }
}

/** Finishes a reset or first-time setup: the person arrives from the emailed link and chooses a new password. */
async function completePasswordReset(token: string, newPassword: string) {
  const INVALID = { success: false, msg: "This link is not valid any more. Ask for a new one from the sign-in page." };
  const ip = getContext().ip || "unknown";
  const st = await limitStatus(`token:ip:${ip}`);
  if (st.locked) return { success: false, msg: "Too many attempts. Please try again later." };
  if (typeof token !== "string" || token.length < 20 || token.length > 200) { await limitHit(`token:ip:${ip}`, RULES.tokenIp); return INVALID; }
  const hash = hashToken(token);
  const { data: row } = await db().from("password_resets").select("*").eq("token_hash", hash).maybeSingle();
  if (!row || row.used_at || new Date(row.expires_at).getTime() <= Date.now()) { await limitHit(`token:ip:${ip}`, RULES.tokenIp); return INVALID; }
  const { data: user } = await db().from("users").select("*").eq("id", row.user_id).maybeSingle();
  if (!user || user.active === false || user.role === "ADMIN") { await limitHit(`token:ip:${ip}`, RULES.tokenIp); return INVALID; }
  const weak = checkPassword(newPassword, user);
  if (weak) return { success: false, msg: weak };            // the link stays valid so they can try again
  // Claim the token first. Only one of two simultaneous requests can win this update.
  const { data: won } = await db().from("password_resets").update({ used_at: new Date().toISOString() }).eq("id", row.id).is("used_at", null).select("id");
  if (!won || !won.length) return INVALID;
  const { error } = await db().from("users").update({ password_hash: hashPassword(newPassword) }).eq("id", user.id);
  if (error) return { success: false, msg: "Couldn't save the new password. Ask for a new link and try again." };
  await revokeSessions(user.id);
  await limitClear(`login:acct:${norm(user.email)}`);
  await audit({ action: row.purpose === "setup" ? "user.password_setup" : "user.password_reset", entity: "user", entityId: user.id, neu: { email: user.email, via: "emailed link" } });
  return { success: true, msg: "Your password is set. You can sign in now." };
}

/** Borrowers still on the old default password 1234 (the only weak password this app ever handed out). */
async function auditWeakPasswords() {
  const { data, error } = await db().from("users").select("*").eq("role", "BORROWER");
  if (error) return { success: false, msg: error.message };
  const weak = (data || []).filter((u: any) => verifyPassword("1234", u.password_hash));
  const { data: bs } = await db().from("borrowers").select("name,email");
  const nameBy = new Map((bs || []).map((b: any) => [norm(b.email), b.name]));
  return { success: true, count: weak.length, total: (data || []).length, users: weak.map((u: any) => ({ email: u.email, name: nameBy.get(norm(u.email)) || "" })) };
}
/** Locks each of those accounts (their old password stops working now) and emails the borrower a link to choose a new one. */
async function resetWeakPasswords(confirmPassword?: string) {
  const bad = await reauthenticate(getContext().actor, confirmPassword);
  if (bad) return { success: false, msg: bad };
  const { data, error } = await db().from("users").select("*").eq("role", "BORROWER");
  if (error) return { success: false, msg: error.message };
  let done = 0, emailed = 0; const failed: string[] = [];
  for (const u of data || []) {
    if (!verifyPassword("1234", u.password_hash)) continue;
    await db().from("users").update({ password_hash: randomUnusableHash() }).eq("id", u.id);
    await revokeSessions(u.id);
    const r = await sendAccessLink(u, { purpose: "reset", forced: true });
    done++; if (r.sent) emailed++; else failed.push(u.email);
  }
  await audit({ action: "user.weak_passwords_secured", entity: "user", neu: { accounts: done, emailed, failed: failed.length } });
  return { success: true, changed: done, emailed, failed };
}
async function getUsersList() {
  const { data, error } = await db().from("users").select("*").order("email");
  if (error) throw new Error(error.message);
  return (data || []).map((u: any) => ({ row: u.id, email: u.email, password: "••••••••", role: u.role, active: u.active !== false }));
}
/**
 * Admin edits to a sign-in account. Any change needs the admin's own password again (d.confirmPassword), a new password must
 * pass the password rules, the last active admin can't be removed, and nobody can demote or deactivate themselves.
 * Every change signs that account out everywhere.
 */
async function updateUserAdmin(row: any, d: any) {
  d = d || {};
  const actor = getContext().actor;
  const { data: target } = await db().from("users").select("*").eq("id", row).maybeSingle();
  if (!target) return { success: false, msg: "Account not found." };
  const patch: Record<string, any> = {};
  if (d.email !== undefined && d.email !== "" && norm(d.email) !== norm(target.email)) {
    const ne = norm(d.email);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ne) || ne.length > 254) return { success: false, msg: "That email address doesn't look right." };
    if (await userByEmail(ne)) return { success: false, msg: "Another account already uses that email." };
    patch.email = ne;
  }
  if (d.password) {
    const weak = checkPassword(d.password, { email: patch.email || target.email, role: patch.role || target.role });
    if (weak) return { success: false, msg: weak };
    patch.password_hash = hashPassword(d.password);
  }
  if (d.role !== undefined && d.role !== target.role) {
    if (d.role !== "ADMIN" && d.role !== "BORROWER") return { success: false, msg: "Role must be ADMIN or BORROWER." };
    patch.role = d.role;
  }
  if (d.active !== undefined && (d.active !== false) !== (target.active !== false)) {
    if (typeof d.active !== "boolean") return { success: false, msg: "Active must be true or false." };
    patch.active = d.active;
  }
  if (!Object.keys(patch).length) return { success: false, msg: "Nothing to change." };

  const bad = await reauthenticate(actor, d.confirmPassword);
  if (bad) return { success: false, msg: bad };

  const losesAdmin = target.role === "ADMIN" && (patch.role === "BORROWER" || patch.active === false);
  if (losesAdmin) {
    if (actor && norm(actor) === norm(target.email)) return { success: false, msg: "You can't demote or deactivate your own account. Ask another admin." };
    const { data: admins } = await db().from("users").select("*").eq("role", "ADMIN");
    const others = (admins || []).filter((u: any) => u.id !== target.id && u.active !== false);
    if (!others.length) return { success: false, msg: "That would leave no active admin. Make another admin first." };
  }
  const { error } = await db().from("users").update(patch).eq("id", row);
  if (error) return { success: false, msg: error.message };
  await revokeSessions(row);
  await audit({ action: "user.update", entity: "user", entityId: row,
    old: { email: target.email, role: target.role, active: target.active !== false }, neu: { email: patch.email ?? target.email, role: patch.role ?? target.role, active: patch.active ?? (target.active !== false), credential_changed: !!patch.password_hash } });
  return { success: true };
}

/**
 * Reads EVERY matching row. Supabase returns at most 1000 rows per request by default, silently; a plain select over
 * payments would quietly drop the rest once the book grows past that, and balances and reports would be wrong with
 * no error. This pages through by id, 1000 at a time.
 */
async function selectAll(make: () => any, pageSize = 1000): Promise<any[]> {
  const out: any[] = [];
  for (let from = 0; from < 2_000_000; from += pageSize) {
    const { data, error } = await make().order("id").range(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    out.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }
  return out;
}
/** Like selectAll, but returns { data, error } so a missing table can be reported nicely. */
async function selectAllSafe(make: () => any): Promise<{ data: any[]; error: any }> {
  try { return { data: await selectAll(make), error: null }; } catch (e) { return { data: [], error: e }; }
}
/** Payments in date order (oldest first, undated last, ties by id): the order the engine applies them. */
const byPaidDate = (a: any, b: any) => {
  const x = a.paid_date ? String(a.paid_date) : "\uffff", y = b.paid_date ? String(b.paid_date) : "\uffff";
  return x < y ? -1 : x > y ? 1 : (a.id || 0) - (b.id || 0);
};

/* ---------------- Phase 3: collections dashboard, cash flow & expenses, exports ---------------- */

/** Every loan with its live figures and its active payments, loaded once. Waivers are kept in `all` but are not cash. */
async function loadPortfolio() {
  const cfg = await getConfig();
  const penaltyRate = Number(cfg.PENALTY_RATE) || 0;
  const banksById = await allBanksById();
  const loans = await selectAll(() => db().from("loans").select("*, borrowers(*)"));
  const paymentsMap = await paymentsForLoans((loans || []).map((l: any) => l.id));
  // who recorded each payment lives next to the payment row (payments.received_by); the engine view has no such field
  const raw = await selectAll(() => db().from("payments").select("*"));
  const meta = new Map<number, any>((raw || []).map((p: any) => [p.id, p]));
  const items = (loans || []).map((l: any) => {
    const all = paymentsMap.get(l.id) || [];
    const fig = liveLoanFigures(toEngineLoan(l, banksById), all, penaltyRate);
    const bank = l.bank_id ? banksById.get(l.bank_id) : null;
    return { l, fig, all, cash: all.filter((p: any) => !isWaiver(p)), bank: bank ? bank.name : "", closed: fig.status === "FULLY_PAID" };
  });
  return { cfg, items, meta };
}
const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthLabel = (k: string) => { const [y, m] = k.split("-").map(Number); return `${SHORT_MONTHS[m - 1]} ${String(y).slice(2)}`; };
function lastMonths(n: number, from = today()) {
  const out: string[] = [];
  for (let t = n - 1; t >= 0; t--) out.push(monthKey(new Date(from.getFullYear(), from.getMonth() - t, 1)));
  return out;
}

/**
 * The collections dashboard: what is due, what was collected, how old the overdue money is, and who collected it.
 * Aging puts each loan's whole overdue amount (its arrears) in the bucket of its OLDEST unpaid due date, so the buckets add up to the
 * same overdue total as Reports -> Receivables.
 */
async function getCollectionsDashboard() {
  try {
    const { items, meta } = await loadPortfolio();
    const now = today(), weekEnd = new Date(now.getTime() + 7 * 86400000);
    const thisMonth = monthKey(now), months = lastMonths(6);
    const expectedBy: Record<string, number> = {}, collectedBy: Record<string, number> = {};
    for (const k of months) { expectedBy[k] = 0; collectedBy[k] = 0; }
    const buckets = { d30: { amount: 0, loans: 0 }, d60: { amount: 0, loans: 0 }, d90: { amount: 0, loans: 0 }, d90p: { amount: 0, loans: 0 } };
    const overdue: any[] = [], due: any[] = [];
    const collectors: Record<string, { name: string; count: number; amount: number; byMonth: Record<string, number> }> = {};
    let overdueTotal = 0, partial = 0, missed = 0, dueTodayAmount = 0, dueToday = 0, dueWeekAmount = 0, dueWeek = 0;

    for (const { l, fig, cash, bank, closed } of items) {
      for (const r of fig.built.schedule) {
        if (r.isExtension) continue;
        const k = monthKey(r.dueDateObj);
        if (k in expectedBy) expectedBy[k] += (Number(r.amort) || 0) + (Number(r.fee) || 0);
      }
      for (const p of cash) {
        if (!p.date) continue;
        const k = monthKey(day0(p.date));
        if (k in collectedBy) collectedBy[k] += p.amount;
        const who = String((meta.get((p as any).id) || {}).received_by || "").trim() || "Not recorded";
        const c = collectors[who] = collectors[who] || { name: who, count: 0, amount: 0, byMonth: {} };
        c.count++; c.amount += p.amount; c.byMonth[k] = (c.byMonth[k] || 0) + p.amount;
      }
      if (closed) continue;
      const oldest = fig.built.schedule.find((r) => r.isPast && r.outstanding > 0);
      if (fig.arrears > 0 && oldest) {
        const days = Math.max(1, Math.ceil((now.getTime() - day0(oldest.dueDateObj).getTime()) / 86400000));
        const key = days <= 30 ? "d30" : days <= 60 ? "d60" : days <= 90 ? "d90" : "d90p";
        buckets[key].amount += fig.arrears; buckets[key].loans++;
        overdueTotal += fig.arrears;
        // partial = the borrower paid something since the oldest unpaid due date (or part of an overdue instalment) and is still behind; missed = nothing paid since
        const sinceMs = day0(oldest.dueDateObj).getTime();
        const paidSince = cash.some((p: any) => p.date && day0(p.date).getTime() >= sinceMs) || fig.built.schedule.some((r) => r.isPast && r.outstanding > 0 && r.paid > 0);
        const kind = paidSince ? "partial" : "missed";
        if (kind === "partial") partial++; else missed++;
        overdue.push({ row: l.id, name: l.borrowers.name, loan: l.loan_name, bank, contact: l.borrowers.contact || "", amount: round2(fig.arrears), balance: round2(fig.balance), daysOverdue: days, bucket: key, kind, since: fmtDate(oldest.dueDateObj, "MM/dd/yyyy") });
      }
      for (const r of fig.built.schedule) {
        if (r.isPast || r.outstanding <= 0) continue;
        const d0 = day0(r.dueDateObj);
        if (d0.getTime() < now.getTime() || d0.getTime() > weekEnd.getTime()) continue;
        const isToday = d0.getTime() === now.getTime();
        if (isToday) { dueToday++; dueTodayAmount += r.outstanding; } else { dueWeek++; dueWeekAmount += r.outstanding; }
        due.push({ row: l.id, name: l.borrowers.name, loan: l.loan_name, bank, contact: l.borrowers.contact || "", amount: round2(r.outstanding), dueDate: fmtDate(d0, "MM/dd/yyyy"), when: isToday ? "today" : "week", sort: d0.getTime() });
        break;   // only the next unpaid cycle of each loan
      }
    }
    const expectedNow = expectedBy[thisMonth] || 0, collectedNow = collectedBy[thisMonth] || 0;
    return {
      success: true, asOf: fmtDate(now, "MM/dd/yyyy"), thisMonthLabel: `${MONTHS[now.getMonth()]} ${now.getFullYear()}`,
      kpi: {
        expected: round2(expectedNow), collected: round2(collectedNow), efficiency: expectedNow > 0 ? Math.round((collectedNow / expectedNow) * 100) : null,
        overdue: round2(overdueTotal), overdueLoans: overdue.length, partial, missed,
        dueToday, dueTodayAmount: round2(dueTodayAmount), dueWeek, dueWeekAmount: round2(dueWeekAmount),
      },
      aging: Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, { amount: round2(v.amount), loans: v.loans }])) as Record<"d30" | "d60" | "d90" | "d90p", { amount: number; loans: number }>,
      months: months.map((k) => ({ key: k, label: monthLabel(k), expected: round2(expectedBy[k]), collected: round2(collectedBy[k]) })),
      overdue: overdue.sort((a, b) => b.daysOverdue - a.daysOverdue || b.amount - a.amount),
      due: due.sort((a, b) => a.sort - b.sort).map(({ sort, ...x }) => x),
      collectors: Object.values(collectors).map((c) => ({ name: c.name, count: c.count, amount: round2(c.amount), thisMonth: round2(c.byMonth[thisMonth] || 0), byMonth: months.map((k) => round2(c.byMonth[k] || 0)) })).sort((a, b) => b.amount - a.amount),
      banks: Array.from(new Set(items.map((i) => i.bank).filter(Boolean))).sort(),
    };
  } catch (e) { return { success: false, msg: e.message }; }
}

/* ---- cash flow & expenses ---- */

const CASH_KINDS: Record<string, { label: string; direction: "in" | "out" }> = {
  capital_in: { label: "Capital added", direction: "in" },
  other_income: { label: "Other income", direction: "in" },
  expense: { label: "Expense", direction: "out" },
  owner_withdrawal: { label: "Owner withdrawal", direction: "out" },
  other_outflow: { label: "Other outflow", direction: "out" },
};
const CASH_TABLE_MSG = "Cash flow isn't set up yet. Run cashflow-phase3.sql in Supabase, then refresh.";
const isMissingCash = (err: any) => !!err && /cash_entries|does not exist|schema cache/i.test(err.message || "");
const cashSnapshot = (r: any) => ({ entry_date: r.entry_date, kind: r.kind, category: r.category, description: r.description, amount: Number(r.amount), reference: r.reference });

function cleanCashInput(d: any): { ok: true; v: { entry_date: string; kind: string; category: string; description: string; amount: number; reference: string } } | { ok: false; msg: string } {
  d = d || {};
  if (!CASH_KINDS[d.kind]) return { ok: false, msg: "Choose what kind of entry this is." };
  const amount = round2(Number(d.amount));
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, msg: "Enter an amount greater than 0." };
  if (amount > 1_000_000_000) return { ok: false, msg: "That amount is too large." };
  const date = String(d.date || d.entry_date || "").slice(0, 10);
  const t = new Date(date + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== date) return { ok: false, msg: "Choose a real date." };
  if (new Date(date + "T00:00:00").getTime() > today().getTime() + 24 * 3600 * 1000) return { ok: false, msg: "The date can't be in the future." };
  const category = String(d.category || "").trim(), description = String(d.description || "").trim(), reference = String(d.reference || "").trim();
  if (category.length > 60 || description.length > 200 || reference.length > 60) return { ok: false, msg: "Category, description or reference is too long." };
  if (d.kind === "expense" && !category) return { ok: false, msg: "Choose a category for the expense (rent, salary, internet...)." };
  return { ok: true, v: { entry_date: date, kind: d.kind, category, description, amount, reference } };
}

async function addCashEntry(d: any) {
  try {
    const c = cleanCashInput(d);
    if (!c.ok) return { success: false, msg: c.msg };
    const { data: same, error: sErr } = await db().from("cash_entries").select("*").eq("entry_date", c.v.entry_date).eq("kind", c.v.kind);
    if (sErr) return { success: false, msg: isMissingCash(sErr) ? CASH_TABLE_MSG : sErr.message };
    const twin = (same || []).find((r: any) => r.status !== "voided" && Number(r.amount) === c.v.amount && (c.v.reference ? String(r.reference).toLowerCase() === c.v.reference.toLowerCase() : r.created_at && Date.now() - new Date(r.created_at).getTime() < 120000));
    if (twin) return { success: false, msg: c.v.reference ? `An entry with reference "${c.v.reference}", the same date, kind and amount already exists.` : "The same entry was just saved a moment ago. Check the list before adding it again." };
    const { data, error } = await db().from("cash_entries").insert({ ...c.v, created_by: getContext().actor || "system" }).select().single();
    if (error) return { success: false, msg: isMissingCash(error) ? CASH_TABLE_MSG : error.message };
    await audit({ action: "cash.create", entity: "cash_entry", entityId: data && data.id, neu: c.v });
    return { success: true, id: data && data.id };
  } catch (e) { return { success: false, msg: e.message }; }
}

/** Corrects an entry. A reason is required and the old and new values go to the audit log. Voided entries can't be edited. */
async function updateCashEntry(id: number, d: any) {
  try {
    const why = String((d && d.reason) || "").trim();
    if (why.length < 5) return { success: false, msg: "Give a short reason for the change." };
    const c = cleanCashInput(d);
    if (!c.ok) return { success: false, msg: c.msg };
    const { data: was, error: gErr } = await db().from("cash_entries").select("*").eq("id", Number(id)).maybeSingle();
    if (gErr) return { success: false, msg: isMissingCash(gErr) ? CASH_TABLE_MSG : gErr.message };
    if (!was) return { success: false, msg: "Entry not found." };
    if (was.status === "voided") return { success: false, msg: "A voided entry can't be edited." };
    const dd = diff(cashSnapshot(was), c.v);
    if (!dd.changed.length) return { success: false, msg: "Nothing was changed." };
    const { error } = await db().from("cash_entries").update({ ...c.v, updated_at: new Date().toISOString() }).eq("id", was.id).eq("status", "active");
    if (error) return { success: false, msg: error.message };
    await audit({ action: "cash.update", entity: "cash_entry", entityId: was.id, old: dd.old, neu: dd.neu, reason: why });
    return { success: true };
  } catch (e) { return { success: false, msg: e.message }; }
}

/** Voids an entry (never deletes it). Needs a reason and the admin's own password. */
async function voidCashEntry(id: number, reason: string, confirmPassword?: string) {
  try {
    const why = String(reason || "").trim();
    if (why.length < 5) return { success: false, msg: "Give a short reason for voiding this entry." };
    const bad = await reauthenticate(getContext().actor, confirmPassword);
    if (bad) return { success: false, msg: bad };
    const { data: was, error: gErr } = await db().from("cash_entries").select("*").eq("id", Number(id)).maybeSingle();
    if (gErr) return { success: false, msg: isMissingCash(gErr) ? CASH_TABLE_MSG : gErr.message };
    if (!was) return { success: false, msg: "Entry not found." };
    if (was.status === "voided") return { success: false, msg: "That entry was already voided." };
    const { data: won, error } = await db().from("cash_entries")
      .update({ status: "voided", voided_at: new Date().toISOString(), voided_by: getContext().actor || "system", void_reason: why.slice(0, 500), updated_at: new Date().toISOString() })
      .eq("id", was.id).eq("status", "active").select("id");
    if (error) return { success: false, msg: error.message };
    if (!won || !won.length) return { success: false, msg: "That entry was already voided." };
    await audit({ action: "cash.void", entity: "cash_entry", entityId: was.id, old: { ...cashSnapshot(was), status: "active" }, neu: { status: "voided" }, reason: why });
    return { success: true };
  } catch (e) { return { success: false, msg: e.message }; }
}

/**
 * Money in and out, by month. Loan payments and loan releases are read from the loans themselves (never retyped), so they can't disagree.
 *  - Only the interest, fees and penalties/late fees inside a payment are INCOME. The part that gives the loan principal back is not
 *    income, and neither are capital you put in or take out. Waivers are not cash.
 *  - Cash basis: a payment counts in the month it was received, a release in the month the loan started.
 */
async function getCashFlow(f?: { from?: string; to?: string }) {
  try {
    const { items } = await loadPortfolio();
    const { data: entriesRaw0, error } = await selectAllSafe(() => db().from("cash_entries").select("*"));
    const entriesRaw = entriesRaw0.sort((a: any, b: any) => String(b.entry_date).localeCompare(String(a.entry_date)) || b.id - a.id);
    const cashReady = !error;
    if (error && !isMissingCash(error)) return { success: false, msg: error.message };
    const entries = cashReady ? (entriesRaw || []) : [];
    const now = today();
    const toKey = /^\d{4}-\d{2}/.test(String(f?.to || "")) ? String(f!.to).slice(0, 7) : monthKey(now);
    const [ty, tm] = toKey.split("-").map(Number);
    const fromKey = /^\d{4}-\d{2}/.test(String(f?.from || "")) ? String(f!.from).slice(0, 7) : monthKey(new Date(ty, tm - 12, 1));
    const keys: string[] = [];
    { let [y, m] = fromKey.split("-").map(Number); while (`${y}-${String(m).padStart(2, "0")}` <= toKey && keys.length < 60) { keys.push(`${y}-${String(m).padStart(2, "0")}`); m++; if (m > 12) { m = 1; y++; } } }

    const blank = () => ({ collected: 0, principalBack: 0, interest: 0, fees: 0, charges: 0, advance: 0, releases: 0, capitalIn: 0, otherIncome: 0, expenses: 0, withdrawals: 0, otherOut: 0 });
    const by: Record<string, ReturnType<typeof blank>> = {}, before = blank();
    const slot = (k: string) => (k < fromKey ? before : by[k] || (k <= toKey ? (by[k] = blank()) : null));
    for (const k of keys) by[k] = blank();
    for (const { l, fig } of items) {
      const rel = slot(monthKey(day0(l.start_date))); if (rel) rel.releases += Number(l.principal) || 0;
      const mn = fig.money;
      for (const a of mn.applied) {
        if (!a.date) continue;
        const s = slot(monthKey(day0(a.date))); if (!s) continue;
        const inst = a.toInstalments;
        s.collected += a.toCharges + inst + (a.extra || 0);
        s.charges += a.toCharges; s.interest += inst * mn.interestRatio; s.fees += inst * mn.feeRatio;
        s.principalBack += inst * (1 - mn.interestRatio - mn.feeRatio); s.advance += a.extra || 0;
      }
    }
    for (const e of entries) {
      if (e.status === "voided") continue;
      const s = slot(String(e.entry_date).slice(0, 7)); if (!s) continue;
      const a = Number(e.amount) || 0;
      if (e.kind === "capital_in") s.capitalIn += a; else if (e.kind === "other_income") s.otherIncome += a;
      else if (e.kind === "expense") s.expenses += a; else if (e.kind === "owner_withdrawal") s.withdrawals += a; else if (e.kind === "other_outflow") s.otherOut += a;
    }
    const inflow = (s: ReturnType<typeof blank>) => s.collected + s.capitalIn + s.otherIncome;
    const outflow = (s: ReturnType<typeof blank>) => s.releases + s.expenses + s.withdrawals + s.otherOut;
    let running = round2(inflow(before) - outflow(before));
    const opening = running;
    const months = keys.map((k) => {
      const s = by[k]; const net = inflow(s) - outflow(s); running = round2(running + net);
      const income = s.interest + s.fees + s.charges + s.otherIncome;
      return { key: k, label: monthLabel(k), collected: round2(s.collected), principalBack: round2(s.principalBack), interest: round2(s.interest), fees: round2(s.fees), charges: round2(s.charges), advance: round2(s.advance),
        releases: round2(s.releases), capitalIn: round2(s.capitalIn), otherIncome: round2(s.otherIncome), expenses: round2(s.expenses), withdrawals: round2(s.withdrawals), otherOut: round2(s.otherOut),
        inflow: round2(inflow(s)), outflow: round2(outflow(s)), net: round2(net), balance: running, income: round2(income), profit: round2(income - s.expenses) };
    });
    const sum = (k: keyof (typeof months)[number]) => round2(months.reduce((a, m) => a + (Number(m[k]) || 0), 0));
    const inRange = (e: any) => { const k = String(e.entry_date).slice(0, 7); return k >= fromKey && k <= toKey; };
    const byCategory: Record<string, number> = {};
    for (const e of entries) if (e.kind === "expense" && e.status !== "voided" && inRange(e)) byCategory[e.category || "Other"] = (byCategory[e.category || "Other"] || 0) + Number(e.amount);
    return {
      success: true, ready: cashReady, from: fromKey, to: toKey, opening, closing: running,
      totals: { collected: sum("collected"), principalBack: sum("principalBack"), interest: sum("interest"), fees: sum("fees"), charges: sum("charges"), releases: sum("releases"), capitalIn: sum("capitalIn"), otherIncome: sum("otherIncome"),
        expenses: sum("expenses"), withdrawals: sum("withdrawals"), otherOut: sum("otherOut"), inflow: sum("inflow"), outflow: sum("outflow"), net: sum("net"), income: sum("income"), profit: sum("profit") },
      months,
      expensesByCategory: Object.entries(byCategory).map(([category, amount]) => ({ category, amount: round2(amount) })).sort((a, b) => b.amount - a.amount),
      categories: Array.from(new Set(entries.filter((e: any) => e.category).map((e: any) => String(e.category)))).sort(),
      kinds: Object.entries(CASH_KINDS).map(([key, v]) => ({ key, label: v.label, direction: v.direction })),
      entries: entries.filter(inRange).slice(0, 500).map((e: any) => ({ id: e.id, date: String(e.entry_date).slice(0, 10), kind: e.kind, kindLabel: (CASH_KINDS[e.kind] || { label: e.kind }).label, category: e.category || "", description: e.description || "",
        amount: Number(e.amount), reference: e.reference || "", status: e.status, voidReason: e.void_reason || "", voidedBy: e.voided_by || "", createdBy: e.created_by || "" })),
    };
  } catch (e) { return { success: false, msg: e.message }; }
}

/* ---- exports ---- */

const EXPORTS: Record<string, { label: string; pii: boolean }> = {
  active_loans: { label: "Active loans", pii: true },
  completed_loans: { label: "Completed loans", pii: true },
  overdue_loans: { label: "Overdue loans", pii: true },
  payments: { label: "Payments and waivers", pii: false },
  collections_monthly: { label: "Collections by month", pii: false },
  loan_releases: { label: "Loan releases", pii: false },
  cash_flow: { label: "Cash flow by month", pii: false },
  cash_entries: { label: "Expenses and other cash entries", pii: false },
  borrower_summary: { label: "Borrower summary", pii: true },
  audit_log: { label: "Audit log", pii: false },
};

/** One CSV cell. Text that a spreadsheet could run as a formula (starts with = + - @) is neutralised with a leading apostrophe. */
function csvCell(v: any): string {
  if (v === null || v === undefined) return "";
  let s = typeof v === "number" ? String(v) : String(v);
  if (typeof v !== "number" && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function toCsv(headers: string[], rows: any[][]) {
  return "﻿" + [headers, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

/**
 * Builds a CSV (opens in Excel). Admin only; every export is written to the audit log with what was exported and how many rows;
 * limited to 20 an hour; exports that contain borrowers' contact details also need the admin's own password.
 */
async function exportReport(kind: string, opts?: { from?: string; to?: string; confirmPassword?: string }) {
  try {
    const spec = EXPORTS[kind];
    if (!spec) return { success: false, msg: "Unknown report." };
    opts = opts || {};
    const actor = getContext().actor;
    if (!actor) return { success: false, msg: "Not allowed." };
    if (spec.pii) { const bad = await reauthenticate(actor, opts.confirmPassword); if (bad) return { success: false, msg: bad }; }
    const key = `export:acct:${actor}`;
    const st = await limitStatus(key);
    if (st.locked) return { success: false, msg: `Too many exports. Try again in ${st.minutes} minute${st.minutes === 1 ? "" : "s"}.` };
    await limitHit(key, { max: 20, windowMin: 60, lockMin: 60 });

    const inRange = (iso: string) => { const d = String(iso || "").slice(0, 10); return (!opts!.from || d >= opts!.from) && (!opts!.to || d <= opts!.to); };
    const mmdd = (d: any) => (d ? fmtDate(d, "yyyy-MM-dd") : "");
    let headers: string[] = [], rows: any[][] = [];
    const loanRowOf = (l: any, fig: any, bank: string) => [l.borrowers.name, l.borrowers.email, l.borrowers.contact || "", l.loan_name, l.loan_type || "", String(l.start_date).slice(0, 10), Number(l.principal), Number(l.terms), Number(l.monthly_rate), Number(l.monthly_amort), Number(l.total_payable), round2(fig.paid), round2(fig.balance), fig.statusText, fig.next ? fig.next.dueDate : "", bank];
    const loanHead = ["Borrower", "Email", "Contact", "Loan", "Type", "Start date", "Principal", "Terms (months)", "Monthly rate %", "Monthly amortization", "Total payable", "Paid so far", "Balance", "Status", "Next due", "Bank"];

    if (kind === "audit_log") {
      const { data: asc, error } = await selectAllSafe(() => db().from("audit_log").select("*"));
      const data = asc.reverse();
      if (error) return { success: false, msg: "The audit log isn't set up yet. Run integrity-phase2.sql in Supabase." };
      headers = ["Time", "Who", "Role", "IP", "Action", "Record type", "Record id", "Loan id", "Old value", "New value", "Reason"];
      rows = (data || []).filter((r: any) => inRange(r.at)).map((r: any) => [r.at, r.actor, r.actor_role || "", r.ip || "", r.action, r.entity, r.entity_id || "", r.loan_id || "", r.old_value ? JSON.stringify(r.old_value) : "", r.new_value ? JSON.stringify(r.new_value) : "", r.reason || ""]);
    } else if (kind === "cash_entries") {
      const { data: rawEntries, error } = await selectAllSafe(() => db().from("cash_entries").select("*"));
      const data = rawEntries.sort((a: any, b: any) => String(b.entry_date).localeCompare(String(a.entry_date)) || b.id - a.id);
      if (error) return { success: false, msg: isMissingCash(error) ? CASH_TABLE_MSG : error.message };
      headers = ["Date", "Kind", "Category", "Description", "Amount", "Reference", "Status", "Void reason", "Entered by"];
      rows = (data || []).filter((e: any) => inRange(e.entry_date)).map((e: any) => [String(e.entry_date).slice(0, 10), (CASH_KINDS[e.kind] || { label: e.kind }).label, e.category, e.description, Number(e.amount), e.reference, e.status, e.void_reason || "", e.created_by]);
    } else if (kind === "cash_flow") {
      const r: any = await getCashFlow({ from: opts.from, to: opts.to });
      if (!r.success) return { success: false, msg: r.msg };
      headers = ["Month", "Collected", "of which principal returned", "of which interest", "of which fees", "of which penalties & late fees", "Capital added", "Other income", "Loan releases", "Expenses", "Owner withdrawals", "Other outflows", "Net cash flow", "Cash balance", "Income (cash basis)", "Profit (income - expenses)"];
      rows = r.months.map((m: any) => [m.key, m.collected, m.principalBack, m.interest, m.fees, m.charges, m.capitalIn, m.otherIncome, m.releases, m.expenses, m.withdrawals, m.otherOut, m.net, m.balance, m.income, m.profit]);
    } else {
      const { items, meta } = await loadPortfolio();
      if (kind === "active_loans" || kind === "completed_loans") {
        headers = loanHead; rows = items.filter((i) => (kind === "completed_loans") === i.closed).map((i) => loanRowOf(i.l, i.fig, i.bank));
      } else if (kind === "overdue_loans") {
        const now = today();
        headers = [...loanHead, "Overdue amount", "Days overdue"];
        rows = items.filter((i) => !i.closed && i.fig.arrears > 0).map((i) => {
          const oldest = i.fig.built.schedule.find((r) => r.isPast && r.outstanding > 0);
          return [...loanRowOf(i.l, i.fig, i.bank), round2(i.fig.arrears), oldest ? Math.max(1, Math.ceil((now.getTime() - day0(oldest.dueDateObj).getTime()) / 86400000)) : ""];
        });
      } else if (kind === "payments") {
        headers = ["Date", "Borrower", "Loan", "For month", "Amount", "Reference", "Method", "Type", "Status", "Recorded by"];
        const loanOf = new Map<number, any>(items.map((i) => [i.l.id, i.l]));
        rows = Array.from(meta.values()).filter((p: any) => inRange(p.paid_date)).sort((x: any, y: any) => String(x.paid_date).localeCompare(String(y.paid_date)) || x.id - y.id).map((p: any) => {
          const ln = loanOf.get(p.loan_id);
          return [String(p.paid_date).slice(0, 10), ln?.borrowers?.name || "", ln?.loan_name || "", p.for_month, Number(p.amount), p.receipt_no || "", p.method || "", isWaiver({ method: p.method, receiptNo: p.receipt_no }) ? "Waiver (not cash)" : "Payment", p.status === "reversed" ? "Reversed" : "Active", p.received_by || ""];
        });
      } else if (kind === "collections_monthly") {
        headers = ["Month", "Payments", "Amount received"];
        const m: Record<string, { n: number; a: number }> = {};
        for (const i of items) for (const p of i.cash) { if (!p.date || !inRange(mmdd(p.date))) continue; const k = monthKey(day0(p.date)); (m[k] = m[k] || { n: 0, a: 0 }).n++; m[k].a += p.amount; }
        rows = Object.keys(m).sort().map((k) => [k, m[k].n, round2(m[k].a)]);
      } else if (kind === "loan_releases") {
        headers = ["Release date", "Borrower", "Loan", "Amount released", "Processing fee", "Terms (months)", "Monthly rate %", "Bank"];
        rows = items.filter((i) => inRange(String(i.l.start_date))).sort((a, b) => String(a.l.start_date).localeCompare(String(b.l.start_date)))
          .map((i) => [String(i.l.start_date).slice(0, 10), i.l.borrowers.name, i.l.loan_name, Number(i.l.principal), Number(i.l.processing_fee), Number(i.l.terms), Number(i.l.monthly_rate), i.bank]);
      } else if (kind === "borrower_summary") {
        headers = ["Borrower", "Email", "Contact", "Address", "Loans", "Active loans", "Total borrowed", "Total paid", "Balance", "Overdue amount"];
        const b = new Map<string, any>();
        for (const i of items) {
          const e = b.get(i.l.borrower_id) || { name: i.l.borrowers.name, email: i.l.borrowers.email, contact: i.l.borrowers.contact || "", address: i.l.borrowers.address || "", loans: 0, active: 0, borrowed: 0, paid: 0, balance: 0, overdue: 0 };
          e.loans++; if (!i.closed) e.active++; e.borrowed += Number(i.l.principal) || 0; e.paid += i.fig.paid; e.balance += i.fig.balance; e.overdue += i.closed ? 0 : i.fig.arrears;
          b.set(i.l.borrower_id, e);
        }
        rows = Array.from(b.values()).map((e) => [e.name, e.email, e.contact, e.address, e.loans, e.active, round2(e.borrowed), round2(e.paid), round2(e.balance), round2(e.overdue)]);
      }
    }
    const stamp = fmtDate(today(), "yyyy-MM-dd");
    await audit({ action: "export.run", entity: "export", entityId: kind, neu: { report: spec.label, rows: rows.length, from: opts.from || null, to: opts.to || null, contains_contact_details: spec.pii } });
    return { success: true, filename: `reycredit-${kind.replace(/_/g, "-")}-${stamp}.csv`, csv: toCsv(headers, rows), rows: rows.length, label: spec.label };
  } catch (e) { return { success: false, msg: e.message }; }
}
async function getExportList() {
  return { success: true, reports: Object.entries(EXPORTS).map(([key, v]) => ({ key, label: v.label, needsPassword: v.pii, ranged: ["payments", "collections_monthly", "loan_releases", "cash_flow", "cash_entries", "audit_log"].includes(key) })) };
}

/* ---------------- Phase 4: notification settings, duplicate-proof sending, delivery log, borrower documents ---------------- */

const PREF_KEYS = ["email_reminders", "email_announcements", "push_reminders", "push_statements", "push_payments", "push_updates"] as const;
type PrefKey = (typeof PREF_KEYS)[number];
type Prefs = Record<PrefKey, boolean>;
const ALL_ON: Prefs = { email_reminders: true, email_announcements: true, push_reminders: true, push_statements: true, push_payments: true, push_updates: true };
/** Which borrower choice controls each kind of phone notification (null = always sent, e.g. the borrower's own test). */
const PUSH_PREF: Record<string, PrefKey | null> = {
  reminder: "push_reminders", statement: "push_statements", payment: "push_payments", waiver: "push_payments",
  new_loan: "push_updates", announcement: "push_updates", profile: "push_updates", test: null,
};
const NOTIFY_TABLE_MSG = "Notification settings aren't set up yet. Run notifications-phase4.sql in Supabase.";

/** A borrower's choices. No row, or no table yet, means everything on: nobody silently stops getting messages. */
async function prefsFor(email: string): Promise<Prefs & { saved: boolean }> {
  try {
    const { data, error } = await db().from("notification_prefs").select("*").eq("email", norm(email)).maybeSingle();
    if (error || !data) return { ...ALL_ON, saved: false };
    const out = { ...ALL_ON, saved: true };
    for (const k of PREF_KEYS) if (typeof data[k] === "boolean") out[k] = data[k];
    return out;
  } catch (e) { return { ...ALL_ON, saved: false }; }
}

/** One delivery-log row. Logging never blocks or breaks a send. */
async function logDelivery(row: { kind: string; channel: "email" | "push"; loanId?: number | null; recipient?: string; status: "sent" | "failed" | "skipped"; detail?: string; dedupeKey?: string | null }) {
  try {
    await db().from("notification_log").insert({
      kind: row.kind, channel: row.channel, loan_id: row.loanId ?? null, recipient: norm(row.recipient || ""), status: row.status,
      detail: String(row.detail || "").slice(0, 500), dedupe_key: row.dedupeKey ?? null, trigger_by: getContext().actor || "cron",
    });
  } catch (e) { /* ignore */ }
}

/**
 * Claims a one-time key BEFORE sending, so the same reminder/statement can't go out twice even if two runs happen at once
 * (the database's unique index lets only one claim through). Returns:
 *   { ok: true, id }      this run sends; call finishDelivery(id, ...) after
 *   { ok: false }         already sent, or another run is sending it right now
 *   { ok: true, id: null } the table isn't there yet: send (the older "once a day" check still applies)
 * A claim left "pending" for over 30 minutes (the send crashed) is released and taken over.
 */
async function claimDelivery(key: string, base: { kind: string; channel: "email" | "push"; loanId?: number | null; recipient?: string }): Promise<{ ok: boolean; id: number | null }> {
  const row = () => ({ kind: base.kind, channel: base.channel, loan_id: base.loanId ?? null, recipient: norm(base.recipient || ""), dedupe_key: key, status: "pending", detail: "", trigger_by: getContext().actor || "cron" });
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const ins = await db().from("notification_log").insert(row()).select("id").single();
      if (!ins.error && ins.data) return { ok: true, id: ins.data.id };
      const msg = String((ins.error && ins.error.message) || "");
      if (!/duplicate|unique|23505/i.test(msg) && (ins.error as any)?.code !== "23505") return { ok: true, id: null };
      const { data: live } = await db().from("notification_log").select("*").eq("dedupe_key", key).in("status", ["pending", "sent"]);
      const stale = (live || []).find((r: any) => r.status === "pending" && Date.now() - new Date(r.at).getTime() > 30 * 60000);
      if (!stale) return { ok: false, id: null };
      await db().from("notification_log").update({ status: "failed", detail: "The send did not finish (claim released after 30 minutes)." }).eq("id", stale.id).eq("status", "pending");
    }
    return { ok: false, id: null };
  } catch (e) { return { ok: true, id: null }; }
}
async function finishDelivery(id: number | null, status: "sent" | "failed" | "skipped", detail: string) {
  if (!id) return;
  try { await db().from("notification_log").update({ status, detail: String(detail || "").slice(0, 500) }).eq("id", id); } catch (e) { /* ignore */ }
}

/** Phone notification that respects the borrower's choices and is written to the delivery log. */
async function notifyBorrower(email: string, payload: PushPayload) {
  const pref = PUSH_PREF[payload.kind || ""];
  if (pref) { const p = await prefsFor(email); if (!p[pref]) return { sent: 0, failed: 0, removed: 0, optedOut: true }; }
  const r = await pushToDevices(email, payload);
  if (r.sent || r.failed || r.removed) {
    const m = /^(?:reminder|statement|new-loan)-(\d+)$/.exec(String(payload.tag || ""));
    await logDelivery({ kind: payload.kind || "general", channel: "push", loanId: m ? Number(m[1]) : null, recipient: email, status: r.sent ? "sent" : "failed",
      detail: `${r.sent} device${r.sent === 1 ? "" : "s"} reached${r.failed ? `, ${r.failed} failed` : ""}${r.removed ? `, ${r.removed} expired device${r.removed === 1 ? "" : "s"} removed` : ""}` });
  }
  return { ...r, optedOut: false };
}

/** The reminder schedule: days before the due date (0 = on the day). Default 3,2,1,0 = the behaviour before Phase 4. */
function reminderDays(cfg: Config): number[] {
  const raw = String(cfg.REMINDER_DAYS ?? "").trim();
  const list = raw ? raw.split(/[,\s]+/).map((x) => Number(x)).filter((n) => Number.isInteger(n) && n >= 0 && n <= 10) : [];
  return list.length ? Array.from(new Set(list)).sort((a, b) => b - a) : [3, 2, 1, 0];
}

async function getNotificationPrefs(email: string) {
  try {
    const { error } = await db().from("notification_prefs").select("email").limit(1);
    const p = await prefsFor(email);
    const { saved, ...prefs } = p;
    return { success: true, ready: !error, saved, prefs };
  } catch (e) { return { success: false, msg: e.message }; }
}

async function saveNotificationPrefs(email: string, patch: any) {
  try {
    const e = norm(email);
    if (!e) return { success: false, msg: "Not signed in." };
    if (!patch || typeof patch !== "object") return { success: false, msg: "Nothing to save." };
    const before = await prefsFor(e);
    const next: Prefs = { ...ALL_ON };
    for (const k of PREF_KEYS) next[k] = typeof patch[k] === "boolean" ? patch[k] : before[k];
    const { error } = await db().from("notification_prefs").upsert([{ email: e, ...next, updated_at: new Date().toISOString() }], { onConflict: "email" });
    if (error) return { success: false, msg: /notification_prefs|does not exist|schema cache/i.test(error.message) ? NOTIFY_TABLE_MSG : error.message };
    const { saved, ...was } = before; void saved;
    const dd = diff(was, next);
    if (dd.changed.length) await audit({ action: "notify.prefs", entity: "notification_prefs", entityId: e, old: dd.old, neu: dd.neu });
    return { success: true, prefs: next };
  } catch (err) { return { success: false, msg: err.message }; }
}

/** The delivery log for the admin, newest first, with counts of borrowers who turned things off. */
async function getDeliveryLog(f?: { kind?: string; channel?: string; status?: string; q?: string; offset?: number; limit?: number }) {
  try {
    f = f || {};
    const { data, error } = await db().from("notification_log").select("*").order("id", { ascending: false }).limit(3000);
    if (error) return { success: true, ready: false, total: 0, rows: [], optedOut: null, kinds: [] as string[] };
    const q = String(f.q || "").trim().toLowerCase();
    const all = (data || []).filter((r: any) => (!f!.kind || r.kind === f!.kind) && (!f!.channel || r.channel === f!.channel) && (!f!.status || r.status === f!.status)
      && (!q || String(r.recipient).includes(q) || String(r.detail).toLowerCase().includes(q) || String(r.loan_id || "") === q));
    const offset = Math.max(0, Number(f.offset) || 0), limit = Math.min(200, Math.max(1, Number(f.limit) || 50));
    const { data: prefRows } = await db().from("notification_prefs").select("*");
    const optedOut = Object.fromEntries(PREF_KEYS.map((k) => [k, (prefRows || []).filter((r: any) => r[k] === false).length])) as Record<PrefKey, number>;
    return {
      success: true, ready: true, total: all.length, optedOut,
      kinds: Array.from(new Set((data || []).map((r: any) => String(r.kind)))).sort(),
      rows: all.slice(offset, offset + limit).map((r: any) => ({ id: r.id, at: r.at, kind: r.kind, channel: r.channel, loanId: r.loan_id, recipient: r.recipient, status: r.status, detail: r.detail, key: r.dedupe_key || "", by: r.trigger_by })),
    };
  } catch (e) { return { success: false, msg: e.message }; }
}

/**
 * A borrower downloads one of their own documents as a PDF: statement of account, loan agreement, or the receipt for one payment.
 * The loan must belong to the signed-in borrower (the route replaces the email with the session's). Limited to 40 an hour.
 */
async function getMyDocument(email: string, loanId: number, kind: string, paymentId?: number) {
  try {
    const e = norm(email);
    if (!e) return { success: false, msg: "Not signed in." };
    if (!["soa", "agreement", "receipt"].includes(kind)) return { success: false, msg: "Unknown document." };
    const key = `doc:acct:${e}`;
    const st = await limitStatus(key);
    if (st.locked) return { success: false, msg: `Too many downloads. Try again in ${st.minutes} minute${st.minutes === 1 ? "" : "s"}.` };
    await limitHit(key, { max: 40, windowMin: 60, lockMin: 30 });
    const loanRow = await loanWithBorrower(Number(loanId));
    // same answer for "no such loan" and "not yours", so nobody can probe other people's loans
    if (!loanRow || norm(loanRow.borrowers.email) !== e) return { success: false, msg: "Document not found." };
    const pdfs = (require("./pdf-documents") as typeof import("./pdf-documents"));
    const cfg = loanCfg(await getConfig(), loanRow);
    const banksById = await allBanksById();
    const bank = loanRow.bank_id ? banksById.get(loanRow.bank_id) : null;
    const payments = await paymentsForLoan(loanRow.id);
    const who = loanRow.borrowers.name;
    let buf: Buffer, filename: string, detail: Record<string, unknown> = { kind };
    if (kind === "agreement") {
      buf = await pdfs.renderAgreementPdf(cfg, loanRow, bank);
      filename = `Loan Agreement - ${loanRow.loan_name}.pdf`;
    } else if (kind === "soa") {
      const built = buildSchedule(toEngineLoan(loanRow, banksById), payments, Number(cfg.PENALTY_RATE) || 0);
      buf = await pdfs.renderSoaPdf(cfg, loanRow, bank, payments, built.schedule);
      filename = `Statement of Account - ${loanRow.loan_name} - ${fmtDate(today(), "yyyy-MM-dd")}.pdf`;
    } else {
      const i = payments.findIndex((p: any) => p.id === Number(paymentId));
      if (i < 0) return { success: false, msg: "Document not found." };
      const p: any = payments[i];
      if (isWaiver(p)) return { success: false, msg: "A fee waiver is not a payment, so it has no receipt." };
      const fig = liveLoanFigures(toEngineLoan(loanRow, banksById), payments, Number(cfg.PENALTY_RATE) || 0);
      const a = fig.money.applied.find((x) => x.index === i);
      buf = await pdfs.renderReceiptPdf(cfg, loanRow, {
        receiptNo: p.receiptNo || "", amount: p.amount, month: p.month || "", date: p.date ? fmtDate(p.date, "MM/dd/yyyy") : "", method: p.method || "",
        toCharges: a ? round2(a.toCharges) : 0, toInstalments: a ? round2(a.toInstalments) : p.amount, extra: a ? round2(a.extra || 0) : 0,
        balance: round2(fig.balance), paidToDate: round2(fig.paid),
      });
      filename = `Receipt ${p.receiptNo || p.id} - ${loanRow.loan_name}.pdf`;
      detail = { kind, receipt_no: p.receiptNo || "", payment_id: p.id };
    }
    await audit({ action: "document.download", entity: "loan", entityId: loanRow.id, loanId: loanRow.id, neu: detail });
    void who;
    return { success: true, filename: filename.replace(/[^\p{L}\p{N} ._()-]/gu, "").slice(0, 120), pdfBase64: Buffer.from(buf).toString("base64") };
  } catch (err) { return { success: false, msg: err.message }; }
}

/* ---------------- Phase 5: payment reports to verify (reconciliation) and credit analytics ---------------- */

const SUBMIT_METHODS = ["GCash", "Bank transfer", "BPI", "MariBank", "Cash", "Check", "Other"];
const SUBMISSIONS_TABLE_MSG = "Payment reports aren't set up yet. Run reconciliation-phase5.sql in Supabase.";
const isMissingSubs = (err: any) => !!err && /payment_submissions|does not exist|schema cache/i.test(err.message || "");
const MAX_IMAGE_CHARS = 800_000;   // about 600 KB of picture; the portal shrinks screenshots well below this

/** Accepts only a real JPEG / PNG / WebP picture sent as a data URL (checked by its first bytes, not just its label). */
function cleanProofImage(v: any): { ok: true; value: string | null } | { ok: false; msg: string } {
  if (v === null || v === undefined || v === "") return { ok: true, value: null };
  const s = String(v);
  if (s.length > MAX_IMAGE_CHARS) return { ok: false, msg: "The screenshot is too large. Try a smaller picture." };
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(s);
  if (!m) return { ok: false, msg: "The screenshot must be a JPG, PNG or WebP picture." };
  const head = Buffer.from(m[2].slice(0, 24), "base64");
  const isJpeg = head[0] === 0xff && head[1] === 0xd8, isPng = head.slice(0, 4).toString("hex") === "89504e47", isWebp = head.slice(0, 4).toString() === "RIFF" && head.slice(8, 12).toString() === "WEBP";
  if (!({ jpeg: isJpeg, png: isPng, webp: isWebp } as Record<string, boolean>)[m[1]]) return { ok: false, msg: "That file is not a picture." };
  return { ok: true, value: s };
}

function cleanSubmission(d: any, { needLoan }: { needLoan: boolean }) {
  d = d || {};
  const amount = round2(Number(d.amount));
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false as const, msg: "Enter the amount you paid." };
  if (amount > 10_000_000) return { ok: false as const, msg: "That amount is too large." };
  const date = String(d.date || "").slice(0, 10);
  const t = new Date(date + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== date) return { ok: false as const, msg: "Choose the date you paid." };
  const dLocal = new Date(date + "T00:00:00");
  if (dLocal.getTime() > today().getTime()) return { ok: false as const, msg: "The date can't be in the future." };
  if (today().getTime() - dLocal.getTime() > 180 * 86400000) return { ok: false as const, msg: "That date is more than 6 months ago. Please contact us instead." };
  const method = String(d.method || "").trim();
  if (!SUBMIT_METHODS.includes(method)) return { ok: false as const, msg: "Choose how you paid." };
  const reference = String(d.reference || "").trim();
  if (reference.length > 60) return { ok: false as const, msg: "The reference number is too long." };
  if (method !== "Cash" && reference.length < 4) return { ok: false as const, msg: "Enter the reference number from your GCash or bank receipt." };
  const note = String(d.note || "").trim().slice(0, 300);
  const loanId = d.loanId === undefined || d.loanId === null || d.loanId === "" ? null : Number(d.loanId);
  if (needLoan && !loanId) return { ok: false as const, msg: "Choose which loan this payment is for." };
  const img = cleanProofImage(d.image);
  if (!img.ok) return { ok: false as const, msg: img.msg };
  return { ok: true as const, v: { amount, date, method, reference, note, loanId, image: img.value } };
}

/** A borrower tells us they paid. This never changes the loan: it waits for the lender to check the money arrived. */
async function submitPaymentProof(email: string, d: any) {
  try {
    const e = norm(email);
    if (!e) return { success: false, msg: "Not signed in." };
    const c = cleanSubmission(d, { needLoan: true });
    if (!c.ok) return { success: false, msg: c.msg };
    const loanRow = await loanWithBorrower(Number(c.v.loanId));
    if (!loanRow || norm(loanRow.borrowers.email) !== e) return { success: false, msg: "Loan not found." };
    const key = `paysubmit:acct:${e}`;
    const st = await limitStatus(key);
    if (st.locked) return { success: false, msg: `Too many reports. Try again in ${st.minutes} minute${st.minutes === 1 ? "" : "s"}.` };
    const { data: mine, error: mErr } = await db().from("payment_submissions").select("id,status,reference,loan_id").eq("borrower_email", e);
    if (mErr) return { success: false, msg: isMissingSubs(mErr) ? "Reporting a payment isn't available yet. Please message us your receipt instead." : mErr.message };
    if ((mine || []).filter((r: any) => r.status === "pending").length >= 5) return { success: false, msg: "You have 5 reports waiting already. We'll check them soon." };
    if (c.v.reference && (mine || []).some((r: any) => r.status !== "rejected" && r.status !== "cancelled" && String(r.reference).toLowerCase() === c.v.reference.toLowerCase()))
      return { success: false, msg: "You already reported a payment with this reference number." };
    const { data: pays } = await db().from("payments").select("receipt_no,status").eq("loan_id", loanRow.id);
    if (c.v.reference && (pays || []).some((p: any) => p.status !== "reversed" && String(p.receipt_no || "").toLowerCase() === c.v.reference.toLowerCase()))
      return { success: false, msg: "This reference is already recorded on your loan. Check your Payments list." };
    await limitHit(key, { max: 10, windowMin: 24 * 60, lockMin: 12 * 60 });
    const { data: ins, error } = await db().from("payment_submissions").insert({
      source: "borrower", borrower_email: e, loan_id: loanRow.id, amount: c.v.amount, paid_date: c.v.date, method: c.v.method,
      reference: c.v.reference, note: c.v.note, proof_image: c.v.image, status: "pending", created_by: e,
    }).select("id").single();
    if (error) return { success: false, msg: isMissingSubs(error) ? "Reporting a payment isn't available yet. Please message us your receipt instead." : error.message };
    await audit({ action: "submission.create", entity: "payment_submission", entityId: ins && ins.id, loanId: loanRow.id,
      neu: { amount: c.v.amount, paid_date: c.v.date, method: c.v.method, reference: c.v.reference, has_image: !!c.v.image } });
    // tell the lender (never blocks the report)
    try {
      const cfg = await getConfig();
      if (cfg.SUPPORT_EMAIL && /@/.test(cfg.SUPPORT_EMAIL)) {
        const { sendMail } = (require("./mailer") as typeof import("./mailer"));
        const tpl = (require("./email-templates") as typeof import("./email-templates"));
        const mail = tpl.paymentReportAdminEmail(cfg, { name: loanRow.borrowers.name, email: e, loanName: loanRow.loan_name, amount: peso(c.v.amount), dateStr: c.v.date, method: c.v.method, reference: c.v.reference, hasImage: !!c.v.image });
        const res = await sendMail({ to: cfg.SUPPORT_EMAIL, subject: mail.subject, html: mail.html, fromName: cfg.COMPANY_NAME });
        await logEmail({ loanId: loanRow.id, borrowerName: loanRow.borrowers.name, to: cfg.SUPPORT_EMAIL, type: "payment_report", subject: mail.subject, result: res, html: mail.html });
      }
    } catch (err) { /* ignore */ }
    return { success: true, id: ins && ins.id, msg: "Thank you. We'll check it against our account and update your loan once confirmed." };
  } catch (err) { return { success: false, msg: err.message }; }
}

async function getMyPaymentSubmissions(email: string) {
  try {
    const e = norm(email);
    const { data, error } = await db().from("payment_submissions").select("*").eq("borrower_email", e).order("id", { ascending: false });
    if (error) return { success: true, ready: false, items: [] as any[] };
    const { data: loans } = await db().from("loans").select("id,loan_name").in("id", Array.from(new Set((data || []).map((r: any) => r.loan_id).filter(Boolean))));
    const names = new Map((loans || []).map((l: any) => [l.id, l.loan_name]));
    return {
      success: true, ready: true,
      items: (data || []).slice(0, 50).map((r: any) => ({ id: r.id, createdAt: r.created_at, loanName: names.get(r.loan_id) || "", amount: Number(r.amount), date: String(r.paid_date).slice(0, 10),
        method: r.method, reference: r.reference, status: r.status as "pending" | "applied" | "rejected" | "cancelled", note: r.status === "rejected" ? (r.decision_note || "") : "", hasImage: !!r.proof_image })),
    };
  } catch (err) { return { success: false, msg: err.message }; }
}

async function cancelPaymentSubmission(email: string, id: number) {
  try {
    const e = norm(email);
    const { data: won, error } = await db().from("payment_submissions")
      .update({ status: "cancelled", decided_by: e, decided_at: new Date().toISOString(), decision_note: "Cancelled by the borrower" })
      .eq("id", Number(id)).eq("borrower_email", e).eq("status", "pending").select("id");
    if (error) return { success: false, msg: error.message };
    if (!won || !won.length) return { success: false, msg: "That report can't be cancelled any more." };
    await audit({ action: "submission.cancel", entity: "payment_submission", entityId: Number(id) });
    return { success: true };
  } catch (err) { return { success: false, msg: err.message }; }
}

/** Things for the admin to look at before applying, in plain words. Nothing here decides for them. */
function submissionChecks(r: any, loan: any, fig: any, others: any[], pays: any[]) {
  const checks: { level: "ok" | "warn" | "bad"; text: string }[] = [];
  const ref = String(r.reference || "").toLowerCase();
  if (!loan) checks.push({ level: "warn", text: "Not matched to a loan yet. Choose the loan before applying." });
  if (ref && pays.some((p: any) => p.status !== "reversed" && String(p.receipt_no || "").toLowerCase() === ref)) checks.push({ level: "bad", text: "This reference is already recorded as a payment on this loan. Applying it would count the money twice." });
  if (ref && others.some((o: any) => o.id !== r.id && o.status !== "rejected" && o.status !== "cancelled" && String(o.reference || "").toLowerCase() === ref)) checks.push({ level: "warn", text: "Another report uses the same reference number." });
  if (!r.reference) checks.push({ level: r.method === "Cash" ? "ok" : "warn", text: r.method === "Cash" ? "Cash: no reference number." : "No reference number to look up." });
  if (!r.proof_image && r.source === "borrower") checks.push({ level: "warn", text: "No screenshot attached." });
  if (r.proof_image) checks.push({ level: "ok", text: "Screenshot attached. A screenshot can be edited: confirm the money is in your GCash or bank account." });
  if (loan && fig) {
    if (fig.status === "FULLY_PAID" || fig.balance <= 0) checks.push({ level: "bad", text: "This loan is already fully paid." });
    else if (fig.next) {
      const due = round2(fig.next.totalDue ?? fig.next.bill);
      const amt = Number(r.amount);
      if (Math.abs(amt - due) < 0.01) checks.push({ level: "ok", text: `Matches the bill due (${peso(due)}, ${fig.next.month}).` });
      else if (amt > fig.balance + 0.01) checks.push({ level: "warn", text: `More than the whole remaining balance (${peso(fig.balance)}).` });
      else checks.push({ level: "warn", text: `Differs from the bill due: ${peso(due)} for ${fig.next.month}. It will be applied as ${amt < due ? "a partial" : "an extra"} payment.` });
    }
    const start = day0(loan.start_date);
    if (new Date(String(r.paid_date).slice(0, 10) + "T00:00:00").getTime() < start.getTime()) checks.push({ level: "bad", text: "Paid before the loan started." });
  }
  return checks;
}

/** The admin's list: what was reported, the loan's current bill, and the checks above. Pictures are loaded one at a time. */
async function listPaymentSubmissions(f?: { status?: string }) {
  try {
    const status = ["pending", "applied", "rejected", "cancelled", "all"].includes(String(f?.status)) ? String(f!.status) : "pending";
    const { data, error } = await db().from("payment_submissions").select("*").order("id", { ascending: false }).limit(500);
    if (error) return { success: true, ready: false, items: [] as never[], counts: { pending: 0, applied: 0, rejected: 0, cancelled: 0 } };
    const all = data || [];
    const counts = { pending: 0, applied: 0, rejected: 0, cancelled: 0 } as Record<string, number>;
    for (const r of all) counts[r.status] = (counts[r.status] || 0) + 1;
    const rows = all.filter((r: any) => status === "all" || r.status === status).slice(0, 200);
    const cfg = await getConfig();
    const banksById = await allBanksById();
    const loanIds = Array.from(new Set(rows.map((r: any) => r.loan_id).filter(Boolean))) as number[];
    const figs = new Map<number, { loan: any; fig: any; pays: any[] }>();
    for (const id of loanIds) {
      const loan = await loanWithBorrower(id);
      if (!loan) continue;
      const payments = await paymentsForLoan(id);
      const { data: pays } = await db().from("payments").select("receipt_no,status").eq("loan_id", id);
      figs.set(id, { loan, fig: liveLoanFigures(toEngineLoan(loan, banksById), payments, Number(loanCfg(cfg, loan).PENALTY_RATE) || 0), pays: pays || [] });
    }
    const items = rows.map((r: any) => {
      const x = r.loan_id ? figs.get(r.loan_id) : undefined;
      return {
        id: r.id, createdAt: r.created_at, source: r.source as "borrower" | "admin", email: r.borrower_email, loanId: r.loan_id,
        borrowerName: x ? x.loan.borrowers.name : "", loanName: x ? x.loan.loan_name : "",
        amount: Number(r.amount), date: String(r.paid_date).slice(0, 10), method: r.method, reference: r.reference, note: r.note, hasImage: !!r.proof_image,
        status: r.status as string, paymentId: r.payment_id, decidedBy: r.decided_by || "", decidedAt: r.decided_at || "", decisionNote: r.decision_note || "",
        suggestedMonth: x && x.fig.next ? x.fig.next.month : "", billDue: x && x.fig.next ? round2(x.fig.next.totalDue ?? x.fig.next.bill) : 0, balance: x ? round2(x.fig.balance) : 0,
        checks: r.status === "pending" ? submissionChecks(r, x ? x.loan : null, x ? x.fig : null, all, x ? x.pays : []) : ([] as ReturnType<typeof submissionChecks>),
      };
    });
    return { success: true, ready: true, items, counts };
  } catch (err) { return { success: false, msg: err.message }; }
}

async function countPaymentSubmissions() {
  try {
    const { data, error } = await db().from("payment_submissions").select("id").eq("status", "pending");
    return { success: true, count: error ? 0 : (data || []).length };
  } catch (err) { return { success: true, count: 0 }; }
}

async function getSubmissionImage(id: number) {
  try {
    const { data, error } = await db().from("payment_submissions").select("id,proof_image").eq("id", Number(id)).maybeSingle();
    if (error || !data) return { success: false, msg: "Not found." };
    return { success: true, image: data.proof_image || "" };
  } catch (err) { return { success: false, msg: err.message }; }
}

/** The admin notes money that arrived but isn't matched to a loan yet (e.g. from the GCash or bank statement). */
async function addUnappliedPayment(d: any) {
  try {
    const c = cleanSubmission({ ...d, image: null }, { needLoan: false });
    if (!c.ok) return { success: false, msg: c.msg };
    let email = "";
    if (c.v.loanId) { const l = await loanWithBorrower(c.v.loanId); if (!l) return { success: false, msg: "Loan not found." }; email = norm(l.borrowers.email); }
    const { data, error } = await db().from("payment_submissions").insert({
      source: "admin", borrower_email: email, loan_id: c.v.loanId, amount: c.v.amount, paid_date: c.v.date, method: c.v.method,
      reference: c.v.reference, note: c.v.note, status: "pending", created_by: getContext().actor || "system",
    }).select("id").single();
    if (error) return { success: false, msg: isMissingSubs(error) ? SUBMISSIONS_TABLE_MSG : error.message };
    await audit({ action: "submission.create", entity: "payment_submission", entityId: data && data.id, loanId: c.v.loanId, neu: { source: "admin", amount: c.v.amount, paid_date: c.v.date, method: c.v.method, reference: c.v.reference } });
    return { success: true, id: data && data.id };
  } catch (err) { return { success: false, msg: err.message }; }
}

/**
 * The only way a report becomes money on a loan: the admin confirms they saw the money arrive (verified = true), chooses the loan
 * and month, and the payment is recorded the normal way (same checks, duplicate guard, receipt and audit as Record payment).
 * Two admins pressing at once can't both apply it: the report is claimed first.
 */
async function applyPaymentSubmission(id: number, d: any) {
  try {
    d = d || {};
    if (d.verified !== true) return { success: false, msg: "Tick the box to confirm you saw this money in your GCash or bank account." };
    const { data: r, error } = await db().from("payment_submissions").select("*").eq("id", Number(id)).maybeSingle();
    if (error) return { success: false, msg: isMissingSubs(error) ? SUBMISSIONS_TABLE_MSG : error.message };
    if (!r) return { success: false, msg: "Report not found." };
    if (r.status !== "pending") return { success: false, msg: `This report was already ${r.status}.` };
    const loanId = Number(d.loanId || r.loan_id);
    const loan = loanId ? await loanWithBorrower(loanId) : null;
    if (!loan) return { success: false, msg: "Choose the loan this payment belongs to." };
    if (r.source === "borrower" && norm(loan.borrowers.email) !== norm(r.borrower_email)) return { success: false, msg: "That loan belongs to a different borrower than the one who reported this payment." };
    const amount = d.amount !== undefined ? Number(d.amount) : Number(r.amount);
    const iso = String(d.date || r.paid_date).slice(0, 10);
    const [y, m, dd] = iso.split("-");
    const reference = d.reference !== undefined ? String(d.reference) : r.reference;
    const method = String(d.method || r.method || "Other");
    const month = String(d.month || "").trim();
    if (!month) return { success: false, msg: "Choose the month this payment is for." };
    const actor = getContext().actor || "system";
    const { data: claimed } = await db().from("payment_submissions").update({ status: "applied", decided_by: actor, decided_at: new Date().toISOString(), loan_id: loan.id })
      .eq("id", r.id).eq("status", "pending").select("id");
    if (!claimed || !claimed.length) return { success: false, msg: "Someone else already decided this report." };
    const res: any = await recordPayment(loan.id, month, amount, `${m}/${dd}/${y}`, reference, method);
    if (!res.success) {
      await db().from("payment_submissions").update({ status: "pending", decided_by: null, decided_at: null }).eq("id", r.id);
      return { success: false, msg: res.msg };
    }
    const pay = (await db().from("payments").select("id,receipt_no").eq("loan_id", loan.id)).data || [];
    const p = pay.find((x: any) => x.receipt_no === res.receiptNo);
    await db().from("payment_submissions").update({ payment_id: p ? p.id : null, decision_note: String(d.note || "").slice(0, 300) || null }).eq("id", r.id);
    await audit({ action: "submission.apply", entity: "payment_submission", entityId: r.id, loanId: loan.id,
      old: { status: "pending", amount: Number(r.amount), paid_date: String(r.paid_date).slice(0, 10), reference: r.reference },
      neu: { status: "applied", amount, paid_date: iso, reference: res.receiptNo, month, payment_id: p ? p.id : null, verified_by: actor } });
    return { success: true, receiptNo: res.receiptNo, receiptSent: res.receiptSent, msg: `Applied to ${loan.borrowers.name} — ${loan.loan_name}. Receipt ${res.receiptNo}.` };
  } catch (err) { return { success: false, msg: err.message }; }
}

async function rejectPaymentSubmission(id: number, reason: string) {
  try {
    const why = String(reason || "").trim();
    if (why.length < 5) return { success: false, msg: "Write a short reason. The borrower will see it." };
    const actor = getContext().actor || "system";
    const { data: r } = await db().from("payment_submissions").select("*").eq("id", Number(id)).maybeSingle();
    if (!r) return { success: false, msg: "Report not found." };
    const { data: won, error } = await db().from("payment_submissions").update({ status: "rejected", decided_by: actor, decided_at: new Date().toISOString(), decision_note: why.slice(0, 500) })
      .eq("id", r.id).eq("status", "pending").select("id");
    if (error) return { success: false, msg: error.message };
    if (!won || !won.length) return { success: false, msg: `This report was already ${r.status}.` };
    await audit({ action: "submission.reject", entity: "payment_submission", entityId: r.id, loanId: r.loan_id, old: { status: "pending" }, neu: { status: "rejected" }, reason: why });
    let emailed = false;
    if (r.source === "borrower" && r.loan_id) {
      try {
        const loan = await loanWithBorrower(r.loan_id);
        if (loan) {
          const cfg = await getConfig();
          const { sendMail } = (require("./mailer") as typeof import("./mailer"));
          const tpl = (require("./email-templates") as typeof import("./email-templates"));
          const mail = tpl.paymentReportRejectedEmail(cfg, { name: loan.borrowers.name, loanName: loan.loan_name, amount: peso(r.amount), dateStr: String(r.paid_date).slice(0, 10), reference: r.reference, reason: why });
          const res = await sendMail({ to: loan.borrowers.email, cc: loan.borrowers.cc_email || undefined, subject: mail.subject, html: mail.html, fromName: cfg.COMPANY_NAME });
          await logEmail({ loanId: loan.id, borrowerName: loan.borrowers.name, to: loan.borrowers.email, cc: loan.borrowers.cc_email, type: "payment_report", subject: mail.subject, result: res, html: mail.html });
          emailed = res.success;
          await notifyBorrower(loan.borrowers.email, { kind: "payment", tag: `report-${r.id}`, title: "We couldn't confirm a payment", body: `${peso(r.amount)} on ${String(r.paid_date).slice(0, 10)}: ${why.slice(0, 120)}` });
        }
      } catch (err) { /* ignore */ }
    }
    return { success: true, emailed };
  } catch (err) { return { success: false, msg: err.message }; }
}

/**
 * Portfolio credit risk, explained. Guidance only: nothing here approves, rejects or changes a loan.
 *  - PAR (portfolio at risk): share of the money still owed that sits in loans overdue by more than N days.
 *  - Exposure by grade: how much is owed by borrowers of each score grade.
 *  - Watch list: borrowers with a concrete warning sign, each with the reason in words.
 */
async function getCreditAnalytics() {
  try {
    const { cfg, items } = await loadPortfolio();
    const penaltyRate = Number(cfg.PENALTY_RATE) || 0;
    const now = today();
    let outstanding = 0;
    const par = { d1: 0, d30: 0, d60: 0, d90: 0 };
    const byEmail = new Map<string, { name: string; email: string; loans: any[]; payments: Map<number, any[]>; balance: number; overdue: number; maxDays: number; active: number; rows: number[] }>();
    for (const { l, fig, all, closed } of items) {
      const e = norm(l.borrowers.email);
      const b = byEmail.get(e) || { name: l.borrowers.name, email: l.borrowers.email, loans: [] as any[], payments: new Map<number, any[]>(), balance: 0, overdue: 0, maxDays: 0, active: 0, rows: [] as number[] };
      b.loans.push(l); b.payments.set(l.id, all); b.rows.push(l.id);
      if (!closed) {
        b.active++;
        const bal = Math.max(0, fig.balance);
        b.balance += bal; outstanding += bal;
        const oldest = fig.built.schedule.find((r: any) => r.isPast && r.outstanding > 0);
        if (fig.arrears > 0 && oldest) {
          const days = Math.max(1, Math.ceil((now.getTime() - day0(oldest.dueDateObj).getTime()) / 86400000));
          b.overdue += fig.arrears; b.maxDays = Math.max(b.maxDays, days);
          if (days >= 1) par.d1 += bal; if (days > 30) par.d30 += bal; if (days > 60) par.d60 += bal; if (days > 90) par.d90 += bal;
        }
      }
      byEmail.set(e, b);
    }
    const banksById = await allBanksById();
    const grades: Record<string, { borrowers: number; balance: number }> = { A: { borrowers: 0, balance: 0 }, B: { borrowers: 0, balance: 0 }, C: { borrowers: 0, balance: 0 }, D: { borrowers: 0, balance: 0 }, E: { borrowers: 0, balance: 0 }, new: { borrowers: 0, balance: 0 } };
    type RiskRow = { name: string; email: string; firstLoan: number; grade: string; score: number | null; balance: number; overdue: number; daysOverdue: number; activeLoans: number; flags: { level: "warn" | "bad"; text: string }[] };
    const watch: RiskRow[] = [];
    const exposures: RiskRow[] = [];
    for (const b of byEmail.values()) {
      const sc: any = scoreBorrower(b.loans.map((l) => toEngineLoan(l, banksById)), b.payments, penaltyRate);
      const g = sc.scored && !sc.thin ? sc.grade : "new";
      grades[g].borrowers++; grades[g].balance += b.balance;
      const flags: { level: "warn" | "bad"; text: string }[] = [];
      if (b.maxDays > 90) flags.push({ level: "bad", text: `Overdue for ${b.maxDays} days (${peso(b.overdue)}).` });
      else if (b.maxDays > 30) flags.push({ level: "bad", text: `Overdue for ${b.maxDays} days (${peso(b.overdue)}).` });
      else if (b.maxDays > 0) flags.push({ level: "warn", text: `Overdue ${b.maxDays} day${b.maxDays === 1 ? "" : "s"} (${peso(b.overdue)}).` });
      if (sc.trend && sc.trend.direction === "slipping") flags.push({ level: "warn", text: `Paying later than before: ${sc.trend.recentOnTime} of the last ${sc.trend.recentCount} bills on time, against ${sc.trend.earlierOnTime} of ${sc.trend.earlierCount} earlier.` });
      const recent = (sc.recentCycles || []).slice(0, 3);
      if (recent.length >= 2 && recent.filter((c: any) => c.partial).length >= 2) flags.push({ level: "warn", text: `Paid only part of ${recent.filter((c: any) => c.partial).length} of the last ${recent.length} bills.` });
      if (b.active >= 3) flags.push({ level: "warn", text: `${b.active} loans running at the same time.` });
      if (outstanding > 0 && b.balance / outstanding >= 0.25 && byEmail.size > 3) flags.push({ level: "warn", text: `Owes ${Math.round((b.balance / outstanding) * 100)}% of all money lent out right now.` });
      if (sc.scored && sc.grade === "E" && !sc.thin) flags.push({ level: "bad", text: `Score ${sc.score} (grade E): poor repayment across ${sc.cycles} bills.` });
      const row: RiskRow = { name: b.name, email: b.email, firstLoan: b.rows[0], grade: g === "new" ? "—" : g, score: sc.scored ? sc.score : null, balance: round2(b.balance), overdue: round2(b.overdue), daysOverdue: b.maxDays, activeLoans: b.active, flags };
      if (b.balance > 0) exposures.push(row);
      if (flags.length && b.balance > 0) watch.push(row);
    }
    const pct = (x: number) => (outstanding > 0 ? Math.round((x / outstanding) * 1000) / 10 : 0);
    exposures.sort((a, b) => b.balance - a.balance);
    watch.sort((a, b) => (b.flags.filter((f: any) => f.level === "bad").length - a.flags.filter((f: any) => f.level === "bad").length) || b.daysOverdue - a.daysOverdue || b.balance - a.balance);
    const top5 = exposures.slice(0, 5).reduce((a, x) => a + x.balance, 0);
    return {
      success: true, asOf: fmtDate(now, "MM/dd/yyyy"), outstanding: round2(outstanding), borrowers: exposures.length,
      par: { d1: { amount: round2(par.d1), pct: pct(par.d1) }, d30: { amount: round2(par.d30), pct: pct(par.d30) }, d60: { amount: round2(par.d60), pct: pct(par.d60) }, d90: { amount: round2(par.d90), pct: pct(par.d90) } },
      grades: Object.entries(grades).map(([grade, v]) => ({ grade, borrowers: v.borrowers, balance: round2(v.balance), pct: pct(v.balance) })),
      concentration: { top5: round2(top5), top5Pct: pct(top5) },
      topExposures: exposures.slice(0, 10),
      watch: watch.slice(0, 50),
    };
  } catch (err) { return { success: false, msg: err.message }; }
}

/** The audit trail, newest first. Admin only. Filters: action, entity, loanId, free-text q. */
async function getAuditLog(f?: { action?: string; entity?: string; loanId?: number; q?: string; offset?: number; limit?: number }) {
  try {
    f = f || {};
    let q: any = db().from("audit_log").select("*");
    if (f.action) q = q.eq("action", String(f.action));
    if (f.entity) q = q.eq("entity", String(f.entity));
    if (f.loanId) q = q.eq("loan_id", Number(f.loanId));
    const { data, error } = await q.order("id", { ascending: false }).limit(2000);
    if (error) return { success: false, msg: /audit_log/i.test(error.message) ? "The audit log isn't set up yet. Run integrity-phase2.sql in Supabase." : error.message };
    const needle = String(f.q || "").trim().toLowerCase();
    const all = (data || []).filter((r: any) => !needle || JSON.stringify([r.actor, r.action, r.entity, r.entity_id, r.reason, r.old_value, r.new_value]).toLowerCase().includes(needle));
    const offset = Math.max(0, Number(f.offset) || 0), limit = Math.min(200, Math.max(1, Number(f.limit) || 50));
    return { success: true, total: all.length, rows: all.slice(offset, offset + limit).map((r: any) => ({
      id: r.id, at: r.at, actor: r.actor, actorRole: r.actor_role || "", ip: r.ip || "", action: r.action, entity: r.entity, entityId: r.entity_id || "",
      loanId: r.loan_id || null, oldValue: r.old_value, newValue: r.new_value, reason: r.reason || "" })) };
  } catch (e) { return { success: false, msg: e.message }; }
}

/** What the owner still has to do for the security features to be fully on. Admin only. */
async function getSecurityStatus() {
  const cfgNow = await getConfig().catch(() => ({} as Config));
  const portal = String(cfgNow.PORTAL_URL || "").trim().replace(/\/+$/, "");
  let portalOk = false;
  try { portalOk = new URL(portal).origin === new URL(siteUrl()).origin; } catch (e) { portalOk = false; }
  const probe = async (table: string, cols: string) => { try { const { error } = await db().from(table).select(cols).limit(1); return !error; } catch (e) { return false; } };
  const rateLimits = await probe("rate_limits", "key");
  const resets = await probe("password_resets", "id");
  const sessionCols = await probe("users", "session_version,active");
  const auditTable = await probe("audit_log", "id");
  const payStatus = await probe("payments", "status");
  const cashTable = await probe("cash_entries", "id");
  const receivedBy = await probe("payments", "received_by");
  const notifyPrefs = await probe("notification_prefs", "email");
  const notifyLog = await probe("notification_log", "id");
  const submissions = await probe("payment_submissions", "id");
  const missing: string[] = [];
  if (!rateLimits) missing.push("rate_limits");
  if (!resets) missing.push("password_resets");
  if (!sessionCols) missing.push("users.session_version / users.active");
  if (!auditTable) missing.push("audit_log (run integrity-phase2.sql)");
  if (!payStatus) missing.push("payments.status (run integrity-phase2.sql)");
  if (!cashTable) missing.push("cash_entries (run cashflow-phase3.sql)");
  if (!receivedBy) missing.push("payments.received_by (run cashflow-phase3.sql)");
  if (!notifyPrefs || !notifyLog) missing.push("notification_prefs / notification_log (run notifications-phase4.sql)");
  if (!submissions) missing.push("payment_submissions (run reconciliation-phase5.sql)");
  return {
    success: true, ok: missing.length === 0, missing,
    enforced: process.env.REQUIRE_SECURITY_MIGRATION === "1",
    sessionSecretOk: String(process.env.SESSION_SECRET || "").length >= 32,
    cronSecretOk: !!process.env.CRON_SECRET,
    siteUrl: siteUrl(), portalUrl: portal, portalUrlOk: portalOk,
  };
}

/* ---------------- data loading helpers ---------------- */

/** Every bank, keyed by id, loaded once per request. */
async function allBanksById(): Promise<Map<number, BankInfo>> {
  const { data } = await db().from("banks").select("*");
  const map = new Map<number, BankInfo>();
  for (const b of data || []) {
    map.set(b.id, { statementDay: b.statement_day, dueDay: b.due_day, sameMonth: (b.due_month || "").toLowerCase().includes("same"), name: b.name });
  }
  return map;
}

/** Maps a `loans` row (plus its bank) into the shape engine.js expects. */
/** The loan's own penalty %, or null when it follows the company default. */
function ownPenaltyRate(loanRow: LoanRow): number | null {
  const v = loanRow.penalty_rate;
  return v === null || v === undefined || (v as unknown) === "" ? null : Number(v);
}

/** The settings with this loan's own penalty % in place of the default, for emails and PDFs about this loan. */
function loanCfg(cfg: Config, loanRow: LoanRow): Config {
  const own = ownPenaltyRate(loanRow);
  return own === null ? cfg : { ...cfg, PENALTY_RATE: String(own) };
}

function toEngineLoan(loanRow: LoanRow, banksById: Map<number, BankInfo>): EngineLoan {
  return {
    id: loanRow.id,
    startDate: new Date(loanRow.start_date),
    totalPayable: Number(loanRow.total_payable),
    terms: Number(loanRow.terms),
    monthlyAmort: Number(loanRow.monthly_amort),
    processingFee: Number(loanRow.processing_fee),
    bankMonthly: Number(loanRow.bank_monthly) || 0, bankFee: Number(loanRow.bank_fee) || 0, bankTerms: Number(loanRow.bank_terms) || 0,
    principal: Number(loanRow.principal) || 0,
    totalInterest: Number(loanRow.total_interest) || 0,
    bank: loanRow.bank_id ? banksById.get(loanRow.bank_id) || null : null,
    dueDay: loanRow.due_day || 1,
    loanName: loanRow.loan_name,
    lateFee: Number(loanRow.late_fee) || 0,
    lateFeeFrom: loanRow.late_fee_from ? new Date(loanRow.late_fee_from) : null,
    penaltyRate: ownPenaltyRate(loanRow),
    fixedFirstDue: shortTermDue(loanRow),
  };
}

/** A short-term loan's one due date (start date + term_days), as a local date. null for monthly loans. */
function shortTermDue(loanRow: { start_date: string; term_days?: number | null }): Date | null {
  const days = Number(loanRow.term_days) || 0;
  if (days <= 0) return null;
  const iso = dueAfterDays(String(loanRow.start_date).slice(0, 10), days);
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** A reversed payment is kept in the table (with who/when/why) but never counts toward anything. */
const isActivePayment = (p: any) => !p || p.status !== "reversed";

/** All payments for one loan, shaped for the engine. */
async function paymentsForLoan(loanId: number): Promise<EnginePayment[]> {
  const { data } = await db().from("payments").select("*").eq("loan_id", loanId).order("paid_date");
  return (data || []).filter(isActivePayment).map((p: any) => ({ id: p.id, month: p.for_month, amount: Number(p.amount), date: p.paid_date ? new Date(p.paid_date) : null, receiptNo: p.receipt_no, method: p.method }));
}

/** All payments for a set of loan ids in one query, grouped by loan_id. */
async function paymentsForLoans(loanIds: number[]) {
  const map = new Map<number, EnginePayment[]>();
  if (!loanIds.length) return map;
  // in groups of 150 loans (keeps the request URL short), every page of each group
  const data: any[] = [];
  for (let i = 0; i < loanIds.length; i += 150) {
    const ids = loanIds.slice(i, i + 150);
    data.push(...(await selectAll(() => db().from("payments").select("*").in("loan_id", ids))));
  }
  data.sort(byPaidDate);
  for (const p of data.filter(isActivePayment)) {
    const arr = map.get(p.loan_id) || [];
    arr.push({ id: p.id, month: p.for_month, amount: Number(p.amount), date: p.paid_date ? new Date(p.paid_date) : null, receiptNo: p.receipt_no, method: p.method });
    map.set(p.loan_id, arr);
  }
  return map;
}

async function loanWithBorrower(loanId: number) {
  const { data, error } = await db().from("loans").select("*, borrowers(*)").eq("id", loanId).maybeSingle();
  if (error) throw new Error(error.message);
  return data as LoanWithBorrower | null;
}

/** Builds the full "loan detail" payload the loan page and portal expect. */
async function loanPayload(loanRow: LoanWithBorrower, banksById: Map<number, BankInfo>, penaltyRate: number, opts?: any) {
  const admin = !!(opts && opts.admin);
  const borrower = loanRow.borrowers as BorrowerRow;
  const engineLoan = toEngineLoan(loanRow, banksById);
  const payments = await paymentsForLoan(loanRow.id);
  const fig = liveLoanFigures(engineLoan, payments, penaltyRate);
  const bank = loanRow.bank_id ? banksById.get(loanRow.bank_id) : null;

  return {
    rowIndex: loanRow.id,
    borrowerName: borrower.name, email: borrower.email,
    loanName: loanRow.loan_name, loanType: loanRow.loan_type || (loanRow.loan_name.toLowerCase().includes("cash") ? "Cash Loan" : "Item Loan"),
    startDate: fmtDate(loanRow.start_date, "MMMM dd, yyyy"), startDateISO: fmtDate(loanRow.start_date, "yyyy-MM-dd"),
    totalPayable: Number(loanRow.total_payable), originalAmount: Number(loanRow.principal), terms: Number(loanRow.terms),
    termDays: Number(loanRow.term_days) || 0, termText: termText(Number(loanRow.terms), loanRow.term_days),
    effectiveMonthlyRate: effectiveMonthlyRate(Number(loanRow.principal), Number(loanRow.monthly_amort), Number(loanRow.terms), Number(loanRow.processing_fee) || 0),
    effectiveAnnualRate: annualFromMonthly(effectiveMonthlyRate(Number(loanRow.principal), Number(loanRow.monthly_amort), Number(loanRow.terms), Number(loanRow.processing_fee) || 0)),
    monthlyRate: `${Number(loanRow.monthly_rate).toFixed(2)}%`, effectiveRate: `${(Number(loanRow.monthly_rate) * 12).toFixed(2)}%`,
    totalInterest: Number(loanRow.total_interest), processingFee: Number(loanRow.processing_fee),
    lateFee: Number(loanRow.late_fee) || 0, lateFeeFromISO: loanRow.late_fee_from ? fmtDate(loanRow.late_fee_from, "yyyy-MM-dd") : "",
    // penaltyRateOwn: what is saved on this loan (null = follows the company default); penaltyRate: the rate actually applied.
    penaltyRateOwn: ownPenaltyRate(loanRow), penaltyRate: ownPenaltyRate(loanRow) ?? penaltyRate,
    money: fig.money,
    // Your own cost and profit: admin only, never in what a borrower is sent.
    ...(admin ? { profit: fig.profit, bankMonthly: Number(loanRow.bank_monthly) || 0, bankFee: Number(loanRow.bank_fee) || 0, bankTerms: Number(loanRow.bank_terms) || 0 } : {}),
    amountPaid: fig.paid, balance: fig.balance, monthlyAmort: Number(loanRow.monthly_amort), remaining: fig.remaining,
    status: fig.statusText, partner: bank?.name || "", bank: bank?.name || "", dueDay: loanRow.due_day || 1,
    nextDueDate: fig.next ? fig.next.dueDate : "",
    address: borrower.address || "", validId: borrower.valid_id || "", contactNumber: borrower.contact || "", ccEmail: borrower.cc_email || "",
    nextBillDetails: fig.next, arrears: fig.arrears, termsMismatch: fig.termsMismatch, expectedPayable: fig.expectedPayable, impliedAmort: fig.impliedAmort,
    history: payments.map((p: any, i: any) => {
      const a = fig.money.applied.find((x) => x.index === i);
      if (isWaiver(p)) {
        const w = fig.money.waivers.find((x) => x.index === i);
        return { id: p.id, month: p.month, amount: p.amount, date: p.date ? fmtDate(p.date, "MM/dd/yyyy") : "", receiptNo: p.receiptNo, waiver: true,
          waivedApplied: w ? w.applied : 0, waivedUnused: w ? w.unused : p.amount, toCharges: 0, toInstalments: 0 };
      }
      return { id: p.id, month: p.month, amount: p.amount, date: p.date ? fmtDate(p.date, "MM/dd/yyyy") : "", receiptNo: p.receiptNo, toCharges: a ? a.toCharges : 0, toInstalments: a ? a.toInstalments : p.amount };
    }),
  };
}

/* ---------------- borrower list / detail ---------------- */

async function getAdminBorrowerList() {
  const cfg = await getConfig();
  const banksById = await allBanksById();
  const loans = await selectAll(() => db().from("loans").select("*, borrowers(*)"));
  const ids = (loans || []).map((l: any) => l.id);
  const paymentsMap = await paymentsForLoans(ids);
  const penaltyRate = Number(cfg.PENALTY_RATE) || 0;

  return (loans || []).map((l: any) => {
    const engineLoan = toEngineLoan(l, banksById);
    const fig = liveLoanFigures(engineLoan, paymentsMap.get(l.id) || [], penaltyRate);
    const bank = l.bank_id ? banksById.get(l.bank_id) : null;
    return {
      rowIndex: l.id, name: l.borrowers.name, email: l.borrowers.email, loan: l.loan_name,
      balance: peso(fig.balance), monthlyAmort: peso(l.monthly_amort), status: fig.statusText,
      bank: bank?.name || "", nextDue: fig.next ? fig.next.dueDate : "",
    };
  });
}

async function getAdminBorrowerDetail(rowIndex: number) {
  try {
    const cfg = await getConfig();
    const banksById = await allBanksById();
    const loanRow = await loanWithBorrower(rowIndex);
    if (!loanRow) return { error: "Loan not found." };
    return await loanPayload(loanRow, banksById, Number(cfg.PENALTY_RATE) || 0, { admin: true });
  } catch (e) { return { error: e.message }; }
}

async function getBorrowerData(email: string) {
  if (!email) return [];
  const cfg = await getConfig();
  const banksById = await allBanksById();
  const { data: borrower } = await db().from("borrowers").select("*").eq("email", norm(email)).maybeSingle();
  if (!borrower) return [];
  const { data: loans } = await db().from("loans").select("*, borrowers(*)").eq("borrower_id", borrower.id).order("id");
  const out: any[] = [];
  for (const l of (loans || []) as LoanWithBorrower[]) out.push(await loanPayload(l, banksById, Number(cfg.PENALTY_RATE) || 0));
  return out;
}

async function getBorrowerPersonalDetails(email: string) {
  if (!email) return { success: false, msg: "No email provided." };
  const { data } = await db().from("borrowers").select("*, loans(bank_id)").eq("email", norm(email)).maybeSingle();
  if (!data) return { success: false, msg: "Borrower not found." };
  const banksById = await allBanksById();
  const bankId = data.loans?.[0]?.bank_id;
  return {
    success: true, name: data.name, email: data.email, address: data.address || "",
    validId: data.valid_id || "", contactNumber: data.contact || "", ccEmail: data.cc_email || "", bank: bankId ? (banksById.get(bankId)?.name || "") : "",
  };
}

/* ---------------- profile change requests ----------------
 * A borrower can ask to change the details on their profile. Nothing changes until the admin approves.
 * Only the fields below can be requested (never the sign-in email), and every value is checked again
 * when the request is approved. Table: profile_requests (profile-requests.sql).
 */
const PROFILE_FIELDS: Record<string, { label: string; col: string; max: number; required?: boolean; kind?: "phone" | "email" }> = {
  name:          { label: "Full name",       col: "name",     max: 120, required: true },
  contactNumber: { label: "Contact number",  col: "contact",  max: 40,  kind: "phone" },
  address:       { label: "Address",         col: "address",  max: 250 },
  validId:       { label: "Valid ID number", col: "valid_id", max: 80 },
  ccEmail:       { label: "CC email",        col: "cc_email", max: 200, kind: "email" },
};
const PROFILE_TABLE_MSG = "Profile requests are not set up yet. Run profile-requests.sql in Supabase.";
const isMissingProfileTable = (e: any) => /profile_requests|relation|does not exist|schema cache/i.test(String(e?.message || e || ""));

/** Trim, collapse spaces and validate one profile value. Returns the clean value or an error message. */
function cleanProfileValue(key: string, raw: any): { ok: true; value: string } | { ok: false; msg: string } {
  const f = PROFILE_FIELDS[key];
  if (!f) return { ok: false, msg: "That detail can't be changed here." };
  const value = String(raw == null ? "" : raw).replace(/\s+/g, " ").trim();
  if (f.required && !value) return { ok: false, msg: `${f.label} can't be empty.` };
  if (value.length > f.max) return { ok: false, msg: `${f.label} is too long (max ${f.max} characters).` };
  if (f.kind === "phone" && value && !/^[0-9+()\-\s]{6,40}$/.test(value)) return { ok: false, msg: "Enter a valid contact number." };
  if (f.kind === "email" && value && !/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/.test(value)) return { ok: false, msg: "Enter a valid CC email address." };
  return { ok: true, value };
}
const borrowerProfileValue = (b: any, key: string) => String(b?.[PROFILE_FIELDS[key].col] ?? "").replace(/\s+/g, " ").trim();
const profileRows = (changes: Record<string, { from?: string; to: string }>) =>
  Object.keys(changes).filter((k) => PROFILE_FIELDS[k]).map((k) => ({ key: k, label: PROFILE_FIELDS[k].label, from: changes[k].from || "", to: changes[k].to || "" }));
const shapeProfileRequest = (r: any) => ({
  id: r.id, status: r.status as "pending" | "approved" | "declined" | "cancelled", note: r.note || "",
  createdAt: r.created_at, decidedAt: r.decided_at || null, email: r.email,
  changes: profileRows(r.changes || {}),
});

async function getProfileRequests(email: string) {
  try {
    const { data, error } = await db().from("profile_requests").select("*").eq("email", norm(email)).order("created_at", { ascending: false }).limit(10);
    if (error) return isMissingProfileTable(error) ? { success: true, enabled: false, pending: null, recent: [] as ReturnType<typeof shapeProfileRequest>[] } : { success: false, msg: error.message };
    const all = (data || []).map(shapeProfileRequest);
    return { success: true, enabled: true, pending: all.find((r) => r.status === "pending") || null, recent: all.filter((r) => r.status !== "pending").slice(0, 3) };
  } catch (e) { return { success: false, msg: e.message }; }
}

async function submitProfileRequest(email: string, changes: Record<string, any>) {
  try {
    if (!changes || typeof changes !== "object" || Array.isArray(changes)) return { success: false, msg: "Nothing to send." };
    const { data: b } = await db().from("borrowers").select("*").eq("email", norm(email)).maybeSingle();
    if (!b) return { success: false, msg: "Borrower not found." };
    const diff: Record<string, { from: string; to: string }> = {};
    for (const key of Object.keys(changes)) {
      const c = cleanProfileValue(key, changes[key]);
      if (!c.ok) return { success: false, msg: c.msg };
      const from = borrowerProfileValue(b, key);
      if (c.value !== from) diff[key] = { from, to: c.value };
    }
    if (!Object.keys(diff).length) return { success: false, msg: "You haven't changed anything." };

    const { data: open, error: oErr } = await db().from("profile_requests").select("id").eq("borrower_id", b.id).eq("status", "pending").maybeSingle();
    if (oErr) return isMissingProfileTable(oErr) ? { success: false, msg: PROFILE_TABLE_MSG } : { success: false, msg: oErr.message };
    if (open) return { success: false, msg: "You already have a request waiting for approval. Cancel it first to send a new one." };

    const { error } = await db().from("profile_requests").insert({ borrower_id: b.id, email: norm(b.email), changes: diff, status: "pending" });
    if (error) return isMissingProfileTable(error) ? { success: false, msg: PROFILE_TABLE_MSG } : { success: false, msg: error.message };

    // Tell the lender. A failed email never blocks the request itself.
    try {
      const { sendMail } = (require("./mailer") as typeof import("./mailer"));
      const templates = (require("./email-templates") as typeof import("./email-templates"));
      const cfg = await getConfig();
      if (cfg.SUPPORT_EMAIL && !/example\.com$/i.test(cfg.SUPPORT_EMAIL)) {
        const mail = templates.profileRequestEmail(cfg, { name: b.name, email: b.email, rows: profileRows(diff) });
        const res = await sendMail({ to: cfg.SUPPORT_EMAIL, subject: mail.subject, html: mail.html, fromName: cfg.COMPANY_NAME });
        await logEmail({ borrowerName: b.name, to: cfg.SUPPORT_EMAIL, type: "profile", subject: mail.subject, result: res, html: mail.html });
      }
    } catch (e) { /* the request is saved either way */ }
    return { success: true };
  } catch (e) { return { success: false, msg: e.message }; }
}

async function cancelProfileRequest(email: string, id: number) {
  try {
    const { data, error } = await db().from("profile_requests").update({ status: "cancelled", decided_at: new Date().toISOString() })
      .eq("id", Number(id)).eq("email", norm(email)).eq("status", "pending").select("id");
    if (error) return isMissingProfileTable(error) ? { success: false, msg: PROFILE_TABLE_MSG } : { success: false, msg: error.message };
    if (!data || !data.length) return { success: false, msg: "That request is no longer waiting." };
    return { success: true };
  } catch (e) { return { success: false, msg: e.message }; }
}

/** Admin: waiting requests (with the borrower's current values, so a stale one is visible) and recent decisions. */
async function listProfileRequests() {
  try {
    const { data, error } = await db().from("profile_requests").select("*").order("created_at", { ascending: false }).limit(60);
    if (error) return isMissingProfileTable(error) ? { success: true, enabled: false, pending: [], recent: [] } : { success: false, msg: error.message };
    const rows = data || [];
    const ids = Array.from(new Set(rows.map((r: any) => r.borrower_id)));
    const { data: bs } = ids.length ? await db().from("borrowers").select("*").in("id", ids) : { data: [] as any[] };
    const byId = new Map((bs || []).map((x: any) => [x.id, x]));
    const shape = (r: any) => {
      const b: any = byId.get(r.borrower_id);
      const base = shapeProfileRequest(r);
      return {
        ...base, borrowerName: b?.name || "(removed)",
        changes: base.changes.map((c) => ({ ...c, stale: !!b && borrowerProfileValue(b, c.key) !== c.from, sensitive: c.key === "ccEmail" })),
      };
    };
    const all = rows.map(shape);
    return { success: true, enabled: true, pending: all.filter((r) => r.status === "pending").reverse(), recent: all.filter((r) => r.status !== "pending").slice(0, 15) };
  } catch (e) { return { success: false, msg: e.message }; }
}

async function countProfileRequests() {
  try {
    const { count, error } = await db().from("profile_requests").select("id", { count: "exact", head: true }).eq("status", "pending");
    if (error) return { success: true, count: 0 };
    return { success: true, count: count || 0 };
  } catch (e) { return { success: true, count: 0 }; }
}

async function decideProfileRequest(id: number, approve: boolean, note?: string) {
  try {
    const { data: r, error } = await db().from("profile_requests").select("*").eq("id", Number(id)).maybeSingle();
    if (error) return isMissingProfileTable(error) ? { success: false, msg: PROFILE_TABLE_MSG } : { success: false, msg: error.message };
    if (!r) return { success: false, msg: "Request not found." };
    if (r.status !== "pending") return { success: false, msg: `That request was already ${r.status}.` };
    const { data: b } = await db().from("borrowers").select("*").eq("id", r.borrower_id).maybeSingle();
    if (!b) return { success: false, msg: "The borrower no longer exists." };
    const cleanNote = String(note || "").trim().slice(0, 500);

    // Claim the request first so a double click can't apply it twice.
    const { data: claimed, error: cErr } = await db().from("profile_requests")
      .update({ status: approve ? "approved" : "declined", note: cleanNote, decided_at: new Date().toISOString() })
      .eq("id", r.id).eq("status", "pending").select("id");
    if (cErr) return { success: false, msg: cErr.message };
    if (!claimed || !claimed.length) return { success: false, msg: "That request was just decided." };

    if (approve) {
      const patch: Record<string, string> = {};
      for (const key of Object.keys(r.changes || {})) {
        const c = cleanProfileValue(key, r.changes[key]?.to);
        if (!c.ok) { await db().from("profile_requests").update({ status: "pending", note: "", decided_at: null }).eq("id", r.id); return { success: false, msg: c.msg }; }
        patch[PROFILE_FIELDS[key].col] = c.value;
      }
      const { error: uErr } = await db().from("borrowers").update(patch).eq("id", b.id);
      if (uErr) { await db().from("profile_requests").update({ status: "pending", note: "", decided_at: null }).eq("id", r.id); return { success: false, msg: uErr.message }; }
      await audit({ action: "borrower.profile_change", entity: "borrower", entityId: b.id,
        old: Object.fromEntries(Object.keys(patch).map((k) => [k, b[k]])), neu: patch, reason: cleanNote || `Approved request #${r.id}` });
    } else {
      await audit({ action: "borrower.profile_request_declined", entity: "profile_request", entityId: r.id, neu: { status: "declined" }, reason: cleanNote || null });
    }

    // Tell the borrower (email to the address that's now on file, plus a push).
    try {
      const { sendMail } = (require("./mailer") as typeof import("./mailer"));
      const templates = (require("./email-templates") as typeof import("./email-templates"));
      const cfg = await getConfig();
      const rows = profileRows(r.changes || {});
      const mail = templates.profileDecisionEmail(cfg, { name: approve ? (r.changes?.name?.to || b.name) : b.name, approved: !!approve, rows, note: cleanNote });
      const ccNow = approve && r.changes?.ccEmail ? r.changes.ccEmail.to : b.cc_email;
      const res = await sendMail({ to: b.email, cc: ccNow || undefined, subject: mail.subject, html: mail.html, fromName: cfg.COMPANY_NAME });
      await logEmail({ borrowerName: b.name, to: b.email, cc: ccNow, type: "profile", subject: mail.subject, result: res, html: mail.html });
      await notifyBorrower(b.email, {
        kind: "profile", tag: `profile-${r.id}`,
        title: approve ? "Your profile was updated" : "Your profile change was not approved",
        body: approve ? "The details you asked to change are now on your account." : (cleanNote || "Your details stay as they were. Open the portal for more."),
      });
    } catch (e) { /* the decision is saved either way */ }
    return { success: true };
  } catch (e) { return { success: false, msg: e.message }; }
}

async function getPortalInfo() {
  const c = await getConfig();
  return {
    companyName: c.COMPANY_NAME, lenderName: c.LENDER_NAME, supportEmail: c.SUPPORT_EMAIL, supportPhone: c.SUPPORT_PHONE,
    address: c.COMPANY_ADDR, hours: c.OFFICE_HOURS, logo: c.LOGO_URL, gcash: c.GCASH_ACCOUNT, bpi: c.BPI_ACCOUNT,
    maribank: c.MARIBANK_ACCOUNT, penaltyRate: Number(c.PENALTY_RATE) || 0,
    seasonalTheme: String(c.SEASONAL_THEME ?? "on").toLowerCase() !== "off",
    registration: String(c.SEC_REG_NO || "").trim(),
  };
}

/* ---------------- create / update / delete ---------------- */

async function resolveBank(nameOrEmpty: string) {
  if (!nameOrEmpty) return { bankId: null, dueDay: 1 };
  const b = await bankByName(nameOrEmpty);
  return b ? { bankId: b.id, dueDay: b.dueDay } : { bankId: null, dueDay: 1 };
}

/**
 * Checks a loan form on the server (the browser's checks are only a convenience). The totals are always worked out here from
 * principal, monthly rate, terms and fee with the same formula the form preview uses; if the browser sent different totals the
 * save is refused, so nobody can store a loan whose figures don't match its terms.
 */
function validateLoanInput(d: any, { needBorrower }: { needBorrower: boolean }): { ok: true } | { ok: false; msg: string } {
  const num = (v: any) => (v === "" || v === null || v === undefined ? NaN : Number(v));
  const principal = num(d.principal), terms = num(d.terms), rate = num(d.rate), fee = d.fee === undefined || d.fee === "" ? 0 : num(d.fee);
  if (needBorrower) {
    if (!String(d.name || "").trim() || String(d.name).length > 120) return { ok: false, msg: "Enter the borrower's name." };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(norm(d.email)) || norm(d.email).length > 254) return { ok: false, msg: "Enter a valid email address." };
  }
  if (!String(d.loanName || d.loanType || "").trim() || String(d.loanName || d.loanType).length > 120) return { ok: false, msg: "Give the loan a name." };
  if (!(principal > 0) || principal > 100_000_000) return { ok: false, msg: "The amount borrowed must be more than 0." };
  if (!Number.isInteger(terms) || terms < 1 || terms > 120) return { ok: false, msg: "Terms must be a whole number of months from 1 to 120." };
  if (!(rate >= 0) || rate > 100) return { ok: false, msg: "The monthly rate must be from 0 to 100." };
  if (!(fee >= 0) || fee > principal) return { ok: false, msg: "The processing fee can't be negative or more than the amount borrowed." };
  if (!/^\d{4}-\d{2}-\d{2}/.test(String(d.startDate || "")) || isNaN(new Date(String(d.startDate).slice(0, 10) + "T00:00:00Z").getTime())) return { ok: false, msg: "Choose a valid start date." };
  const td = termDaysOf(d);
  if (td === -1) return { ok: false, msg: `A short-term loan is paid back after 1 to ${MAX_TERM_DAYS} days.` };
  if (td && terms !== 1) return { ok: false, msg: "A short-term loan has a single payment (terms = 1)." };
  const due = Number(d.dueDay);
  if (d.dueDay !== undefined && d.dueDay !== "" && d.dueDay !== 0 && !(Number.isInteger(due) && due >= 1 && due <= 31)) return { ok: false, msg: "The due day must be from 1 to 31." };
  for (const k of ["lateFee"]) if (d[k] !== undefined && d[k] !== "" && !(Number(d[k]) >= 0)) return { ok: false, msg: "The late fee can't be negative." };
  if (d.penaltyRate !== undefined && String(d.penaltyRate).trim() !== "" && !(Number(d.penaltyRate) >= 0 && Number(d.penaltyRate) <= 100)) return { ok: false, msg: "The penalty rate must be from 0 to 100." };
  const f = loanPreview({ principal, rate, terms, fee });
  const same = (a: any, b: number) => a === undefined || a === null || a === "" || Math.abs(Number(a) - b) <= 1;
  if (!same(d.totalInterest, f.interest) || !same(d.totalPayable, f.total) || !same(d.monthlyAmort, f.amort)) {
    return { ok: false, msg: "The totals don't match the loan terms. Refresh the form and try again." };
  }
  return { ok: true };
}

/** The short-term length from a form: 0 = monthly loan, 1..31 = days, -1 = invalid. */
function termDaysOf(d: any): number {
  const v = d ? d.termDays : undefined;
  if (v === undefined || v === null || v === "" || Number(v) === 0) return 0;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= MAX_TERM_DAYS ? n : -1;
}
/** Whether the database has loans.term_days (shortterm-loans.sql). */
async function termDaysReady(): Promise<boolean> {
  try { const { error } = await db().from("loans").select("term_days").limit(1); return !error; } catch (e) { return false; }
}
const TERM_DAYS_SQL_MSG = "Short-term loans aren't set up yet. Run shortterm-loans.sql in Supabase, then save again.";
/** Saves (or clears) a loan's short-term days. Only touches the column when there is something to say. */
async function saveTermDays(loanId: number, d: any, existingRow: LoanRow | null) {
  const td = termDaysOf(d);
  const had = existingRow ? Number(existingRow.term_days) || 0 : 0;
  if (!td && !had) return { ok: true };
  const { error } = await db().from("loans").update({ term_days: td || null }).eq("id", loanId);
  return error ? { ok: false, msg: /term_days/i.test(error.message) ? TERM_DAYS_SQL_MSG : error.message } : { ok: true };
}

function loanFieldsFromForm(d: any, bankId: number | null, dueDay: number) {
  const f = loanPreview({ principal: Number(d.principal), rate: Number(d.rate), terms: Number(d.terms), fee: Number(d.fee) || 0 });
  return {
    loan_name: d.loanName || d.loanType, loan_type: d.loanType || "",
    start_date: String(d.startDate).slice(0, 10), principal: round2(Number(d.principal)), terms: Number(d.terms),
    monthly_rate: Number(d.rate), processing_fee: round2(Number(d.fee) || 0), total_interest: round2(f.interest),
    total_payable: round2(f.total), monthly_amort: round2(f.amort),
    bank_id: bankId, due_day: Number(d.dueDay) || dueDay || 1,
  };
}

/**
 * Stores a loan's flat late payment fee. Kept apart from the main save so a database that has not
 * had late-fee.sql run yet still saves everything else; only an actual late fee needs the columns.
 *   - A fee on a NEW loan applies to every cycle (it is in the agreement from day one).
 *   - A fee added to an EXISTING loan applies from today unless a start date is given, so months
 *     that were already past are not charged retroactively by accident.
 */
async function saveLateFee(loanId: number, d: any, existingRow: LoanRow | null) {
  const fee = Math.max(0, round2(d.lateFee));
  const had = existingRow ? Number(existingRow.late_fee) || 0 : 0;
  if (!fee && !had) return { ok: true };
  const patch: Record<string, any> = { late_fee: fee };
  if (!fee) patch.late_fee_from = null;
  else if (d.lateFeeFrom) patch.late_fee_from = String(d.lateFeeFrom).slice(0, 10);
  else if (existingRow && !had) patch.late_fee_from = fmtDate(today(), "yyyy-MM-dd");
  else if (!existingRow) patch.late_fee_from = null;
  const { error } = await db().from("loans").update(patch).eq("id", loanId);
  if (error) {
    return { ok: false, msg: /late_fee/i.test(error.message)
      ? "The loan was saved, but the late fee was not: run late-fee.sql in the Supabase SQL editor first, then set the late fee again."
      : error.message };
  }
  return { ok: true };
}

/**
 * Stores a loan's own monthly penalty %. Blank = no override (follows the company default in Settings).
 * Kept apart from the main save, like the late fee, so a database without penalty-rate.sql still saves
 * everything else. A form that has no such field (undefined) leaves the saved value alone.
 */
async function savePenaltyRate(loanId: number, d: any, existingRow: LoanRow | null) {
  if (d.penaltyRate === undefined) return { ok: true };
  const blank = d.penaltyRate === null || String(d.penaltyRate).trim() === "";
  const rate = blank ? null : Math.min(100, Math.max(0, round2(d.penaltyRate)));
  const had = existingRow ? ownPenaltyRate(existingRow) : null;
  if (rate === had) return { ok: true };
  const { error } = await db().from("loans").update({ penalty_rate: rate }).eq("id", loanId);
  if (error) {
    return { ok: false, msg: /penalty_rate/i.test(error.message)
      ? "The loan was saved, but the penalty rate was not: run penalty-rate.sql in the Supabase SQL editor first, then set it again."
      : error.message };
  }
  return { ok: true };
}

/**
 * Stores what the bank charges you for a loan (admin only). Separate from the main save, like the
 * late fee, so a database that has not had bank-cost.sql run yet still saves everything else.
 */
async function saveBankCost(loanId: number, d: any, existingRow: LoanRow | null) {
  // A form that has no bank-cost fields (editing a loan) leaves a saved bank cost alone.
  if (d.bankMonthly === undefined && d.bankFee === undefined && d.bankTerms === undefined) return { ok: true };
  const monthly = Math.max(0, round2(d.bankMonthly)), oneTime = Math.max(0, round2(d.bankFee));
  const terms = Math.max(0, parseInt(d.bankTerms, 10) || 0);
  const had = existingRow ? (Number(existingRow.bank_monthly) || 0) + (Number(existingRow.bank_fee) || 0) + (Number(existingRow.bank_terms) || 0) : 0;
  if (!monthly && !oneTime && !terms && !had) return { ok: true };
  const { error } = await db().from("loans").update({ bank_monthly: monthly, bank_fee: oneTime, bank_terms: terms || null }).eq("id", loanId);
  if (error) {
    return { ok: false, msg: /bank_(monthly|fee|terms)/i.test(error.message)
      ? "The loan was saved, but the bank cost was not: run bank-cost.sql in the Supabase SQL editor first, then enter it again."
      : error.message };
  }
  return { ok: true };
}

/** Saves only the bank cost; never touches the loan's terms, totals or what the borrower owes. */
async function setBankCost(rowIndex: number, monthly: number, fee: number, terms: number) {
  try {
    const loanRow = await loanWithBorrower(rowIndex);
    if (!loanRow) return { success: false, msg: "Loan not found." };
    const r = await saveBankCost(rowIndex, { bankMonthly: monthly, bankFee: fee, bankTerms: terms }, loanRow);
    if (!r.ok) return { success: false, msg: r.msg };
    const cfg = await getConfig();
    const banksById = await allBanksById();
    const fresh = await loanWithBorrower(rowIndex);
    if (!fresh) return { success: false, msg: "Loan not found." };
    const dd = diff(loanSnapshot(loanRow), loanSnapshot(fresh), ["bank_monthly", "bank_fee", "bank_terms"]);
    if (dd.changed.length) await audit({ action: "loan.bank_cost_change", entity: "loan", entityId: rowIndex, loanId: rowIndex, old: dd.old, neu: dd.neu });
    return { success: true, detail: await loanPayload(fresh, banksById, Number(cfg.PENALTY_RATE) || 0, { admin: true }) };
  } catch (e) { return { success: false, msg: e.message }; }
}

async function addNewBorrower(d: any) {
  try {
    const v = validateLoanInput(d, { needBorrower: true });
    if (!v.ok) return { success: false, msg: v.msg };
    if (termDaysOf(d) && !(await termDaysReady())) return { success: false, msg: TERM_DAYS_SQL_MSG };
    const email = norm(d.email);
    const { data: existing } = await db().from("borrowers").select("id").eq("email", email).maybeSingle();
    if (existing) return { success: false, msg: "That email already has a loan on file. Use \u201CAdd loan\u201D instead." };
    const { data: existingUser } = await db().from("users").select("id").eq("email", email).maybeSingle();
    if (existingUser) return { success: false, msg: "That email is already registered." };

    const { data: borrower, error: bErr } = await db().from("borrowers").insert({
      name: d.name, email: email, contact: d.contact || "", address: d.address || "",
      valid_id: d.idNum || "", cc_email: d.ccEmail || "",
    }).select().single();
    if (bErr) return { success: false, msg: bErr.message };

    const { bankId, dueDay } = await resolveBank(d.partner || d.bank);
    const { data: loan, error: lErr } = await db().from("loans").insert({
      borrower_id: borrower.id, ...loanFieldsFromForm(d, bankId, dueDay),
    }).select().single();
    if (lErr) return { success: false, msg: lErr.message };
    const td = await saveTermDays(loan.id, d, null);   // before anything is emailed, so the agreement shows the right due date
    if (!td.ok) return { success: false, msg: td.msg };
    const lf = await saveLateFee(loan.id, d, null);   // before the welcome email, so its agreement shows the fee
    const pr = await savePenaltyRate(loan.id, d, null);
    const bc = await saveBankCost(loan.id, d, null);
    const fresh = await loanWithBorrower(loan.id);
    await audit({ action: "loan.create", entity: "loan", entityId: loan.id, loanId: loan.id, neu: { borrower: { name: borrower.name, email }, loan: loanSnapshot(fresh || loan) }, reason: "New borrower" });

    // The borrower gets a login nobody knows the password of; the welcome email carries a one-time link to choose their own.
    await db().from("users").insert({ email: email, password_hash: randomUnusableHash(), role: "BORROWER" });

    let welcomed = "";
    try { welcomed = await sendWelcomeEmail(loan.id); } catch (e) { /* loan is saved either way */ }
    const emailed = /^\u2705/.test(welcomed);
    return { success: true, msg: "Borrower saved. " + (emailed ? "Welcome email with a set-password link sent." : "The welcome email did not go out \u2014 use Resend welcome on the loan page.") + (lf.ok ? "" : " " + lf.msg) + (pr.ok ? "" : " " + pr.msg) + (bc.ok ? "" : " " + bc.msg), rowIndex: loan.id, setupSent: emailed };
  } catch (e) { return { success: false, msg: e.message }; }
}

async function addLoanToExistingBorrower(d: any) {
  try {
    const v = validateLoanInput(d, { needBorrower: false });
    if (!v.ok) return { success: false, msg: v.msg };
    const { data: borrower } = await db().from("borrowers").select("id").eq("email", norm(d.email)).maybeSingle();
    if (!borrower) return { success: false, msg: "Borrower not found." };
    const { data: dupe } = await db().from("loans").select("id").eq("borrower_id", borrower.id).eq("loan_name", d.loanName || d.loanType).maybeSingle();
    if (dupe) return { success: false, msg: `This borrower already has a loan named \u201C${d.loanName || d.loanType}\u201D. Give the new one a different name.` };

    if (termDaysOf(d) && !(await termDaysReady())) return { success: false, msg: TERM_DAYS_SQL_MSG };
    const { bankId, dueDay } = await resolveBank(d.partner || d.bank);
    const { data: loan, error } = await db().from("loans").insert({
      borrower_id: borrower.id, ...loanFieldsFromForm(d, bankId, dueDay),
    }).select().single();
    if (error) return { success: false, msg: error.message };
    const tdr = await saveTermDays(loan.id, d, null);
    if (!tdr.ok) return { success: false, msg: tdr.msg };
    const lf = await saveLateFee(loan.id, d, null);   // before the notice, so the agreement it attaches shows the fee
    const pr = await savePenaltyRate(loan.id, d, null);
    const bc = await saveBankCost(loan.id, d, null);
    const fresh = await loanWithBorrower(loan.id);
    await audit({ action: "loan.create", entity: "loan", entityId: loan.id, loanId: loan.id, neu: { borrower: { email: norm(d.email) }, loan: loanSnapshot(fresh || loan) }, reason: "Added to existing borrower" });

    try { await sendNewLoanNotification(loan.id); } catch (e) { /* loan is saved either way */ }
    return { success: true, msg: "Loan added. Agreement emailed to the borrower." + (lf.ok ? "" : " " + lf.msg) + (pr.ok ? "" : " " + pr.msg) + (bc.ok ? "" : " " + bc.msg), rowIndex: loan.id };
  } catch (e) { return { success: false, msg: e.message }; }
}

/** The loan columns worth recording in the audit log (no joins, no timestamps). */
const LOAN_AUDIT_FIELDS = ["loan_name", "loan_type", "start_date", "principal", "terms", "monthly_rate", "processing_fee", "total_interest", "total_payable", "monthly_amort", "bank_id", "due_day", "term_days", "late_fee", "late_fee_from", "penalty_rate", "bank_monthly", "bank_fee", "bank_terms", "closed"];
const BORROWER_AUDIT_FIELDS = ["name", "email", "contact", "address", "valid_id", "cc_email"];
/** Terms that change what a borrower owes or when: changing any of them needs a written reason. */
const MONEY_TERM_FIELDS = ["principal", "terms", "term_days", "monthly_rate", "processing_fee", "penalty_rate", "late_fee", "late_fee_from", "start_date", "due_day"];
function loanSnapshot(row: any) {
  const o: Record<string, any> = {};
  for (const k of LOAN_AUDIT_FIELDS) if (row && row[k] !== undefined) o[k] = row[k];
  return o;
}
function borrowerSnapshot(row: any) {
  const o: Record<string, any> = {};
  for (const k of BORROWER_AUDIT_FIELDS) if (row && row[k] !== undefined) o[k] = row[k];
  return o;
}

async function updateBorrower(rowIndex: number, d: any) {
  try {
    const loanRow = await loanWithBorrower(rowIndex);
    if (!loanRow) return { success: false, msg: "Loan not found." };
    const v = validateLoanInput(d, { needBorrower: true });
    if (!v.ok) return { success: false, msg: v.msg };
    // What the borrower owes or when they owe it is changing: a written reason is required and goes in the audit log.
    const plan = diff(loanSnapshot(loanRow), { ...loanSnapshot(loanRow), ...loanFieldsFromForm(d, null, 0), bank_id: undefined, due_day: Number(d.dueDay) || loanRow.due_day,
      late_fee: d.lateFee === undefined ? loanRow.late_fee : Math.max(0, round2(d.lateFee)),
      penalty_rate: d.penaltyRate === undefined ? loanRow.penalty_rate : (String(d.penaltyRate).trim() === "" ? null : round2(d.penaltyRate)),
      ...(loanRow.term_days !== undefined || termDaysOf(d) ? { term_days: termDaysOf(d) || null } : {}) }, MONEY_TERM_FIELDS);
    const reason = String(d.reason || "").trim();
    if (plan.changed.length && reason.length < 5) return { success: false, msg: `Give a short reason for changing ${plan.changed.map((k) => k.replace(/_/g, " ")).join(", ")}.` };
    if (termDaysOf(d) && !(await termDaysReady())) return { success: false, msg: TERM_DAYS_SQL_MSG };
    const beforeBorrower = borrowerSnapshot(loanRow.borrowers);
    const { bankId, dueDay } = await resolveBank(d.partner || d.bank);

    const oldEmail = norm(loanRow.borrowers.email), newEmail = norm(d.email);
    if (newEmail && newEmail !== oldEmail) {
      const { data: clash } = await db().from("borrowers").select("id").eq("email", newEmail).maybeSingle();
      if (clash) return { success: false, msg: "Another borrower already uses that email." };
    }
    const { error: bErr } = await db().from("borrowers").update({
      name: d.name, email: newEmail || oldEmail, contact: d.contact || "", address: d.address || "",
      valid_id: d.idNum || "", cc_email: d.ccEmail || "",
    }).eq("id", loanRow.borrower_id);
    if (bErr) return { success: false, msg: bErr.message };
    // the portal login is keyed by email, so it has to move with it
    if (newEmail && newEmail !== oldEmail) await db().from("users").update({ email: newEmail }).eq("email", oldEmail);

    const { error: lErr } = await db().from("loans").update(loanFieldsFromForm(d, bankId, dueDay)).eq("id", rowIndex);
    if (lErr) return { success: false, msg: lErr.message };
    const tdu = await saveTermDays(rowIndex, d, loanRow);
    if (!tdu.ok) return { success: false, msg: tdu.msg };
    const lf = await saveLateFee(rowIndex, d, loanRow);
    if (!lf.ok) return { success: false, msg: lf.msg };
    const pr = await savePenaltyRate(rowIndex, d, loanRow);
    if (!pr.ok) return { success: false, msg: pr.msg };
    const bc = await saveBankCost(rowIndex, d, loanRow);
    if (!bc.ok) return { success: false, msg: bc.msg };
    const after = await loanWithBorrower(rowIndex);
    if (after) {
      const l = diff(loanSnapshot(loanRow), loanSnapshot(after)), b = diff(beforeBorrower, borrowerSnapshot(after.borrowers));
      if (l.changed.length || b.changed.length) {
        await audit({ action: l.changed.some((k) => MONEY_TERM_FIELDS.includes(k)) ? "loan.terms_change" : "loan.update", entity: "loan", entityId: rowIndex, loanId: rowIndex,
          old: { loan: l.old, borrower: b.old }, neu: { loan: l.neu, borrower: b.neu }, reason: reason || null });
      }
    }
    return { success: true };
  } catch (e) { return { success: false, msg: e.message }; }
}

/**
 * Removes a loan that was entered by mistake. A loan that has ANY payment on record (even a reversed one) can never be deleted:
 * its history is money records. Such a loan is closed or its payments reversed instead. Needs the admin's own password.
 */
async function deleteBorrower(rowIndex: number, confirmPassword?: string, reason?: string) {
  try {
    const loanRow = await loanWithBorrower(rowIndex);
    if (!loanRow) return { success: false, msg: "Loan not found." };
    const { data: pays } = await db().from("payments").select("id").eq("loan_id", rowIndex);
    if (pays && pays.length) return { success: false, msg: `This loan has ${pays.length} payment record${pays.length === 1 ? "" : "s"}, so it can't be deleted. Payment history is kept for good. If a payment was entered by mistake, reverse it on the Payments tab.` };
    const why = String(reason || "").trim();
    if (why.length < 5) return { success: false, msg: "Give a short reason for deleting this loan." };
    const bad = await reauthenticate(getContext().actor, confirmPassword);
    if (bad) return { success: false, msg: bad };
    const { error } = await db().from("loans").delete().eq("id", rowIndex);
    if (error) return { success: false, msg: error.message };
    await audit({ action: "loan.delete", entity: "loan", entityId: rowIndex, loanId: rowIndex, old: { borrower: borrowerSnapshot(loanRow.borrowers), loan: loanSnapshot(loanRow) }, reason: why });

    const { count } = await db().from("loans").select("id", { count: "exact", head: true }).eq("borrower_id", loanRow.borrower_id);
    if (!count) {
      const { data: borrower } = await db().from("borrowers").select("email").eq("id", loanRow.borrower_id).maybeSingle();
      await db().from("borrowers").delete().eq("id", loanRow.borrower_id);
      if (borrower) {
        const u = await userByEmail(borrower.email);
        if (u && u.role === "BORROWER") await db().from("users").delete().eq("id", u.id);
        await audit({ action: "borrower.delete", entity: "borrower", entityId: loanRow.borrower_id, old: borrowerSnapshot(loanRow.borrowers), reason: why });
      }
    }
    return { success: true };
  } catch (e) { return { success: false, msg: e.message }; }
}

/* ---------------- payments ---------------- */

/**
 * Did we already email this borrower a statement or due-date reminder on/after the date a payment was made?
 * If so, that email was worked out WITHOUT this payment and may wrongly say they are unpaid or overdue
 * (typical case: a payment is logged a few days late, after the monthly statement went out).
 */
async function staleEmailFor(loanId: number, paidDate: Date) {
  try {
    const dayStart = new Date(Date.UTC(paidDate.getFullYear(), paidDate.getMonth(), paidDate.getDate()) - 8 * 3600 * 1000); // Manila midnight
    const { data, error } = await db().from("email_log").select("email_type, created_at")
      .eq("loan_id", loanId).eq("status", "sent").in("email_type", ["statement", "reminder"])
      .gte("created_at", dayStart.toISOString()).order("created_at", { ascending: false }).limit(1);
    if (error || !data || !data.length) return null;
    const r: any = data[0];
    const at = new Date(r.created_at);
    return {
      type: String(r.email_type),
      date: fmtDate(at, "MM/dd/yyyy"),
      time: at.toLocaleTimeString("en-PH", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Manila" }),
    };
  } catch (e) { return null; }
}

/** Reads "MM/dd/yyyy" strictly (a date that doesn't exist, like 02/30/2026, is refused). Blank means today. */
function parsePayDate(txt: any): Date | null {
  const t = String(txt || "").trim();
  if (!t) return today();
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t);
  if (!m) return null;
  const mo = Number(m[1]), da = Number(m[2]), yr = Number(m[3]);
  const c = new Date(yr, mo - 1, da);
  if (c.getFullYear() !== yr || c.getMonth() !== mo - 1 || c.getDate() !== da) return null;
  return c;
}

async function recordPayment(rowIndex: number, paymentMonth: string, paymentAmount: number, paymentDate: string, receiptNo: string, paymentMethod: string) {
  try {
    const cfg = await getConfig();
    const loanRow = await loanWithBorrower(rowIndex);
    if (!loanRow) return { success: false, msg: "Loan not found." };

    // ---- checks the browser cannot be trusted to do ----
    const amount = round2(Number(paymentAmount));
    if (!Number.isFinite(amount) || amount <= 0) return { success: false, msg: "Enter an amount greater than 0." };
    if (amount > 100_000_000) return { success: false, msg: "That amount is too large." };
    paymentMonth = String(paymentMonth || "").trim();
    if (!paymentMonth || paymentMonth.length > 40) return { success: false, msg: "Choose the month this payment is for." };
    paymentMethod = String(paymentMethod || "").trim().slice(0, 40);
    receiptNo = String(receiptNo || "").trim();
    if (receiptNo.length > 60) return { success: false, msg: "The reference number is too long (60 characters at most)." };
    const paidDate = parsePayDate(paymentDate);
    if (!paidDate) return { success: false, msg: "Enter the payment date as MM/DD/YYYY, a real date." };
    if (paidDate.getTime() > today().getTime() + 24 * 3600 * 1000) return { success: false, msg: "The payment date can't be in the future." };
    paymentAmount = amount;

    // A waiver forgives penalties / late fees. It is saved like a payment (so it has a date and shows in the
    // history) but the engine treats it as NOT money: no cash received, no principal/interest/fee paid.
    const waiver = isWaiver({ method: paymentMethod, receiptNo });
    if (waiver) paymentMethod = "Fee/Interest Waiver";
    const receipt = receiptNo || `${waiver ? "WV" : "RC"}-${Date.now()}`;

    // ---- duplicates ----
    const { data: same } = await db().from("payments").select("*").eq("loan_id", rowIndex);
    const live = (same || []).filter(isActivePayment);
    if (receiptNo && live.some((p: any) => String(p.receipt_no || "").toLowerCase() === receiptNo.toLowerCase())) {
      return { success: false, msg: `Reference "${receiptNo}" is already recorded on this loan. Check the payment history, or use a different reference.` };
    }
    const iso = fmtDate(paidDate, "yyyy-MM-dd");
    // With no reference typed, an identical payment seconds ago is almost certainly a double click. (With a reference, the check above decides.)
    const recent = !receiptNo && live.find((p: any) => p.for_month === paymentMonth && Number(p.amount) === amount && String(p.paid_date).slice(0, 10) === iso && p.created_at && Date.now() - new Date(p.created_at).getTime() < 120000);
    if (recent) return { success: false, msg: "The same payment was just recorded a moment ago. Check the payment history before entering it again." };

    const row: Record<string, any> = {
      loan_id: rowIndex, for_month: paymentMonth, amount,
      paid_date: iso, receipt_no: receipt, method: paymentMethod || "Cash",
    };
    const who = getContext().actor;
    let ins = await db().from("payments").insert(who ? { ...row, received_by: who } : row).select().single();
    // before cashflow-phase3.sql there is no received_by column: record the payment anyway
    if (ins.error && who && /received_by/i.test(ins.error.message || "")) ins = await db().from("payments").insert(row).select().single();
    const { data: inserted, error } = ins;
    if (error) return { success: false, msg: /duplicate key|payments_receipt_unique/i.test(error.message) ? "That reference is already recorded on this loan." : error.message };
    await audit({ action: waiver ? "waiver.record" : "payment.record", entity: "payment", entityId: inserted && inserted.id, loanId: rowIndex,
      neu: { for_month: paymentMonth, amount, paid_date: iso, receipt_no: receipt, method: paymentMethod || "Cash", borrower: loanRow.borrowers.name, loan: loanRow.loan_name } });

    const banksById = await allBanksById();
    const penaltyRate = Number(cfg.PENALTY_RATE) || 0;
    const engineLoan = toEngineLoan(loanRow, banksById);
    const payments = await paymentsForLoan(rowIndex);
    const fig = liveLoanFigures(engineLoan, payments, penaltyRate);

    // The receipt is sent from here, on the server, deliberately: if this were
    // handed back to the client as a follow-up call, closing the tab in that
    // gap would leave the payment recorded with no receipt ever sent, silently.
    let receiptSent = true, mailMsg = "";
    try {
      const { sendMail } = (require("./mailer") as typeof import("./mailer"));
      const templates = (require("./email-templates") as typeof import("./email-templates"));
      const mail = templates.receiptEmail(loanCfg(cfg, loanRow), {
        name: loanRow.borrowers.name, loanName: loanRow.loan_name, amount: Number(paymentAmount),
        month: paymentMonth, dateStr: fmtDate(paidDate, "MM/dd/yyyy"), method: paymentMethod || "Cash",
        receiptNo: receipt, balance: fig.balance, paid: fig.paid,
        pct: fig.paid + fig.balance > 0 ? Math.round((fig.paid / (fig.paid + fig.balance)) * 100) : 100,
        next: fig.next, remaining: fig.remaining, applied: waiver ? null : appliedFor(fig, receipt, paymentAmount),
        waiver, waivedApplied: waiver ? waivedFor(fig, payments, receipt, paymentAmount).applied : null,
      });
      const res = await sendMail({
        to: loanRow.borrowers.email, cc: loanRow.borrowers.cc_email || undefined,
        subject: mail.subject, html: mail.html, fromName: cfg.COMPANY_NAME,
      });
      if (!res.success) { receiptSent = false; mailMsg = res.msg || ""; }
      await logEmail({ loanId: rowIndex, borrowerName: loanRow.borrowers.name, to: loanRow.borrowers.email, cc: loanRow.borrowers.cc_email, type: "receipt", subject: mail.subject, result: res, html: mail.html });
      await logDelivery({ kind: waiver ? "waiver" : "receipt", channel: "email", loanId: rowIndex, recipient: loanRow.borrowers.email, status: res.success ? "sent" : "failed",
        detail: res.success ? `${waiver ? "Waiver notice" : "Receipt"} ${receipt} emailed` : (res.msg || "send failed"), dedupeKey: inserted && inserted.id ? `receipt:${inserted.id}` : null });
    } catch (mailErr) { receiptSent = false; mailMsg = mailErr.message; }

    const wv = waiver ? waivedFor(fig, payments, receipt, paymentAmount) : null;
    if (waiver) {
      if (wv && wv.applied > 0) await notifyBorrower(loanRow.borrowers.email, {
        kind: "waiver", tag: `waiver-${receipt}`, title: "Charges waived",
        body: `${peso(wv.applied)} of penalties and late fees on ${loanRow.loan_name} were waived. This is not a payment.`,
      });
    } else {
      await notifyBorrower(loanRow.borrowers.email, {
        kind: "payment", tag: `payment-${receipt}`,
        title: fig.balance <= 0 ? "Your loan is fully paid" : "Payment received",
        body: `${peso(paymentAmount)} for ${paymentMonth} \u00B7 ${loanRow.loan_name}. ` + (fig.balance <= 0 ? "Thank you!" : `Remaining balance ${peso(fig.balance)}.`) + ` Receipt ${receipt}.`,
      });
    }
    const staleEmail = await staleEmailFor(rowIndex, paidDate);
    return {
      success: true, receiptNo: receipt, receiptSent, mailMsg, waiver, staleEmail, waived: wv ? wv.applied : 0, waivedUnused: wv ? wv.unused : 0,
      msg: waiver ? `Waiver recorded for ${loanRow.borrowers.name}.` : `Payment recorded for ${loanRow.borrowers.name}.`,
      status: fig.statusText, balance: fig.balance, totalPaid: fig.paid, remaining: fig.remaining,
      detail: await loanPayload(loanRow, banksById, penaltyRate, { admin: true }),
    };
  } catch (e) { return { success: false, msg: e.message }; }
}

/**
 * Reverses a payment or waiver that was entered by mistake. Nothing is deleted: the row stays, marked reversed with who/when/why,
 * and stops counting toward the balance, the schedule, statements and reports. Needs a reason and the admin's own password.
 */
async function reversePayment(paymentId: number, reason: string, confirmPassword?: string) {
  try {
    const why = String(reason || "").trim();
    if (why.length < 5) return { success: false, msg: "Give a short reason for reversing this payment." };
    const bad = await reauthenticate(getContext().actor, confirmPassword);
    if (bad) return { success: false, msg: bad };
    const { data: pay } = await db().from("payments").select("*").eq("id", Number(paymentId)).maybeSingle();
    if (!pay) return { success: false, msg: "Payment not found." };
    if (!isActivePayment(pay)) return { success: false, msg: "That payment was already reversed." };
    const loanRow = await loanWithBorrower(pay.loan_id);
    const actor = getContext().actor || "system";
    // Claim it with a conditional update so a double click can't reverse it twice.
    const { data: won, error } = await db().from("payments")
      .update({ status: "reversed", reversed_at: new Date().toISOString(), reversed_by: actor, reverse_reason: why.slice(0, 500) })
      .eq("id", pay.id).eq("status", "active").select("id");
    if (error) return { success: false, msg: /status|reversed/i.test(error.message) ? "Run integrity-phase2.sql in Supabase first, then try again." : error.message };
    if (!won || !won.length) return { success: false, msg: "That payment was already reversed." };
    await audit({ action: isWaiver({ method: pay.method, receiptNo: pay.receipt_no }) ? "waiver.reverse" : "payment.reverse", entity: "payment", entityId: pay.id, loanId: pay.loan_id,
      old: { for_month: pay.for_month, amount: Number(pay.amount), paid_date: pay.paid_date, receipt_no: pay.receipt_no, method: pay.method, status: "active" }, neu: { status: "reversed" }, reason: why });
    if (!loanRow) return { success: true };
    const cfg = await getConfig();
    const banksById = await allBanksById();
    return { success: true, detail: await loanPayload(loanRow, banksById, Number(cfg.PENALTY_RATE) || 0, { admin: true }) };
  } catch (e) { return { success: false, msg: e.message }; }
}

/** Re-sends the receipt for a payment already on record — never records again. */
/** How one payment was split between penalties/late fees and the loan itself (for its receipt). */
function appliedFor(fig: any, receiptNo: string, amount: number) {
  const list = (fig.money && fig.money.applied) || [];
  const a = list.find((x: any) => receiptNo && x.receiptNo === receiptNo) || list.find((x: any) => Math.abs(x.amount - Number(amount)) < 0.005 && x.toCharges > 0);
  return a && a.toCharges > 0 ? { toCharges: a.toCharges, toInstalments: a.toInstalments + (a.extra || 0) } : null;
}

/** How much of one waiver actually removed penalties / late fees (a waiver cannot forgive what was never charged). */
function waivedFor(fig: any, payments: any, receiptNo: string, amount: number) {
  const list = (fig.money && fig.money.waivers) || [];
  let idx = -1;
  for (let i = payments.length - 1; i >= 0; i--) { if (isWaiver(payments[i]) && payments[i].receiptNo === receiptNo) { idx = i; break; } }
  const w = list.find((x: any) => x.index === idx);
  return w ? { applied: w.applied, unused: w.unused } : { applied: 0, unused: Number(amount) || 0 };
}

async function sendPaymentReceipt(rowIndex: number, paymentMonth: string, paymentAmount: number, paymentDate: string, receiptNo: string, paymentMethod: string) {
  try {
    const { sendMail } = (require("./mailer") as typeof import("./mailer"));
    const templates = (require("./email-templates") as typeof import("./email-templates"));
    const cfg = await getConfig();
    const loanRow = await loanWithBorrower(rowIndex);
    if (!loanRow) return { success: false, msg: "Loan not found." };
    const banksById = await allBanksById();
    const payments = await paymentsForLoan(rowIndex);
    const fig = liveLoanFigures(toEngineLoan(loanRow, banksById), payments, Number(cfg.PENALTY_RATE) || 0);
    const mail = templates.receiptEmail(loanCfg(cfg, loanRow), {
      name: loanRow.borrowers.name, loanName: loanRow.loan_name, amount: Number(paymentAmount),
      month: paymentMonth, dateStr: paymentDate, method: paymentMethod || "Cash", receiptNo,
      balance: fig.balance, paid: fig.paid, pct: 100, next: fig.next, remaining: fig.remaining, applied: appliedFor(fig, receiptNo, paymentAmount),
      waiver: isWaiver({ method: paymentMethod, receiptNo }), waivedApplied: isWaiver({ method: paymentMethod, receiptNo }) ? waivedFor(fig, payments, receiptNo, paymentAmount).applied : null,
    });
    const res = await sendMail({ to: loanRow.borrowers.email, cc: loanRow.borrowers.cc_email || undefined, subject: mail.subject, html: mail.html, fromName: cfg.COMPANY_NAME });
    await logEmail({ loanId: rowIndex, borrowerName: loanRow.borrowers.name, to: loanRow.borrowers.email, cc: loanRow.borrowers.cc_email, type: "receipt", subject: mail.subject, result: res, html: mail.html });
    return res.success ? { success: true, msg: `Receipt sent to ${loanRow.borrowers.name}.` } : { success: false, msg: res.msg };
  } catch (e) { return { success: false, msg: e.message }; }
}

/* ---------------- billing schedule ---------------- */

const ROW_LABEL = {
  PAID: "\u2705 PAID", OVERDUE: "\u26A0\uFE0F OVERDUE", PARTIAL: "\uD83D\uDCC9 PARTIAL",
  PENDING: "\u23F3 PENDING", FOR_PAYMENT: "\uD83D\uDCB3 FOR PAYMENT", PAST_TERM: "\uD83D\uDC80 PAST TERM",
};
function rowLabel(code: string) { return (ROW_LABEL as Record<string, string>)[code] || code; }

async function getBillingSchedule(rowIndex: number) {
  try {
    const cfg = await getConfig();
    const loanRow = await loanWithBorrower(rowIndex);
    if (!loanRow) return { success: false, msg: "Loan not found." };
    const banksById = await allBanksById();
    const payments = await paymentsForLoan(rowIndex);
    const built = buildSchedule(toEngineLoan(loanRow, banksById), payments, Number(cfg.PENALTY_RATE) || 0);
    const schedule = built.schedule.map((r) => ({ ...r, status: rowLabel(r.status) }));
    return {
      success: true, borrowerName: loanRow.borrowers.name, email: loanRow.borrowers.email, loanName: loanRow.loan_name,
      totalPayable: Number(loanRow.total_payable), monthlyAmort: Number(loanRow.monthly_amort), monthlyAmort2: Number(loanRow.monthly_amort),
      terms: Number(loanRow.terms), schedule, arrears: owedToday(built.schedule), termsMismatch: built.termsMismatch, expectedPayable: built.expectedPayable, impliedAmort: built.impliedAmort,
    };
  } catch (e) { return { success: false, msg: e.message }; }
}
async function getBillingScheduleByEmail(email: string, loanName: string) {
  const { data: borrower } = await db().from("borrowers").select("id").eq("email", norm(email)).maybeSingle();
  if (!borrower) return { success: false, msg: "Loan not found." };
  const { data: loan } = await db().from("loans").select("id").eq("borrower_id", borrower.id).eq("loan_name", loanName).maybeSingle();
  if (!loan) return { success: false, msg: "Loan not found." };
  return getBillingSchedule(loan.id);
}

/* ---------------- documents (SOA / Agreement) ---------------- */

async function getDocumentHtml(rowIndex: number, type: string) {
  try {
    const { buildSoaHtml, buildAgreementHtml } = (require("./documents") as typeof import("./documents"));
    const cfg = await getConfig();
    const loanRow = await loanWithBorrower(rowIndex);
    if (!loanRow) return { success: false, msg: "Loan not found." };
    const banksById = await allBanksById();
    const payments = await paymentsForLoan(rowIndex);
    const built = buildSchedule(toEngineLoan(loanRow, banksById), payments, Number(cfg.PENALTY_RATE) || 0);
    const bank = loanRow.bank_id ? banksById.get(loanRow.bank_id) : null;

    if (type === "agreement") {
      return { success: true, filename: `Loan Agreement - ${loanRow.borrowers.name}.pdf`, html: buildAgreementHtml(loanCfg(cfg, loanRow), loanRow, bank) };
    }
    return { success: true, filename: `SOA - ${loanRow.borrowers.name}.pdf`, html: buildSoaHtml(loanCfg(cfg, loanRow), loanRow, bank, payments, built.schedule) };
  } catch (e) { return { success: false, msg: e.message }; }
}

/* ---------------- reports ---------------- */

async function getAdvancedReport() {
  try {
    const cfg = await getConfig();
    const penaltyRate = Number(cfg.PENALTY_RATE) || 0;
    const banksById = await allBanksById();
    const loans = await selectAll(() => db().from("loans").select("*, borrowers(*)"));
    const ids = (loans || []).map((l: any) => l.id);
    const paymentsMap = await paymentsForLoans(ids);
    const now = today(), thisMonth = now.getMonth(), thisYear = now.getFullYear();
    const shortM = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

    const perLoan = [];
    let totalReceivable = 0, target = 0, activeCount = 0;
    const trend: Record<string, any> = {}; const order: string[] = [];
    for (let t = 5; t >= 0; t--) {
      const mo = new Date(thisYear, thisMonth - t, 1);
      const k = `${mo.getFullYear()}-${mo.getMonth()}`;
      trend[k] = { label: `${shortM[mo.getMonth()]} ${String(mo.getFullYear()).slice(2)}`, amount: 0 };
      order.push(k);
    }
    let settled = 0, lastMonthSettled = 0, lastSettledToDate = 0, cashIn = 0;
    const lastKey = new Date(thisYear, thisMonth - 1, 1);
    const dayOfMonth = now.getDate();
    const daysInMonth = new Date(thisYear, thisMonth + 1, 0).getDate();
    const byBank: Record<string, any> = {};
    const future: Record<string, { amount: number; loans: number }> = {};   // real upcoming bills per calendar month, from each loan's own ledger
    const aging: { days30: any[]; days60: any[]; days90: any[] } = { days30: [], days60: [], days90: [] };
    let agingTotal = 0;
    const topPayers = [];
    const delinquents = [];
    // Income monitor: what was actually earned and collected, apart from the money that repays the loan.
    const income = { principal: 0, interest: 0, fee: 0, penaltiesCharged: 0, penaltiesPaid: 0, lateFeesCharged: 0, lateFeesPaid: 0, chargesOwed: 0, waived: 0, waivedUnused: 0 };
    const incomeLoans = [];
    const profit = { markup: 0, interestIncome: 0, feeIncome: 0, bankInterest: 0, bankFees: 0, loans: 0, missing: 0, expected: 0, extras: 0, bankTotal: 0, bankPaid: 0, collected: 0, netCash: 0, projectedNet: 0 };
    const profitLoans = [];
    const incomeByMonth: Record<string, any> = {};
    for (let t = 5; t >= 0; t--) {
      const mo = new Date(thisYear, thisMonth - t, 1);
      incomeByMonth[`${mo.getFullYear()}-${mo.getMonth()}`] = { label: `${shortM[mo.getMonth()]} ${String(mo.getFullYear()).slice(2)}`, interest: 0, charges: 0 };
    }

    for (const l of loans || []) {
      const engineLoan = toEngineLoan(l, banksById);
      const allPayments = paymentsMap.get(l.id) || [];
      const fig = liveLoanFigures(engineLoan, allPayments, penaltyRate);
      const payments = allPayments.filter((p: any) => !isWaiver(p));   // cash totals below: a waiver is not money received
      const bank = l.bank_id ? banksById.get(l.bank_id) : null;
      const closed = fig.status === "FULLY_PAID";
      totalReceivable += fig.balance;
      if (!closed) {
        target += Number(l.monthly_amort) || 0; activeCount++;
        for (const r of fig.built.schedule) {
          if (r.isPast || r.outstanding <= 0) continue;
          const k = `${r.dueDateObj.getFullYear()}-${r.dueDateObj.getMonth()}`;
          future[k] = future[k] || { amount: 0, loans: 0 };
          future[k].amount += r.outstanding; future[k].loans++;
        }
      }

      const bankName = bank?.name || "Unassigned";
      byBank[bankName] = byBank[bankName] || { bank: bankName, borrowers: 0, totalBalance: 0, totalAmort: 0, overdue: 0 };
      byBank[bankName].borrowers++;
      byBank[bankName].totalBalance += fig.balance;
      if (!closed) byBank[bankName].totalAmort += Number(l.monthly_amort) || 0;
      if (fig.arrears > 0) byBank[bankName].overdue++;

      const totalPaidForLoan = round2(payments.reduce((a: any, p: any) => a + p.amount, 0));
      if (totalPaidForLoan > 0) topPayers.push({ name: l.borrowers.name, totalPaid: totalPaidForLoan, payCount: payments.length });

      for (const p of payments) {
        if (!p.date) continue;
        const pd = day0(p.date);
        const tk = `${pd.getFullYear()}-${pd.getMonth()}`;
        if (trend[tk]) trend[tk].amount += p.amount;
        if (pd.getMonth() === thisMonth && pd.getFullYear() === thisYear) cashIn += p.amount;
        const mk = monthKeyFrom(p.month);
        if (mk) {
          if (mk.year === thisYear && mk.month === thisMonth) settled += p.amount;
          if (mk.year === lastKey.getFullYear() && mk.month === lastKey.getMonth()) {
            lastMonthSettled += p.amount;
            if (pd.getDate() <= dayOfMonth) lastSettledToDate += p.amount;
          }
        }
      }

      if (fig.arrears > 0) {
        const oldest = fig.built.schedule.find((r) => r.isPast && r.outstanding > 0);
        const daysLate = oldest ? Math.max(0, Math.ceil((now.getTime() - day0(oldest.dueDateObj).getTime()) / 86400000)) : 0;
        const entry = { name: l.borrowers.name, loan: l.loan_name, overdue: round2(fig.arrears), balance: fig.balance, contact: l.borrowers.contact || "", daysOverdue: daysLate };
        if (daysLate <= 30) aging.days30.push(entry); else if (daysLate <= 60) aging.days60.push(entry); else aging.days90.push(entry);
        agingTotal += fig.arrears;
        delinquents.push({ name: l.borrowers.name, email: l.borrowers.email, loan: l.loan_name, overdue: round2(fig.arrears), balance: fig.balance, contact: l.borrowers.contact || "", nextDue: fig.next ? fig.next.dueDate : "", status: fig.statusText, daysLate });
      }
      const mn = fig.money;
      income.principal += mn.principalPaid; income.interest += mn.interestPaid; income.fee += mn.feePaid;
      income.penaltiesCharged += mn.penaltiesCharged; income.penaltiesPaid += mn.penaltiesPaid;
      income.lateFeesCharged += mn.lateFeesCharged; income.lateFeesPaid += mn.lateFeesPaid; income.chargesOwed += mn.chargesOwed;
      income.waived += mn.waivedTotal; income.waivedUnused += mn.waivedUnused;
      for (const a of mn.applied) {
        if (!a.date) continue;
        const slot = incomeByMonth[`${a.date.getFullYear()}-${a.date.getMonth()}`];
        if (slot) { slot.charges += a.toCharges; slot.interest += a.toInstalments * mn.interestRatio; }
      }
      const pf = fig.profit;
      if (pf.hasBankCost) {
        profit.loans++; profit.markup += pf.interestMarkup; profit.interestIncome += pf.interestIncome; profit.feeIncome += pf.feeIncome; profit.bankInterest += pf.bankInterest; profit.bankFees += pf.bankFeeCharged; profit.expected += pf.expectedProfit; profit.extras += pf.extrasCollected; profit.bankTotal += pf.bankTotal;
        profit.bankPaid += pf.bankPaid; profit.collected += pf.collected; profit.netCash += pf.netCash; profit.projectedNet += pf.projectedNet;
        profitLoans.push({ name: l.borrowers.name, loan: l.loan_name, borrowerTotal: pf.borrowerTotal, bankTotal: pf.bankTotal, expectedProfit: pf.expectedProfit,
          extrasCollected: pf.extrasCollected, netCash: pf.netCash, projectedNet: pf.projectedNet });
      } else if (fig.status !== "FULLY_PAID") profit.missing++;
      if (mn.interestPaid > 0 || mn.penaltiesCharged > 0 || mn.lateFeesCharged > 0 || mn.waivedTotal > 0) {
        incomeLoans.push({ name: l.borrowers.name, loan: l.loan_name, interestPaid: mn.interestPaid,
          penaltiesPaid: mn.penaltiesPaid, penaltiesCharged: mn.penaltiesCharged,
          lateFeesPaid: mn.lateFeesPaid, lateFeesCharged: mn.lateFeesCharged, chargesOwed: mn.chargesOwed, waived: mn.waivedTotal });
      }
      perLoan.push({ name: l.borrowers.name, loan: l.loan_name, balance: fig.balance, amountPaid: fig.paid, status: fig.statusText, contact: l.borrowers.contact || "", nextDue: fig.next ? fig.next.dueDate : "" });
    }

    topPayers.sort((a, b) => b.totalPaid - a.totalPaid);
    delinquents.sort((a, b) => b.daysLate - a.daysLate);
    const bankBreakdown = Object.values(byBank).sort((a, b) => b.totalBalance - a.totalBalance);
    const projected = [1, 2, 3].map((m) => {
      const d = new Date(thisYear, thisMonth + m, 1);
      const slot = future[`${d.getFullYear()}-${d.getMonth()}`] || { amount: 0, loans: 0 };
      return { label: `${MONTHS[d.getMonth()]} ${d.getFullYear()}`, expected: round2(slot.amount), borrowers: slot.loans };
    });

    return {
      success: true,
      collectionRate: {
        month: `${MONTHS[thisMonth]} ${thisYear}`, collected: round2(settled), target: round2(target),
        rate: target > 0 ? Math.round((settled / target) * 100) : 0, cashIn: round2(cashIn),
        lastMonth: round2(lastMonthSettled), lastMonthToDate: round2(lastSettledToDate),
        dayOfMonth, daysInMonth, monthInProgress: dayOfMonth < daysInMonth,
        pace: lastSettledToDate > 0 ? Math.round(((settled - lastSettledToDate) / lastSettledToDate) * 100) : null,
        growth: lastMonthSettled > 0 ? Math.round(((settled - lastMonthSettled) / lastMonthSettled) * 100) : 0,
      },
      totalReceivable: round2(totalReceivable),
      trend: order.map((k) => trend[k]),
      aging, agingTotal: round2(agingTotal), bankBreakdown, projected,
      topPayers: topPayers.slice(0, 10), delinquents, allBorrowers: perLoan,
      profit: {
        loans: profit.loans, missing: profit.missing, expected: round2(profit.expected),
        markup: round2(profit.markup), interestIncome: round2(profit.interestIncome), feeIncome: round2(profit.feeIncome), bankInterest: round2(profit.bankInterest), bankFees: round2(profit.bankFees), extras: round2(profit.extras),
        bankTotal: round2(profit.bankTotal), bankPaid: round2(profit.bankPaid), collected: round2(profit.collected),
        netCash: round2(profit.netCash), projectedNet: round2(profit.projectedNet),
        list: profitLoans.sort((a, b) => b.projectedNet - a.projectedNet),
      },
      income: {
        interest: round2(income.interest), fee: round2(income.fee), principal: round2(income.principal),
        penaltiesCharged: round2(income.penaltiesCharged), penaltiesPaid: round2(income.penaltiesPaid),
        lateFeesCharged: round2(income.lateFeesCharged), lateFeesPaid: round2(income.lateFeesPaid),
        chargesPaid: round2(income.penaltiesPaid + income.lateFeesPaid), chargesOwed: round2(income.chargesOwed),
        waived: round2(income.waived), waivedUnused: round2(income.waivedUnused),
        byMonth: order.map((k) => ({ label: incomeByMonth[k].label, interest: round2(incomeByMonth[k].interest), charges: round2(incomeByMonth[k].charges) })),
        loans: incomeLoans.sort((a, b) => (b.penaltiesPaid + b.lateFeesPaid + b.chargesOwed) - (a.penaltiesPaid + a.lateFeesPaid + a.chargesOwed)),
      },
    };
  } catch (e) { return { success: false, msg: e.message }; }
}

async function getCollectionHistory() {
  try {
    const payments = (await selectAll(() => db().from("payments").select("*, loans(loan_name, borrowers(name))"))).sort(byPaidDate);
    const received: Record<string, any> = {}, billing: Record<string, any> = {}, methods: Record<string, any> = {}, years: Record<string, any> = {};
    let lifetime = 0, count = 0, first = null, last = null, unlabelled = 0, undated = 0;

    let waivedCount = 0, waivedTotal = 0;
    for (const p of (payments || []).filter(isActivePayment)) {
      const amount = Number(p.amount) || 0;
      if (!amount) continue;
      if (isWaiver({ method: p.method, receiptNo: p.receipt_no })) { waivedCount++; waivedTotal += amount; continue; }   // forgiven charges, not money received
      const when = p.paid_date ? new Date(p.paid_date) : null;
      lifetime += amount; count++;
      if (when) { if (!first || when < first) first = when; if (!last || when > last) last = when; }
      else undated++;

      const name = p.loans?.borrowers?.name || "\u2014", loanName = p.loans?.loan_name || "\u2014";
      const mk = monthKeyFrom(p.for_month);
      const payment = { name, email: "", loan: loanName, forMonth: p.for_month || "\u2014", amount,
        date: when ? fmtDate(when, "MM/dd/yyyy") : "", sortDate: when ? when.getTime() : 0,
        receiptNo: p.receipt_no || "", method: p.method || "Unrecorded" };

      function bucket(map: any, key: string, year: number, monthIndex: number, label: string) {
        if (!map[key]) map[key] = { key, year, monthIndex, label, total: 0, count: 0, payments: [] };
        map[key].total += amount; map[key].count++; map[key].payments.push(payment);
      }
      if (when) { bucket(received, `${when.getFullYear()}-${when.getMonth()}`, when.getFullYear(), when.getMonth(), `${MONTHS[when.getMonth()]} ${when.getFullYear()}`); years[when.getFullYear()] = (years[when.getFullYear()] || 0) + amount; }
      else bucket(received, "undated", 0, 0, "Date not recorded");

      if (mk) bucket(billing, mk.key, mk.year, mk.month, mk.label); else { unlabelled++; bucket(billing, "unknown", 0, 0, "No billing month recorded"); }

      const method = p.method || "Unrecorded";
      methods[method] = methods[method] || { method, total: 0, count: 0 };
      methods[method].total += amount; methods[method].count++;
    }
    function finish(map: any) {
      return (Object.values(map) as any[]).map((m: any) => { m.total = round2(m.total); m.payments.sort((a: any, b: any) => b.sortDate - a.sortDate); return m; })
        .sort((a: any, b: any) => (a.key < b.key ? 1 : -1));
    }
    const monthsOfHistory = first && last ? monthsBetween(last, first) + 1 : 1;
    const receivedList = finish(received);
    const best = receivedList.slice().sort((a: any, b: any) => b.total - a.total)[0] || null;

    return {
      success: true, lifetime: round2(lifetime), count, unlabelled, undated, waivedCount, waivedTotal: round2(waivedTotal),
      firstPayment: first ? fmtDate(first, "MMMM dd, yyyy") : "", lastPayment: last ? fmtDate(last, "MMMM dd, yyyy") : "",
      monthlyAverage: round2(lifetime / Math.max(1, monthsOfHistory)), activeMonths: Math.max(1, monthsOfHistory),
      bestMonth: best ? { label: best.label, total: best.total } : null,
      years: Object.keys(years).map((y) => ({ year: Number(y), total: round2(years[y]) })).sort((a, b) => b.year - a.year),
      received: receivedList, billing: finish(billing),
      methods: Object.values(methods).map((m) => ({ ...m, total: round2(m.total) })).sort((a, b) => b.total - a.total),
    };
  } catch (e) { return { success: false, msg: e.message }; }
}

/* ---------------- credit scores ---------------- */

async function getCreditScores() {
  try {
    const cfg = await getConfig();
    const penaltyRate = Number(cfg.PENALTY_RATE) || 0;
    const banksById = await allBanksById();
    const borrowers = await selectAll(() => db().from("borrowers").select("*, loans(*)"));
    // one query for every payment of every loan (was one query per loan)
    const allPayments = await paymentsForLoans((borrowers || []).flatMap((b: any) => (b.loans || []).map((l: any) => l.id)));
    const list = [];
    for (const b of borrowers || []) {
      const loans = (b.loans || []).map((l: any) => toEngineLoan(l, banksById));
      const paymentsByLoanId = new Map();
      for (const l of b.loans || []) paymentsByLoanId.set(l.id, allPayments.get(l.id) || []);
      const res = scoreBorrower(loans, paymentsByLoanId, penaltyRate);
      list.push({
        name: b.name, email: b.email, contact: b.contact || "", loans: (b.loans || []).length,
        scored: res.scored, thin: !!res.thin, stale: !!res.stale, monthsSinceLast: res.monthsSinceLast || 0,
        score: res.score || 0, grade: res.scored && !res.thin ? res.grade : "\u2014",
        label: !res.scored ? "No billed cycles yet" : (res.thin ? "Building history" : res.label),
        tone: res.scored && !res.thin ? res.tone : "",
        cycles: res.cycles || 0, arrears: round2(res.arrears || 0), avgDaysLate: res.avgDaysLate || 0,
        closedLoans: res.closedLoans || 0, trend: res.trend ? res.trend.direction : null, trendDelta: res.trend ? res.trend.delta : 0,
      });
    }
    const scored = list.filter((x) => x.scored && !x.thin);
    const average = scored.length ? Math.round(scored.reduce((a, x) => a + x.score, 0) / scored.length) : 0;
    const buckets: Record<string, number> = { A: 0, B: 0, C: 0, D: 0, E: 0 };
    scored.forEach((x) => { if (buckets[x.grade as string] != null) buckets[x.grade as string]++; });
    list.sort((a, b) => (a.scored !== b.scored ? (a.scored ? -1 : 1) : b.score - a.score));
    return { success: true, borrowers: list, average, scoredCount: scored.length, buckets };
  } catch (e) { return { success: false, msg: e.message }; }
}

async function loansAndPaymentsForEmail(email: string) {
  const { data: borrower } = await db().from("borrowers").select("*, loans(*)").eq("email", norm(email)).maybeSingle();
  if (!borrower) return null;
  const banksById = await allBanksById();
  const loans = (borrower.loans || []).map((l: any) => toEngineLoan(l, banksById));
  const paymentsByLoanId = new Map();
  for (const l of borrower.loans || []) paymentsByLoanId.set(l.id, await paymentsForLoan(l.id));
  return { borrower, loans, paymentsByLoanId };
}

async function getCreditScore(email: string) {
  try {
    if (!email) return { success: false, msg: "No email provided." };
    const cfg = await getConfig();
    const found = await loansAndPaymentsForEmail(email);
    if (!found) return { success: false, msg: "Borrower not found." };
    const res = scoreBorrower(found.loans, found.paymentsByLoanId, Number(cfg.PENALTY_RATE) || 0);
    return { success: true, name: found.borrower.name, email, loans: found.loans.length, ...res };
  } catch (e) { return { success: false, msg: e.message }; }
}

async function getLendingGuide(email: string) {
  try {
    if (!email) return { success: false, msg: "No email provided." };
    const cfg = await getConfig();
    const found = await loansAndPaymentsForEmail(email);
    if (!found) return { success: false, msg: "Borrower not found." };
    const g = lendingGuide(found.loans, found.paymentsByLoanId, Number(cfg.PENALTY_RATE) || 0);
    return { success: true, name: found.borrower.name, email, ...g };
  } catch (e) { return { success: false, msg: e.message }; }
}

const EMAIL_LOG_COLS = "id,loan_id,borrower_name,to_email,cc_email,email_type,subject,status,error_message,resend_id,created_at";
function emailLogEntry(r: any) {
  return {
    id: r.id, loanId: r.loan_id, borrowerName: r.borrower_name, to: r.to_email, cc: r.cc_email,
    type: r.email_type, subject: r.subject, status: r.status, error: r.error_message,
    resendId: r.resend_id, attachments: r.attachment_names || "",
    date: fmtDate(new Date(r.created_at), "MM/dd/yyyy"),
    time: new Date(r.created_at).toLocaleTimeString("en-PH", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Manila" }),
  };
}

/** The app's own record of every email sent, newest first -- reviewable without opening Resend.
 *  The (large) body is left out of the list; getEmailLogEntry() fetches it on demand. */
async function getEmailLog(limit: number) {
  try {
    const n = Number(limit) || 100;
    let res: any = await db().from("email_log").select(EMAIL_LOG_COLS + ",attachment_names").order("created_at", { ascending: false }).limit(n);
    if (res.error) res = await db().from("email_log").select(EMAIL_LOG_COLS).order("created_at", { ascending: false }).limit(n);
    if (res.error) throw new Error(res.error.message);
    return { success: true, entries: ((res.data || []) as any[]).map(emailLogEntry) as ReturnType<typeof emailLogEntry>[] };
  } catch (e) { return { success: false, msg: e.message }; }
}

/** One log row including the saved email body (null for emails sent before bodies were kept). */
async function getEmailLogEntry(id: any) {
  try {
    const { data, error } = await db().from("email_log").select("*").eq("id", Number(id)).maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return { success: false, msg: "Log entry not found." };
    return {
      success: true, entry: { ...emailLogEntry(data), html: data.body_html || "", bodyStored: !!data.body_html,
        bodySkipped: data.email_type === "reset_pin" || data.email_type === "reset_link" },
    };
  } catch (e) { return { success: false, msg: e.message }; }
}

/* ---------------- maintenance: loan data health ---------------- */

async function auditLoanTerms() {
  const { data: loans } = await db().from("loans").select("*, borrowers(name)");
  const found = [];
  for (const l of loans || []) {
    const payable = Number(l.total_payable) || 0, terms = Number(l.terms) || 0, fee = Number(l.processing_fee) || 0, amort = Number(l.monthly_amort) || 0;
    if (!payable || !terms) continue;
    const gap = round2(payable - (amort * terms + fee));
    if (Math.abs(gap) <= round2(terms * 1)) continue;
    const implied = round2((payable - fee) / terms);
    found.push({ row: l.id, name: l.borrowers.name, loan: l.loan_name, terms, payable, fee, stored: amort, implied });
  }
  const report = found.length ? `${found.length} loan(s) with an amortization that does not add up.` : "Every loan's amortization agrees with its terms and total payable.";
  return { success: true, count: found.length, loans: found, report };
}
async function fixLoanAmortizations() {
  const found = await auditLoanTerms();
  if (!found.count) return { success: true, fixed: 0, report: "Nothing to fix." };
  for (const L of found.loans) {
    await db().from("loans").update({ monthly_amort: L.implied }).eq("id", L.row);
    await audit({ action: "loan.amortization_fix", entity: "loan", entityId: L.row, loanId: L.row, old: { monthly_amort: L.stored }, neu: { monthly_amort: L.implied }, reason: "Amortization did not match total payable" });
  }
  return { success: true, fixed: found.loans.length, report: `Corrected ${found.loans.length} loan(s).` };
}

/* ---------------- emails ---------------- */

/** Sends the welcome email with the agreement and a fresh one-time link to set a password (earlier links stop working). */
async function sendWelcomeEmail(rowIndex: number) {
  try {
    const { sendMail } = (require("./mailer") as typeof import("./mailer"));
    const templates = (require("./email-templates") as typeof import("./email-templates"));
    const { renderAgreementPdf } = (require("./pdf-documents") as typeof import("./pdf-documents"));
    const cfg = await getConfig();
    const loanRow = await loanWithBorrower(rowIndex);
    if (!loanRow) return "\u274C Loan not found.";
    let link: string | null = null;
    const account = await userByEmail(loanRow.borrowers.email);
    if (account && account.role === "BORROWER" && account.active !== false) {
      const token = await issueLinkToken(account, "setup", SETUP_LINK_MINUTES);
      if (token) link = linkFor(cfg, token);
    }
    const html = templates.welcomeEmail(loanCfg(cfg, loanRow), { name: loanRow.borrowers.name, email: loanRow.borrowers.email, loanName: loanRow.loan_name, link, hours: SETUP_LINK_MINUTES / 60 });
    const banksById = await allBanksById();
    const bank = loanRow.bank_id ? banksById.get(loanRow.bank_id) : null;
    const pdf = await renderAgreementPdf(loanCfg(cfg, loanRow), loanRow, bank);
    const attachments = [{ filename: `Loan Agreement - ${loanRow.borrowers.name}.pdf`, content: pdf, contentType: "application/pdf" }];
    const res = await sendMail({ to: loanRow.borrowers.email, cc: loanRow.borrowers.cc_email || undefined, subject: html.subject, html: html.html, fromName: cfg.COMPANY_NAME, attachments });
    await logEmail({ loanId: rowIndex, borrowerName: loanRow.borrowers.name, to: loanRow.borrowers.email, cc: loanRow.borrowers.cc_email, type: "welcome", subject: html.subject, result: res, html: html.html, attachments });
    return res.success ? `\u2705 Welcome email sent to ${loanRow.borrowers.name}` : `\u274C ${res.msg}`;
  } catch (e) { return `\u274C ${e.message}`; }
}

async function sendNewLoanNotification(rowIndex: number) {
  try {
    const { sendMail } = (require("./mailer") as typeof import("./mailer"));
    const templates = (require("./email-templates") as typeof import("./email-templates"));
    const { renderAgreementPdf } = (require("./pdf-documents") as typeof import("./pdf-documents"));
    const cfg = await getConfig();
    const loanRow = await loanWithBorrower(rowIndex);
    if (!loanRow) return "\u274C Loan not found.";
    const banksById = await allBanksById();
    const payments = await paymentsForLoan(rowIndex);
    const built = buildSchedule(toEngineLoan(loanRow, banksById), payments, Number(cfg.PENALTY_RATE) || 0);
    const next = nextBillFrom(built);
    const html = templates.newLoanEmail(loanCfg(cfg, loanRow), {
      name: loanRow.borrowers.name, loanName: loanRow.loan_name, principal: loanRow.principal,
      monthlyRate: `${Number(loanRow.monthly_rate).toFixed(2)}%`, fee: loanRow.processing_fee,
      totalInterest: loanRow.total_interest, totalPayable: loanRow.total_payable, terms: loanRow.terms, termDays: Number(loanRow.term_days) || 0,
      monthlyAmort: loanRow.monthly_amort, dueDateStr: next ? next.dueDate : fmtDate(built.firstDue, "MMMM dd, yyyy"),
      lateFee: Number(loanRow.late_fee) || 0,
    });
    const bank = loanRow.bank_id ? banksById.get(loanRow.bank_id) : null;
    const pdf = await renderAgreementPdf(loanCfg(cfg, loanRow), loanRow, bank);
    const attachments = [{ filename: `Loan Agreement - ${loanRow.borrowers.name} - ${loanRow.loan_name}.pdf`, content: pdf, contentType: "application/pdf" }];
    const res = await sendMail({ to: loanRow.borrowers.email, cc: loanRow.borrowers.cc_email || undefined, subject: html.subject, html: html.html, fromName: cfg.COMPANY_NAME, attachments });
    await logEmail({ loanId: rowIndex, borrowerName: loanRow.borrowers.name, to: loanRow.borrowers.email, cc: loanRow.borrowers.cc_email, type: "new_loan", subject: html.subject, result: res, html: html.html, attachments });
    await notifyBorrower(loanRow.borrowers.email, {
      kind: "new_loan", tag: `new-loan-${rowIndex}`, title: "A new loan was added to your account",
      body: `${loanRow.loan_name} \u00B7 ${peso(loanRow.principal)} over ${loanRow.terms} months. ${peso(loanRow.monthly_amort)} a month, first due ${next ? next.dueDate : fmtDate(built.firstDue, "MMMM dd, yyyy")}.`,
    });
    return res.success ? `\u2705 Loan notice sent to ${loanRow.borrowers.name}` : `\u274C ${res.msg}`;
  } catch (e) { return `\u274C ${e.message}`; }
}

async function sendMonthlyStatement(rowIndex: number) {
  try {
    const { sendMail } = (require("./mailer") as typeof import("./mailer"));
    const templates = (require("./email-templates") as typeof import("./email-templates"));
    const { renderSoaPdf } = (require("./pdf-documents") as typeof import("./pdf-documents"));
    const cfg = await getConfig();
    const loanRow = await loanWithBorrower(rowIndex);
    if (!loanRow) return "\u274C Loan not found.";
    const banksById = await allBanksById();
    const payments = await paymentsForLoan(rowIndex);
    const built = buildSchedule(toEngineLoan(loanRow, banksById), payments, Number(cfg.PENALTY_RATE) || 0);
    const balance = balanceFrom(built.schedule);
    const paid = round2(built.schedule.reduce((a, r) => a + r.paid, 0));
    const next = nextBillFrom(built);
    const pct = paid + balance > 0 ? Math.min(100, Math.round((paid / (paid + balance)) * 100)) : 100;
    const monthLabel = fmtDate(new Date(), "MMMM yyyy");
    const html = templates.statementEmail(loanCfg(cfg, loanRow), {
      name: loanRow.borrowers.name, loanName: loanRow.loan_name, monthLabel, next, pct, balance, paid,
      monthlyAmort: loanRow.monthly_amort, remaining: balance <= 0 ? 0 : remainingFrom(built.schedule),
      recentPayments: payments.filter((p: any) => !isWaiver(p)).map((p: any) => ({ month: p.month, amount: p.amount, date: p.date ? fmtDate(p.date, "MM/dd/yyyy") : "" })),
    });
    // The email text promises an attached statement — it must actually be there.
    const bank = loanRow.bank_id ? banksById.get(loanRow.bank_id) : null;
    const pdf = await renderSoaPdf(loanCfg(cfg, loanRow), loanRow, bank, payments, built.schedule);
    const attachments = [{ filename: `SOA - ${loanRow.borrowers.name} - ${monthLabel}.pdf`, content: pdf, contentType: "application/pdf" }];
    const res = await sendMail({ to: loanRow.borrowers.email, cc: loanRow.borrowers.cc_email || undefined, subject: html.subject, html: html.html, fromName: cfg.COMPANY_NAME, attachments });
    await logEmail({ loanId: rowIndex, borrowerName: loanRow.borrowers.name, to: loanRow.borrowers.email, cc: loanRow.borrowers.cc_email, type: "statement", subject: html.subject, result: res, html: html.html, attachments });
    await notifyBorrower(loanRow.borrowers.email, {
      kind: "statement", tag: `statement-${rowIndex}`, title: "Your statement of account is ready",
      body: `${loanRow.loan_name} \u00B7 ${monthLabel}: balance ${peso(balance)}.` + (next ? ` Next payment ${peso(next.bill)} due ${next.dueDate}.` : ""),
    });
    return res.success ? `\u2705 Statement sent to ${loanRow.borrowers.name}` : `\u274C ${res.msg}`;
  } catch (e) { return `\u274C ${e.message}`; }
}

async function sendDueDateReminder(rowIndex: number) {
  try {
    const { sendMail } = (require("./mailer") as typeof import("./mailer"));
    const templates = (require("./email-templates") as typeof import("./email-templates"));
    const cfg = await getConfig();
    const loanRow = await loanWithBorrower(rowIndex);
    if (!loanRow) return "\u274C Loan not found.";
    const banksById = await allBanksById();
    const payments = await paymentsForLoan(rowIndex);
    const built = buildSchedule(toEngineLoan(loanRow, banksById), payments, Number(cfg.PENALTY_RATE) || 0);
    const balance = balanceFrom(built.schedule);
    // A settled ledger must never trigger a reminder quoting a stale amount —
    // the exact bug chased down with John A.'s "0.00 balance, 180.21 due"
    // receipt. Guard it here too, not just in nextBillFrom.
    if (balance <= 0) return `\u2705 ${loanRow.borrowers.name} has nothing due \u2014 reminder skipped.`;

    const next = nextBillFrom(built);
    // This cycle is already paid and only an overdue amount remains: that is billed with the
    // statement, so there is nothing new to remind about (and a "P0.00 due" email helps no one).
    if (next && next.bill <= 0 && next.overdueSeparate > 0) {
      return `\u2705 ${loanRow.borrowers.name}: this month is paid; the overdue is billed with the statement on ${next.mergesOn} \u2014 reminder skipped.`;
    }
    const amount = next ? next.bill : Number(loanRow.monthly_amort);
    const dueStr = next ? next.dueDate : fmtDate(built.firstDue, "MMMM dd, yyyy");
    const days = next ? Math.ceil((day0(new Date(next.dueDateObj)).getTime() - today().getTime()) / 86400000) : 0;
    const html = templates.reminderEmail(loanCfg(cfg, loanRow), {
      name: loanRow.borrowers.name, loanName: loanRow.loan_name, amount, dueStr, days, balance,
      remaining: remainingFrom(built.schedule), hasCarry: !!next?.hasCarry, carryAmount: next?.carryAmount || 0,
      lateFee: Number(loanRow.late_fee) || 0, overdueSeparate: next?.overdueSeparate || 0, mergesOn: next?.mergesOn || "",
    });
    // the borrower can turn reminder emails off in their portal; the phone notification follows its own switch
    const prefs = await prefsFor(loanRow.borrowers.email);
    let res: { success: boolean; msg?: string; id?: string } | null = null;
    if (prefs.email_reminders) {
      res = await sendMail({ to: loanRow.borrowers.email, cc: loanRow.borrowers.cc_email || undefined, subject: html.subject, html: html.html, fromName: cfg.COMPANY_NAME });
      await logEmail({ loanId: rowIndex, borrowerName: loanRow.borrowers.name, to: loanRow.borrowers.email, cc: loanRow.borrowers.cc_email, type: "reminder", subject: html.subject, result: res, html: html.html });
    }
    const pushed = await notifyBorrower(loanRow.borrowers.email, {
      kind: "reminder", tag: `reminder-${rowIndex}`,
      title: days < 0 ? "Payment overdue" : days === 0 ? "Payment due today" : days === 1 ? "Payment due tomorrow" : `Payment due in ${days} days`,
      body: `${loanRow.loan_name}: ${peso(amount)} ${days < 0 ? "was due" : "due"} ${dueStr}.`,
    });
    if (!res) return pushed.sent ? `\u2705 ${loanRow.borrowers.name} turned off reminder emails \u2014 phone notification sent.` : `\u2705 ${loanRow.borrowers.name} turned off reminder emails \u2014 reminder skipped.`;
    return res.success ? `\u2705 Reminder sent to ${loanRow.borrowers.name}` : `\u274C ${res.msg}`;
  } catch (e) { return `\u274C ${e.message}`; }
}

/* ---------------- announcements (to many borrowers at once) ---------------- */

/**
 * Who an announcement goes to, one entry per email address:
 *   active   - borrowers who still owe something (default)
 *   overdue  - only borrowers with an amount overdue right now (their overdue loans only)
 *   everyone - every borrower on file, including those fully paid up
 */
async function borrowerAudience(kind: string) {
  const byEmail = new Map();
  for (const { row, fig } of await allLoansLive()) {
    const include = kind === "everyone" ? true : kind === "overdue" ? fig.arrears > 0 : fig.balance > 0;
    if (!include) continue;
    const key = norm(row.borrowers.email);
    if (!key) continue;
    const e = byEmail.get(key) || { email: row.borrowers.email, cc: row.borrowers.cc_email || "", name: row.borrowers.name, loans: [], loanIds: [] };
    e.loans.push(row.loan_name); e.loanIds.push(row.id);
    byEmail.set(key, e);
  }
  return [...byEmail.values()];
}
const lateFeeAudience = () => borrowerAudience("active");
const AUDIENCE_KINDS = ["active", "overdue", "everyone"];

/**
 * Sends one email per recipient, logging each. Safe to run again: anyone who already received an
 * announcement with this exact subject is skipped (unless resendAll). Paces itself for Resend's
 * ~2 requests/second and stops before the serverless time limit, reporting how many are left.
 */
async function broadcast({ audience, build, resendAll, push, optOut }: { audience: any[]; build: (e: any) => { subject: string; html: string }; resendAll?: boolean; push?: (e: any) => PushPayload; optOut?: PrefKey }) {
  const { sendMail } = (require("./mailer") as typeof import("./mailer"));
  const cfg = await getConfig();
  const subject = build(audience[0]).subject;
  const done = new Set();
  if (!resendAll) {
    const { data: already } = await db().from("email_log").select("to_email").eq("email_type", "announcement").eq("subject", subject).eq("status", "sent");
    for (const r of already || []) done.add(norm(r.to_email));
  }
  const delay = Number(process.env.NOTICE_SEND_DELAY_MS ?? 550);
  const started = Date.now();
  let sent = 0, skipped = 0, left = 0, optedOut = 0;
  const failures = [];
  for (const e of audience) {
    if (done.has(norm(e.email))) { skipped++; continue; }
    if (optOut && !(await prefsFor(e.email))[optOut]) { optedOut++; continue; }
    if (Date.now() - started > 45000) { left++; continue; }
    if (sent + failures.length > 0 && delay > 0) await new Promise((r) => setTimeout(r, delay));
    const mail = build(e);
    const res = await sendMail({ to: e.email, cc: e.cc || undefined, subject: mail.subject, html: mail.html, fromName: cfg.COMPANY_NAME });
    await logEmail({ loanId: e.loanIds[0], borrowerName: e.name, to: e.email, cc: e.cc, type: "announcement", subject: mail.subject, result: res, html: mail.html });
    if (push) await notifyBorrower(e.email, push(e));
    if (res.success) sent++; else failures.push({ name: e.name, msg: res.msg });
  }
  return { total: audience.length, sent, skipped, optedOut, failed: failures.length, remaining: left, failures };
}

/** One test email to a single address; logged, but never touches borrowers or loans. */
async function sendTestAnnouncement(to: any, mail: any) {
  const { sendMail } = (require("./mailer") as typeof import("./mailer"));
  const cfg = await getConfig();
  const addr = String(to).trim();
  const res = await sendMail({ to: addr, subject: "[TEST] " + mail.subject, html: mail.html, fromName: cfg.COMPANY_NAME });
  await logEmail({ borrowerName: "TEST", to: addr, type: "announcement", subject: "[TEST] " + mail.subject, result: res, html: mail.html });
  return res.success ? { success: true, test: true, msg: `Test sent to ${addr}.` } : { success: false, msg: res.msg };
}

/* ----- general announcement: the admin writes the subject and message ----- */

function parseAnnouncement(d: any) {
  const subject = String((d && d.subject) || "").trim();
  const message = String((d && d.message) || "").trim();
  const kind = AUDIENCE_KINDS.includes(d && d.audience) ? d.audience : "active";
  if (!subject) return { error: "Write a subject." };
  if (subject.length > 150) return { error: "Keep the subject under 150 characters." };
  if (!message) return { error: "Write the message." };
  if (message.length > 5000) return { error: "Keep the message under 5,000 characters." };
  const image = String((d && d.image) || "").trim();
  if (image && (image.length > 500 || !(/^https:\/\/[^\s"'<>]+$/.test(image) || (/^\/(?!\/)[A-Za-z0-9_\-./]+$/.test(image) && !image.includes(".."))))) {
    return { error: "The picture link must start with https:// (or be a path like /announcements/notifications-bell.png)." };
  }
  return { subject, message, kind, button: d.button !== false, resendAll: !!d.resendAll, image };
}
const SAMPLE_RECIPIENT = { name: "Juan Dela Cruz", loans: ["Credit-To-Cash (20K)"], loanIds: [] };

async function getAnnouncementAudience(kind: string) {
  try {
    const aud = await borrowerAudience(AUDIENCE_KINDS.includes(kind) ? kind : "active");
    return { success: true, borrowers: aud.length, loans: aud.reduce((a, e) => a + e.loans.length, 0) };
  } catch (e) { return { success: false, msg: e.message }; }
}

async function previewAnnouncement(d: any) {
  try {
    const p = parseAnnouncement(d);
    if (p.error) return { success: false, msg: p.error };
    const cfg = await getConfig();
    const sample = (await borrowerAudience(p.kind))[0] || SAMPLE_RECIPIENT;
    const mail = (require("./email-templates") as typeof import("./email-templates")).announcementEmail(cfg, { name: sample.name, loans: sample.loans, subject: p.subject!, message: p.message!, button: p.button, image: p.image });
    return { success: true, subject: mail.subject, html: mail.html };
  } catch (e) { return { success: false, msg: e.message }; }
}

async function sendAnnouncement(d: any) {
  try {
    const p = parseAnnouncement(d);
    if (p.error) return { success: false, msg: p.error };
    const cfg = await getConfig();
    const tpl = (require("./email-templates") as typeof import("./email-templates"));
    const build = (e: any) => tpl.announcementEmail(cfg, { name: e.name, loans: e.loans, subject: p.subject!, message: p.message!, button: p.button, image: p.image });
    if (d.testTo) return await sendTestAnnouncement(d.testTo, build((await borrowerAudience(p.kind))[0] || SAMPLE_RECIPIENT));
    const audience = await borrowerAudience(p.kind);
    if (!audience.length) return { success: false, msg: "Nobody matches that audience right now." };
    const flat = p.message!.replace(/\s+/g, " ").trim();
    const push = () => ({ kind: "announcement" as const, tag: "announcement", title: p.subject!, body: flat.length > 160 ? flat.slice(0, 157) + "\u2026" : flat });
    return { success: true, ...(await broadcast({ audience, build, resendAll: p.resendAll, push, optOut: "email_announcements" })) };
  } catch (e) { return { success: false, msg: e.message }; }
}

/* ----- late payment fee announcement ----- */

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
function parseNoticeInput(d: any) {
  const amount = round2(d && d.amount);
  if (!(amount > 0)) return { error: "Enter the late payment fee amount (more than 0)." };
  const iso = String((d && d.effectiveDate) || "");
  if (!ISO_DATE.test(iso) || isNaN(new Date(iso).getTime())) return { error: "Choose the date the late fee starts." };
  if (iso < fmtDate(today(), "yyyy-MM-dd")) return { error: "The start date cannot be in the past." };
  return { amount, iso, effectiveStr: fmtDate(new Date(iso + "T00:00:00"), "MMMM dd, yyyy") };
}

async function getLateFeeNoticeInfo() {
  try {
    const cfg = await getConfig();
    const aud = await lateFeeAudience();
    return { success: true, borrowers: aud.length, loans: aud.reduce((a, e) => a + e.loans.length, 0), defaultAmount: Number(cfg.LATE_FEE_DEFAULT) || 0 };
  } catch (e) { return { success: false, msg: e.message }; }
}

async function previewLateFeeNotice(d: any) {
  try {
    const p = parseNoticeInput(d);
    if (p.error) return { success: false, msg: p.error };
    const cfg = await getConfig();
    const sample = (await lateFeeAudience())[0] || SAMPLE_RECIPIENT;
    const mail = (require("./email-templates") as typeof import("./email-templates")).lateFeeNoticeEmail(cfg, { name: sample.name, loans: sample.loans, amount: p.amount!, effectiveStr: p.effectiveStr! });
    return { success: true, subject: mail.subject, html: mail.html };
  } catch (e) { return { success: false, msg: e.message }; }
}

/**
 * Sends the late-fee announcement and (optionally) switches the fee on for every loan that still has a
 * balance, from the announced start date. With `testTo` it only sends one sample email and changes nothing.
 */
async function sendLateFeeNotice(d: any) {
  try {
    const p = parseNoticeInput(d);
    if (p.error) return { success: false, msg: p.error };
    const cfg = await getConfig();
    const tpl = (require("./email-templates") as typeof import("./email-templates"));
    const audience = await lateFeeAudience();
    const build = (e: any) => tpl.lateFeeNoticeEmail(cfg, { name: e.name, loans: e.loans, amount: p.amount!, effectiveStr: p.effectiveStr! });

    if (d.testTo) return await sendTestAnnouncement(d.testTo, build(audience[0] || SAMPLE_RECIPIENT));
    if (!audience.length) return { success: false, msg: "No borrower has an active loan right now." };

    let applied = null;
    if (d.applyToLoans) {
      const ids = audience.flatMap((e) => e.loanIds);
      for (const id of ids) {
        const { error } = await db().from("loans").update({ late_fee: p.amount, late_fee_from: p.iso }).eq("id", id);
        if (error) {
          return { success: false, msg: /late_fee/i.test(error.message)
            ? "Run late-fee.sql in the Supabase SQL editor first, then send the announcement again. Nothing was sent."
            : error.message };
        }
      }
      await saveConfig({ LATE_FEE_DEFAULT: String(p.amount) });   // new loans start with the same fee
      applied = ids.length;
    }
    const push = () => ({ kind: "announcement" as const, tag: "late-fee-notice", title: "Late payment fee notice", body: `A ${peso(p.amount)} late payment fee applies from ${p.effectiveStr}. Please read the email we sent you.` });
    return { success: true, ...(await broadcast({ audience, build, push })), appliedToLoans: applied };
  } catch (e) { return { success: false, msg: e.message }; }
}

/* ---------------- push notifications (borrower portal) ---------------- */

/** Whether push is set up on the server, the key the browser needs, and whether this device is already on. */
async function getPushStatus(email: string, endpoint?: string) {
  try {
    if (!pushConfigured()) return { success: true, configured: false, publicKey: "", devices: 0, thisDevice: false, problem: "" };
    const st = await subscriptionState(email, endpoint);
    return { success: true, configured: true, publicKey: vapidPublicKey(), devices: st.devices, thisDevice: st.thisDevice, problem: st.ok ? "" : (st.msg || "") };
  } catch (e) { return { success: false, msg: e.message }; }
}

async function savePushSubscription(email: string, subscription: any, userAgent?: string) {
  try {
    if (!pushConfigured()) return { success: false, msg: "Notifications are not switched on for this site yet." };
    const r = await saveSubscription(email, subscription, userAgent);
    return r.ok ? { success: true, msg: "Notifications are on for this device." } : { success: false, msg: r.msg };
  } catch (e) { return { success: false, msg: e.message }; }
}

async function removePushSubscription(email: string, endpoint: string) {
  try {
    const r = await removeSubscription(email, endpoint);
    return r.ok ? { success: true, msg: "Notifications are off for this device." } : { success: false, msg: r.msg };
  } catch (e) { return { success: false, msg: e.message }; }
}

/** A sample notification to the caller's own devices, so they can see it works. */
async function sendTestPush(email: string) {
  try {
    if (!pushConfigured()) return { success: false, msg: "Notifications are not switched on for this site yet." };
    const r = await notifyBorrower(email, { kind: "test", tag: "test", title: "Notifications are on", body: "You will get a message like this for statements, due dates, payments and new loans." });
    if (!r.sent) return { success: false, msg: "No device received it. Turn notifications on for this device first." };
    return { success: true, sent: r.sent, msg: `Sent to ${r.sent} device${r.sent === 1 ? "" : "s"}.` };
  } catch (e) { return { success: false, msg: e.message }; }
}

/* ---------------- scheduled jobs (called by /api/cron) ---------------- */

/** Loads every loan with its live ledger, once, for the batch jobs. */
async function allLoansLive() {
  const cfg = await getConfig();
  const penaltyRate = Number(cfg.PENALTY_RATE) || 0;
  const banksById = await allBanksById();
  const loans = await selectAll(() => db().from("loans").select("*, borrowers(*)"));
  const paymentsMap = await paymentsForLoans((loans || []).map((l: any) => l.id));
  return (loans || []).map((l: any) => ({
    row: l, fig: liveLoanFigures(toEngineLoan(l, banksById), paymentsMap.get(l.id) || [], penaltyRate),
  }));
}

/** Reminders for anything due within 3 days. Settled loans are never touched. */
/**
 * Loan ids that already received a successfully-sent email of this type since
 * midnight in Manila. The scheduled job uses it so that a second run on the same
 * day -- Vercel's Run button, a retry, or the scheduled run landing after a manual
 * one -- never sends a borrower the same reminder twice. If the log can't be read
 * it returns an empty set: better to send than to silently skip.
 *
 * today() carries Manila's calendar date as UTC fields, so Manila midnight is that
 * date at 00:00 UTC minus the UTC+8 offset (the Philippines has no daylight saving).
 */
async function loanIdsEmailedToday(type: string) {
  try {
    const t = today();
    const manilaMidnight = new Date(Date.UTC(t.getFullYear(), t.getMonth(), t.getDate()) - 8 * 3600 * 1000);
    const { data, error } = await db().from("email_log").select("loan_id")
      .eq("email_type", type).eq("status", "sent").gte("created_at", manilaMidnight.toISOString());
    if (error) return new Set();
    return new Set((data || []).map((r: any) => r.loan_id).filter(Boolean));
  } catch (e) { return new Set(); }
}

/** How a send function's message maps to the delivery log. */
const outcome = (msg: string): "sent" | "failed" | "skipped" => (/^\u274C/.test(msg) ? "failed" : /skipped/i.test(msg) ? "skipped" : "sent");

async function runDueReminders(opts: any) {
  const cfg = await getConfig();
  if (String(cfg.NOTIFY_REMINDERS) === "off") return [{ loan: null, result: "Scheduled reminders are switched off in Settings \u2192 Notifications." }];
  const days = reminderDays(cfg);
  const dedupe = !!(opts && opts.skipAlreadySentToday);
  const done = dedupe ? await loanIdsEmailedToday("reminder") : new Set();
  const results = [];
  for (const { row, fig } of await allLoansLive()) {
    if (fig.balance <= 0 || !fig.next) continue;
    const left = Math.ceil((day0(new Date(fig.next.dueDateObj)).getTime() - today().getTime()) / 86400000);
    if (!days.includes(left)) continue;
    // one reminder per loan, per due date, per "days before": never twice, even if the job runs twice at the same moment
    const key = `reminder:${row.id}:${fmtDate(day0(new Date(fig.next.dueDateObj)), "yyyy-MM-dd")}:${left}`;
    let claim: { ok: boolean; id: number | null } = { ok: true, id: null };
    if (dedupe) {
      claim = await claimDelivery(key, { kind: "reminder", channel: "email", loanId: row.id, recipient: row.borrowers.email });
      if (!claim.ok) { results.push({ loan: row.id, result: "Skipped \u2014 this reminder was already sent." }); continue; }
      if (claim.id === null && done.has(row.id)) { results.push({ loan: row.id, result: "Skipped \u2014 already reminded today." }); continue; }
    }
    const msg = await sendDueDateReminder(row.id);
    await finishDelivery(claim.id, outcome(msg), msg);
    results.push({ loan: row.id, result: msg });
  }
  return results;
}
async function runMonthlyStatements(opts: any) {
  const cfg = await getConfig();
  if (String(cfg.NOTIFY_STATEMENTS) === "off") return [{ loan: null, result: "Scheduled statements are switched off in Settings \u2192 Notifications." }];
  const dedupe = !!(opts && opts.skipAlreadySentToday);
  const done = dedupe ? await loanIdsEmailedToday("statement") : new Set();
  const { data: banks } = await db().from("banks").select("id, statement_day");
  const dayByBank = new Map((banks || []).map((b: any) => [b.id, b.statement_day]));
  const todayDay = today().getDate();
  const results = [];
  for (const { row, fig } of await allLoansLive()) {
    if (fig.balance <= 0 || !row.bank_id) continue;
    if (dayByBank.get(row.bank_id) !== todayDay) continue;
    const key = `statement:${row.id}:${fmtDate(today(), "yyyy-MM")}`;   // one statement per loan per month
    let claim: { ok: boolean; id: number | null } = { ok: true, id: null };
    if (dedupe) {
      claim = await claimDelivery(key, { kind: "statement", channel: "email", loanId: row.id, recipient: row.borrowers.email });
      if (!claim.ok) { results.push({ loan: row.id, result: "Skipped \u2014 this month's statement was already sent." }); continue; }
      if (claim.id === null && done.has(row.id)) { results.push({ loan: row.id, result: "Skipped \u2014 statement already sent today." }); continue; }
    }
    const msg = await sendMonthlyStatement(row.id);
    await finishDelivery(claim.id, outcome(msg), msg);
    results.push({ loan: row.id, result: msg });
  }
  return results;
}

export {
  getConfig, saveConfig, resetConfigToDefaults,
  setBankCost, getBankList, addBankEntry, updateBankEntry, deleteBankEntry,
  validateLogin, changeUserPassword, resetPasswordToDefault, completePasswordReset, auditWeakPasswords, resetWeakPasswords, getUsersList, updateUserAdmin, getSecurityStatus,
  getAdminBorrowerList, getAdminBorrowerDetail, getBorrowerData, getBorrowerPersonalDetails, getPortalInfo,
  addNewBorrower, addLoanToExistingBorrower, updateBorrower, deleteBorrower,
  recordPayment, sendPaymentReceipt,
  getBillingSchedule, getBillingScheduleByEmail, getDocumentHtml,
  getAdvancedReport, getCollectionHistory,
  getCreditScores, getCreditScore, getLendingGuide,
  auditLoanTerms, fixLoanAmortizations, getEmailLog, getEmailLogEntry,
  sendWelcomeEmail, sendNewLoanNotification, sendMonthlyStatement, sendDueDateReminder,
  runDueReminders, runMonthlyStatements,
  getPushStatus, savePushSubscription, removePushSubscription, sendTestPush,
  getProfileRequests, submitProfileRequest, cancelProfileRequest, listProfileRequests, countProfileRequests, decideProfileRequest,
  reversePayment, getAuditLog,
  getCollectionsDashboard, getCashFlow, addCashEntry, updateCashEntry, voidCashEntry, exportReport, getExportList,
  getNotificationPrefs, saveNotificationPrefs, getDeliveryLog, getMyDocument,
  submitPaymentProof, getMyPaymentSubmissions, cancelPaymentSubmission, listPaymentSubmissions, countPaymentSubmissions, getSubmissionImage,
  addUnappliedPayment, applyPaymentSubmission, rejectPaymentSubmission, getCreditAnalytics,
  getLateFeeNoticeInfo, previewLateFeeNotice, sendLateFeeNotice,
  getAnnouncementAudience, previewAnnouncement, sendAnnouncement,
};

/* Types for the front-end (erased at build time, so nothing here becomes callable over RPC). */
export type LoanDetail = Awaited<ReturnType<typeof loanPayload>>;
