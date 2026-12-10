/**
 * Loan arithmetic shared by every loan form (new borrower, edit loan, add loan).
 * Pure functions only, so the browser and the tests use exactly the same maths.
 */

export interface LoanFigures {
  interest: number;
  /** principal + interest + processing fee */
  total: number;
  /** monthly amortization: (principal + interest) / terms. The fee is billed once, on top. */
  amort: number;
}

/**
 * Interest is a flat add-on per month on the amount borrowed. The processing fee is billed once, on the
 * first cycle, on top of the monthly amortization, which is how the engine defines total payable
 * (amort x terms + fee). Dividing the fee-inclusive total by the terms would count the fee twice.
 */
export function loanPreview(input: { principal: number; rate: number; terms: number; fee: number }): LoanFigures {
  const principal = Number(input.principal) || 0;
  const rate = Number(input.rate) || 0;
  const terms = Number(input.terms) || 0;
  const fee = Number(input.fee) || 0;
  const interest = principal * (rate / 100) * terms;
  const total = principal + interest + fee;
  const amort = terms > 0 ? (principal + interest) / terms : 0;
  return { interest, total, amort };
}

/** Bank interest entered as a % per month (flat add-on on the amount borrowed) -> the bank's monthly payment. */
export function bankMonthlyFromRate(principal: number, ratePct: number, months: number): number {
  principal = Number(principal) || 0;
  ratePct = Number(ratePct) || 0;
  months = Number(months) || 0;
  if (principal <= 0 || ratePct <= 0 || months <= 0) return 0;
  return Math.round(((principal * (1 + (ratePct / 100) * months)) / months) * 100) / 100;
}

/** The inverse: the bank's monthly payment -> its flat % per month. */
export function bankRateFromMonthly(principal: number, monthly: number, months: number): number {
  principal = Number(principal) || 0;
  monthly = Number(monthly) || 0;
  months = Number(months) || 0;
  if (principal <= 0 || monthly <= 0 || months <= 0) return 0;
  return ((monthly * months - principal) / principal / months) * 100;
}

/* ---------------- Short-term loans (one payment after N days) ---------------- */

/** Longest short-term loan, in days. Anything longer is a monthly loan. */
export const MAX_TERM_DAYS = 31;

/** "6 months" or "15 days (one payment)". */
export function termText(terms: number, termDays?: number | null): string {
  const d = Number(termDays) || 0;
  if (d > 0) return `${d} day${d === 1 ? "" : "s"} (one payment)`;
  const m = Number(terms) || 0;
  return `${m} month${m === 1 ? "" : "s"}`;
}

/** The due date of a short-term loan: the start date plus N calendar days (dates as yyyy-mm-dd, no time zone involved). */
export function dueAfterDays(startISO: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(startISO || ""));
  if (!m || !(Number(days) > 0)) return "";
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + Number(days)));
  return d.toISOString().slice(0, 10);
}

/**
 * A flat rate for a short term, expressed per 30 days, so it can be compared with monthly rates and with the
 * SEC ceiling for small loans (6% a month nominal interest for loans of PHP 10,000 or less, up to 4 months).
 * Example: 10% for 15 days = 20% a month.
 */
export function monthlyEquivalentRate(ratePct: number, days: number): number {
  const r = Number(ratePct) || 0, d = Number(days) || 0;
  return d > 0 ? Math.round(((r * 30) / d) * 100) / 100 : 0;
}
