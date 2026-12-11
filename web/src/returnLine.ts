import type { History } from "./api";

/** A point of the Return view: `ret` since the line's first day; `est` marks a day before your first record. */
export type ReturnPoint = { date: string; value: number; ret: number; est?: boolean };

const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 864e5;

/** The Return view over the whole range asked for. Your own records ("actual") start at your first trade or typed
 *  holding; before that the app does not know what you held, so those days are an estimate: today's holdings valued
 *  back ("current"), marked `est`, and the real line is chained on from there. A gap of a week or less is not filled. */
export function returnLine(actual: History | null, current: History | null): { points: ReturnPoint[]; recordsFrom: string | null } {
  const real = (actual?.points ?? []).filter((p) => p.ret != null && Number.isFinite(p.ret)) as ReturnPoint[];
  const back = (current?.points ?? []).filter((p) => Number.isFinite(p.value) && p.value > 0);
  const d1 = real[0]?.date ?? null;
  const pre = back.filter((p) => d1 == null || p.date < d1);
  if (!pre.length || (d1 != null && days(pre[0].date, d1) <= 7)) return { points: real, recordsFrom: null };
  const c0 = pre[0].value;
  const est = pre.map((p) => ({ date: p.date, value: p.value, ret: p.value / c0 - 1, est: true }));
  if (d1 == null) return { points: est, recordsFrom: null };          // nothing recorded before today: all estimate
  // Where the real line starts, today's holdings were worth c1: the estimate's return up to then carries on.
  const at = back.filter((p) => p.date <= d1);
  const k = at[at.length - 1].value / c0;
  return { points: [...est, ...real.map((p) => ({ ...p, ret: k * (1 + p.ret) - 1 }))], recordsFrom: d1 };
}

/** The benchmark's own price change since the line's first day, on each of its dates (null before its first close).
 *  Each day takes the benchmark's last close on or before it (holidays differ between markets); the start is its
 *  close on or before the first day, or its first close after it. A bar's day is its exchange's calendar day
 *  (`utcOffset`; 3 hours of slack so a bar stamped at local midnight stays on its day across a DST change).
 *  Weekly or monthly bars hold the close at their period's end, so each counts from the day before the next bar. */
export function benchLine(dates: string[], bars: { t: number; p: number }[], utcOffset = 0): (number | null)[] {
  const day = (t: number) => new Date((t + utcOffset + 3 * 3600) * 1000).toISOString().slice(0, 10);
  const b = bars.filter((x) => Number.isFinite(x.p) && x.p > 0).map((x) => ({ d: day(x.t), p: x.p }));
  if (!dates.length || !b.length) return dates.map(() => null);
  const gaps = b.slice(1).map((x, i) => (Date.parse(x.d) - Date.parse(b[i].d)) / 864e5).sort((x, y) => x - y);
  const gap = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 1;
  if (gap >= 5) {               // a bar's start date to its period's last day
    const minus1 = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - 864e5).toISOString().slice(0, 10);
    const plus = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
    for (let i = 0; i < b.length; i++) b[i].d = i + 1 < b.length ? minus1(b[i + 1].d) : plus(b[i].d, gap - 1);
  }
  let j = -1;
  const at = dates.map((d) => { while (j + 1 < b.length && b[j + 1].d <= d) j++; return j >= 0 ? b[j].p : null; });
  const base = at[0] ?? b[0].p;
  return at.map((p, i) => (p == null ? (i === 0 ? 0 : null) : p / base - 1));
}

/** A range the stock-series API reads that covers `from` to today (spans past 999 days in weeks, then years). */
export function spanSince(from: string, today = new Date()): string {
  const d = Math.max(1, Math.ceil((today.getTime() - Date.parse(`${from}T00:00:00Z`)) / 864e5) + 3);
  return d <= 999 ? `${d}D` : d <= 999 * 7 ? `${Math.ceil(d / 7)}W` : `${Math.min(50, Math.ceil(d / 365))}Y`;
}
