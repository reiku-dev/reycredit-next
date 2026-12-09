/** @type {import('next').NextConfig} */
module.exports = {
  reactStrictMode: true,
  // Type errors fail the build (run `npm run typecheck` locally); ESLint is not configured for this project.
  eslint: { ignoreDuringBuilds: true },
  poweredByHeader: false,
  async headers() {
    // The service worker must always be re-checked, or an updated one (and its push handling) can take days to arrive.
    return [
      { source: "/sw.js", headers: [
        { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
        { key: "Service-Worker-Allowed", value: "/" },
      ] },
      // Security headers on every page. frame-ancestors/X-Frame-Options stop the app being embedded in another site (clickjacking).
      // No script-src rule on purpose: Next.js needs inline scripts and a strict one would need nonces (see AUDIT.md).
      { source: "/:path*", headers: [
        { key: "Strict-Transport-Security", value: "max-age=31536000" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
        { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
        { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'" },
      ] },
      { source: "/api/:path*", headers: [{ key: "Cache-Control", value: "no-store" }] },
    ];
  },
  webpack(config) {
    // lib/assets/signature.local.* is optional and git-ignored (the signature lives in a Vercel env var),
    // so webpack not finding it on a deploy is expected, not a problem.
    config.ignoreWarnings = [...(config.ignoreWarnings || []), { message: /signature\.local/ }];
    return config;
  },
  // The PDF generator locates its font file at runtime via a path built from
  // require.resolve(), which Vercel's file-tracing step cannot follow statically
  // the way it can a plain string import. Without this, the .ttf files can be
  // pruned from the deployed function and the first PDF in production throws
  // "ENOENT" for a file that was there the whole time locally.
  //
  // On Next.js 14 this option only takes effect nested under `experimental` --
  // it did not move to the top level until Next.js 15.
  experimental: {
    outputFileTracingIncludes: {
      // dejavu-fonts-ttf: the Unicode font this app registers for the peso sign.
      // pdfkit: the library @react-pdf/renderer draws through. It loads its own
      // standard PDF fonts (Helvetica, Courier, etc.) from files on disk every
      // time it creates a document, regardless of which font the document
      // actually uses, and those files reference still more files of their own
      // (a nested "chunks" folder pdfkit ships internally). Cherry-picking
      // specific subfolders here turned into whack-a-mole -- each deploy
      // surfaced a different missing file one level deeper -- so the whole
      // package (11MB, comfortably small) is included instead of trying to
      // predict which paths pdfkit will reach for next.
      '/api/rpc': [
        './node_modules/dejavu-fonts-ttf/ttf/*.ttf',
        './node_modules/pdfkit/**/*',
      ],
      '/api/cron': [
        './node_modules/dejavu-fonts-ttf/ttf/*.ttf',
        './node_modules/pdfkit/**/*',
      ],
    },
    // Without this, webpack tries to statically bundle require.resolve() calls
    // used to locate the font file at runtime, and replaces the real string
    // path with its own internal numeric module id instead -- the exact cause
    // of "The 'path' argument must be of type string. Received type number".
    // This tells Next.js to leave these packages alone and let Node require()
    // them for real at runtime, the same way react-pdf's own docs prescribe.
    serverComponentsExternalPackages: ['@react-pdf/renderer', 'dejavu-fonts-ttf'],
  },
};
