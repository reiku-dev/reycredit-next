"use client";
import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Ban, HandCoins, Pencil, PiggyBank, Plus, Receipt, TrendingDown, TrendingUp } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CardSkeleton, EmptyState, ErrorState, Field, KeyValue, Money, PageHeader, SectionCard, StatCard, StatsSkeleton } from "@/components/app/primitives";
import { money, moneyShort } from "@/lib/client/format";
import { rpc, rpcRead } from "@/lib/client/rpc";
import type { RpcData } from "@/lib/client/rpc";
import { MoneyTooltip } from "./reports";

type Flow = RpcData<"getCashFlow">;
type Entry = Flow["entries"][number];
const SELECT = "h-9 w-full rounded-md border border-input bg-card px-3 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring";
const todayLocal = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const THRESH = "hsl(var(--muted-foreground))";

export function CashFlow() {
  const qc = useQueryClient();
  const [from, setFrom] = React.useState("");
  const [to, setTo] = React.useState("");
  const [editing, setEditing] = React.useState<Entry | "new" | null>(null);
  const [voiding, setVoiding] = React.useState<Entry | null>(null);
  const [kindFilter, setKindFilter] = React.useState("");
  const q = useQuery({ queryKey: ["cashFlow", from, to], queryFn: () => rpcRead("getCashFlow", { from: from || undefined, to: to || undefined }), placeholderData: (p) => p });
  const done = () => void qc.invalidateQueries({ queryKey: ["cashFlow"] });
  const d = q.data;
  return (
    <>
      <PageHeader
        title="Cash flow"
        description="Money in and out, by month. Loan payments and releases come from the loans themselves; add capital, expenses and other money here. Only the interest, fees and penalties inside a payment count as income. Principal coming back is not income."
        actions={<Button onClick={() => setEditing("new")} disabled={!!d && !d.ready}><Plus /> Add entry</Button>}
      />
      {q.isLoading ? (
        <div className="space-y-4"><StatsSkeleton /><CardSkeleton rows={6} /></div>
      ) : q.error || !d ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <Body d={d} from={from} to={to} setFrom={setFrom} setTo={setTo} kindFilter={kindFilter} setKindFilter={setKindFilter} onEdit={setEditing} onVoid={setVoiding} />
      )}
      {d ? <EntryDialog entry={editing} kinds={d.kinds} categories={d.categories} onClose={() => setEditing(null)} onSaved={done} /> : null}
      <VoidDialog entry={voiding} onClose={() => setVoiding(null)} onDone={done} />
    </>
  );
}

function Body({ d, from, to, setFrom, setTo, kindFilter, setKindFilter, onEdit, onVoid }: { d: Flow; from: string; to: string; setFrom: (v: string) => void; setTo: (v: string) => void; kindFilter: string; setKindFilter: (v: string) => void; onEdit: (e: Entry) => void; onVoid: (e: Entry) => void }) {
  const t = d.totals;
  const entries = d.entries.filter((e) => !kindFilter || e.kind === kindFilter);
  return (
    <div className="space-y-5">
      {!d.ready ? <Alert variant="warning"><b>Expenses and capital aren&apos;t set up yet.</b> Run <code>cashflow-phase3.sql</code> in Supabase, then refresh. Loan payments and releases below already work.</Alert> : null}
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs text-muted-foreground">From<Input aria-label="From month" type="month" className="mt-1 h-9 w-40" value={from || d.from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="text-xs text-muted-foreground">To<Input aria-label="To month" type="month" className="mt-1 h-9 w-40" value={to || d.to} onChange={(e) => setTo(e.target.value)} /></label>
        {from || to ? <Button variant="ghost" size="sm" onClick={() => { setFrom(""); setTo(""); }}>Last 12 months</Button> : null}
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Cash balance" value={<Money value={d.closing} />} hint={`${d.to} · started this range at ${money(d.opening)}`} icon={PiggyBank} tone="primary" />
        <StatCard label="Income (interest, fees, penalties, other)" value={<Money value={t.income} />} hint={`of ${money(t.collected)} collected; ${money(t.principalBack)} was principal`} icon={TrendingUp} tone="success" />
        <StatCard label="Expenses" value={<Money value={t.expenses} />} hint={`profit ${money(t.profit)}`} icon={TrendingDown} tone="danger" />
        <StatCard label="Loans released" value={<Money value={t.releases} />} hint={`net cash flow ${money(t.net)}`} icon={HandCoins} tone="info" />
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <SectionCard title="Income vs expenses" description="Income excludes principal returned, capital and withdrawals.">
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={d.months} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
                <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 12, fill: THRESH }} />
                <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 12, fill: THRESH }} tickFormatter={moneyShort} width={56} />
                <Tooltip cursor={{ fill: "hsl(var(--accent))" }} content={<MoneyTooltip />} />
                <Legend iconType="square" wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="income" name="Income" fill="hsl(var(--success))" radius={[4, 4, 0, 0]} maxBarSize={26} />
                <Bar dataKey="expenses" name="Expenses" fill="hsl(var(--destructive))" radius={[4, 4, 0, 0]} maxBarSize={26} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </SectionCard>
        <SectionCard title="Cash balance" description="Running balance: everything in minus everything out, including loans released. It starts at zero, so add your starting capital as an entry for it to match your real cash.">
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={d.months} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
                <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 12, fill: THRESH }} />
                <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 12, fill: THRESH }} tickFormatter={moneyShort} width={56} />
                <Tooltip content={<MoneyTooltip />} />
                <Line type="monotone" dataKey="balance" name="Balance" stroke="hsl(var(--primary))" strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </SectionCard>
      </div>

      <div className="grid gap-5 lg:grid-cols-3">
        <SectionCard title="Income statement" description={`${d.from} to ${d.to}, cash basis`} className="lg:col-span-1">
          <KeyValue rows={[
            { label: "Interest collected", value: <Money value={t.interest} /> },
            { label: "Processing fees collected", value: <Money value={t.fees} /> },
            { label: "Penalties and late fees", value: <Money value={t.charges} /> },
            { label: "Other income", value: <Money value={t.otherIncome} /> },
            { label: <b>Total income</b>, value: <b><Money value={t.income} /></b> },
            { label: "Expenses", value: <Money value={-t.expenses} /> },
            { label: <b>Profit</b>, value: <b><Money value={t.profit} /></b> },
          ]} />
          <p className="mt-3 text-xs text-muted-foreground">Not income: principal returned ({money(t.principalBack)}), capital added ({money(t.capitalIn)}), owner withdrawals ({money(t.withdrawals)}).</p>
          {d.expensesByCategory.length ? (
            <div className="mt-4 border-t pt-3">
              <p className="mb-1 text-xs font-medium text-muted-foreground">Expenses by category</p>
              {d.expensesByCategory.map((c) => <p key={c.category} className="flex justify-between py-0.5 text-[13px]"><span>{c.category}</span><span className="num">{money(c.amount)}</span></p>)}
            </div>
          ) : null}
        </SectionCard>
        <SectionCard title="By month" className="lg:col-span-2" flush>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow><TableHead>Month</TableHead><TableHead className="text-right">Collected</TableHead><TableHead className="text-right">Released</TableHead><TableHead className="text-right">Capital</TableHead><TableHead className="text-right">Expenses</TableHead><TableHead className="text-right">Net</TableHead><TableHead className="text-right">Balance</TableHead></TableRow>
              </TableHeader>
              <TableBody>
                {[...d.months].reverse().map((m) => (
                  <TableRow key={m.key}>
                    <TableCell className="font-medium">{m.label}</TableCell>
                    <TableCell className="num text-right">{money(m.collected)}</TableCell>
                    <TableCell className="num text-right text-muted-foreground">{money(m.releases)}</TableCell>
                    <TableCell className="num text-right text-muted-foreground">{money(m.capitalIn)}</TableCell>
                    <TableCell className="num text-right">{money(m.expenses + m.withdrawals + m.otherOut)}</TableCell>
                    <TableCell className={`num text-right font-medium ${m.net < 0 ? "text-destructive" : ""}`}>{money(m.net)}</TableCell>
                    <TableCell className="num text-right font-medium">{money(m.balance)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </SectionCard>
      </div>

      <SectionCard
        title="Entries"
        description="Capital, expenses and other money you added. Entries are never deleted: void one if it was a mistake."
        actions={<select aria-label="Filter entries" className={SELECT + " !w-44"} value={kindFilter} onChange={(e) => setKindFilter(e.target.value)}><option value="">All kinds</option>{d.kinds.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}</select>}
        flush
      >
        {entries.length === 0 ? (
          <EmptyState icon={Receipt} title="No entries in this range" text="Add capital, an expense, or other money to see it here." />
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Kind</TableHead><TableHead>Category / description</TableHead><TableHead>Reference</TableHead><TableHead className="text-right">Amount</TableHead><TableHead /></TableRow></TableHeader>
              <TableBody>
                {entries.map((e) => (
                  <TableRow key={e.id} className={e.status === "voided" ? "opacity-60" : ""}>
                    <TableCell className="whitespace-nowrap">{e.date}</TableCell>
                    <TableCell><Badge variant={d.kinds.find((k) => k.key === e.kind)?.direction === "in" ? "success" : "danger"}>{e.kindLabel}</Badge></TableCell>
                    <TableCell>
                      <span className={e.status === "voided" ? "line-through" : "font-medium"}>{e.category || "—"}</span>
                      {e.description ? <span className="block text-xs text-muted-foreground">{e.description}</span> : null}
                      {e.status === "voided" ? <span className="block text-xs text-destructive">Voided by {e.voidedBy}: {e.voidReason}</span> : <span className="block text-xs text-muted-foreground">by {e.createdBy}</span>}
                    </TableCell>
                    <TableCell className="text-muted-foreground">{e.reference || "—"}</TableCell>
                    <TableCell className="num text-right font-medium">{money(e.amount)}</TableCell>
                    <TableCell className="whitespace-nowrap text-right">
                      {e.status === "active" ? (
                        <>
                          <Button variant="ghost" size="icon-sm" aria-label={`Edit entry ${e.id}`} onClick={() => onEdit(e)}><Pencil /></Button>
                          <Button variant="ghost" size="icon-sm" aria-label={`Void entry ${e.id}`} onClick={() => onVoid(e)}><Ban /></Button>
                        </>
                      ) : <Badge>Voided</Badge>}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </SectionCard>
    </div>
  );
}

function EntryDialog({ entry, kinds, categories, onClose, onSaved }: { entry: Entry | "new" | null; kinds: Flow["kinds"]; categories: string[]; onClose: () => void; onSaved: () => void }) {
  const isNew = entry === "new";
  const e = entry && entry !== "new" ? entry : null;
  const [f, setF] = React.useState({ kind: "expense", amount: "", date: todayLocal(), category: "", description: "", reference: "", reason: "" });
  React.useEffect(() => {
    if (!entry) return;
    setF(e ? { kind: e.kind, amount: String(e.amount), date: e.date, category: e.category, description: e.description, reference: e.reference, reason: "" } : { kind: "expense", amount: "", date: todayLocal(), category: "", description: "", reference: "", reason: "" });
  }, [entry]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: string) => (ev: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((p) => ({ ...p, [k]: ev.target.value }));
  const save = useMutation({
    mutationFn: async () => {
      const body = { kind: f.kind, amount: Number(f.amount), date: f.date, category: f.category, description: f.description, reference: f.reference };
      const res = isNew ? await rpc("addCashEntry", body) : await rpc("updateCashEntry", e!.id, { ...body, reason: f.reason });
      if (!res.success) throw new Error((res as { msg?: string }).msg || "Couldn't save.");
    },
    onSuccess: () => { toast.success(isNew ? "Entry added" : "Entry updated"); onSaved(); onClose(); },
    onError: (err: Error) => toast.error("Couldn't save", { description: err.message }),
  });
  return (
    <Dialog open={!!entry} onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="md">
        <form onSubmit={(ev) => { ev.preventDefault(); save.mutate(); }} className="flex min-h-0 flex-1 flex-col">
          <DialogHeader>
            <DialogTitle>{isNew ? "Add cash entry" : "Edit entry"}</DialogTitle>
            <DialogDescription>{isNew ? "Capital you put in, an expense, money you took out, or other income." : "The old and new values are saved in the audit log."}</DialogDescription>
          </DialogHeader>
          <DialogBody className="grid gap-4 sm:grid-cols-2">
            <Field label="Kind" htmlFor="ce-kind"><select id="ce-kind" className={SELECT} value={f.kind} onChange={set("kind")}>{kinds.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}</select></Field>
            <Field label="Amount (₱)" htmlFor="ce-amount"><Input id="ce-amount" inputMode="decimal" value={f.amount} onChange={set("amount")} placeholder="0.00" /></Field>
            <Field label="Date" htmlFor="ce-date"><Input id="ce-date" type="date" max={todayLocal()} value={f.date} onChange={set("date")} /></Field>
            <Field label={f.kind === "expense" ? "Category" : "Category (optional)"} htmlFor="ce-cat">
              <Input id="ce-cat" list="ce-cats" maxLength={60} value={f.category} onChange={set("category")} placeholder="Rent, salary, internet…" />
              <datalist id="ce-cats">{categories.map((c) => <option key={c} value={c} />)}</datalist>
            </Field>
            <Field label="Description" htmlFor="ce-desc" className="sm:col-span-2"><Input id="ce-desc" maxLength={200} value={f.description} onChange={set("description")} /></Field>
            <Field label="Receipt / reference (optional)" htmlFor="ce-ref" className="sm:col-span-2"><Input id="ce-ref" maxLength={60} value={f.reference} onChange={set("reference")} /></Field>
            {!isNew ? <Field label="Reason for the change" htmlFor="ce-reason" className="sm:col-span-2"><Input id="ce-reason" maxLength={300} value={f.reason} onChange={set("reason")} placeholder="e.g. The bill was 1,600, not 1,500" /></Field> : null}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={save.isPending}>{isNew ? "Add entry" : "Save changes"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function VoidDialog({ entry, onClose, onDone }: { entry: Entry | null; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = React.useState("");
  const [password, setPassword] = React.useState("");
  React.useEffect(() => { if (!entry) { setReason(""); setPassword(""); } }, [entry]);
  const m = useMutation({
    mutationFn: async () => { const res = await rpc("voidCashEntry", entry!.id, reason, password); if (!res.success) throw new Error((res as { msg?: string }).msg || "Couldn't void."); },
    onSuccess: () => { toast.success("Entry voided", { description: "It stays in the list and the audit log." }); onDone(); onClose(); },
    onError: (err: Error) => toast.error("Couldn't void", { description: err.message }),
  });
  return (
    <Dialog open={!!entry} onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <form onSubmit={(ev) => { ev.preventDefault(); m.mutate(); }} className="flex min-h-0 flex-1 flex-col">
          <DialogHeader>
            <DialogTitle>Void this entry?</DialogTitle>
            <DialogDescription>{entry ? <>{entry.kindLabel} · <Money value={entry.amount} /> · {entry.date}. It stops counting in cash flow. Nothing is deleted.</> : null}</DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-4">
            <Field label="Reason" htmlFor="cv-reason"><Input id="cv-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="e.g. Entered twice" /></Field>
            <Field label="Your password (to confirm)" htmlFor="cv-pw"><Input id="cv-pw" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="destructive" loading={m.isPending}>Void entry</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
