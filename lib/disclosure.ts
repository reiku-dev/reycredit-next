/**
 * Effective interest rate of a loan, for the disclosure statements.
 * The cash flows are what the borrower really gets and pays: they receive the amount borrowed, then pay the
 * monthly amortization every month, and the one-off processing fee is billed with the first payment.
 * Returns the monthly rate (in %) at which those payments exactly repay the amount borrowed (an IRR),
 * or 0 when they add up to no more than was borrowed.
 */
export function effectiveMonthlyRate(principal: number, amort: number, terms: number, fee = 0): number {
  const n = Math.round(Number(terms) || 0), P = Number(principal) || 0, a = Number(amort) || 0, f = Math.max(0, Number(fee) || 0);
  if (n < 1 || P <= 0 || a <= 0) return 0;
  const pv = (r: number) => { let s = 0; for (let k = 1; k <= n; k++) s += (a + (k === 1 ? f : 0)) / Math.pow(1 + r, k); return s - P; };
  if (pv(0) <= 0) return 0;
  let lo = 0, hi = 1;
  while (pv(hi) > 0 && hi < 1000) hi *= 2;
  for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (pv(mid) > 0) lo = mid; else hi = mid; }
  return Math.round(((lo + hi) / 2) * 100 * 100) / 100;
}

/** The same rate as a yearly figure: compounded over 12 months. */
export const annualFromMonthly = (monthlyPct: number) => Math.round((Math.pow(1 + monthlyPct / 100, 12) - 1) * 100 * 100) / 100;

/** The charges on a loan, worked out the way the app bills them (flat monthly rate on the amount borrowed). */
export function chargeExample(input: { principal: number; ratePct: number; terms: number; fee: number; penaltyPct: number }) {
  const interest = input.principal * (input.ratePct / 100) * input.terms;
  const amort = input.terms > 0 ? (input.principal + interest) / input.terms : 0;
  const total = input.principal + interest + input.fee;
  const round2 = (x: number) => Math.round(x * 100) / 100;
  const monthly = effectiveMonthlyRate(input.principal, amort, input.terms, input.fee);
  return {
    interest: round2(interest), amort: round2(amort), firstBill: round2(amort + input.fee), total: round2(total),
    penalty: round2(amort * (input.penaltyPct / 100)), effectiveMonthly: monthly, effectiveAnnual: annualFromMonthly(monthly),
  };
}
