// ProjectInvest's own chart layers, as pure functions (ChartPage draws them):
// - what followed past look-alikes of the recent shape (packages/pattern_engine), drawn ahead of the last bar;
// - the time of day that most often held the day's low (packages/intraday_timing), shaded on intraday bars;
// - news headlines placed on the bar they came out in.
// Chart times are the exchange's clock stored as UTC seconds (bar time + the exchange's UTC offset).
import type { PatternPage, Timing } from "../api";

const DAY = 86400;

/** The next `n` weekdays after chart time `t` (same clock time), for drawing ahead of the last daily bar. */
export function nextWeekdays(t: number, n: number): number[] {
  const out: number[] = [];
  let x = t;
  while (out.length < n) {
    x += DAY;
    const wd = new Date(x * 1000).getUTCDay();
    if (wd !== 0 && wd !== 6) out.push(x);
  }
  return out;
}

export type ConeLine = { key: "p10" | "p25" | "p50" | "p75" | "p90"; points: { time: number; value: number }[] };
/**
 * The spread of what followed past look-alikes, as prices from the last bar on.
 * The engine gives % paths from day 0, thinned to ~130 points over `cone_days` trading days: point j is trading day j * step.
 */
export function coneLines(p: Pick<PatternPage, "cone" | "cone_days">, lastT: number, lastClose: number): ConeLine[] {
  if (!p.cone || !p.cone_days || !(lastClose > 0)) return [];
  const n = p.cone.p50.length;
  if (!n) return [];
  const step = Math.max(1, Math.floor(p.cone_days / n));
  const days = nextWeekdays(lastT, Math.max(1, n * step));
  return (["p10", "p25", "p50", "p75", "p90"] as const).map((key) => ({
    key,
    points: [{ time: lastT, value: lastClose },
      // point 0 is day 0 (0%, the last close itself); point j is trading day j * step
      ...(p.cone?.[key] ?? []).flatMap((v, j) => (v == null || j === 0 ? [] : [{ time: days[j * step - 1], value: lastClose * (1 + v / 100) }]))],
  }));
}

/** A horizon of the look-alike search, in words. Always says what any period did (the baseline) next to it. */
export function horizonText(h: PatternPage["outcomes_by_horizon"][number]): string {
  const span = h.horizon_days >= 250 ? "1 year" : h.horizon_days >= 120 ? "6 months" : h.horizon_days >= 60 ? "3 months" : "1 month";
  // a share is never shown without what any period did (its baseline)
  if (h.verdict === "insufficient_data" || h.share_up == null || h.baseline_share_up == null) return `After ${span}: too few past periods to say.`;
  const base = ` vs ${Math.round(h.baseline_share_up * 100)}% of all periods`;
  const med = h.median_return ? `, median ${h.median_return}` : "";
  return `After ${span}: up in ${Math.round(h.share_up * 100)}% of ${h.independent_periods} past periods${base}${med}.`;
}
export const VERDICT: Record<PatternPage["outcomes_by_horizon"][number]["verdict"], string> = {
  insufficient_data: "not enough data",
  no_clear_edge: "no different from random periods",
  above_baseline: "better than random periods (a tendency, not a promise)",
  below_baseline: "worse than random periods (a tendency, not a promise)",
};

/** Minutes after midnight of "HH:MM" (null when not a time). */
export function minutesOf(hhmm: string | undefined | null): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm ?? "");
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
/** Is the bar starting at chart time `t` inside [start, end) of the exchange's day? */
export function inWindow(t: number, start: string, end: string): boolean {
  const a = minutesOf(start), b = minutesOf(end);
  if (a == null || b == null) return false;
  const m = Math.floor((((t % DAY) + DAY) % DAY) / 60);
  return a <= b ? m >= a && m < b : m >= a || m < b;
}
/** The window to shade from a Timing answer, or null when there is no time-of-day tendency to show. */
export function lowWindow(t: Timing | null): { start: string; end: string; weak: boolean } | null {
  const lv = t?.verdict?.level;
  if (!t || (lv !== "tendency" && lv !== "weak")) return null;
  return { start: t.headline.start, end: t.headline.end, weak: lv === "weak" };
}
/** The Timing page's bar size for a chart bar size. */
export const timingView = (iv: string): "15m" | "30m" | "1h" => (iv === "1h" ? "1h" : iv === "15m" || iv === "5m" || iv === "1m" ? "15m" : "30m");

export type NewsItem = { title: string; publisher: string | null; url: string; time: number | null };
/** Each headline on the bar it came out in (index into `times`), when it falls inside the bars shown. */
export function newsOnBars(news: NewsItem[], times: number[], gmtoffset: number | ((t: number) => number), daily: boolean): Map<number, NewsItem[]> {
  const out = new Map<number, NewsItem[]>();
  if (!times.length) return out;
  const step = times.length > 1 ? times[times.length - 1] - times[times.length - 2] : DAY;
  for (const n of news) {
    if (!n.time) continue;
    let t = n.time + (typeof gmtoffset === "number" ? gmtoffset : gmtoffset(n.time));   // the exchange's clock
    if (daily) t = Math.floor(t / DAY) * DAY;                    // daily bars: by date
    if (t < (daily ? Math.floor(times[0] / DAY) * DAY : times[0]) || t > times[times.length - 1] + step) continue;
    let lo = 0, hi = times.length - 1;                           // the last bar starting at or before t
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if ((daily ? Math.floor(times[m] / DAY) * DAY : times[m]) <= t) lo = m; else hi = m - 1; }
    out.set(lo, [...(out.get(lo) ?? []), n]);
  }
  return out;
}

/** Did the look-alikes differ from random periods at any horizon? Only then is the cone drawn in color. */
export const lookalikesEdge = (p: Pick<PatternPage, "outcomes_by_horizon"> | null): boolean =>
  !!p?.outcomes_by_horizon.some((h) => h.verdict === "above_baseline" || h.verdict === "below_baseline");

export type TradeLike = { side: "buy" | "sell"; shares: number; price: number; fee?: number; date: string; split_factor?: number };
/**
 * Your position at the end of `date` (YYYY-MM-DD) from your trades, in today's split-adjusted shares and prices
 * (average-cost method, like the portfolio): null before the first trade or when nothing is held.
 */
export function positionAt(trades: TradeLike[], date: string): { shares: number; avg: number } | null {
  let sh = 0, cost = 0;
  for (const t of [...trades].sort((a, b) => a.date.localeCompare(b.date))) {
    if (t.date > date) break;
    const f = t.split_factor ?? 1, n = t.shares * f;
    if (t.side === "buy") { sh += n; cost += t.shares * t.price + (t.fee ?? 0); }
    else if (sh > 0) { const k = Math.min(n, sh); cost -= (cost / sh) * k; sh -= k; }
  }
  return sh > 1e-9 ? { shares: sh, avg: cost / sh } : null;
}

export type Mark = { time: number; position: "aboveBar" | "belowBar"; shape: "arrowUp" | "arrowDown" | "circle" | "square"; color: string; text: string };
/** One marker per bar and side: several on the same bar are merged ("B 10 · N2 · D") so their labels do not pile up. */
export function mergeMarks(marks: Mark[]): Mark[] {
  const by = new Map<string, Mark>();
  for (const m of [...marks].sort((a, b) => a.time - b.time)) {
    const k = `${m.time}|${m.position}`, prev = by.get(k);
    by.set(k, prev ? { ...prev, text: `${prev.text} · ${m.text}` } : m);
  }
  return [...by.values()];
}

/**
 * The exchange's UTC offset (seconds) at each moment, from its time zone name, so bars on both sides of a
 * daylight-saving change land on their own clock time and date. Falls back to one fixed offset without a zone.
 */
export function offsetIn(tz: string | null | undefined, fallback: number): (t: number) => number {
  if (!tz) return () => fallback;
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
  } catch { return () => fallback; }
  const H = 3600, seen = new Map<number, number>();
  const at = (h: number): number => {                       // the offset at the start of UTC hour h (one Intl call, cached)
    let v = seen.get(h);
    if (v === undefined) {
      const p = Object.fromEntries(fmt.formatToParts(new Date(h * H * 1000)).map((x) => [x.type, x.value]));
      v = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute) / 1000 - h * H;
      seen.set(h, v);
    }
    return v;
  };
  // Offsets change a few times a year at most, never twice within 16 days (Morocco's Ramadan pause is ~30). Per
  // 16-day block: if both ends agree, the whole block has that offset; otherwise the change hour is found by
  // bisection. Neighbouring blocks share their ends: about one Intl call per block plus ~9 per change.
  const BLOCK = 16 * 24;
  const blocks = new Map<number, { off: number } | { a: number; b: number; change: number }>();
  return (t: number) => {
    const h = Math.floor(t / H), k = Math.floor(h / BLOCK);
    let bl = blocks.get(k);
    if (!bl) {
      const h0 = k * BLOCK, h1 = h0 + BLOCK, a = at(h0), b = at(h1);
      if (a === b) bl = { off: a };
      else {
        let lo = h0, hi = h1;                               // at(lo) === a, at(hi) !== a
        while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (at(mid) === a) lo = mid; else hi = mid; }
        bl = { a, b: at(hi), change: hi };
      }
      blocks.set(k, bl);
    }
    return "off" in bl ? bl.off : h < bl.change ? bl.a : bl.b;
  };
}
