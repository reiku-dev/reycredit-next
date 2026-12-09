import type { Metadata } from "next";
import { ResetPassword } from "@/features/auth/reset-password";

export const dynamic = "force-dynamic";
// The link keeps its token after "#", so it is never sent to the server, logged, or passed on as a referrer.
export const metadata: Metadata = { title: "Choose a new password", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default function ResetPage() {
  return <ResetPassword />;
}
