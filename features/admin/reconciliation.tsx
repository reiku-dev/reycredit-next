"use client";
import * as React from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, Image as ImageIcon, Inbox, Plus, XCircle } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CardSkeleton, EmptyState, ErrorState, Field, Money, PageHeader, SectionCard } from "@/components/app/primitives";
import { money } from "@/lib/client/format";
import { useLoans } from "@/lib/client/queries";
import { rpc, rpcRead } from "@/lib/client/rpc";
import type { RpcData } from "@/lib/client/rpc";

type Item = RpcData<"listPaymentSubmissions">["items"][number];
const SELECT = "h-9 w-full rounded-md border border-input bg-card px-3 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring";
const METHODS = ["GCash", "Bank transfer", "BPI", "MariBank", "Cash", "Check", "Other"];
const when = (iso: string) => new Date(iso).toLocaleString("en-PH", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" });
const todayLocal = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

export function usePendingSubmissions() {
  return useQuery({ queryKey: ["submissionsCount"], queryFn: async () => ((await rpc("countPaymentSubmissions")) as { count: number }).count, refetchInterval: 60_000, staleTime: 15_000 });
}

export function Reconciliation() {
  const [status, setStatus] = React.useState("pending");
  const [adding, setAdding] = React.useState(false);
  const q = useQuery({ queryKey: ["submissions", status], queryFn: () => rpcRead("listPaymentSubmissions", { status }), placeholderData: (p) => p });
  const d = q.data;
  return (
    <>
      <PageHeader
        title="Verify payments"
        description="Payments borrowers say they made, and money that arrived but isn't matched to a loan. Nothing here touches a balance until you check your GCash or bank account and press Verify and apply. A screenshot alone is never proof."
        actions={<Button variant="outline" onClick={() => setAdding(true)} disabled={!!d && !d.ready}><Plus /> Add money received</Button>}
      />
      {d && !d.ready ? <Alert variant="warning" className="mb-4">Payment reports aren&apos;t set up yet. Run <code>reconciliation-phase5.sql</code> in Supabase.</Alert> : null}
      <Tabs value={status} onValueChange={setStatus} className="mb-4">
        <TabsList>
          <TabsTrigger value="pending">To verify{d?.counts.pending ? ` (${d.counts.pending})` : ""}</TabsTrigger>
          <TabsTrigger value="applied">Applied</TabsTrigger>
          <TabsTrigger value="rejected">Rejected</TabsTrigger>
          <TabsTrigger value="cancelled">Cancelled</TabsTrigger>
        </TabsList>
      </Tabs>
      {q.isLoading ? <CardSkeleton rows={5} /> : q.error || !d ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !d.items.length ? (
        <SectionCard><EmptyState icon={Inbox} title={status === "pending" ? "Nothing to verify" : "Nothing here"} text={status === "pending" ? "Payments borrowers report in their portal appear here." : "Decided reports are kept here for the record."} /></SectionCard>
      ) : (
        <div className="space-y-4">{d.items.map((it) => <SubmissionCard key={it.id} it={it} />)}</div>
      )}
      <AddReceivedDialog open={adding} onClose={() => setAdding(false)} />
    </>
  );
}

function SubmissionCard({ it }: { it: Item }) {
  const qc = useQueryClient();
  const loans = useLoans();
  const [loanId, setLoanId] = React.useState(it.loanId ? String(it.loanId) : "");
  const [month, setMonth] = React.useState(it.suggestedMonth || "");
  const [amount, setAmount] = React.useState(String(it.amount));
  const [reference, setReference] = React.useState(it.reference);
  const [verified, setVerified] = React.useState(false);
  const [rejecting, setRejecting] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [img, setImg] = React.useState<string | null>(null);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["submissions"] }); void qc.invalidateQueries({ queryKey: ["submissionsCount"] }); void qc.invalidateQueries({ queryKey: ["loans"] }); };
  const apply = useMutation({
    mutationFn: async () => {
      const res = await rpc("applyPaymentSubmission", it.id, { verified, loanId: loanId ? Number(loanId) : undefined, month, amount: Number(amount), reference });
      if (!res.success) throw new Error((res as { msg?: string }).msg || "Couldn't apply.");
      return res as { msg: string };
    },
    onSuccess: (r) => { toast.success("Payment applied", { description: r.msg }); refresh(); },
    onError: (e: Error) => toast.error("Couldn't apply", { description: e.message }),
  });
  const reject = useMutation({
    mutationFn: async () => { const res = await rpc("rejectPaymentSubmission", it.id, reason); if (!res.success) throw new Error((res as { msg?: string }).msg || "Couldn't reject."); },
    onSuccess: () => { toast.success("Report rejected", { description: it.source === "borrower" ? "The borrower was emailed the reason." : undefined }); setRejecting(false); refresh(); },
    onError: (e: Error) => toast.error("Couldn't reject", { description: e.message }),
  });
  const showImg = useMutation({
    mutationFn: async () => { const r = await rpcRead("getSubmissionImage", it.id); return (r as { image: string }).image; },
    onSuccess: (x) => setImg(x),
    onError: (e: Error) => toast.error("Couldn't open the picture", { description: e.message }),
  });
  const bad = it.checks.some((c) => c.level === "bad");
  const pending = it.status === "pending";
  return (
    <SectionCard
      title={<span className="flex flex-wrap items-center gap-2"><Money value={it.amount} /> <span className="text-sm font-normal text-muted-foreground">{it.method}{it.reference ? ` · ${it.reference}` : ""}</span></span>}
      description={<>{it.source === "borrower" ? <>Reported by {it.borrowerName || it.email}</> : <>Money received, noted by admin</>} · paid {it.date} · {when(it.createdAt)}{it.loanName ? <> · <Link className="hover:underline" href={`/admin/loans/${it.loanId}`}>{it.loanName}</Link></> : null}</>}
      actions={pending ? <Badge variant="warning">To verify</Badge> : it.status === "applied" ? <Badge variant="success">Applied</Badge> : it.status === "rejected" ? <Badge variant="danger">Rejected</Badge> : <Badge>Cancelled</Badge>}
    >
      <div data-testid={`submission-${it.id}`}>
        {it.note ? <p className="mb-3 text-sm">“{it.note}”</p> : null}
        {it.checks.length ? (
          <ul className="mb-4 space-y-1.5 text-[13px]">
            {it.checks.map((c, i) => (
              <li key={i} className="flex gap-2">
                {c.level === "ok" ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" /> : c.level === "bad" ? <XCircle className="mt-0.5 size-4 shrink-0 text-destructive" /> : <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />}
                <span>{c.text}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {it.hasImage ? (img ? (
          // eslint-disable-next-line @next/next/no-img-element
          <a href={img} target="_blank" rel="noreferrer"><img src={img} alt="Screenshot sent by the borrower" className="mb-4 max-h-80 rounded-lg border" /></a>
        ) : <Button size="sm" variant="outline" className="mb-4" loading={showImg.isPending} onClick={() => showImg.mutate()}><ImageIcon /> Show screenshot</Button>) : null}
        {!pending ? (
          <p className="text-sm text-muted-foreground">{it.status === "applied" ? "Applied" : it.status === "rejected" ? "Rejected" : "Cancelled"} by {it.decidedBy}{it.decidedAt ? ` on ${when(it.decidedAt)}` : ""}{it.decisionNote ? `: ${it.decisionNote}` : ""}</p>
        ) : (
          <form className="grid gap-3 sm:grid-cols-4" onSubmit={(e) => { e.preventDefault(); apply.mutate(); }}>
            <Field label="Loan" htmlFor={`s-loan-${it.id}`} className="sm:col-span-2">
              <select id={`s-loan-${it.id}`} className={SELECT} value={loanId} onChange={(e) => setLoanId(e.target.value)}>
                <option value="">Choose a loan…</option>
                {(loans.data ?? []).filter((l) => it.source === "admin" || !it.email || String(l.email).toLowerCase() === it.email).map((l) => <option key={l.rowIndex} value={l.rowIndex}>{l.name} — {l.loan}</option>)}
              </select>
            </Field>
            <Field label="For month" htmlFor={`s-month-${it.id}`}><Input id={`s-month-${it.id}`} value={month} onChange={(e) => setMonth(e.target.value)} placeholder="e.g. November 2026" /></Field>
            <Field label="Amount (₱)" htmlFor={`s-amt-${it.id}`}><Input id={`s-amt-${it.id}`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
            <Field label="Reference" htmlFor={`s-ref-${it.id}`} className="sm:col-span-2"><Input id={`s-ref-${it.id}`} value={reference} onChange={(e) => setReference(e.target.value)} /></Field>
            <div className="text-xs text-muted-foreground sm:col-span-2 sm:self-end">{it.billDue ? <>Bill due {money(it.billDue)} · balance {money(it.balance)}</> : null}</div>
            <label className="flex items-start gap-2 text-sm sm:col-span-4">
              <Checkbox checked={verified} onCheckedChange={(v) => setVerified(v === true)} aria-label="I confirmed this money is in our account" data-testid={`verify-${it.id}`} />
              <span>I checked our GCash / bank account and <b>this money is there</b>.</span>
            </label>
            {bad ? <Alert variant="danger" className="sm:col-span-4">There is a red warning above. Read it before applying.</Alert> : null}
            <div className="flex flex-wrap justify-end gap-2 sm:col-span-4">
              <Button type="button" variant="destructive-outline" onClick={() => setRejecting(true)}>Reject</Button>
              <Button type="submit" disabled={!verified} loading={apply.isPending}>Verify and apply</Button>
            </div>
          </form>
        )}
      </div>
      <Dialog open={rejecting} onOpenChange={setRejecting}>
        <DialogContent size="sm">
          <form onSubmit={(e) => { e.preventDefault(); reject.mutate(); }} className="flex min-h-0 flex-1 flex-col">
            <DialogHeader><DialogTitle>Reject this report?</DialogTitle><DialogDescription>{it.source === "borrower" ? "The borrower is emailed this reason. Nothing changes on the loan." : "Nothing changes on any loan."}</DialogDescription></DialogHeader>
            <DialogBody><Field label="Reason" htmlFor={`s-rej-${it.id}`}><Input id={`s-rej-${it.id}`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="e.g. Not found in our GCash history" /></Field></DialogBody>
            <DialogFooter><Button type="button" variant="outline" onClick={() => setRejecting(false)}>Cancel</Button><Button type="submit" variant="destructive" loading={reject.isPending}>Reject</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </SectionCard>
  );
}

function AddReceivedDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const loans = useLoans();
  const [f, setF] = React.useState({ loanId: "", amount: "", date: todayLocal(), method: "GCash", reference: "", note: "" });
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((p) => ({ ...p, [k]: e.target.value }));
  const m = useMutation({
    mutationFn: async () => { const res = await rpc("addUnappliedPayment", { ...f, loanId: f.loanId ? Number(f.loanId) : null, amount: Number(f.amount) }); if (!res.success) throw new Error((res as { msg?: string }).msg || "Couldn't save."); },
    onSuccess: () => { toast.success("Added to Verify payments"); void qc.invalidateQueries({ queryKey: ["submissions"] }); void qc.invalidateQueries({ queryKey: ["submissionsCount"] }); onClose(); setF((p) => ({ ...p, amount: "", reference: "", note: "", loanId: "" })); },
    onError: (e: Error) => toast.error("Couldn't save", { description: e.message }),
  });
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="md">
        <form onSubmit={(e) => { e.preventDefault(); m.mutate(); }} className="flex min-h-0 flex-1 flex-col">
          <DialogHeader><DialogTitle>Add money received</DialogTitle><DialogDescription>A transfer you saw in GCash or the bank that isn&apos;t matched to a loan yet. It waits here until you apply it.</DialogDescription></DialogHeader>
          <DialogBody className="grid gap-4 sm:grid-cols-2">
            <Field label="Loan (if you know it)" htmlFor="ar-loan" className="sm:col-span-2"><select id="ar-loan" className={SELECT} value={f.loanId} onChange={set("loanId")}><option value="">Not sure yet</option>{(loans.data ?? []).map((l) => <option key={l.rowIndex} value={l.rowIndex}>{l.name} — {l.loan}</option>)}</select></Field>
            <Field label="Amount (₱)" htmlFor="ar-amount"><Input id="ar-amount" inputMode="decimal" value={f.amount} onChange={set("amount")} /></Field>
            <Field label="Date received" htmlFor="ar-date"><Input id="ar-date" type="date" max={todayLocal()} value={f.date} onChange={set("date")} /></Field>
            <Field label="Method" htmlFor="ar-method"><select id="ar-method" className={SELECT} value={f.method} onChange={set("method")}>{METHODS.map((x) => <option key={x}>{x}</option>)}</select></Field>
            <Field label="Reference" htmlFor="ar-ref"><Input id="ar-ref" maxLength={60} value={f.reference} onChange={set("reference")} /></Field>
            <Field label="Note (sender name, number…)" htmlFor="ar-note" className="sm:col-span-2"><Input id="ar-note" maxLength={300} value={f.note} onChange={set("note")} /></Field>
          </DialogBody>
          <DialogFooter><Button type="button" variant="outline" onClick={onClose}>Cancel</Button><Button type="submit" loading={m.isPending}>Add</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
