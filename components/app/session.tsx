"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { setUnauthorizedHandler } from "@/lib/client/rpc";

export interface SessionInfo {
  email: string;
  role: "ADMIN" | "BORROWER";
}

const SessionContext = React.createContext<SessionInfo | null>(null);

export function SessionProvider({ session, children }: { session: SessionInfo; children: React.ReactNode }) {
  const router = useRouter();
  const qc = useQueryClient();

  React.useEffect(() => {
    setUnauthorizedHandler(() => {
      qc.clear();
      router.replace("/?expired=1");
    });
    return () => setUnauthorizedHandler(null);
  }, [qc, router]);

  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionInfo {
  const s = React.useContext(SessionContext);
  if (!s) throw new Error("useSession must be used inside <SessionProvider>");
  return s;
}

export function useSignOut() {
  const qc = useQueryClient();
  return React.useCallback(async () => {
    let ok = false;
    try {
      const res = await fetch("/api/logout", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: "{}" });
      ok = res.ok;
    } catch {
      /* offline */
    }
    if (!ok) {
      // the session cookie is still there: say so instead of bouncing back into the portal
      toast.error("Couldn't sign out", { description: "Check your connection and try again." });
      return;
    }
    qc.clear();
    // a full page load, so nothing from the signed-in session stays in memory
    window.location.replace("/");
  }, [qc]);
}
