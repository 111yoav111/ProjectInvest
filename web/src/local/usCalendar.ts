// NYSE/Nasdaq holidays and 13:00 early closes, computed: the PC's us_calendar.py, line by line (no list to maintain;
// one-off closures announced days ahead cannot be computed). A day is a number: days since 1970-01-01 (UTC).
const day = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) / 864e5;
const parts = (n: number) => { const x = new Date(n * 864e5); return [x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate()] as const; };
/** Monday = 0 (1 January 1970 was a Thursday). */
const weekday = (n: number) => (((n + 3) % 7) + 7) % 7;

function nth(y: number, m: number, wd: number, n: number): number {
  if (n > 0) { const f = day(y, m, 1); return f + ((wd - weekday(f) + 7) % 7) + 7 * (n - 1); }
  const last = day(y, m + 1, 1) - 1;
  return last - ((weekday(last) - wd + 7) % 7);
}
/** Western Easter Sunday (the anonymous Gregorian algorithm). */
export function easter(y: number): number {
  const q = Math.floor, a = y % 19, b = q(y / 100), c = y % 100, d = q(b / 4), e = b % 4, g = q((8 * b + 13) / 25);
  const h = (19 * a + b - d - g + 15) % 30, i = q(c / 4), k = c % 4, m = (32 + 2 * e + 2 * i - h - k) % 7;
  const n = q((a + 11 * h + 22 * m) / 451), p = h + m - 7 * n + 114;
  return day(y, q(p / 31), (p % 31) + 1);
}
const observed = (n: number) => (weekday(n) === 5 ? n - 1 : weekday(n) === 6 ? n + 1 : n);

const memo = new Map<number, Set<number>>();
export function holidays(y: number): Set<number> {
  const hit = memo.get(y);
  if (hit) return hit;
  const out = new Set([nth(y, 1, 0, 3), nth(y, 2, 0, 3), easter(y) - 2, nth(y, 5, 0, -1), observed(day(y, 7, 4)), nth(y, 9, 0, 1),
    nth(y, 11, 3, 4), observed(day(y, 12, 25))]);
  if (weekday(day(y, 1, 1)) !== 5) out.add(observed(day(y, 1, 1)));     // a Saturday New Year's Day is not moved
  if (y >= 2022) out.add(observed(day(y, 6, 19)));                      // Juneteenth
  memo.set(y, out);
  return out;
}
export const tradingDay = (n: number) => weekday(n) < 5 && !holidays(parts(n)[0]).has(n);
/** 13:00 New York: the day after Thanksgiving, and 3 July and 24 December when they are trading days. */
export function earlyClose(n: number): boolean {
  const [y, m, d] = parts(n);
  return tradingDay(n) && ((m === 7 && d === 3) || (m === 12 && d === 24) || n === nth(y, 11, 3, 4) + 1);
}
const FMT = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "2-digit",
  day: "2-digit", hour: "2-digit", minute: "2-digit" });
/** The US session at `t` (epoch seconds), New York time; the PC's us_calendar.session_at. Late trading ends 20:00 (17:00 on an early
 *  close); the night session is 21:00-04:00 (Nasdaq and NYSE Arca since 2026-12-06; thin trading). */
export function usSession(t: number): "night" | "pre" | "open" | "post" | "closed" {
  const p: Record<string, number> = {};
  for (const x of FMT.formatToParts(new Date(t * 1000))) p[x.type] = Number(x.value);
  const n = day(p.year, p.month, p.day), m = p.hour * 60 + p.minute;
  if (m >= 1260) return tradingDay(n + 1) ? "night" : "closed";
  if (!tradingDay(n)) return "closed";
  const [close, late] = earlyClose(n) ? [780, 1020] : [960, 1200];
  return m < 240 ? "night" : m < 570 ? "pre" : m < close ? "open" : m < late ? "post" : "closed";
}
export const iso = (n: number) => new Date(n * 864e5).toISOString().slice(0, 10);
