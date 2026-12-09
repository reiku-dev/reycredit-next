import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/site";

/** Only the public pages. Signed-in areas are never listed. */
export default function sitemap(): MetadataRoute.Sitemap {
  const base = siteUrl();
  return [
    { url: `${base}/`, changeFrequency: "monthly", priority: 1 },
    { url: `${base}/privacy`, changeFrequency: "yearly", priority: 0.3 },
    { url: `${base}/disclosure`, changeFrequency: "yearly", priority: 0.3 },
  ];
}
