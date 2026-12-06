import * as React from "react";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { Brand } from "@/components/app/brand";
import { ThemeToggle } from "@/components/app/primitives";

/** Shared frame for the public legal pages: header, readable text column and the cross links. */
export function LegalPage({ title, updated, children, name, registration }: { title: string; updated: string; children: React.ReactNode; name: string; registration?: string }) {
  return (
    <div className="min-h-dvh bg-background">
      <header className="border-b">
        <div className="mx-auto flex h-14 max-w-3xl items-center gap-3 px-4">
          <Brand />
          <div className="ml-auto flex items-center gap-1">
            <Link href="/" className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"><ChevronLeft className="size-4" />Back</Link>
            <ThemeToggle />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-8 sm:py-12">
        <h1 className="text-balance text-3xl font-semibold tracking-tight">{title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">Last updated {updated}</p>
        <div className="legal mt-8 space-y-8 text-[15px] leading-relaxed text-foreground/90">{children}</div>
        <footer className="mt-14 border-t pt-6 text-center text-xs text-muted-foreground">
          <p>
            <Link href="/privacy" className="hover:text-foreground hover:underline">Privacy Policy</Link>
            <span className="mx-2">·</span>
            <Link href="/disclosure" className="hover:text-foreground hover:underline">Interest &amp; charges</Link>
          </p>
          <p className="mt-2">© {new Date().getFullYear()} {name}. All rights reserved.{registration ? ` ${registration}` : ""}</p>
        </footer>
      </main>
    </div>
  );
}

export const H2 = ({ children }: { children: React.ReactNode }) => <h2 className="mb-3 text-lg font-semibold tracking-tight text-foreground">{children}</h2>;
export const UL = ({ children }: { children: React.ReactNode }) => <ul className="list-disc space-y-1.5 pl-5 marker:text-muted-foreground">{children}</ul>;
