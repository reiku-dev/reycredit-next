/**
 * Single RPC endpoint. The existing front-end (public/index.html, carried
 * over unchanged) calls the server the way it always did — by function name
 * with positional arguments — so this one route dispatches to the same
 * function names the old Code.gs exposed, now backed by Supabase.
 *
 * Authorization: every function is classified below as public, borrower,
 * or admin. This is real server-side enforcement — the old Apps Script
 * version had none (anyone who found the web app URL could call ANY
 * function, including deleteBorrower, by name). A borrower session can only
 * reach the handful of functions that make sense for a borrower to call
 * for THEIR OWN email; everything else requires an admin session.
 *
 * Every request must be same-origin JSON (CSRF guard), sessions are re-checked against the database
 * on each call (so they can be revoked), and the caller's identity and IP reach the functions through
 * a server-set request context, never through the request body.
 */
import * as allFunctions from "../../../lib/functions";

// The registry is looked up by name at runtime, so it is typed as a plain record of async functions.
const functions = allFunctions as unknown as Record<string, (...args: any[]) => Promise<any>>;
import { currentSession, createSessionCookie, reissueSession } from "../../../lib/auth";
import { runWithContext } from "../../../lib/context";
import { clientIp, sameOriginOk } from "../../../lib/security";

export const maxDuration = 60;
export const fetchCache = "force-no-store"; // never serve DB reads from the Next.js Data Cache

const PUBLIC_FNS = new Set(["validateLogin", "resetPasswordToDefault", "completePasswordReset"]);
// Borrower-callable functions take the caller's own email as their first
// argument; we overwrite that argument with the session's email server-side
// so a signed-in borrower can never pass someone else's address.
const BORROWER_FNS = new Set([
  "getBorrowerData", "getBorrowerPersonalDetails", "getPortalInfo",
  "getBillingScheduleByEmail", "changeUserPassword",
  "getPushStatus", "savePushSubscription", "removePushSubscription", "sendTestPush",
  "getProfileRequests", "submitProfileRequest", "cancelProfileRequest",
  "getNotificationPrefs", "saveNotificationPrefs", "getMyDocument",
  "submitPaymentProof", "getMyPaymentSubmissions", "cancelPaymentSubmission",
]);

const MAX_BODY_BYTES = 1_000_000;
const MAX_ARGS = 12;
const NO_STORE = { "Cache-Control": "no-store" };
const json = (body: any, status = 200) => Response.json(body, { status, headers: NO_STORE });

/** An unexpected failure: the details go to the server log, the browser only gets a plain message (no SQL or stack text). */
function failure(fn: string, e: any) {
  console.error(`[rpc] ${fn} failed:`, e && e.message ? e.message : e);
  return json({ error: "Something went wrong on the server. Please try again." }, 500);
}

export async function POST(req: any) {
  if (!sameOriginOk(req.headers)) return json({ error: "Request blocked." }, 403);

  let body;
  try {
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) return json({ error: "Request too large." }, 413);
    body = JSON.parse(text);
  } catch { return json({ error: "Bad request." }, 400); }
  const { fn } = body || {};
  const args = Array.isArray(body && body.args) ? body.args : [];
  if (args.length > MAX_ARGS) return json({ error: "Bad request." }, 400);

  // Own, callable properties only. A plain `!functions[fn]` lets inherited keys such as
  // "__proto__", "constructor" and "toString" through, since every object has them.
  if (!fn || typeof fn !== "string" || !Object.prototype.hasOwnProperty.call(functions, fn) || typeof functions[fn] !== "function") {
    return json({ error: `Unknown function "${String(fn).slice(0, 60)}".` }, 404);
  }

  const ip = clientIp(req.headers);

  if (fn === "validateLogin") {
    // Special-cased: this is the one function that establishes the session
    // cookie. Everything downstream trusts the cookie, not whatever the
    // client claims about itself. Only the first two arguments (email, password) are ever used.
    try {
      const result = await runWithContext({ ip }, () => functions.validateLogin(args[0], args[1]));
      if (result.success) await createSessionCookie({ email: result.email, role: result.role, sv: result.sv });
      const { sv, ...visible } = result;
      return json({ result: visible });
    } catch (e) {
      return json({ error: "Sign-in failed. Please try again." }, 500);
    }
  }

  const session = await currentSession();
  const ctx = { actor: session ? session.email : undefined, role: session ? session.role : undefined, ip };

  if (PUBLIC_FNS.has(fn)) {
    // no session required
  } else if (BORROWER_FNS.has(fn)) {
    if (!session) return json({ error: "Not signed in." }, 401);
    const callArgs = [...args];
    // getPortalInfo takes no email argument; the others take email first.
    if (fn !== "getPortalInfo") callArgs[0] = session.email;
    try {
      const result = await runWithContext(ctx, () => functions[fn](...callArgs));
      // A password change revokes every other session of that account; keep this browser signed in.
      if (fn === "changeUserPassword" && result === "Success") await reissueSession(session.email);
      return json({ result });
    } catch (e) {
      return failure(fn, e);
    }
  } else {
    if (!session) return json({ error: "Not signed in." }, 401);
    if (session.role !== "ADMIN") return json({ error: "Not allowed." }, 403);
  }

  try {
    const result = await runWithContext(ctx, () => functions[fn](...args));
    return json({ result });
  } catch (e) {
    return failure(fn, e);
  }
}
