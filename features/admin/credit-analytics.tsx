"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ShieldAlert, XCircle } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CardSkeleton, EmptyState, ErrorState, SectionCard, StatCard } from "@/components/app/primitives";
import { money } from "@/lib/client/format";
import { rpcRead } from "@/lib/client/rpc";

/** Portfolio risk, in words. Guidance only: it never approves, declines or changes a loan. */
export function CreditAnalytics() {
  const q = useQuery({ queryKey: ["creditAnalytics"], queryFn: () => rpcRead("getCreditAnalytics"), staleTime: 60_000 });
  if (q.isLoading) return <CardSkeleton rows={5} />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;
  return (
    <div className="space-y-5" data-testid="credit-analytics">
      <Alert variant="info">
        These numbers and flags are a guide to help you decide. They never approve, decline or change a loan by themselves: every lending decision is yours.
      </Alert>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Money outstanding" value={money(d.outstanding)} hint={`${d.borrowers} borrower${d.borrowers === 1 ? "" : "s"} owing, as of ${d.asOf}`} tone="primary" />
        <StatCard label="At risk: any overdue (PAR 1)" value={`${d.par.d1.pct}%`} hint={`${money(d.par.d1.amount)} in loans with something overdue`} tone="warning" />
        <StatCard label="At risk: over 30 days (PAR 30)" value={`${d.par.d30.pct}%`} hint={`${money(d.par.d30.amount)} · over 90 days: ${d.par.d90.pct}%`} tone="danger" />
        <StatCard label="Top 5 borrowers hold" value={`${d.concentration.top5Pct}%`} hint={`${money(d.concentration.top5)} of what is owed`} tone="neutral" />
      </div>
      <p className="text-xs text-muted-foreground">PAR (portfolio at risk) = the share of all money still owed that sits in loans overdue by more than that many days. The whole balance of such a loan counts, not just the overdue part, because that is what is at risk.</p>

      <div className="grid gap-5 lg:grid-cols-2">
        <SectionCard title="Owed by score grade" description="How much is owed by borrowers in each grade. “New” = not enough billed months to grade yet." flush>
          <Table>
            <TableHeader><TableRow><TableHead>Grade</TableHead><TableHead className="text-right">Borrowers</TableHead><TableHead className="text-right">Owed</TableHead><TableHead className="text-right">Share</TableHead></TableRow></TableHeader>
            <TableBody>
              {d.grades.map((g) => (
                <TableRow key={g.grade}>
                  <TableCell className="font-medium">{g.grade === "new" ? "New" : g.grade}</TableCell>
                  <TableCell className="num text-right">{g.borrowers}</TableCell>
                  <TableCell className="num text-right">{money(g.balance)}</TableCell>
                  <TableCell className="num text-right text-muted-foreground">{g.pct}%</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </SectionCard>
        <SectionCard title="Largest balances" description="Who owes the most right now." flush>
          <Table>
            <TableBody>
              {d.topExposures.slice(0, 6).map((x) => (
                <TableRow key={x.email}>
                  <TableCell><Link className="font-medium hover:underline" href={`/admin/loans/${x.firstLoan}`}>{x.name}</Link><span className="block text-xs text-muted-foreground">{x.activeLoans} active loan{x.activeLoans === 1 ? "" : "s"}</span></TableCell>
                  <TableCell><Badge>{x.grade}</Badge></TableCell>
                  <TableCell className="num text-right font-medium">{money(x.balance)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </SectionCard>
      </div>

      <SectionCard title="Watch list" description="Borrowers with a concrete warning sign, and what it is." flush>
        {!d.watch.length ? <EmptyState icon={ShieldAlert} title="No warning signs" text="Nobody who owes money has a warning sign right now." /> : (
          <Table>
            <TableHeader><TableRow><TableHead>Borrower</TableHead><TableHead>Why</TableHead><TableHead className="text-right">Owed</TableHead></TableRow></TableHeader>
            <TableBody>
              {d.watch.map((w) => (
                <TableRow key={w.email}>
                  <TableCell className="align-top"><Link className="font-medium hover:underline" href={`/admin/loans/${w.firstLoan}`}>{w.name}</Link><span className="block text-xs text-muted-foreground">Grade {w.grade}{w.score !== null ? ` · score ${w.score}` : ""}</span></TableCell>
                  <TableCell>
                    <ul className="space-y-1 text-[13px]">
                      {w.flags.map((f, i) => <li key={i} className="flex gap-1.5">{f.level === "bad" ? <XCircle className="mt-0.5 size-3.5 shrink-0 text-destructive" /> : <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" />}{f.text}</li>)}
                    </ul>
                  </TableCell>
                  <TableCell className="num text-right align-top font-medium">{money(w.balance)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </SectionCard>

      <SectionCard title="How the score works">
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          <li><b className="text-foreground">Paid on time (40%)</b>: share of billed months paid in full within the grace days. Recent months count more.</li>
          <li><b className="text-foreground">How late, when late (20%)</b>: average days late; 30 days late or more counts as zero.</li>
          <li><b className="text-foreground">Paid in full (15%)</b>: share of billed months fully covered.</li>
          <li><b className="text-foreground">Standing today (15%)</b>: how big today&apos;s overdue amount is against a normal month&apos;s bill.</li>
          <li><b className="text-foreground">Track record (10%)</b>: months of history and loans paid off.</li>
        </ul>
        <p className="mt-3 text-xs text-muted-foreground">Grades: A 85+, B 70+, C 55+, D 40+, E below 40. Fewer than a few billed months shows as “Building history”. The score uses only your own records of this borrower, never outside data. Using it to decide on loans may have legal requirements (fair treatment, data privacy): check with your lawyer.</p>
      </SectionCard>
    </div>
  );
}
