import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/site";

export default function robots(): MetadataRoute.Robots {
  const base = siteUrl();
  return {
    rules: [{ userAgent: "*", allow: ["/", "/privacy", "/disclosure"], disallow: ["/admin", "/portal", "/api", "/reset"] }],
    sitemap: `${base}/sitemap.xml`,
    host: base,
  };
}
