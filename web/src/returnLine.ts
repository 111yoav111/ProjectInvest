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
