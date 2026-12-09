/** Phase 6: one public address. www -> apex redirect, the Vercel fallback is served but not indexed, links use reycredits.com. */
const { NextRequest } = require("next/server");
let failures = 0;
const check = (label, cond, detail) => { console.log((cond ? "PASS " : "FAIL ") + label + (cond || !detail ? "" : "  -> " + detail)); if (!cond) failures++; };
const fresh = () => { for (const k of Object.keys(require.cache)) if (/lib[\\/]site|middleware/.test(k)) delete require.cache[k]; };

(async () => {
  delete process.env.NEXT_PUBLIC_SITE_URL; fresh();
  let site = require("../lib/site");
  check("the default address is https://reycredits.com", site.siteUrl() === "https://reycredits.com" && site.siteHost() === "reycredits.com");
  process.env.NEXT_PUBLIC_SITE_URL = "http://evil.example"; fresh(); site = require("../lib/site");
  check("an http:// override is ignored (https only)", site.siteUrl() === "https://reycredits.com");
  process.env.NEXT_PUBLIC_SITE_URL = "https://staging.reycredits.com/"; fresh(); site = require("../lib/site");
  check("a valid https override is used, trailing slash removed", site.siteUrl() === "https://staging.reycredits.com");
  process.env.NEXT_PUBLIC_SITE_URL = "https://reycredits.com/path"; fresh(); site = require("../lib/site");
  check("an override with a path is ignored", site.siteUrl() === "https://reycredits.com");
  delete process.env.NEXT_PUBLIC_SITE_URL; fresh();

  const { middleware } = require("../middleware");
  const req = (url, method = "GET") => new NextRequest(url, { method, headers: { host: new URL(url).host } });
  let res = middleware(req("https://www.reycredits.com/portal?x=1#how-to-pay"));
  check("www.reycredits.com redirects permanently to reycredits.com, keeping path and query", res.status === 308 && res.headers.get("location") === "https://reycredits.com/portal?x=1", `${res.status} ${res.headers.get("location")}`);
  res = middleware(req("https://www.reycredits.com/api/rpc", "POST"));
  check("...with a 308, so a POST stays a POST", res.status === 308 && res.headers.get("location") === "https://reycredits.com/api/rpc");
  res = middleware(req("https://reycredits.com/privacy"));
  check("reycredits.com is served normally and may be indexed", !res.headers.get("location") && !res.headers.get("x-robots-tag"));
  res = middleware(req("https://reycredit-next.vercel.app/"));
  check("the vercel.app address still works (no redirect) but is marked noindex", !res.headers.get("location") && res.headers.get("x-robots-tag") === "noindex, nofollow");
  res = middleware(req("https://evilreycredits.com/"));
  check("a look-alike host is not treated as www", !res.headers.get("location"));

  const robots = require("../app/robots").default();
  check("robots.txt allows the public pages and blocks admin, portal, api and reset", robots.rules[0].disallow.join(",") === "/admin,/portal,/api,/reset" && robots.sitemap === "https://reycredits.com/sitemap.xml");
  const sm = require("../app/sitemap").default();
  check("the sitemap lists only public pages on reycredits.com", sm.length === 3 && sm.every((x) => x.url.startsWith("https://reycredits.com/")) && !sm.some((x) => /admin|portal/.test(x.url)));

  console.log(failures ? `\n${failures} FAILED` : "\nall passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error("CRASH", e); process.exit(1); });
