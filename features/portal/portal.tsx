"use client";
import * as React from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { toast } from "sonner";
import { CalendarClock, Clock, CreditCard, KeyRound, LifeBuoy, LogOut, Mail, MapPin, Phone, Receipt, UserRound, Wallet } from "lucide-react";
import type { LoanDetail } from "@/lib/functions";
import { Brand } from "@/components/app/brand";
import { InstallPrompt } from "@/components/app/install-prompt";
import { NotificationsBell, NotificationsPrompt } from "@/features/portal/notifications";
import Link from "next/link";
import { Art } from "@/components/app/holiday-art";
import { MoneyBackdrop } from "@/components/app/money-backdrop";
import { useHolidaySeason } from "@/lib/client/use-season";
import { LOOKS, type SeasonId } from "@/lib/season";
import { SiteFooter } from "@/components/app/site-footer";
import { ProfileSection, useProfileRequests } from "@/features/portal/profile";
import { LoanDocuments, NotificationSettingsCard, ReceiptButton } from "@/features/portal/documents";
import { ReportPayment } from "@/features/portal/report-payment";
import { Avatar, CardSkeleton, CopyButton, EmptyState, ErrorState, Field, KeyValue, Money, SectionCard, StatusBadge, ThemeToggle, Tile } from "@/components/app/primitives";
import { useSession, useSignOut } from "@/components/app/session";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { isClosed, money, plural, progressOf } from "@/lib/client/format";
import { usePortalInfo } from "@/lib/client/queries";
import { cn } from "@/lib/client/utils";
import { rpc, rpcRead } from "@/lib/client/rpc";

type TabKey = "loans" | "how-to-pay" | "help" | "profile";
const TABS: { key: TabKey; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { key: "loans", label: "Loans", icon: Wallet },
  { key: "how-to-pay", label: "How to pay", icon: CreditCard },
  { key: "help", label: "Help", icon: LifeBuoy },
  { key: "profile", label: "Profile", icon: UserRound },
];
const tabFromHash = (h: string): TabKey => (TABS.find((t) => t.key === h.replace(/^#/, ""))?.key ?? "loans");

/** The open section lives in the address (#profile), so it survives a refresh and can be linked to. */
function useHashTab(): [TabKey, (k: TabKey) => void] {
  const [tab, setTab] = React.useState<TabKey>("loans");
  React.useEffect(() => {
    const read = () => setTab(tabFromHash(window.location.hash));
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  const go = React.useCallback((k: TabKey) => {
    setTab(k);
    window.history.replaceState(null, "", k === "loans" ? window.location.pathname : `#${k}`);
    window.scrollTo({ top: 0 });
  }, []);
  return [tab, go];
}

export function Portal() {
  const session = useSession();
  const signOut = useSignOut();
  const loans = useQuery({ queryKey: ["portalLoans", session.email], queryFn: async () => (await rpc("getBorrowerData", session.email)) as LoanDetail[] });
  const profile = useQuery({ queryKey: ["profile", session.email], queryFn: () => rpcRead("getBorrowerPersonalDetails", session.email) });
  const requests = useProfileRequests(session.email);
  const [pw, setPw] = React.useState(false);
  const [tab, go] = useHashTab();
  const season = useHolidaySeason();

  const name = profile.data?.name || session.email.split("@")[0];

  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-30 border-b bg-background/85 backdrop-blur supports-[backdrop-filter]:bg-background/70">
        <div className="mx-auto flex h-14 max-w-4xl items-center gap-2 px-4">
          <Brand season={season} />
          <div className="ml-auto flex items-center gap-1">
            <NotificationsBell />
            <ThemeToggle />
            <Button variant="ghost" size="sm" onClick={() => setPw(true)}>
              <KeyRound /> <span className="hidden sm:inline">Password</span>
            </Button>
            <Button variant="outline" size="sm" onClick={() => void signOut()}>
              <LogOut /> Sign out
            </Button>
          </div>
        </div>
        {season ? <div aria-hidden data-testid="season-accent" className="h-0.5 w-full" style={{ background: `linear-gradient(90deg, ${LOOKS[season].glowA}, ${LOOKS[season].line}, ${LOOKS[season].glowB})` }} /> : null}
        <nav aria-label="Portal sections" className="border-t">
          <div className="mx-auto flex max-w-4xl gap-1 overflow-x-auto px-3 py-1.5">
            {TABS.map((t) => {
              const on = tab === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  data-testid={`nav-${t.key}`}
                  aria-current={on ? "page" : undefined}
                  onClick={() => go(t.key)}
                  className={cn(
                    "relative inline-flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4",
                    on ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  <t.icon /> {t.label}
                  {t.key === "profile" && requests.data?.pending ? <span className="size-1.5 rounded-full bg-warning" aria-label="Request waiting for approval" /> : null}
                </button>
              );
            })}
          </div>
        </nav>
      </header>

      <main className="page-enter mx-auto max-w-4xl space-y-5 px-4 py-6 sm:py-8">
        <div className="flex items-center gap-4">
          <Avatar name={name} className="size-12 text-sm" />
          <div className="min-w-0">
            <p className="text-sm text-muted-foreground">Welcome back</p>
            <h1 className="truncate text-2xl font-semibold tracking-tight">{name}</h1>
          </div>
        </div>

        {tab === "loans" && season ? <HolidayBanner season={season} name={name.split(" ")[0]} /> : null}
        {tab === "loans" ? (<><InstallPrompt /><NotificationsPrompt /></>) : null}

        {tab === "loans" ? (
          loans.isLoading ? (
            <CardSkeleton rows={5} />
          ) : loans.error ? (
            <SectionCard><ErrorState error={loans.error} onRetry={() => void loans.refetch()} /></SectionCard>
          ) : !loans.data?.length ? (
            <SectionCard><EmptyState icon={Wallet} title="No loans found" text="Once a loan is set up for you, it appears here." /></SectionCard>
          ) : (
            <LoansSection loans={loans.data} email={session.email} />
          )
        ) : null}
        {tab === "how-to-pay" ? <><HowToPay />{loans.data?.length ? <ReportPayment loans={loans.data} /> : null}</> : null}
        {tab === "help" ? <Support /> : null}
        {tab === "profile" ? <><ProfileSection email={session.email} /><NotificationSettingsCard /></> : null}

        <SiteFooter className="pb-4 text-center text-muted-foreground" />
      </main>

      <PasswordDialog open={pw} onOpenChange={setPw} email={session.email} />
    </div>
  );
}

/** A slim greeting for the day's holiday, with the same moving picture as the sign-in screen. */
function HolidayBanner({ season, name }: { season: SeasonId; name: string }) {
  const look = LOOKS[season];
  return (
    <section data-testid="holiday-banner" aria-label={look.name} className="relative isolate overflow-hidden rounded-2xl text-white shadow-card">
      <MoneyBackdrop season={season} compact className="absolute inset-0 -z-10" />
      <div className="flex items-center gap-4 px-5 py-5 sm:px-6">
        <Art id={look.icon} className="size-12 shrink-0 drop-shadow-lg sm:size-14" />
        <div className="min-w-0">
          <p className="text-lg font-semibold leading-tight tracking-tight sm:text-xl">{name ? `${look.greeting.replace(/[!.]$/, "")}, ${name}${look.greeting.endsWith("!") ? "!" : ""}` : look.greeting}</p>
          <p className="mt-1 text-sm text-white/80">{look.wish}</p>
        </div>
      </div>
    </section>
  );
}

/** Everything the borrower still owes, across all active loans, then the loans split into Active and Closed. */
function LoansSection({ loans, email }: { loans: LoanDetail[]; email: string }) {
  const active = loans.filter((l) => !isClosed(l.status));
  const closed = loans.filter((l) => isClosed(l.status));
  const [picked, setPicked] = React.useState<"active" | "closed" | null>(null);
  const tab = picked ?? (active.length || !closed.length ? "active" : "closed");
  const outstanding = active.reduce((a, l) => a + Math.max(0, l.balance), 0);
  const overdue = active.reduce((a, l) => a + Math.max(0, l.arrears), 0);
  const paid = loans.reduce((a, l) => a + Math.max(0, l.amountPaid), 0);

  return (
    <>
      <SectionCard title="Your account" description={active.length ? `Totals across your ${plural(active.length, "active loan")}` : "You have no active loans"} contentClassName="space-y-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <Tile label="Total outstanding" value={<span data-testid="total-outstanding"><Money value={outstanding} /></span>} tone={outstanding > 0 ? "primary" : "success"} hint={outstanding > 0 ? "what you still owe, all loans" : "all paid, thank you"} className="sm:col-span-1" />
          <Tile label="Overdue" value={<span data-testid="total-overdue"><Money value={overdue} /></span>} tone={overdue > 0 ? "danger" : undefined} hint={overdue > 0 ? "please pay as soon as you can" : "nothing overdue"} />
          <Tile label="Paid so far" value={<Money value={paid} />} tone="success" hint="all loans, including closed" />
        </div>
        {active.length > 1 ? (
          <ul className="divide-y rounded-lg border text-sm" aria-label="Balance per active loan">
            {active.map((l) => (
              <li key={l.rowIndex} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <span className="min-w-0 truncate">{l.loanName}</span>
                <Money value={l.balance} className="font-medium" />
              </li>
            ))}
          </ul>
        ) : null}
      </SectionCard>

      <Tabs value={tab} onValueChange={(v) => setPicked(v as "active" | "closed")}>
        <TabsList>
          <TabsTrigger value="active" data-testid="loans-active-tab">Active loans ({active.length})</TabsTrigger>
          <TabsTrigger value="closed" data-testid="loans-closed-tab">Closed loans ({closed.length})</TabsTrigger>
        </TabsList>
        <TabsContent value="active" className="space-y-5">
          {active.length ? active.map((l) => <LoanCard key={l.rowIndex} loan={l} email={email} />) : (
            <SectionCard><EmptyState icon={Wallet} title="No active loans" text={closed.length ? "Your finished loans are under Closed loans." : "Once a loan is set up for you, it appears here."} /></SectionCard>
          )}
        </TabsContent>
        <TabsContent value="closed" className="space-y-5">
          {closed.length ? closed.map((l) => <LoanCard key={l.rowIndex} loan={l} email={email} />) : (
            <SectionCard><EmptyState icon={Receipt} title="No closed loans yet" text="A loan moves here once it is fully paid." /></SectionCard>
          )}
        </TabsContent>
      </Tabs>
    </>
  );
}

function LoanCard({ loan, email }: { loan: LoanDetail; email: string }) {
  const closed = isClosed(loan.status);
  const next = loan.nextBillDetails;
  const pct = progressOf(loan.amountPaid, loan.balance);
  return (
    <SectionCard
      title={loan.loanName}
      description={`${loan.loanType} · started ${loan.startDate}${loan.partner ? ` · ${loan.partner}` : ""}`}
      actions={<StatusBadge status={loan.status} />}
    >
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Tile label="Balance" value={<Money value={loan.balance} />} tone={closed ? "success" : "primary"} hint={closed ? "Fully paid" : `${plural(loan.remaining, "payment")} left`} />
        <Tile label="Next payment" value={next ? <Money value={next.bill} /> : "—"} hint={next ? `due ${next.dueDate}` : undefined} />
        <Tile label="Overdue" value={<Money value={loan.arrears} />} tone={loan.arrears > 0 ? "danger" : undefined} hint={loan.arrears > 0 ? "please pay as soon as you can" : "nothing overdue"} />
        <Tile label="Paid so far" value={<Money value={loan.amountPaid} />} tone="success" />
      </div>

      <div className="mt-5">
        <div className="mb-1.5 flex justify-between text-[13px]">
          <span className="text-muted-foreground">Repayment progress</span>
          <span className="num font-semibold">{pct}%</span>
        </div>
        <Progress value={pct} indicatorClassName={closed ? "bg-success" : undefined} aria-label="Repayment progress" />
      </div>

      {next && !closed ? (
        <div className="mt-5 rounded-lg border bg-muted/30 p-4">
          <div className="mb-3 flex items-center gap-2 text-sm font-semibold">
            <CalendarClock className="size-4 text-primary" /> Your next bill is due {next.dueDate}
          </div>
          <KeyValue
            rows={[
              { label: loan.termDays ? "Amount due" : "Monthly amortization", value: <Money value={next.baseAmort} />, hide: !(next.baseAmort > 0) },
              { label: "Processing fee", value: <Money value={next.feeAmount} />, hide: !next.hasFee },
              { label: next.isPastTerm ? "Unpaid balance past the term" : "Overdue from before", value: <Money value={next.overdueAmount} className="text-destructive" />, hide: !(next.overdueAmount > 0) },
              { label: "Already paid toward this bill", value: <Money value={next.paidSoFar} />, hide: !(next.paidSoFar > 0) },
              { label: <span className="font-semibold text-foreground">Total to pay</span>, value: <Money value={next.totalDue} className="text-base font-semibold" /> },
            ]}
          />
          {loan.money.chargesOwed > 0 ? <p className="mt-3 text-xs text-muted-foreground">This includes {money(loan.money.chargesOwed)} in late penalties and fees.</p> : null}
          {next.overdueSeparate > 0 ? <p className="mt-2 text-xs text-muted-foreground">You also have {money(next.overdueSeparate)} overdue from before, billed on its own until {next.mergesOn}.</p> : null}
        </div>
      ) : null}

      <LoanDocuments loanId={loan.rowIndex} />

      <Tabs defaultValue="history" className="mt-5">
        <TabsList>
          <TabsTrigger value="history">Payments ({loan.history.length})</TabsTrigger>
          <TabsTrigger value="schedule">Schedule</TabsTrigger>
          <TabsTrigger value="terms">Loan details</TabsTrigger>
        </TabsList>
        <TabsContent value="history"><History loan={loan} /></TabsContent>
        <TabsContent value="schedule"><Schedule email={email} loanName={loan.loanName} /></TabsContent>
        <TabsContent value="terms">
          <div className="grid gap-x-10 sm:grid-cols-2">
            <KeyValue rows={[
              { label: "Amount borrowed", value: <Money value={loan.originalAmount} /> },
              { label: "Interest", value: loan.termDays ? `${loan.monthlyRate} for the whole ${loan.termDays}-day term, flat` : `${loan.monthlyRate} per month, flat` },
              { label: "Effective interest rate", value: `${loan.effectiveMonthlyRate}% a month (about ${loan.effectiveAnnualRate}% a year)`, hide: !loan.effectiveMonthlyRate },
              { label: "Term", value: loan.termDays ? `${plural(loan.termDays, "day")}, one payment` : plural(loan.terms, "month") },
              { label: "Processing fee", value: <Money value={loan.processingFee} />, hide: !loan.processingFee },
            ]} />
            <KeyValue rows={[
              { label: "Total payable", value: <Money value={loan.totalPayable} /> },
              { label: loan.termDays ? "Amount due" : "Monthly amortization", value: <Money value={loan.termDays ? loan.totalPayable : loan.monthlyAmort} /> },
              { label: "Due every", value: `Day ${loan.dueDay}` },
              { label: "Late payment penalty", value: loan.penaltyRateOwn != null ? `${loan.penaltyRate}% of what is unpaid on each due date` : `${loan.penaltyRate}% of the bill, once, if it is not paid by its due date`, hide: !loan.penaltyRate },
              { label: "Late payment fee", value: <Money value={loan.lateFee} />, hide: !loan.lateFee },
            ]} />
          </div>
          <p className="mt-4 text-xs text-muted-foreground">
            How these are worked out is explained on our <Link href="/disclosure" className="font-medium text-primary hover:underline">Interest &amp; charges</Link> page. Your loan agreement applies if anything differs.
          </p>
        </TabsContent>
      </Tabs>
    </SectionCard>
  );
}

function History({ loan }: { loan: LoanDetail }) {
  const rows = [...loan.history].reverse();
  if (!rows.length) return <EmptyState icon={Receipt} title="No payments yet" text="Your payments will be listed here after we record them." />;
  return (
    <div className="-mx-5 border-t">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Date</TableHead>
            <TableHead>For</TableHead>
            <TableHead>Reference</TableHead>
            <TableHead className="text-right">Amount</TableHead>
            <TableHead className="w-10"><span className="sr-only">Receipt</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((h, i) => (
            <TableRow key={h.receiptNo + i}>
              <TableCell className="whitespace-nowrap">{h.date || "—"}</TableCell>
              <TableCell className="whitespace-nowrap text-muted-foreground">{h.month}</TableCell>
              <TableCell className="max-w-[10rem] truncate text-muted-foreground">{h.waiver ? <Badge variant="warning">Fee waived</Badge> : h.receiptNo}</TableCell>
              <TableCell className="num text-right font-medium">{h.waiver ? <span className="text-warning">−{money(h.amount)}</span> : money(h.amount)}</TableCell>
              <TableCell className="py-1 text-right">{!h.waiver && h.id ? <ReceiptButton loanId={loan.rowIndex} paymentId={h.id as number} receiptNo={h.receiptNo || ""} /> : null}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function Schedule({ email, loanName }: { email: string; loanName: string }) {
  const q = useQuery({ queryKey: ["portalSchedule", email, loanName], queryFn: () => rpcRead("getBillingScheduleByEmail", email, loanName) });
  if (q.isLoading) return <CardSkeleton rows={4} />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <div className="-mx-5 border-t">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Month</TableHead>
            <TableHead>Due</TableHead>
            <TableHead className="text-right">Bill</TableHead>
            <TableHead className="text-right">Paid</TableHead>
            <TableHead>Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {q.data.schedule.map((r) => (
            <TableRow key={r.month + r.dueDate}>
              <TableCell className="whitespace-nowrap font-medium">{r.month}</TableCell>
              <TableCell className="whitespace-nowrap text-muted-foreground">{r.dueDate}</TableCell>
              <TableCell className="num text-right">{money(r.bill)}</TableCell>
              <TableCell className="num text-right">{r.paid > 0 ? money(r.paid) : "—"}</TableCell>
              <TableCell><StatusBadge status={r.status} /></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function HowToPay() {
  const { data } = usePortalInfo();
  const methods = [
    { name: "GCash", value: data?.gcash },
    { name: "BPI", value: data?.bpi },
    { name: "MariBank", value: data?.maribank },
  ].filter((m) => m.value && !/X{4,}/i.test(m.value));
  if (!methods.length) return <SectionCard title="How to pay"><EmptyState icon={CreditCard} title="Payment details coming soon" text="Please contact us and we will tell you where to send your payment." /></SectionCard>;
  return (
    <SectionCard title="How to pay" description="Send your payment, then keep the reference number. We record it and email you a receipt.">
      <ul className="divide-y rounded-lg border">
        {methods.map((m) => (
          <li key={m.name} className="flex items-center gap-3 px-4 py-3">
            <span className="grid size-9 place-items-center rounded-lg bg-primary/10 text-xs font-bold text-primary">{m.name.slice(0, 2)}</span>
            <span className="min-w-0 flex-1">
              <span className="block text-xs text-muted-foreground">{m.name}</span>
              <span className="num block truncate font-medium">{m.value}</span>
            </span>
            <CopyButton text={m.value as string} />
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}

function Support() {
  const { data } = usePortalInfo();
  if (!data) return null;
  const rows = [
    { icon: Mail, label: data.supportEmail && !/example\.com/.test(data.supportEmail) ? data.supportEmail : "", href: `mailto:${data.supportEmail}` },
    { icon: Phone, label: data.supportPhone && !/X{4,}/i.test(data.supportPhone) ? data.supportPhone : "", href: `tel:${data.supportPhone}` },
    { icon: Clock, label: data.hours, href: "" },
    { icon: MapPin, label: data.address && !/^Your /.test(data.address) ? data.address : "", href: "" },
  ].filter((r) => r.label);
  if (!rows.length) return <SectionCard title="Need help?"><EmptyState icon={LifeBuoy} title="Contact details coming soon" text="We will add how to reach us here." /></SectionCard>;
  return (
    <SectionCard title="Need help?" description="Questions about a bill or a payment? Reach us here.">
      <ul className="space-y-2.5 text-sm">
        {rows.map((r) => (
          <li key={r.label} className="flex items-center gap-3">
            <r.icon className="size-4 text-muted-foreground" />
            {r.href ? <a href={r.href} className="font-medium hover:underline">{r.label}</a> : <span>{r.label}</span>}
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}

const pwSchema = z
  .object({ current: z.string().min(1, "Enter your current password or PIN."), password: z.string().min(8, "Use at least 8 characters."), confirm: z.string() })
  .refine((v) => v.password === v.confirm, { message: "The two passwords don't match.", path: ["confirm"] });

function PasswordDialog({ open, onOpenChange, email }: { open: boolean; onOpenChange: (o: boolean) => void; email: string }) {
  const form = useForm<z.infer<typeof pwSchema>>({ resolver: zodResolver(pwSchema), defaultValues: { current: "", password: "", confirm: "" } });
  React.useEffect(() => { if (!open) form.reset(); }, [open, form]);
  const save = useMutation({
    mutationFn: async (v: z.infer<typeof pwSchema>) => {
      const r = await rpc("changeUserPassword", email, v.password, v.current);
      if (r !== "Success") throw new Error(String(r).replace(/^Error:\s*/, ""));
    },
    onSuccess: () => { toast.success("Password changed", { description: "Use it the next time you sign in." }); onOpenChange(false); },
    onError: (e: Error) => toast.error("Couldn't change password", { description: e.message }),
  });
  const e = form.formState.errors;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <form onSubmit={form.handleSubmit((v) => save.mutate(v))} noValidate className="flex min-h-0 flex-1 flex-col">
          <DialogHeader>
            <DialogTitle>Change your password</DialogTitle>
            <DialogDescription>At least 8 characters. Other devices that are signed in to your account will be signed out.</DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-4">
            <Field label="Current password or PIN" htmlFor="pw0" error={e.current?.message}><Input id="pw0" type="password" autoComplete="current-password" {...form.register("current")} aria-invalid={!!e.current} /></Field>
            <Field label="New password" htmlFor="pw1" error={e.password?.message}><Input id="pw1" type="password" autoComplete="new-password" {...form.register("password")} aria-invalid={!!e.password} /></Field>
            <Field label="Confirm new password" htmlFor="pw2" error={e.confirm?.message}><Input id="pw2" type="password" autoComplete="new-password" {...form.register("confirm")} aria-invalid={!!e.confirm} /></Field>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" loading={save.isPending}>Change password</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
