import type { Metadata, Viewport } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import "./globals.css";
import { Providers } from "@/components/app/providers";
import { siteUrl } from "@/lib/site";

const DESCRIPTION = "Rey Credit borrower portal: track your balance, due dates and payments.";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl()),
  title: { default: "Rey Credit", template: "%s · Rey Credit" },
  description: DESCRIPTION,
  applicationName: "Rey Credit",
  alternates: { canonical: "/" },
  openGraph: {
    type: "website", url: "/", siteName: "Rey Credit", title: "Rey Credit", description: DESCRIPTION, locale: "en_PH",
    images: [{ url: "/og.png", width: 1200, height: 630, alt: "Rey Credit" }],
  },
  twitter: { card: "summary_large_image", title: "Rey Credit", description: DESCRIPTION, images: ["/og.png"] },
  formatDetection: { telephone: false },
  manifest: "/manifest.json",
  icons: { icon: "/icons/favicon-32.png", apple: "/icons/apple-touch-icon.png" },
  appleWebApp: { capable: true, title: "Rey Credit", statusBarStyle: "default" },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#2549c4" },
    { media: "(prefers-color-scheme: dark)", color: "#0a0f1f" },
  ],
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body className="min-h-dvh font-sans">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
