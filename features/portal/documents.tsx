"use client";
import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Download, FileText, ScrollText } from "lucide-react";
import { useSession } from "@/components/app/session";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { CardSkeleton, ErrorState, SectionCard } from "@/components/app/primitives";
import { rpc, rpcRead } from "@/lib/client/rpc";

function savePdf(base64: string, filename: string) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
  const a = document.createElement("a");
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** Downloads one of the signed-in borrower's own PDFs (the server checks the loan is theirs). */
function useDocument() {
  const session = useSession();
  return useMutation({
    mutationFn: async (v: { loanId: number; kind: "soa" | "agreement" | "receipt"; paymentId?: number }) => {
      const res = await rpc("getMyDocument", session.email, v.loanId, v.kind, v.paymentId);
      if (!res.success) throw new Error((res as { msg?: string }).msg || "Couldn't get the document.");
      return res as { filename: string; pdfBase64: string };
    },
    onSuccess: (r) => { savePdf(r.pdfBase64, r.filename); toast.success("Downloaded", { description: r.filename }); },
    onError: (e: Error) => toast.error("Couldn't download", { description: e.message }),
  });
}

export function LoanDocuments({ loanId }: { loanId: number }) {
  const doc = useDocument();
  const busy = doc.isPending ? doc.variables?.kind : null;
  return (
    <div className="mt-5 flex flex-wrap gap-2" data-testid="loan-documents">
      <Button size="sm" variant="outline" loading={busy === "soa"} disabled={!!busy} onClick={() => doc.mutate({ loanId, kind: "soa" })}><FileText /> Statement (PDF)</Button>
      <Button size="sm" variant="outline" loading={busy === "agreement"} disabled={!!busy} onClick={() => doc.mutate({ loanId, kind: "agreement" })}><ScrollText /> Loan agreement (PDF)</Button>
    </div>
  );
}

export function ReceiptButton({ loanId, paymentId, receiptNo }: { loanId: number; paymentId: number; receiptNo: string }) {
  const doc = useDocument();
  return (
    <Button size="icon-sm" variant="ghost" aria-label={`Download receipt ${receiptNo}`} title="Download receipt" loading={doc.isPending} onClick={() => doc.mutate({ loanId, kind: "receipt", paymentId })}>
      {doc.isPending ? null : <Download />}
    </Button>
  );
}

const ROWS: { key: "email_reminders" | "email_announcements" | "push_reminders" | "push_statements" | "push_payments" | "push_updates"; label: string; hint: string; group: string }[] = [
  { key: "email_reminders", label: "Due-date reminders", hint: "An email a few days before each payment is due.", group: "Email" },
  { key: "email_announcements", label: "Announcements", hint: "Office hours, holidays and other news.", group: "Email" },
  { key: "push_reminders", label: "Due-date reminders", hint: "", group: "Phone notifications" },
  { key: "push_statements", label: "Statements", hint: "When your monthly statement is ready.", group: "Phone notifications" },
  { key: "push_payments", label: "Payments", hint: "When we record your payment.", group: "Phone notifications" },
  { key: "push_updates", label: "Updates", hint: "New loans, profile changes and announcements.", group: "Phone notifications" },
];

/** The borrower's own choices. Statements, receipts and loan documents are always emailed. */
export function NotificationSettingsCard() {
  const session = useSession();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["notifyPrefs", session.email], queryFn: () => rpcRead("getNotificationPrefs", session.email) });
  const save = useMutation({
    mutationFn: async (patch: Record<string, boolean>) => {
      const res = await rpc("saveNotificationPrefs", session.email, patch);
      if (!res.success) throw new Error((res as { msg?: string }).msg || "Couldn't save.");
      return res;
    },
    // put the saved values in place at once, so the switch doesn't flick back while the list reloads
    onSuccess: (res) => {
      const saved = (res as { prefs?: Record<string, boolean> }).prefs;
      if (saved) qc.setQueryData(["notifyPrefs", session.email], (old: unknown) => (old && typeof old === "object" ? { ...(old as object), prefs: saved, saved: true } : old));
      toast.success("Saved");
    },
    onError: (e: Error) => toast.error("Couldn't save", { description: e.message }),
  });
  if (q.isLoading) return <CardSkeleton rows={3} />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const prefs = q.data.prefs as Record<string, boolean>;
  return (
    <SectionCard title="Notifications" description="Choose what we send you. Statements, receipts and your loan documents are always emailed, because they are the records of your account.">
      {!q.data.ready ? <Alert variant="info" className="mb-4">These choices will be available soon. For now you get everything.</Alert> : null}
      {["Email", "Phone notifications"].map((g) => (
        <div key={g} className="mb-4 last:mb-0">
          <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">{g}</p>
          <div className="divide-y rounded-lg border">
            {ROWS.filter((r) => r.group === g).map((r) => {
              const id = `np-${r.key}`;
              const checked = save.isPending && save.variables && r.key in save.variables ? !!save.variables[r.key] : prefs[r.key] !== false;
              return (
                <div key={r.key} className="flex items-center justify-between gap-4 px-4 py-3">
                  <div className="min-w-0">
                    <label htmlFor={id} className="text-sm font-medium">{r.label}</label>
                    {r.hint ? <p className="text-xs text-muted-foreground">{r.hint}</p> : null}
                  </div>
                  <Switch id={id} data-testid={id} aria-label={`${g}: ${r.label}`} checked={checked} disabled={!q.data.ready || save.isPending} onCheckedChange={(v) => save.mutate({ [r.key]: v })} />
                </div>
              );
            })}
          </div>
        </div>
      ))}
      <p className="text-xs text-muted-foreground">Phone notifications also need to be turned on for each phone with the bell at the top.</p>
    </SectionCard>
  );
}
