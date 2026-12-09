"use client";
import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ImagePlus, Send, X } from "lucide-react";
import type { LoanDetail } from "@/lib/functions";
import { useSession } from "@/components/app/session";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, SectionCard } from "@/components/app/primitives";
import { isClosed, money } from "@/lib/client/format";
import { rpc, rpcRead } from "@/lib/client/rpc";

const METHODS = ["GCash", "Bank transfer", "BPI", "MariBank", "Cash", "Check", "Other"];
const SELECT = "h-9 w-full rounded-md border border-input bg-card px-3 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring";
const todayLocal = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

/** Shrinks a screenshot in the browser (max 1280 px, JPEG) so it uploads quickly and fits the server's size limit. */
async function shrink(file: File): Promise<string> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error("Choose a JPG, PNG or WebP picture.");
  if (file.size > 15 * 1024 * 1024) throw new Error("That picture is too large.");
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error("Couldn't read that picture.")); i.src = url; });
    const scale = Math.min(1, 1280 / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.width * scale)); c.height = Math.max(1, Math.round(img.height * scale));
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    let q = 0.8, out = c.toDataURL("image/jpeg", q);
    while (out.length > 700_000 && q > 0.35) { q -= 0.15; out = c.toDataURL("image/jpeg", q); }
    if (out.length > 780_000) throw new Error("That picture is too large even after shrinking.");
    return out;
  } finally { URL.revokeObjectURL(url); }
}

const STATUS: Record<string, { label: string; variant: "warning" | "success" | "danger" | "neutral" }> = {
  pending: { label: "Checking", variant: "warning" }, applied: { label: "Confirmed", variant: "success" },
  rejected: { label: "Not confirmed", variant: "danger" }, cancelled: { label: "Cancelled", variant: "neutral" },
};

export function ReportPayment({ loans }: { loans: LoanDetail[] }) {
  const session = useSession();
  const qc = useQueryClient();
  const open = loans.filter((l) => !isClosed(l.status));
  const [f, setF] = React.useState({ loanId: open[0] ? String(open[0].rowIndex) : "", amount: "", date: todayLocal(), method: "GCash", reference: "", note: "" });
  const [image, setImage] = React.useState<string | null>(null);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const list = useQuery({ queryKey: ["myReports", session.email], queryFn: () => rpcRead("getMyPaymentSubmissions", session.email) });
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((p) => ({ ...p, [k]: e.target.value }));
  const send = useMutation({
    mutationFn: async () => {
      const res = await rpc("submitPaymentProof", session.email, { ...f, loanId: Number(f.loanId), amount: Number(f.amount), image });
      if (!res.success) throw new Error((res as { msg?: string }).msg || "Couldn't send.");
      return res as { msg: string };
    },
    onSuccess: (r) => { toast.success("Payment reported", { description: r.msg }); setF((p) => ({ ...p, amount: "", reference: "", note: "" })); setImage(null); void qc.invalidateQueries({ queryKey: ["myReports", session.email] }); },
    onError: (e: Error) => toast.error("Couldn't send", { description: e.message }),
  });
  const cancel = useMutation({
    mutationFn: async (id: number) => { const res = await rpc("cancelPaymentSubmission", session.email, id); if (!res.success) throw new Error((res as { msg?: string }).msg || "Couldn't cancel."); },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["myReports", session.email] }),
    onError: (e: Error) => toast.error("Couldn't cancel", { description: e.message }),
  });
  if (!open.length) return null;
  const items = list.data?.items ?? [];
  return (
    <SectionCard title="Already paid? Tell us" description="Report your payment so we can find it faster. We check every report against our GCash or bank account first. Your balance changes only after we confirm it, and then we email your receipt.">
      {list.data && !list.data.ready ? <Alert variant="info">Reporting a payment will be available soon. For now, message us your receipt.</Alert> : (
        <form className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); send.mutate(); }} data-testid="report-payment">
          <Field label="Loan" htmlFor="rp-loan"><select id="rp-loan" className={SELECT} value={f.loanId} onChange={set("loanId")}>{open.map((l) => <option key={l.rowIndex} value={l.rowIndex}>{l.loanName}</option>)}</select></Field>
          <Field label="Amount paid (₱)" htmlFor="rp-amount"><Input id="rp-amount" inputMode="decimal" value={f.amount} onChange={set("amount")} placeholder="0.00" /></Field>
          <Field label="Date paid" htmlFor="rp-date"><Input id="rp-date" type="date" max={todayLocal()} value={f.date} onChange={set("date")} /></Field>
          <Field label="How you paid" htmlFor="rp-method"><select id="rp-method" className={SELECT} value={f.method} onChange={set("method")}>{METHODS.map((m) => <option key={m}>{m}</option>)}</select></Field>
          <Field label={f.method === "Cash" ? "Reference (optional)" : "Reference number"} htmlFor="rp-ref" className="sm:col-span-2"><Input id="rp-ref" maxLength={60} value={f.reference} onChange={set("reference")} placeholder="From your GCash or bank receipt" /></Field>
          <Field label="Note (optional)" htmlFor="rp-note" className="sm:col-span-2"><Input id="rp-note" maxLength={300} value={f.note} onChange={set("note")} /></Field>
          <div className="sm:col-span-2">
            <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" data-testid="rp-file"
              onChange={async (e) => { const file = e.target.files?.[0]; e.target.value = ""; if (!file) return; try { setImage(await shrink(file)); } catch (err) { toast.error((err as Error).message); } }} />
            {image ? (
              <div className="flex items-center gap-3 rounded-lg border p-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={image} alt="Your screenshot" className="h-16 w-16 rounded object-cover" />
                <span className="flex-1 text-sm text-muted-foreground">Screenshot attached</span>
                <Button type="button" size="icon-sm" variant="ghost" aria-label="Remove screenshot" onClick={() => setImage(null)}><X /></Button>
              </div>
            ) : <Button type="button" variant="outline" size="sm" onClick={() => fileRef.current?.click()}><ImagePlus /> Add screenshot (optional)</Button>}
          </div>
          <div className="sm:col-span-2 flex justify-end"><Button type="submit" loading={send.isPending}><Send /> Send report</Button></div>
        </form>
      )}
      {items.length ? (
        <div className="mt-5 border-t pt-4" data-testid="my-reports">
          <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Your reports</p>
          <ul className="divide-y rounded-lg border">
            {items.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm">
                <span className="num font-medium">{money(r.amount)}</span>
                <span className="text-muted-foreground">{r.date} · {r.method}{r.reference ? ` · ${r.reference}` : ""}</span>
                <Badge variant={STATUS[r.status].variant} className="ml-auto">{STATUS[r.status].label}</Badge>
                {r.status === "pending" ? <Button size="sm" variant="ghost" onClick={() => cancel.mutate(r.id)}>Cancel</Button> : null}
                {r.status === "rejected" && r.note ? <p className="w-full text-xs text-destructive">{r.note}</p> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </SectionCard>
  );
}
