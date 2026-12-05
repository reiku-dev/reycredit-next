/** Who may call what: the borrower-side profile functions are pinned to the signed-in email by the RPC route,
 *  and the decide / list / count functions are admin-only (they must NOT be in BORROWER_FNS or PUBLIC_FNS). */
const fs = require("fs");
const route = fs.readFileSync(require("path").join(__dirname, "../app/api/rpc/route.ts"), "utf8");
const set = (name) => { const m = route.match(new RegExp(`const ${name} = new Set\\(\\[([\\s\\S]*?)\\]\\);`)); return m ? (m[1].match(/"([A-Za-z]+)"/g) || []).map((x) => x.replace(/"/g, "")) : []; };
const borrower = set("BORROWER_FNS"), pub = set("PUBLIC_FNS");
let failures = 0;
const check = (label, cond) => { console.log((cond ? "PASS " : "FAIL ") + label); if (!cond) failures++; };

for (const fn of ["getProfileRequests", "submitProfileRequest", "cancelProfileRequest"])
  check(`${fn} is a borrower function (email pinned to the session)`, borrower.includes(fn) && !pub.includes(fn));
for (const fn of ["listProfileRequests", "decideProfileRequest", "countProfileRequests"])
  check(`${fn} is admin-only`, !borrower.includes(fn) && !pub.includes(fn));

// A borrower function whose first parameter isn't the email would be pinned to the wrong thing.
const fnSrc = fs.readFileSync(require("path").join(__dirname, "../lib/functions.ts"), "utf8");
for (const fn of ["getProfileRequests", "submitProfileRequest", "cancelProfileRequest"]) {
  const m = fnSrc.match(new RegExp(`async function ${fn}\\((\\w+)`));
  check(`${fn} takes the email as its first argument`, !!m && m[1] === "email");
}
// The fields a borrower may ask to change must never include the login email or anything financial.
const fields = (fnSrc.match(/const PROFILE_FIELDS[\s\S]*?\n};/) || [""])[0];
check("the sign-in email is not an editable field", !/\bemail:/.test(fields));
check("only the five profile details are editable", ["name", "contactNumber", "address", "validId", "ccEmail"].every((k) => new RegExp(`\\b${k}:`).test(fields)) && (fields.match(/col: "/g) || []).length === 5);

console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
