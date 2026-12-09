"use client";
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { ScrollText } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Alert } from "@/components/ui/alert";
import { CardSkeleton, EmptyState, ErrorState, PageHeader, SectionCard } from "@/components/app/primitives";
import { rpc } from "@/lib/client/rpc";

interface AuditRow { id: number; at: string; actor: string; actorRole: string; ip: string; action: string; entity: string; entityId: string; loanId: number | null; oldValue: unknown; newValue: unknown; reason: string }
const PAGE = 50;
const ENTITIES = [["", "Everything"], ["payment", "Payments"], ["loan", "Loans"], ["borrower", "Borrowers"], ["user", "Accounts"], ["config", "Settings"], ["bank", "Banks"], ["cash_entry", "Cash flow"], ["export", "Exports"]] as const;
const when = (iso: string) => new Date(iso).toLocaleString("en-PH", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" });
const tone = (a: string): "danger" | "warning" | "info" | "neutral" => (/delete|reverse|declined/.test(a) ? "danger" : /terms|waiver|config|user\./.test(a) ? "warning" : /record|create/.test(a) ? "info" : "neutral");

/** Old -> new, one line per field. Values are shown as stored; secrets never reach the log. */
function Changes({ o, n }: { o: any; n: any }) {
  const flat = (v: any, prefix = ""): [string, string][] => v && typeof v === "object" && !Array.isArray(v)
    ? Object.entries(v).flatMap(([k, x]) => flat(x, prefix ? `${prefix}.${k}` : k))
    : [[prefix, v === null || v === undefined || v === "" ? "—" : String(v)]];
  const oldMap = new Map(flat(o)), newMap = new Map(flat(n));
  const keys = Array.from(new Set([...oldMap.keys(), ...newMap.keys()])).filter(Boolean);
  if (!keys.length) return <span className="text-muted-foreground">—</span>;
  return (
    <ul className="space-y-0.5 text-xs">
      {keys.map((k) => (
        <li key={k}>
          <span className="text-muted-foreground">{k.replace(/_/g, " ")}: </span>
          {oldMap.has(k) ? <><span className="line-through decoration-muted-foreground/60">{oldMap.get(k)}</span> → </> : null}
          <b className="font-medium">{newMap.get(k) ?? "—"}</b>
        </li>
      ))}
    </ul>
  );
}

export function AuditLog() {
  const [entity, setEntity] = React.useState("");
  const [search, setSearch] = React.useState("");
  const [q, setQ] = React.useState("");
  const [page, setPage] = React.useState(0);
  React.useEffect(() => { const t = setTimeout(() => { setQ(search.trim()); setPage(0); }, 350); return () => clearTimeout(t); }, [search]);
  const query = useQuery({
    queryKey: ["auditLog", entity, q, page],
    queryFn: async () => rpc("getAuditLog", { entity: entity || undefined, q: q || undefined, offset: page * PAGE, limit: PAGE }),
    placeholderData: (prev) => prev,
  });
  const d = query.data;
  const failed = d && d.success === false ? d.msg : null;
  const ok = (d && d.success === true ? d : null) as null | { total: number; rows: AuditRow[] };
  return (
    <>
      <PageHeader title="Audit log" description="Every change to loans, payments, waivers, borrowers, settings and accounts: who, when, what changed and why. Records can't be edited or deleted." />
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="flex flex-wrap gap-1.5">
          {ENTITIES.map(([v, label]) => (
            <Button key={v || "all"} size="sm" variant={entity === v ? "default" : "outline"} onClick={() => { setEntity(v); setPage(0); }}>{label}</Button>
          ))}
        </div>
        <Input className="sm:ml-auto sm:max-w-xs" placeholder="Search name, email, reason…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search the audit log" />
      </div>
      {query.isLoading ? <CardSkeleton rows={6} /> : query.error ? (
        <SectionCard><ErrorState error={query.error} onRetry={() => void query.refetch()} /></SectionCard>
      ) : failed ? (
        <Alert variant="warning">{failed}</Alert>
      ) : ok && ok.rows.length === 0 ? (
        <SectionCard><EmptyState icon={ScrollText} title="Nothing here yet" text="Changes are recorded as they happen." /></SectionCard>
      ) : ok ? (
        <SectionCard flush>
          <Table>
            <TableHeader>
              <TableRow><TableHead>When</TableHead><TableHead>Who</TableHead><TableHead>What</TableHead><TableHead>Changes</TableHead><TableHead>Reason</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {ok.rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{when(r.at)}</TableCell>
                  <TableCell className="text-xs">{r.actor}</TableCell>
                  <TableCell className="whitespace-nowrap"><Badge variant={tone(r.action)}>{r.action.replace(/[._]/g, " ")}</Badge>{r.loanId ? <div className="mt-1 text-[11px] text-muted-foreground">loan #{r.loanId}</div> : null}</TableCell>
                  <TableCell><Changes o={r.oldValue} n={r.newValue} /></TableCell>
                  <TableCell className="max-w-[16rem] text-xs text-muted-foreground">{r.reason || "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="flex items-center justify-between border-t px-4 py-3 text-xs text-muted-foreground">
            <span>{ok.total} record{ok.total === 1 ? "" : "s"}{ok.total >= 2000 ? " (latest 2,000 searched)" : ""}</span>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Newer</Button>
              <Button size="sm" variant="outline" disabled={(page + 1) * PAGE >= ok.total} onClick={() => setPage((p) => p + 1)}>Older</Button>
            </div>
          </div>
        </SectionCard>
      ) : null}
    </>
  );
}
