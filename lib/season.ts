/**
 * Which holiday (if any) the sign-in screen should dress up for, worked out from today's date in the Philippines.
 * Pure functions, no server or browser needs, so it is easy to test. Fixed-date holidays use a window around
 * the day; Holy Week follows Easter and Chinese New Year uses a table (it follows the lunar calendar).
 */
export type SeasonId =
  | "newyear" | "christmas" | "cny" | "valentines" | "holyweek" | "labor" | "mothers" | "fathers"
  | "independence" | "halloween" | "undas" | "bonifacio";

export const SEASON_IDS: SeasonId[] = ["newyear", "christmas", "cny", "valentines", "holyweek", "labor", "mothers", "fathers", "independence", "halloween", "undas", "bonifacio"];
export const isSeasonId = (v: unknown): v is SeasonId => typeof v === "string" && (SEASON_IDS as string[]).includes(v);

/** Chinese New Year day (month, day) by year. Add a line when this runs out. */
const CNY: Record<number, [number, number]> = {
  2026: [2, 17], 2027: [2, 6], 2028: [1, 26], 2029: [2, 13], 2030: [2, 3],
  2031: [1, 23], 2032: [2, 11], 2033: [1, 31], 2034: [2, 19], 2035: [2, 8],
};

/** Easter Sunday (Western), as [month, day]. Anonymous Gregorian algorithm. */
function easter(y: number): [number, number] {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return [month, day];
}

/** Calendar day number (days since 1970-01-01) for a y/m/d, ignoring time zones. */
const dayNo = (y: number, m: number, d: number) => Math.floor(Date.UTC(y, m - 1, d) / 86400000);
/** The n-th Sunday of a month, as a day number. */
const nthSunday = (y: number, m: number, n: number) => {
  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay(); // 0 = Sunday
  return dayNo(y, m, 1 + ((7 - first) % 7) + (n - 1) * 7);
};

/** Today's date in Manila, as year / month / day. */
export function manilaDate(now: Date = new Date()) {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" }).format(now).split("-").map(Number);
  return { y: p[0], m: p[1], d: p[2] };
}

export function seasonFor(now: Date = new Date()): SeasonId | null {
  const { y, m, d } = manilaDate(now);
  const today = dayNo(y, m, d);
  const within = (from: number, to: number) => today >= from && today <= to;
  const md = (mm: number, dd: number) => dayNo(y, mm, dd);

  // New Year first, so it wins over the long Christmas season (Dec 30 - Jan 2).
  if ((m === 12 && d >= 30) || (m === 1 && d <= 2)) return "newyear";
  if (m === 12 || (m === 1 && d <= 6)) return "christmas";

  const cny = CNY[y];
  if (cny && within(md(cny[0], cny[1]) - 2, md(cny[0], cny[1]) + 5)) return "cny";
  if (m === 2 && d >= 10 && d <= 14) return "valentines";

  const [em, ed] = easter(y);
  if (within(dayNo(y, em, ed) - 7, dayNo(y, em, ed) - 1)) return "holyweek"; // Palm Sunday to Black Saturday

  if ((m === 4 && d === 30) || (m === 5 && d === 1)) return "labor";
  const mothers = nthSunday(y, 5, 2);
  if (within(mothers - 4, mothers)) return "mothers";
  const fathers = nthSunday(y, 6, 3);
  if (within(fathers - 4, fathers)) return "fathers";
  if (m === 6 && d >= 8 && d <= 12) return "independence";
  if (m === 10 && d >= 25 && d <= 30) return "halloween";
  if ((m === 10 && d === 31) || (m === 11 && d <= 2)) return "undas";
  if (m === 11 && d >= 29) return "bonifacio";
  return null;
}

export type PieceId =
  | "snow" | "star" | "gift" | "bell" | "spark" | "confetti" | "lantern" | "envelope" | "heart" | "gear" | "flower" | "sun"
  | "pumpkin" | "bat" | "ghost" | "candle" | "marigold" | "tie" | "santa" | "party" | "witch";

type Look = {
  name: string;
  greeting: string;
  bg: string;                 // page gradient
  glowA: string; glowB: string; line: string;
  glyphs: PieceId[];          // floating pieces (drawn in components/app/holiday-art.tsx)
  icon: PieceId;              // small picture next to the greeting
  wish: string;               // a line for the portal banner
  logo: { id: PieceId; kind: "hat" | "badge" } | null; // dresses up the logo
  mode: "fall" | "rise";
  coins: boolean;             // keep the gold coins floating up too
};

export const LOOKS: Record<SeasonId, Look> = {
  christmas:    { name: "Christmas",        greeting: "Maligayang Pasko!",            bg: "linear-gradient(160deg,#06140f 0%,#0b2a1c 50%,#3a0d14 100%)", glowA: "hsl(142 70% 40% / .5)", glowB: "hsl(0 80% 50% / .4)", line: "#fca5a5", glyphs: ["snow", "star", "gift", "snow", "bell", "star"], icon: "gift", wish: "Wishing you and your family a joyful and peaceful Christmas.", logo: { id: "santa", kind: "hat" }, mode: "fall", coins: false },
  newyear:      { name: "New Year",         greeting: "Manigong Bagong Taon!",         bg: "linear-gradient(160deg,#07070f 0%,#14122e 55%,#2b1a55 100%)", glowA: "hsl(45 100% 55% / .45)", glowB: "hsl(280 80% 60% / .4)", line: "#fde68a", glyphs: ["confetti", "spark", "star", "confetti", "spark", "bell"], icon: "spark", wish: "Here is to a new year of good things for you and your family.", logo: { id: "party", kind: "hat" }, mode: "fall", coins: true },
  cny:          { name: "Chinese New Year", greeting: "Happy Chinese New Year!",       bg: "linear-gradient(160deg,#2a0505 0%,#5c0a0a 55%,#7a1d05 100%)", glowA: "hsl(45 100% 50% / .45)", glowB: "hsl(0 90% 50% / .5)", line: "#fcd34d", glyphs: ["lantern", "envelope", "spark", "lantern", "envelope"], icon: "lantern", wish: "Wishing you good fortune and prosperity this Lunar New Year.", logo: { id: "lantern", kind: "badge" }, mode: "fall", coins: true },
  valentines:   { name: "Valentine's Day",  greeting: "Happy Hearts Day!",             bg: "linear-gradient(160deg,#1a0716 0%,#40113a 55%,#6b1241 100%)", glowA: "hsl(330 85% 60% / .5)", glowB: "hsl(350 90% 55% / .4)", line: "#f9a8d4", glyphs: ["heart", "heart", "spark", "heart", "heart"], icon: "heart", wish: "Sending you love and good wishes today.", logo: { id: "heart", kind: "badge" }, mode: "rise", coins: false },
  holyweek:     { name: "Holy Week",        greeting: "Mapayapang Mahal na Araw",       bg: "linear-gradient(160deg,#0c0a16 0%,#1d1736 55%,#2c2050 100%)", glowA: "hsl(262 60% 50% / .45)", glowB: "hsl(230 60% 45% / .35)", line: "#c4b5fd", glyphs: ["spark", "star", "spark", "spark", "star"], icon: "spark", wish: "Wishing you a quiet, reflective and peaceful week.", logo: null, mode: "rise", coins: false },
  labor:        { name: "Labor Day",        greeting: "Happy Labor Day!",              bg: "linear-gradient(160deg,#07101c 0%,#0f2a4a 55%,#0b3b52 100%)", glowA: "hsl(205 90% 55% / .5)", glowB: "hsl(40 95% 55% / .3)", line: "#7dd3fc", glyphs: ["gear", "star", "gear", "star"], icon: "gear", wish: "Thank you to every hardworking Filipino.", logo: { id: "gear", kind: "badge" }, mode: "rise", coins: true },
  mothers:      { name: "Mother's Day",     greeting: "Happy Mother's Day!",           bg: "linear-gradient(160deg,#170a14 0%,#3b1432 55%,#5b1f4a 100%)", glowA: "hsl(325 80% 62% / .45)", glowB: "hsl(290 70% 55% / .35)", line: "#f9a8d4", glyphs: ["flower", "heart", "flower", "heart", "flower"], icon: "flower", wish: "Happy Mother's Day to all the amazing moms.", logo: { id: "flower", kind: "badge" }, mode: "fall", coins: false },
  fathers:      { name: "Father's Day",     greeting: "Happy Father's Day!",           bg: "linear-gradient(160deg,#071018 0%,#0e2b45 55%,#123a5a 100%)", glowA: "hsl(210 90% 55% / .5)", glowB: "hsl(190 80% 45% / .35)", line: "#7dd3fc", glyphs: ["tie", "star", "tie", "star"], icon: "tie", wish: "Happy Father's Day to all the dads who work so hard.", logo: { id: "tie", kind: "badge" }, mode: "rise", coins: true },
  independence: { name: "Independence Day", greeting: "Maligayang Araw ng Kalayaan!",   bg: "linear-gradient(160deg,#07184d 0%,#0a2a7a 52%,#7a0f1f 100%)", glowA: "hsl(48 100% 55% / .5)", glowB: "hsl(0 85% 50% / .45)", line: "#fde047", glyphs: ["sun", "star", "star", "sun", "spark"], icon: "sun", wish: "Mabuhay ang Pilipinas! Proud to be Filipino.", logo: { id: "sun", kind: "badge" }, mode: "rise", coins: false },
  halloween:    { name: "Halloween",        greeting: "Happy Halloween!",              bg: "linear-gradient(160deg,#0b0612 0%,#22103a 55%,#3d1a06 100%)", glowA: "hsl(28 100% 50% / .45)", glowB: "hsl(270 70% 50% / .4)", line: "#fdba74", glyphs: ["pumpkin", "bat", "ghost", "bat", "pumpkin"], icon: "pumpkin", wish: "Have a safe and spooky Halloween.", logo: { id: "witch", kind: "hat" }, mode: "fall", coins: false },
  undas:        { name: "Undas",            greeting: "Pag-alala sa mga mahal sa buhay", bg: "linear-gradient(160deg,#0a0907 0%,#1f1608 55%,#33200a 100%)", glowA: "hsl(35 100% 50% / .4)", glowB: "hsl(20 90% 45% / .3)", line: "#fcd34d", glyphs: ["candle", "marigold", "spark", "marigold", "candle"], icon: "candle", wish: "Remembering our loved ones who have gone before us.", logo: { id: "candle", kind: "badge" }, mode: "rise", coins: false },
  bonifacio:    { name: "Bonifacio Day",    greeting: "Araw ni Bonifacio", bg: "linear-gradient(160deg,#07184d 0%,#0a2a7a 52%,#7a0f1f 100%)", glowA: "hsl(0 85% 50% / .45)", glowB: "hsl(215 90% 55% / .45)", line: "#fca5a5", glyphs: ["star", "spark", "star"], icon: "star", wish: "Honoring the Father of the Philippine Revolution.", logo: { id: "star", kind: "badge" }, mode: "rise", coins: false },
};
