"use client";
import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Bell } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CardSkeleton, EmptyState, ErrorState, Field, SectionCard } from "@/components/app/primitives";
import { keys, useConfig } from "@/lib/client/queries";
import { rpc, rpcRead } from "@/lib/client/rpc";

const SELECT = "h-9 rounded-md border border-input bg-card px-3 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring";
const when = (iso: string) => new Date(iso).toLocaleString("en-PH", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" });
const PREF_LABEL: Record<string, string> = {
  email_reminders: "reminder emails", email_announcements: "announcement emails", push_reminders: "reminder notifications",
  push_statements: "statement notifications", push_payments: "payment notifications", push_updates: "update notifications",
};

/** Settings → Notifications: switch the scheduled jobs on or off and choose the reminder days. */
export function NotificationSettings() {
  const { data, isLoading, error, refetch } = useConfig();
  const qc = useQueryClient();
  const [days, setDays] = React.useState("");
  React.useEffect(() => { if (data) setDays(String((data as Record<string, string>).REMINDER_DAYS ?? "3,2,1,0")); }, [data]);
  const save = useMutation({
    mutationFn: async (patch: Record<string, string>) => {
      const res = await rpc("saveConfig", patch);
      if (!res.success) throw new Error((res as { msg?: string }).msg || "Couldn't save.");
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: keys.config }); toast.success("Saved"); },
    onError: (e: Error) => toast.error("Couldn't save", { description: e.message }),
  });
  if (isLoading) return <CardSkeleton rows={4} />;
  if (error || !data) return <ErrorState error={error} onRetry={() => void refetch()} />;
  const cfg = data as Record<string, string>;
  const on = (k: string) => String(cfg[k] ?? "on").toLowerCase() !== "off";
  return (
    <div className="space-y-5">
      <SectionCard title="Scheduled messages" description="Sent by the daily job. Each reminder and each monthly statement goes out once: running the job twice, or at the same moment, never sends a second copy.">
        <div className="space-y-5">
          <div className="flex items-start justify-between gap-4">
            <div><label htmlFor="ns-rem" className="text-sm font-medium">Due-date reminders</label><p className="mt-0.5 text-sm text-muted-foreground">Email (and phone notification) before each due date. The Send reminder button on a loan works either way.</p></div>
            <Switch id="ns-rem" aria-label="Due-date reminders" checked={on("NOTIFY_REMINDERS")} disabled={save.isPending} onCheckedChange={(v) => save.mutate({ NOTIFY_REMINDERS: v ? "on" : "off" })} />
          </div>
          <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); save.mutate({ REMINDER_DAYS: days }); }}>
            <Field label="Remind this many days before the due date" htmlFor="ns-days" hint="Comma-separated, 0 = on the due date. Example: 3,1,0">
              <Input id="ns-days" className="w-48" value={days} onChange={(e) => setDays(e.target.value)} />
            </Field>
            <Button type="submit" variant="outline" loading={save.isPending}>Save days</Button>
          </form>
          <div className="flex items-start justify-between gap-4 border-t pt-4">
            <div><label htmlFor="ns-stm" className="text-sm font-medium">Monthly statements</label><p className="mt-0.5 text-sm text-muted-foreground">Statement of account with PDF, on each bank&apos;s statement day.</p></div>
            <Switch id="ns-stm" aria-label="Monthly statements" checked={on("NOTIFY_STATEMENTS")} disabled={save.isPending} onCheckedChange={(v) => save.mutate({ NOTIFY_STATEMENTS: v ? "on" : "off" })} />
          </div>
        </div>
      </SectionCard>
      <Alert variant="info">
        Borrowers choose for themselves in their portal (Profile → Notifications): reminder emails, announcement emails, and which phone notifications they get.
        Statements, receipts, loan documents and late-fee notices are always emailed because they are records of the account.
      </Alert>
    </div>
  );
}

/** Email log → Delivery log: every automatic email and phone notification, with the reason anything was skipped or failed. */
export function DeliveryLog() {
  const [channel, setChannel] = React.useState("");
  const [status, setStatus] = React.useState("");
  const [kind, setKind] = React.useState("");
  const [search, setSearch] = React.useState("");
  const [q, setQ] = React.useState("");
  const [page, setPage] = React.useState(0);
  React.useEffect(() => { const t = setTimeout(() => { setQ(search.trim()); setPage(0); }, 350); return () => clearTimeout(t); }, [search]);
  const query = useQuery({
    queryKey: ["deliveryLog", channel, status, kind, q, page],
    queryFn: () => rpcRead("getDeliveryLog", { channel: channel || undefined, status: status || undefined, kind: kind || undefined, q: q || undefined, offset: page * 50, limit: 50 }),
    placeholderData: (p) => p,
  });
  const d = query.data;
  return (
    <div className="space-y-4">
      {d && !d.ready ? <Alert variant="warning">The delivery log isn&apos;t set up yet. Run <code>notifications-phase4.sql</code> in Supabase.</Alert> : null}
      {d && d.optedOut ? (
        <p className="text-sm text-muted-foreground" data-testid="opted-out">
          Borrowers who turned something off: {Object.entries(d.optedOut).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${PREF_LABEL[k] || k}`).join(" · ") || "none"}.
        </p>
      ) : null}
      <SectionCard flush>
        <div className="flex flex-wrap gap-2 border-b p-4">
          <Input aria-label="Search the delivery log" className="h-9 w-56" placeholder="Email, loan no. or detail" value={search} onChange={(e) => setSearch(e.target.value)} />
          <select aria-label="Channel" className={SELECT} value={channel} onChange={(e) => { setChannel(e.target.value); setPage(0); }}><option value="">Email and phone</option><option value="email">Email</option><option value="push">Phone</option></select>
          <select aria-label="Status" className={SELECT} value={status} onChange={(e) => { setStatus(e.target.value); setPage(0); }}><option value="">Any status</option><option value="sent">Sent</option><option value="failed">Failed</option><option value="skipped">Skipped</option><option value="pending">Sending</option></select>
          <select aria-label="Kind" className={SELECT} value={kind} onChange={(e) => { setKind(e.target.value); setPage(0); }}><option value="">Every kind</option>{(d?.kinds || []).map((k) => <option key={k} value={k}>{k.replace(/_/g, " ")}</option>)}</select>
        </div>
        {query.isLoading ? <CardSkeleton rows={5} /> : query.error ? <ErrorState error={query.error} onRetry={() => void query.refetch()} /> : !d || !d.rows.length ? (
          <EmptyState icon={Bell} title="Nothing here yet" text="Scheduled reminders, statements, receipts and phone notifications appear here as they go out." />
        ) : (
          <>
            <Table>
              <TableHeader><TableRow><TableHead>When</TableHead><TableHead>What</TableHead><TableHead>To</TableHead><TableHead>Status</TableHead><TableHead>Detail</TableHead></TableRow></TableHeader>
              <TableBody>
                {d.rows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="whitespace-nowrap text-muted-foreground">{when(r.at)}<span className="block text-xs">by {r.by}</span></TableCell>
                    <TableCell><Badge>{r.kind.replace(/_/g, " ")}</Badge> <span className="text-xs text-muted-foreground">{r.channel === "push" ? "phone" : "email"}{r.loanId ? ` · loan ${r.loanId}` : ""}</span></TableCell>
                    <TableCell className="max-w-[14rem] truncate">{r.recipient}</TableCell>
                    <TableCell><Badge variant={r.status === "sent" ? "success" : r.status === "failed" ? "danger" : r.status === "skipped" ? "warning" : "info"} dot>{r.status === "pending" ? "sending" : r.status}</Badge></TableCell>
                    <TableCell className="max-w-[22rem] text-xs text-muted-foreground">{r.detail}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <div className="flex items-center justify-between border-t px-4 py-3 text-sm text-muted-foreground">
              <span>{d.total} record{d.total === 1 ? "" : "s"}</span>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>Newer</Button>
                <Button size="sm" variant="outline" disabled={(page + 1) * 50 >= d.total} onClick={() => setPage(page + 1)}>Older</Button>
              </div>
            </div>
          </>
        )}
      </SectionCard>
    </div>
  );
}
