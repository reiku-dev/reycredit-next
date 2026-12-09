import type { Metadata } from "next";
import { LegalPage, H2, UL } from "@/components/app/legal-page";
import { chargeExample } from "@/lib/disclosure";
import { publicCompany } from "@/lib/public-config";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Interest & charges", alternates: { canonical: "/disclosure" }, openGraph: { url: "/disclosure", title: "Interest & charges · Rey Credit" } };

const peso = (n: number) => "₱" + n.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = (n: number) => `${n.toLocaleString("en-PH", { maximumFractionDigits: 2 })}%`;

export default async function DisclosurePage() {
  const c = await publicCompany();
  const ex = chargeExample({ principal: 10000, ratePct: 2, terms: 6, fee: 300, penaltyPct: c.penaltyPct });
  const contact = [c.email && `email ${c.email}`, c.phone && `call ${c.phone}`].filter(Boolean).join(" or ");
  return (
    <LegalPage title="Interest and charges" updated="December 6, 2026" name={c.name} registration={c.registration}>
      <p>
        We want you to know exactly what a loan costs before you sign and while you are paying it. This page explains every charge we apply and how it is worked out.
        The rates and amounts for <strong>your</strong> loan are written in your loan agreement and shown in your portal under <strong>Loans &rarr; Loan details</strong>. If this page and your agreement ever differ, your agreement is what applies.
      </p>

      <section>
        <H2>1. What you may be charged</H2>
        <div className="overflow-hidden rounded-lg border">
          <table className="w-full text-sm">
            <tbody className="divide-y">
              <tr><th className="w-2/5 bg-muted/40 px-4 py-3 text-left font-medium align-top">Interest</th><td className="px-4 py-3">A flat monthly rate on the amount you borrowed, for every month of the term. The rate is set per loan and written in your agreement.</td></tr>
              <tr><th className="bg-muted/40 px-4 py-3 text-left font-medium align-top">Processing fee</th><td className="px-4 py-3">A one-time fee, if your loan has one. It is added to your first bill only. It is shown in your agreement.</td></tr>
              <tr><th className="bg-muted/40 px-4 py-3 text-left font-medium align-top">Late payment penalty</th><td className="px-4 py-3">Charged only if a bill is not paid by its due date.{c.penaltyPct ? <> Our standard rate is <strong>{pct(c.penaltyPct)}</strong>; a loan can have its own rate in its agreement.</> : <> The rate, if any, is in your agreement.</>} See section 3.</td></tr>
              <tr><th className="bg-muted/40 px-4 py-3 text-left font-medium align-top">Late payment fee</th><td className="px-4 py-3">A flat peso amount added for each late cycle, only if your agreement includes one.{c.lateFee ? <> Our usual amount is <strong>{peso(c.lateFee)}</strong>.</> : null}</td></tr>
              <tr><th className="bg-muted/40 px-4 py-3 text-left font-medium align-top">Other charges</th><td className="px-4 py-3">None, unless they are written in your loan agreement. If your loan is billed through a partner bank, any bank fee is shown in your agreement.</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <H2>2. How interest is worked out</H2>
        <p>
          Interest is <strong>flat</strong>: monthly rate &times; amount borrowed &times; number of months. It does not go down as you pay, so the real yearly cost is higher than the monthly rate suggests.
          Your monthly amortization is the amount borrowed plus the interest, divided by the number of months.
        </p>
        <div className="mt-4 rounded-lg border bg-muted/30 p-4 text-sm">
          <p className="font-medium">Example: borrow {peso(10000)} for 6 months at 2% a month, with a {peso(300)} processing fee</p>
          <dl className="mt-3 grid grid-cols-[1fr_auto] gap-x-6 gap-y-1.5">
            <dt>Interest (2% &times; {peso(10000)} &times; 6 months)</dt><dd className="text-right tabular-nums">{peso(ex.interest)}</dd>
            <dt>Monthly amortization ({peso(10000)} + {peso(ex.interest)}) &divide; 6</dt><dd className="text-right tabular-nums">{peso(ex.amort)}</dd>
            <dt>First bill (amortization + processing fee)</dt><dd className="text-right tabular-nums">{peso(ex.firstBill)}</dd>
            <dt>Total you pay back</dt><dd className="text-right font-semibold tabular-nums">{peso(ex.total)}</dd>
            <dt>Effective interest rate (what the 2% flat really costs)</dt><dd className="text-right tabular-nums">{pct(ex.effectiveMonthly)} a month, about {pct(ex.effectiveAnnual)} a year</dd>
          </dl>
        </div>
        <p className="mt-3 text-sm text-muted-foreground">This is only an example to show the method. Your own loan&rsquo;s rate, term and fee are in your agreement, and its effective interest rate is shown under Loan details in your portal.</p>
      </section>

      <section>
        <H2>3. If a payment is late</H2>
        <UL>
          <li><strong>Standard rule:</strong> if a bill is not paid in full by its due date, a penalty of {c.penaltyPct ? pct(c.penaltyPct) : "the agreed rate"} of that bill is added once.{c.penaltyPct ? <> On the {peso(ex.amort)} amortization above, that is {peso(ex.penalty)}.</> : null}</li>
          <li><strong>Loans with their own rate:</strong> if your agreement sets its own penalty rate, the penalty on each due date is that rate times the instalments still unpaid that day. A penalty is never charged on an earlier penalty or late fee, and what you already paid before the due date is not counted.</li>
          <li><strong>Late payment fee:</strong> if your agreement has one, the flat amount is added for each late cycle.</li>
          <li>Anything we agree to waive is taken off the penalties and fees and is shown in your payment history.</li>
        </UL>
      </section>

      <section>
        <H2>4. Where you can see your figures</H2>
        <UL>
          <li>In your portal, open <strong>Loans</strong>, choose your loan, then <strong>Loan details</strong>: amount borrowed, rate, term, fees, penalty and effective interest rate.</li>
          <li>Your monthly statement email shows what you paid and what is due next, with every charge itemized.</li>
          <li>Your loan agreement is the full written record of your terms.</li>
        </UL>
      </section>

      <section>
        <H2>5. Questions</H2>
        <p>{contact ? <>If anything here is unclear, please {contact} before you sign or pay.</> : <>If anything here is unclear, please contact us using the details in your portal before you sign or pay.</>}{c.hours ? ` Office hours: ${c.hours}.` : ""}</p>
      </section>
    </LegalPage>
  );
}
