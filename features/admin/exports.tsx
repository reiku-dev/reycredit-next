"use client";
import * as React from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Download, Lock } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { CardSkeleton, ErrorState, Field, PageHeader, SectionCard } from "@/components/app/primitives";
import { rpc, rpcRead } from "@/lib/client/rpc";

/** Saves text as a file in the browser. The CSV starts with a byte-order mark so Excel reads peso signs and accents correctly. */
function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function Exports() {
  const list = useQuery({ queryKey: ["exportList"], queryFn: () => rpcRead("getExportList"), staleTime: Infinity });
  const [from, setFrom] = React.useState("");
  const [to, setTo] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [busy, setBusy] = React.useState("");
  const run = useMutation({
    mutationFn: async (key: string) => {
      setBusy(key);
      const res = await rpc("exportReport", key, { from: from || undefined, to: to || undefined, confirmPassword: password });
      if (!res.success) throw new Error((res as { msg?: string }).msg || "Couldn't export.");
      return res as { filename: string; csv: string; rows: number; label: string };
    },
    onSuccess: (r) => { download(r.filename, r.csv); toast.success(`${r.label}: ${r.rows} row${r.rows === 1 ? "" : "s"}`, { description: r.filename }); },
    onError: (e: Error) => toast.error("Couldn't export", { description: e.message }),
    onSettled: () => setBusy(""),
  });
  return (
    <>
      <PageHeader title="Exports" description="Download reports as CSV files that open in Excel. Every export is recorded in the audit log." />
      <Alert variant="warning" className="mb-5">
        Exports that include borrowers&apos; names, emails, phone numbers or addresses need your password. These files hold personal information: keep them private, don&apos;t send them over chat or public email, and delete them when you&apos;re done.
      </Alert>
      {list.isLoading ? <CardSkeleton rows={6} /> : list.error || !list.data ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : (
        <div className="grid gap-5 lg:grid-cols-3">
          <SectionCard title="Options" className="lg:col-span-1">
            <div className="space-y-4">
              <Field label="From (optional)" htmlFor="ex-from"><Input id="ex-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
              <Field label="To (optional)" htmlFor="ex-to"><Input id="ex-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
              <Field label="Your password (for reports with personal details)" htmlFor="ex-pw"><Input id="ex-pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
              <p className="text-xs text-muted-foreground">Dates apply to payments, collections, releases, cash flow, cash entries and the audit log.</p>
            </div>
          </SectionCard>
          <SectionCard title="Reports" className="lg:col-span-2" flush>
            <Table>
              <TableBody>
                {list.data.reports.map((r) => (
                  <TableRow key={r.key}>
                    <TableCell className="font-medium">{r.label}{r.needsPassword ? <Badge variant="warning" className="ml-2"><Lock className="mr-1 size-3" />personal details</Badge> : null}</TableCell>
                    <TableCell className="text-right">
                      <Button size="sm" variant="outline" aria-label={`Download ${r.label}`} loading={busy === r.key} disabled={!!busy && busy !== r.key} onClick={() => run.mutate(r.key)}><Download /> CSV</Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </SectionCard>
        </div>
      )}
    </>
  );
}
