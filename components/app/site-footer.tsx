"use client";
import * as React from "react";
import Link from "next/link";
import { usePortalInfo } from "@/lib/client/queries";
import { cn } from "@/lib/client/utils";

/** "© 2026 Rey Credit. All rights reserved." with the links to the privacy policy and the interest and charges page. */
export function SiteFooter({ className, linkClassName }: { className?: string; linkClassName?: string }) {
  const { data } = usePortalInfo();
  const name = data?.companyName || "Rey Credit";
  const link = cn("hover:underline", linkClassName);
  return (
    <div className={cn("text-xs", className)}>
      <p>
        <Link href="/privacy" className={link}>Privacy Policy</Link>
        <span className="mx-2 opacity-60">·</span>
        <Link href="/disclosure" className={link}>Interest &amp; charges</Link>
      </p>
      <p className="mt-1.5">© {new Date().getFullYear()} {name}. All rights reserved.{data?.registration ? ` ${data.registration}` : ""}</p>
    </div>
  );
}
