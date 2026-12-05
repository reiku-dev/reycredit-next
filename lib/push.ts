/**
 * Web Push for borrowers: the same kind of notification Messenger sends, but from the website / installed app.
 *
 *  - A borrower turns notifications on in the portal; the browser hands us a "subscription" (a push address plus
 *    keys), which is stored per email in push_subscriptions.
 *  - When something happens to their loan (statement, due reminder, new loan, payment, waiver, announcement) the
 *    server calls notifyBorrower(). Google's / Apple's / Mozilla's push service then delivers it to the phone,
 *    even when the site is closed.
 *
 * Everything here is best effort and NEVER throws: a push problem must not stop an email from going out or a
 * payment from being saved. With no VAPID keys set (or before push-notifications.sql was run) it does nothing.
 */
import { db } from "./supabase";

export interface PushPayload {
  title: string;
  body: string;
  /** Where tapping the notification goes (same-site path). */
  url?: string;
  /** Notifications with the same tag replace each other instead of piling up. */
  tag?: string;
  kind?: "statement" | "reminder" | "new_loan" | "payment" | "waiver" | "announcement" | "profile" | "test";
}

export interface BrowserSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

const norm = (e: unknown) => String(e || "").trim().toLowerCase();

export function vapidPublicKey(): string {
  return String(process.env.VAPID_PUBLIC_KEY || "").trim();
}
export function pushConfigured(): boolean {
  return !!(vapidPublicKey() && String(process.env.VAPID_PRIVATE_KEY || "").trim());
}

type WebPush = typeof import("web-push");
let _webpush: WebPush | null = null;
function webpush(): WebPush {
  if (_webpush) return _webpush;
  // Loaded only when push is really used, so tests and deploys without keys never touch it.
  const wp = require("web-push") as WebPush;
  const subject = String(process.env.VAPID_SUBJECT || "").trim() || "mailto:admin@reycredits.com";
  wp.setVapidDetails(subject.startsWith("mailto:") || subject.startsWith("http") ? subject : "mailto:" + subject, vapidPublicKey(), String(process.env.VAPID_PRIVATE_KEY).trim());
  _webpush = wp;
  return wp;
}

/** True for a plausible browser subscription from the client. */
export function validSubscription(s: unknown): s is BrowserSubscription {
  const x = s as BrowserSubscription | null;
  return !!x && typeof x.endpoint === "string" && /^https:\/\/[^\s]{10,1000}$/.test(x.endpoint) &&
    !!x.keys && typeof x.keys.p256dh === "string" && x.keys.p256dh.length > 20 && x.keys.p256dh.length < 200 &&
    typeof x.keys.auth === "string" && x.keys.auth.length > 8 && x.keys.auth.length < 100;
}

export async function saveSubscription(email: string, sub: BrowserSubscription, userAgent?: string) {
  const e = norm(email);
  if (!e) return { ok: false as const, msg: "Not signed in." };
  if (!validSubscription(sub)) return { ok: false as const, msg: "That subscription is not valid." };
  const row = { email: e, endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, user_agent: String(userAgent || "").slice(0, 300) };
  const { data: existing, error: readErr } = await db().from("push_subscriptions").select("id").eq("endpoint", sub.endpoint).maybeSingle();
  if (readErr) return { ok: false as const, msg: missingTable(readErr.message) };
  // The same phone can be used by another account later: the device then follows whoever enabled it last, so
  // one person's notifications never keep arriving on somebody else's phone.
  const { error } = existing
    ? await db().from("push_subscriptions").update(row).eq("id", existing.id)
    : await db().from("push_subscriptions").insert(row);
  if (error) return { ok: false as const, msg: missingTable(error.message) };
  return { ok: true as const };
}

export async function removeSubscription(email: string, endpoint: string) {
  const { error } = await db().from("push_subscriptions").delete().eq("email", norm(email)).eq("endpoint", String(endpoint || ""));
  return error ? { ok: false as const, msg: missingTable(error.message) } : { ok: true as const };
}

/** Is this exact device subscribed for this email, and how many devices does the email have in total? */
export async function subscriptionState(email: string, endpoint?: string) {
  const { data, error } = await db().from("push_subscriptions").select("endpoint").eq("email", norm(email));
  if (error) return { ok: false as const, msg: missingTable(error.message), devices: 0, thisDevice: false };
  const list = (data || []) as { endpoint: string }[];
  return { ok: true as const, devices: list.length, thisDevice: !!endpoint && list.some((r) => r.endpoint === endpoint) };
}

function missingTable(msg: string) {
  return /push_subscriptions/i.test(msg) ? "Notifications are not set up on the server yet (run push-notifications.sql)." : msg;
}

/**
 * Sends one notification to every device the borrower enabled. Dead devices (the browser says the
 * subscription is gone: 404/410) are removed. Returns counts; never throws.
 */
export async function notifyBorrower(email: string, payload: PushPayload): Promise<{ sent: number; failed: number; removed: number }> {
  const out = { sent: 0, failed: 0, removed: 0 };
  try {
    if (!pushConfigured()) return out;
    const e = norm(email);
    if (!e) return out;
    const { data, error } = await db().from("push_subscriptions").select("*").eq("email", e);
    if (error || !data || !data.length) return out;
    const wp = webpush();
    const body = JSON.stringify({
      title: String(payload.title).slice(0, 120),
      body: String(payload.body).slice(0, 300),
      url: payload.url || "/portal",
      tag: payload.tag || payload.kind || "rey-credit",
      kind: payload.kind || "general",
    });
    await Promise.all((data as any[]).map(async (s) => {
      try {
        await wp.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, { TTL: 60 * 60 * 24, urgency: "normal", timeout: 8000 });
        out.sent++;
        await db().from("push_subscriptions").update({ last_ok_at: new Date().toISOString() }).eq("id", s.id);
      } catch (err: any) {
        if (err && (err.statusCode === 404 || err.statusCode === 410)) {
          out.removed++;
          await db().from("push_subscriptions").delete().eq("id", s.id);
        } else out.failed++;
      }
    }));
  } catch (err) { /* push must never break the caller */ }
  return out;
}
