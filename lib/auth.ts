/**
 * Session handling.
 *
 * The old Apps Script version had NO real server-side authorization: any
 * function exposed to the client (including deleteBorrower, addNewBorrower,
 * saveConfig — anything) could be called by whoever loaded the public web
 * app URL, because google.script.run calls aren't checked against a role on
 * the server. The UI simply hid the buttons. This migration is the moment to
 * close that: every mutating or admin-only RPC now checks a signed session
 * cookie server-side, not just what the browser chooses to show.
 *
 * Sessions are revocable. The cookie is a signed token that carries the account's `session_version`;
 * every request compares it with the database. Changing a password, changing a role/email, or
 * deactivating an account bumps the version, so every older cookie stops working at once. A removed,
 * deactivated or re-roled account is signed out on its next request too.
 */
import bcrypt from "bcryptjs";
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { db } from "./supabase";

const COOKIE_NAME = "rc_session";
const BORROWER_TTL = 60 * 60 * 24 * 7;  // 7 days
const ADMIN_TTL = 60 * 60 * 8;          // 8 hours: an admin session is a much bigger prize

const ttlFor = (role: string) => (role === "ADMIN" ? ADMIN_TTL : BORROWER_TTL);

function secretKey() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 16) throw new Error("SESSION_SECRET is not set (or too short). Set a random 32+ char string with `vercel env add`.");
  return new TextEncoder().encode(s);
}

/** Signs a session token for a user row-ish object ({ email, role, sv }). */
async function signSession(user: { email: string; role: string; sv?: number }) {
  const ttl = ttlFor(user.role);
  const token = await new SignJWT({ email: user.email, role: user.role, sub: user.email, sv: Number(user.sv) || 0 })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${ttl}s`)
    .sign(secretKey());
  return { token, ttl };
}

async function createSessionCookie(user: { email: string; role: string; sv?: number }) {
  const { token, ttl } = await signSession(user);
  cookies().set(COOKIE_NAME, token, { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: ttl });
}

function clearSessionCookie() {
  cookies().set(COOKIE_NAME, "", { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0 });
}

/**
 * Checks a session token against the database. Returns {email, role, sub, sv} or null. Never throws.
 * A signed token is not enough: the account must still exist, be active, have the same role, and the same session version.
 * (Accounts created before security-phase1.sql have no session_version/active columns; they count as version 0 / active.)
 */
async function sessionFromToken(token: string | undefined | null) {
  if (!token) return null;
  let payload: any;
  try { ({ payload } = await jwtVerify(token, secretKey())); } catch { return null; }
  try {
    const { data: row } = await db().from("users").select("*").eq("email", String(payload.email || "").toLowerCase()).maybeSingle();
    if (!row) return null;
    if (row.active === false) return null;
    if (row.role !== payload.role) return null;
    if ((Number(row.session_version) || 0) !== (Number(payload.sv) || 0)) return null;
    return { email: String(row.email), role: String(row.role), sub: String(row.email), sv: Number(row.session_version) || 0 };
  } catch {
    return null;   // can't verify -> not signed in
  }
}

/** Returns {email, role, sub, sv} or null. Never throws. */
async function currentSession() {
  return sessionFromToken(cookies().get(COOKIE_NAME)?.value);
}

/** Signs the given account in with a fresh cookie that matches its current session version (after its own password change). */
async function reissueSession(email: string) {
  const { data: row } = await db().from("users").select("*").eq("email", String(email || "").toLowerCase()).maybeSingle();
  if (!row || row.active === false) return false;
  await createSessionCookie({ email: row.email, role: row.role, sv: Number(row.session_version) || 0 });
  return true;
}

async function requireRole(role: string) {
  const s = await currentSession();
  if (!s) return { ok: false, code: 401, msg: "Not signed in." };
  if (role && s.role !== role) return { ok: false, code: 403, msg: "Not allowed." };
  return { ok: true, session: s };
}

function hashPassword(plain: string) { return bcrypt.hashSync(plain, 10); }
function verifyPassword(plain: string, hash: string) { return bcrypt.compareSync(plain, hash || ""); }

export { createSessionCookie, clearSessionCookie, currentSession, sessionFromToken, signSession, reissueSession, requireRole, hashPassword, verifyPassword };
