"use client";
import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowRight, Check, TriangleAlert, UserCog, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { Alert } from "@/components/ui/alert";
import { CardSkeleton, EmptyState, ErrorState, PageHeader, SectionCard } from "@/components/app/primitives";
import { rpcRead } from "@/lib/client/rpc";

type Req = Awaited<ReturnType<typeof loadRequests>>["pending"][number];
const loadRequests = async () => {
  const r = await rpcRead("listProfileRequests");
  return r as typeof r & { enabled: boolean };
};

const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString("en-PH", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "");

export function Requests() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["profileRequests"], queryFn: loadRequests, refetchOnWindowFocus: true });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["profileRequests"] }); void qc.invalidateQueries({ queryKey: ["profileRequestsCount"] }); };

  return (
    <>
      <PageHeader title="Requests" description="Borrowers ask to change their profile here. Nothing changes until you approve." />
      {q.isLoading ? <CardSkeleton rows={4} /> : q.error ? (
        <SectionCard><ErrorState error={q.error} onRetry={() => void q.refetch()} /></SectionCard>
      ) : q.data && !q.data.enabled ? (
        <Alert variant="warning">Profile requests are not set up yet. Run <code className="font-mono">profile-requests.sql</code> in the Supabase SQL editor, then refresh.</Alert>
      ) : (
        <div className="space-y-5">
          {q.data?.pending.length ? (
            q.data.pending.map((r) => <RequestCard key={r.id} req={r} onDone={refresh} />)
          ) : (
            <SectionCard><EmptyState icon={UserCog} title="Nothing waiting" text="When a borrower asks to change their details, it shows up here." /></SectionCard>
          )}
          {q.data?.recent.length ? (
            <SectionCard title="Recent decisions" flush>
              <ul className="divide-y border-t">
                {q.data.recent.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3 text-sm">
                    <span className="font-medium">{r.borrowerName}</span>
                    <Badge variant={r.status === "approved" ? "success" : r.status === "declined" ? "danger" : "neutral"}>{r.status}</Badge>
                    <span className="text-muted-foreground">{r.changes.map((c) => c.label).join(", ")}</span>
                    <span className="ml-auto text-xs text-muted-foreground">{when(r.decidedAt || r.createdAt)}</span>
                  </li>
                ))}
              </ul>
            </SectionCard>
          ) : null}
        </div>
      )}
    </>
  );
}

function RequestCard({ req, onDone }: { req: Req; onDone: () => void }) {
  const [note, setNote] = React.useState("");
  const decide = useMutation({
    mutationFn: (approve: boolean) => rpcRead("decideProfileRequest", req.id, approve, note),
    onSuccess: (_r, approve) => { toast.success(approve ? "Approved. The borrower's profile was updated." : "Declined. The borrower was notified."); onDone(); },
    onError: (e: Error) => { toast.error("Couldn't save the decision", { description: e.message }); onDone(); },
  });
  const sensitive = req.changes.some((c) => c.sensitive);
  const stale = req.changes.some((c) => c.stale);
  return (
    <SectionCard title={req.borrowerName} description={`${req.email} · sent ${when(req.createdAt)}`} actions={<Badge variant="warning" dot>Waiting</Badge>}>
      <ul className="divide-y rounded-lg border">
        {req.changes.map((c) => (
          <li key={c.key} className="grid gap-1 px-4 py-3 text-sm sm:grid-cols-[9rem_1fr] sm:gap-3">
            <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground sm:pt-0.5">{c.label}</span>
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <span className="break-words text-muted-foreground line-through decoration-muted-foreground/50">{c.from || "(blank)"}</span>
              <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="break-words font-medium">{c.to || "(blank)"}</span>
            </span>
          </li>
        ))}
      </ul>
      {sensitive ? (
        <Alert variant="warning" className="mt-3"><TriangleAlert />The CC email gets a copy of every statement and receipt, so check it belongs to this borrower before approving.</Alert>
      ) : null}
      {stale ? (
        <Alert variant="info" className="mt-3">Their details were edited after this request was sent, so the &ldquo;before&rdquo; values above may be out of date. Approving still applies the requested values.</Alert>
      ) : null}
      <Textarea className="mt-4" rows={2} maxLength={500} placeholder="Optional note to the borrower (shown in their portal and email)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Note to the borrower" />
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <Button variant="outline" disabled={decide.isPending} onClick={() => decide.mutate(false)} data-testid="request-decline"><X /> Decline</Button>
        <Button loading={decide.isPending} onClick={() => decide.mutate(true)} data-testid="request-approve"><Check /> Approve</Button>
      </div>
    </SectionCard>
  );
}
