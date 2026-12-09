/**
 * Security helpers: rate limiting, password rules, one-time tokens, request checks.
 *
 * Nothing here is callable over RPC (lib/functions.ts is the only RPC registry), so these can stay
 * ordinary exports.
 *
 * Rate limits live in the `rate_limits` table (security-phase1.sql) so they hold across serverless
 * instances. If that table is missing the limiter falls back to per-instance memory, logs loudly, and
 * reports it in getSecurityStatus() -- unless REQUIRE_SECURITY_MIGRATION=1, which makes sign-in refuse
 * to work rather than run without the shared limiter.
 */
import crypto from "crypto";
import { db } from "./supabase";

/* ---------------- rate limiting ---------------- */

export type Rule = { max: number; windowMin: number; lockMin: number; escalate?: boolean };
export const RULES = {
  loginAcct: { max: 5, windowMin: 30, lockMin: 15, escalate: true },   // 5 wrong passwords for one account
  loginIp: { max: 20, windowMin: 30, lockMin: 15, escalate: true },    // 20 wrong passwords from one address (any accounts)
  resetAcct: { max: 3, windowMin: 60, lockMin: 60 },                   // reset links per account per hour
  resetIp: { max: 10, windowMin: 60, lockMin: 60 },                    // reset requests per address per hour
  tokenIp: { max: 10, windowMin: 60, lockMin: 60 },                    // bad reset tokens per address
  reauth: { max: 5, windowMin: 30, lockMin: 15, escalate: true },      // wrong "confirm your password" answers
} as const;

type Row = { key: string; hits: number; window_start: string | null; locked_until: string | null; strikes: number; last_lock: string | null };
const memory = new Map<string, Row>();
let degraded = false, warned = false;

function degrade(err: any) {
  degraded = true;
  if (!warned) {
    warned = true;
    console.error("[security] rate_limits table is unavailable (" + (err && err.message ? err.message : err) + "). Run security-phase1.sql in Supabase. Using per-instance memory until then.");
  }
}
export function limiterDegraded() { return degraded; }
export function resetLimiterForTests() { memory.clear(); degraded = false; warned = false; }

/** True when the shared limiter is usable, or when running without it is allowed. */
export async function securityReady(): Promise<boolean> {
  try {
    const { error } = await db().from("rate_limits").select("key").limit(1);
    if (error) throw new Error(error.message);
    degraded = false;
  } catch (e) { degrade(e); }
  return !(degraded && process.env.REQUIRE_SECURITY_MIGRATION === "1");
}

async function load(key: string): Promise<Row | null> {
  try {
    const { data, error } = await db().from("rate_limits").select("*").eq("key", key).maybeSingle();
    if (error) throw new Error(error.message);
    return (data as Row) || null;
  } catch (e) { degrade(e); return memory.get(key) || null; }
}
async function save(row: Row, exists: boolean) {
  memory.set(row.key, row);                       // cheap insurance if the table disappears mid-flight
  try {
    const q = exists
      ? await db().from("rate_limits").update({ hits: row.hits, window_start: row.window_start, locked_until: row.locked_until, strikes: row.strikes, last_lock: row.last_lock }).eq("key", row.key)
      : await db().from("rate_limits").insert(row);
    if (q && (q as any).error) throw new Error((q as any).error.message);
  } catch (e) { degrade(e); }
}

const minutesLeft = (iso: string) => Math.max(1, Math.ceil((new Date(iso).getTime() - Date.now()) / 60000));

/** Is this key currently locked out? */
export async function limitStatus(key: string): Promise<{ locked: boolean; minutes: number }> {
  const row = await load(key);
  if (row && row.locked_until && new Date(row.locked_until).getTime() > Date.now()) return { locked: true, minutes: minutesLeft(row.locked_until) };
  return { locked: false, minutes: 0 };
}

/** Counts one event (a failed password, a reset request...). Locks the key when the rule's maximum is reached. */
export async function limitHit(key: string, rule: Rule): Promise<{ locked: boolean; minutes: number }> {
  const now = Date.now();
  const row = await load(key);
  if (row && row.locked_until && new Date(row.locked_until).getTime() > now) return { locked: true, minutes: minutesLeft(row.locked_until) };
  const open = !!(row && row.window_start && now - new Date(row.window_start).getTime() < rule.windowMin * 60000);
  let hits = (open ? Number(row!.hits) || 0 : 0) + 1;
  const windowStart = open ? row!.window_start : new Date(now).toISOString();
  // strikes remember repeat lockouts for a day, so each new lock lasts longer (15 min, 1 h, 4 h, 16 h, 24 h)
  let strikes = row && row.last_lock && now - new Date(row.last_lock).getTime() < 24 * 3600000 ? Number(row.strikes) || 0 : 0;
  let lockedUntil: string | null = null, lastLock = row ? row.last_lock : null, mins = 0;
  if (hits >= rule.max) {
    strikes += 1;
    mins = rule.escalate ? Math.min(rule.lockMin * Math.pow(4, strikes - 1), 1440) : rule.lockMin;
    lockedUntil = new Date(now + mins * 60000).toISOString();
    lastLock = new Date(now).toISOString();
    hits = 0;
  }
  await save({ key, hits, window_start: windowStart, locked_until: lockedUntil, strikes, last_lock: lastLock }, !!row);
  return { locked: !!lockedUntil, minutes: mins };
}

export async function limitClear(key: string) {
  const row = await load(key);
  if (!row) return;
  await save({ ...row, hits: 0, window_start: null, locked_until: null }, true);
}

/** Housekeeping for the cron job: forget limiter rows and reset tokens that no longer matter. */
export async function purgeSecurityRows() {
  const day = new Date(Date.now() - 24 * 3600000).toISOString();
  try { await db().from("rate_limits").delete().lt("window_start", day); } catch (e) { /* column or table missing */ }
  try { await db().from("password_resets").delete().lt("expires_at", new Date(Date.now() - 7 * 24 * 3600000).toISOString()); } catch (e) { /* table missing */ }
}

/* ---------------- passwords ---------------- */

const COMMON = new Set(["password", "password1", "12345678", "123456789", "1234567890", "qwerty123", "qwertyuiop", "iloveyou", "11111111", "00000000", "87654321", "reycredit", "reycredits", "reycredit1", "admin1234", "welcome1", "letmein123"]);

/** Rules for NEW passwords. Existing accounts keep working whatever they have, including old 4-digit PINs. */
export function checkPassword(pw: any, who: { email?: string; role?: string } = {}): string | null {
  if (typeof pw !== "string") return "Enter a password.";
  const min = who.role === "ADMIN" ? 12 : 8;
  if (pw.length < min) return `Use at least ${min} characters.`;
  if (pw.length > 128) return "That password is too long (128 characters at most).";
  if (/^(.)\1+$/.test(pw) || COMMON.has(pw.toLowerCase())) return "That password is too easy to guess. Choose something less common.";
  if (/^(0123456789|1234567890|abcdefgh|qwertyui)/i.test(pw) && pw.length <= 12) return "That password is too easy to guess. Choose something less common.";
  const local = String(who.email || "").split("@")[0].toLowerCase();
  if (local.length >= 4 && pw.toLowerCase().includes(local)) return "Don't use your email name inside your password.";
  return null;
}

/* ---------------- one-time tokens ---------------- */

export function newToken() {
  const token = crypto.randomBytes(32).toString("base64url");
  return { token, hash: hashToken(token) };
}
export function hashToken(token: string) { return crypto.createHash("sha256").update(String(token)).digest("hex"); }

/* ---------------- request checks ---------------- */

/** The caller's address, from the headers Vercel sets. Only used for rate limiting, never for authorization. */
export function clientIp(headers: { get(name: string): string | null }): string {
  const v = headers.get("x-vercel-forwarded-for") || headers.get("x-real-ip") || (headers.get("x-forwarded-for") || "").split(",")[0] || "";
  const ip = v.trim().slice(0, 64);
  return ip || "unknown";
}

/**
 * CSRF guard for the cookie-authenticated POST routes. Browsers always tell us where a POST came from: reject it when it came
 * from another site, and require a JSON body (a plain HTML form cannot send one).
 */
export function sameOriginOk(headers: { get(name: string): string | null }, opts?: { requireJson?: boolean }): boolean {
  const ct = String(headers.get("content-type") || "").toLowerCase();
  if (opts?.requireJson !== false && !ct.startsWith("application/json")) return false;
  const site = headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  const origin = headers.get("origin");
  if (origin) {
    let host = "";
    try { host = new URL(origin).host; } catch { return false; }
    const mine = headers.get("x-forwarded-host") || headers.get("host") || "";
    const extra = String(process.env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean).map((s) => { try { return new URL(s).host; } catch { return s; } });
    if (host !== mine && !extra.includes(host)) return false;
  }
  return true;
}
