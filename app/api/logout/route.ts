import { clearSessionCookie } from "../../../lib/auth";
import { sameOriginOk } from "../../../lib/security";

/**
 * Signs out: clears the session cookie. Only the site's own pages may call it (Origin / Sec-Fetch-Site checks), but unlike
 * /api/rpc it does not insist on a JSON body: signing out must always work, and signing someone out can't harm them.
 */
export async function POST(req: any) {
  if (!sameOriginOk(req.headers, { requireJson: false })) return Response.json({ error: "Request blocked." }, { status: 403 });
  clearSessionCookie();
  return Response.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
}
