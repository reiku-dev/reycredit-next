import { NextResponse, type NextRequest } from "next/server";
import { siteHost, siteUrl } from "./lib/site";

/**
 * One address for the site:
 *  - www.reycredits.com  -> 308 redirect to https://reycredits.com (same path and query; 308 keeps POSTs as POSTs)
 *  - reycredits.com      -> served normally
 *  - anything else (the *.vercel.app fallback, previews, localhost) -> served normally, but marked "noindex" so search
 *    engines only list reycredits.com. Nothing is blocked: the Vercel address still works if the domain ever has trouble.
 * DNS is not touched by this file.
 */
export function middleware(req: NextRequest) {
  const host = (req.headers.get("host") || "").toLowerCase().split(":")[0];
  const canonical = siteHost();
  if (host === `www.${canonical}`) {
    return NextResponse.redirect(new URL(req.nextUrl.pathname + req.nextUrl.search, siteUrl()), 308);
  }
  const res = NextResponse.next();
  if (host !== canonical) res.headers.set("X-Robots-Tag", "noindex, nofollow");
  return res;
}

export const config = {
  // everything except Next's own static files
  matcher: ["/((?!_next/static|_next/image).*)"],
};
