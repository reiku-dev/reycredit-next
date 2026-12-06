const { effectiveMonthlyRate, annualFromMonthly, chargeExample } = require("../lib/disclosure");
let failures = 0;
const check = (label, cond, detail) => { console.log((cond ? "PASS " : "FAIL ") + label + (cond || !detail ? "" : "  -> " + detail)); if (!cond) failures++; };
const near = (a, b, t = 0.011) => Math.abs(a - b) <= t;

// The IRR must make the payments worth exactly the amount borrowed.
function pv(r, P, a, n, f) { let s = 0; for (let k = 1; k <= n; k++) s += (a + (k === 1 ? f : 0)) / Math.pow(1 + r / 100, k); return s - P; }
for (const [P, rate, n, fee] of [[10000, 2, 6, 300], [5000, 2, 5, 0], [8000, 1.5, 4, 0], [20000, 3, 12, 500], [1000, 5, 1, 0]]) {
  const interest = P * rate / 100 * n, a = (P + interest) / n, r = effectiveMonthlyRate(P, a, n, fee);
  check(`P${P} ${rate}%/mo x${n} fee ${fee}: the rate (${r}%) values the payments at the amount borrowed`, Math.abs(pv(r, P, a, n, fee)) < 2, String(pv(r, P, a, n, fee)));
}
// A flat 2%/month over 6 months costs MORE than 2% a month on the reducing balance.
const e = chargeExample({ principal: 10000, ratePct: 2, terms: 6, fee: 300, penaltyPct: 3 });
check("example: interest 1,200, amortization 1,866.67, first bill 2,166.67, total 11,500", e.interest === 1200 && e.amort === 1866.67 && e.firstBill === 2166.67 && e.total === 11500, JSON.stringify(e));
check("example: the effective monthly rate is above the flat 2%", e.effectiveMonthly > 2, String(e.effectiveMonthly));
check("example: penalty of 3% on one missed instalment is 56.00", e.penalty === 56, String(e.penalty));
check("a one-month 5% loan with no fee is exactly 5% a month", near(effectiveMonthlyRate(1000, 1050, 1, 0), 5));
check("annual figure compounds the monthly one", near(annualFromMonthly(2), 26.82, 0.02), String(annualFromMonthly(2)));
check("no interest -> 0%", effectiveMonthlyRate(1000, 500, 2, 0) === 0);
check("bad input -> 0%, no crash", effectiveMonthlyRate(0, 0, 0, 0) === 0 && effectiveMonthlyRate(NaN, NaN, NaN, NaN) === 0 && effectiveMonthlyRate(1000, 100, 0, 0) === 0);
check("a fee raises the effective rate", effectiveMonthlyRate(10000, 1866.67, 6, 300) > effectiveMonthlyRate(10000, 1866.67, 6, 0));
console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
