/** Which holiday look the sign-in screen shows on which day (dates are Philippine time). */
const { seasonFor, SEASON_IDS, LOOKS, isSeasonId } = require("../lib/season");
let failures = 0;
const check = (label, cond, detail) => { console.log((cond ? "PASS " : "FAIL ") + label + (cond || !detail ? "" : "  -> " + detail)); if (!cond) failures++; };
// noon in Manila on that day
const on = (y, m, d) => new Date(Date.UTC(y, m - 1, d, 4, 0, 0));
const is = (label, y, m, d, want) => { const got = seasonFor(on(y, m, d)); check(`${y}-${m}-${d} ${label}`, got === want, `got ${got}`); };

is("Christmas season starts Dec 1", 2026, 12, 1, "christmas");
is("Christmas", 2026, 12, 25, "christmas");
is("New Year takes over Dec 30", 2026, 12, 30, "newyear");
is("New Year's Day", 2027, 1, 1, "newyear");
is("Jan 2 still New Year", 2027, 1, 2, "newyear");
is("Jan 3 back to Christmas (Three Kings)", 2027, 1, 3, "christmas");
is("Jan 6 last Christmas day", 2027, 1, 6, "christmas");
is("Jan 7 nothing", 2027, 1, 7, null);
is("an ordinary day", 2026, 8, 12, null);

// Holy Week follows Easter: 2025 Apr 20, 2026 Apr 5, 2027 Mar 28
is("Palm Sunday 2026", 2026, 3, 29, "holyweek"); is("Black Saturday 2026", 2026, 4, 4, "holyweek");
is("Easter Sunday 2026 is over", 2026, 4, 5, null); is("day before Palm Sunday 2026", 2026, 3, 28, null);
is("Palm Sunday 2027", 2027, 3, 21, "holyweek"); is("Black Saturday 2027", 2027, 3, 27, "holyweek");
is("Palm Sunday 2025", 2025, 4, 13, "holyweek"); is("Black Saturday 2025", 2025, 4, 19, "holyweek");

// Chinese New Year 2026 Feb 17, 2027 Feb 6 (and Valentine's around it)
is("CNY 2026 eve", 2026, 2, 15, "cny"); is("CNY 2026", 2026, 2, 17, "cny"); is("CNY 2026 + 5 days", 2026, 2, 22, "cny"); is("after the festival", 2026, 2, 23, null);
is("Valentine's 2026 (before CNY)", 2026, 2, 14, "valentines"); is("Valentine's window opens Feb 10", 2026, 2, 10, "valentines");
is("CNY 2027", 2027, 2, 6, "cny"); is("CNY wins over Valentine's on Feb 10 2027", 2027, 2, 10, "cny"); is("Valentine's 2027 after CNY", 2027, 2, 12, "valentines");
is("Valentine's day itself 2027", 2027, 2, 14, "valentines"); is("Feb 15 2027 nothing", 2027, 2, 15, null);

is("Labor Day", 2026, 5, 1, "labor");
is("Mother's Day 2026 (2nd Sunday = May 10)", 2026, 5, 10, "mothers"); is("week before Mother's Day", 2026, 5, 6, "mothers"); is("after Mother's Day", 2026, 5, 11, null);
is("Mother's Day 2027 (May 9)", 2027, 5, 9, "mothers");
is("Father's Day 2026 (3rd Sunday = Jun 21)", 2026, 6, 21, "fathers"); is("Father's Day week starts", 2026, 6, 17, "fathers"); is("after Father's Day", 2026, 6, 22, null);
is("Independence Day", 2026, 6, 12, "independence"); is("Independence week", 2026, 6, 8, "independence"); is("after Independence Day", 2026, 6, 13, null);
is("Halloween week", 2026, 10, 25, "halloween"); is("Oct 30", 2026, 10, 30, "halloween");
is("Undas starts Oct 31", 2026, 10, 31, "undas"); is("All Souls' Day", 2026, 11, 2, "undas"); is("Nov 3 nothing", 2026, 11, 3, null);
is("Bonifacio Day", 2026, 11, 30, "bonifacio"); is("Nov 29", 2026, 11, 29, "bonifacio");

// The date is the Philippine one, not the server's (UTC) date.
check("Nov 30, 17:00 UTC is already Dec 1 in Manila -> Christmas", seasonFor(new Date(Date.UTC(2026, 10, 30, 17, 0, 0))) === "christmas");
check("Dec 31, 15:00 UTC is Dec 31 23:00 in Manila -> New Year", seasonFor(new Date(Date.UTC(2026, 11, 31, 15, 0, 0))) === "newyear");
check("Oct 24, 17:00 UTC is Oct 25 in Manila -> Halloween", seasonFor(new Date(Date.UTC(2026, 9, 24, 17, 0, 0))) === "halloween");

// Every holiday has a complete look, and it works for any year (even past the Chinese New Year table).
check("every holiday has a look", SEASON_IDS.every((id) => { const l = LOOKS[id]; return l && l.name && l.greeting && l.bg && l.glowA && l.glowB && l.line && l.glyphs.length >= 3 && (l.mode === "fall" || l.mode === "rise"); }));
check("isSeasonId only accepts real ones", isSeasonId("christmas") && !isSeasonId("easter") && !isSeasonId("<script>") && !isSeasonId(undefined));
let ok = true, days = 0;
for (let t = Date.UTC(2024, 0, 1); t < Date.UTC(2041, 0, 1); t += 86400000) { try { const s = seasonFor(new Date(t + 4 * 3600000)); if (s) days++; if (s && !LOOKS[s]) ok = false; } catch { ok = false; } }
check("17 years of days all resolve without error", ok);
check("roughly 3-4 holiday months a year", days / 17 > 70 && days / 17 < 110, String(days / 17));

console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
