"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, CalendarClock, CalendarDays, Gauge, Target, Wallet } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CardSkeleton, EmptyState, ErrorState, Money, SectionCard, StatCard, StatsSkeleton } from "@/components/app/primitives";
import { money, moneyShort, plural } from "@/lib/client/format";
import { rpcRead } from "@/lib/client/rpc";
import { MoneyTooltip } from "./reports";

const BUCKETS = [
  { key: "d30", label: "1–30 days", color: "hsl(var(--warning))" },
  { key: "d60", label: "31–60 days", color: "hsl(var(--info))" },
  { key: "d90", label: "61–90 days", color: "hsl(var(--primary))" },
  { key: "d90p", label: "Over 90 days", color: "hsl(var(--destructive))" },
] as const;
type BucketKey = (typeof BUCKETS)[number]["key"];

const SELECT = "h-9 rounded-md border border-input bg-card px-3 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring";

export function CollectionsDashboard() {
  const q = useQuery({ queryKey: ["collectionsDashboard"], queryFn: () => rpcRead("getCollectionsDashboard"), staleTime: 60_000 });
  const [bank, setBank] = React.useState("");
  const [kind, setKind] = React.useState("");
  const [search, setSearch] = React.useState("");
  if (q.isLoading) return <div className="space-y-4"><StatsSkeleton count={6} /><CardSkeleton rows={6} /></div>;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;
  const needle = search.trim().toLowerCase();
  const fits = (r: { name: string; loan: string; bank: string }) => (!bank || r.bank === bank) && (!needle || r.name.toLowerCase().includes(needle) || r.loan.toLowerCase().includes(needle));
  const overdue = d.overdue.filter((r) => fits(r) && (!kind || r.kind === kind));
  const due = d.due.filter(fits);
  // aging is recomputed from the filtered list so the buckets always match the table under them
  const aging = BUCKETS.map((b) => {
    const rows = d.overdue.filter((r) => fits(r) && r.bucket === b.key);
    return { ...b, amount: rows.reduce((a, r) => a + r.amount, 0), loans: rows.length };
  });
  const overdueTotal = aging.reduce((a, b) => a + b.amount, 0);
  const k = d.kpi;
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
        <StatCard label={`Expected, ${d.thisMonthLabel}`} value={<Money value={k.expected} />} hint="instalments due this month" icon={Target} tone="info" />
        <StatCard label="Collected this month" value={<Money value={k.collected} />} hint={k.efficiency === null ? "nothing due yet" : `${k.efficiency}% of expected`} icon={Wallet} tone="success" />
        <StatCard label="Overdue" value={<Money value={k.overdue} />} hint={`${plural(k.overdueLoans, "loan")} · ${k.partial} partial · ${k.missed} missed`} icon={AlertTriangle} tone="danger" />
        <StatCard label="Due today" value={k.dueToday} hint={<Money value={k.dueTodayAmount} />} icon={CalendarClock} tone="warning" />
        <StatCard label="Due in the next 7 days" value={k.dueWeek} hint={<Money value={k.dueWeekAmount} />} icon={CalendarDays} tone="neutral" />
        <StatCard label="Collection efficiency" value={k.efficiency === null ? "—" : `${k.efficiency}%`} hint="collected ÷ expected, this month" icon={Gauge} tone="primary" />
      </div>

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filters">
        <select aria-label="Filter by bank" className={SELECT} value={bank} onChange={(e) => setBank(e.target.value)}>
          <option value="">All banks</option>
          {d.banks.map((b) => <option key={b} value={b}>{b}</option>)}
        </select>
        <select aria-label="Filter overdue by status" className={SELECT} value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">Partial and missed</option>
          <option value="partial">Partial only</option>
          <option value="missed">Missed only</option>
        </select>
        <Input aria-label="Search borrower or loan" className="h-9 w-56" placeholder="Search borrower or loan" value={search} onChange={(e) => setSearch(e.target.value)} />
        <span className="text-xs text-muted-foreground">As of {d.asOf}</span>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <SectionCard title="Expected vs collected" description="Last 6 months. Expected = instalments and fees that fell due that month.">
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={d.months} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
                <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 12, fill: "hsl(var(--muted-foreground))" }} />
                <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 12, fill: "hsl(var(--muted-foreground))" }} tickFormatter={moneyShort} width={56} />
                <Tooltip cursor={{ fill: "hsl(var(--accent))" }} content={<MoneyTooltip />} />
                <Legend iconType="square" wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="expected" name="Expected" fill="hsl(var(--muted-foreground) / 0.45)" radius={[4, 4, 0, 0]} maxBarSize={28} />
                <Bar dataKey="collected" name="Collected" fill="hsl(var(--primary))" radius={[4, 4, 0, 0]} maxBarSize={28} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </SectionCard>

        <SectionCard title="Overdue by age" description="Each loan's whole overdue amount sits in the bucket of its oldest unpaid due date.">
          <div className="h-48">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={aging} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
                <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 12, fill: "hsl(var(--muted-foreground))" }} />
                <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 12, fill: "hsl(var(--muted-foreground))" }} tickFormatter={moneyShort} width={56} />
                <Tooltip cursor={{ fill: "hsl(var(--accent))" }} content={<MoneyTooltip />} />
                <Bar dataKey="amount" name="Overdue" fill="hsl(var(--destructive))" radius={[4, 4, 0, 0]} maxBarSize={44} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {aging.map((b) => (
              <div key={b.key} className="rounded-lg border px-3 py-2" data-testid={`aging-${b.key}`}>
                <p className="text-[11.5px] text-muted-foreground">{b.label}</p>
                <p className="num text-sm font-semibold">{money(b.amount)}</p>
                <p className="text-[11.5px] text-muted-foreground">{plural(b.loans, "loan")}{overdueTotal > 0 ? ` · ${Math.round((b.amount / overdueTotal) * 100)}%` : ""}</p>
              </div>
            ))}
          </div>
        </SectionCard>
      </div>

      <SectionCard title="Overdue loans" description="Oldest first. Partial = paid something since it went overdue. Missed = nothing paid since." flush>
        {overdue.length === 0 ? (
          <EmptyState icon={Target} title="Nothing overdue" text={d.overdue.length ? "No overdue loans match these filters." : "Every loan is up to date."} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow><TableHead>Borrower</TableHead><TableHead>Bank</TableHead><TableHead>Overdue since</TableHead><TableHead>Age</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Overdue</TableHead><TableHead className="text-right">Balance</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {overdue.map((r) => (
                <TableRow key={r.row}>
                  <TableCell>
                    <Link className="font-medium hover:underline" href={`/admin/loans/${r.row}`}>{r.name}</Link>
                    <span className="block text-xs text-muted-foreground">{r.loan}{r.contact ? ` · ${r.contact}` : ""}</span>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{r.bank || "—"}</TableCell>
                  <TableCell className="whitespace-nowrap">{r.since}</TableCell>
                  <TableCell className="whitespace-nowrap">{r.daysOverdue} days</TableCell>
                  <TableCell><Badge variant={r.kind === "partial" ? "warning" : "danger"}>{r.kind === "partial" ? "Partial" : "Missed"}</Badge></TableCell>
                  <TableCell className="num text-right font-medium">{money(r.amount)}</TableCell>
                  <TableCell className="num text-right text-muted-foreground">{money(r.balance)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </SectionCard>

      <div className="grid gap-5 lg:grid-cols-2">
        <SectionCard title="Due today and this week" description="The next unpaid instalment of each loan, within 7 days." flush>
          {due.length === 0 ? (
            <EmptyState icon={CalendarClock} title="Nothing due" text="No instalments fall due in the next 7 days." />
          ) : (
            <Table>
              <TableBody>
                {due.map((r) => (
                  <TableRow key={r.row}>
                    <TableCell>
                      <Link className="font-medium hover:underline" href={`/admin/loans/${r.row}`}>{r.name}</Link>
                      <span className="block text-xs text-muted-foreground">{r.loan}</span>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{r.dueDate}</TableCell>
                    <TableCell>{r.when === "today" ? <Badge variant="warning">Today</Badge> : <Badge>This week</Badge>}</TableCell>
                    <TableCell className="num text-right font-medium">{money(r.amount)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </SectionCard>

        <SectionCard title="By collector" description="Who recorded the payments, all time and this month. Payments recorded before this feature show as “Not recorded”." flush>
          {d.collectors.length === 0 ? (
            <EmptyState icon={Wallet} title="No payments yet" text="Collector totals appear once payments are recorded." />
          ) : (
            <Table>
              <TableHeader><TableRow><TableHead>Collector</TableHead><TableHead className="text-right">Payments</TableHead><TableHead className="text-right">This month</TableHead><TableHead className="text-right">All time</TableHead></TableRow></TableHeader>
              <TableBody>
                {d.collectors.map((c) => (
                  <TableRow key={c.name}>
                    <TableCell className="font-medium">{c.name}</TableCell>
                    <TableCell className="num text-right text-muted-foreground">{c.count}</TableCell>
                    <TableCell className="num text-right">{money(c.thisMonth)}</TableCell>
                    <TableCell className="num text-right font-medium">{money(c.amount)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </SectionCard>
      </div>
    </div>
  );
}
export type { BucketKey };
