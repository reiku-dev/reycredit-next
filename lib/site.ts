/**
 * The site's one public address. Everything that builds an absolute link (emails, canonical tags, Open Graph, sitemap)
 * goes through siteUrl(), so the domain lives in one place.
 *
 *   NEXT_PUBLIC_SITE_URL   optional override (https only, no path), e.g. for a staging copy.
 *   Default                https://reycredits.com
 *
 * www.reycredits.com is redirected here by middleware.ts. The *.vercel.app address keeps working as a fallback but tells
 * search engines not to index it, so only reycredits.com shows up in search.
 */
export const CANONICAL_URL = "https://reycredits.com";

export function siteUrl(): string {
  const v = String(process.env.NEXT_PUBLIC_SITE_URL || "").trim().replace(/\/+$/, "");
  return /^https:\/\/[a-z0-9.-]+\.[a-z]{2,}$/i.test(v) ? v.toLowerCase() : CANONICAL_URL;
}

export function siteHost(): string {
  return new URL(siteUrl()).hostname;
}
