import { clearSessionCookie } from "../../../lib/auth";
import { sameOriginOk } from "../../../lib/security";

export async function POST(req: any) {
  if (!sameOriginOk(req.headers)) return Response.json({ error: "Request blocked." }, { status: 403 });
  clearSessionCookie();
  return Response.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
}
