"use client";
import * as React from "react";
import { usePortalInfo } from "@/lib/client/queries";
import { Art } from "@/components/app/holiday-art";
import { cn } from "@/lib/client/utils";
import { LOOKS, type SeasonId } from "@/lib/season";

/** Logo and company name, taken from the business profile in Settings (with sensible fallbacks). */
export function Brand({ subtitle, className, inverted, season }: { subtitle?: string; className?: string; inverted?: boolean; season?: SeasonId | null }) {
  const { data } = usePortalInfo();
  const name = data?.companyName || "Rey Credit";
  const [broken, setBroken] = React.useState(false);
  const deco = season ? LOOKS[season].logo : null;
  const logo = !broken && data?.logo ? data.logo : "/logo.png";
  return (
    <div className={cn("flex items-center gap-3", className)}>
      <div className="relative shrink-0">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={logo}
          alt=""
          onError={() => setBroken(true)}
          className="size-9 rounded-lg bg-white object-contain p-0.5 ring-1 ring-black/5"
        />
        {deco ? (
          <Art
            id={deco.id}
            data-testid="logo-decor"
            className={cn("pointer-events-none absolute drop-shadow", deco.kind === "hat" ? "-right-2 -top-3.5 size-6 rotate-[14deg]" : "-bottom-1.5 -right-2 size-[18px]")}
          />
        ) : null}
      </div>
      <div className="min-w-0 leading-tight">
        <div className={cn("truncate text-[15px] font-semibold tracking-tight", inverted && "text-white")}>{name}</div>
        {subtitle ? <div className={cn("truncate text-xs", inverted ? "text-sidebar-muted" : "text-muted-foreground")}>{subtitle}</div> : null}
      </div>
    </div>
  );
}
