// "What the chart shows": plain, strictly descriptive facts about a price series, each with its number.
// Never advice or forecasts: it says what the data is and what a reading is commonly called, nothing more.
import { type Bar, type Line, atr, macd, rsi, sma } from "./indicators";

export type Fact = { id: string; tone: "up" | "down" | "flat"; text: string; detail?: string };
export type CrossEvent = { i: number; kind: "golden" | "death" | "macd_up" | "macd_down"; text: string };
/** upShare is a fraction 0..1; avg is the mean monthly return in percent. */
export type MonthStat = { month: number; n: number; avg: number | null; upShare: number | null };

const day = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);
const price = (x: number) => x.toFixed(2);
const pctAbs = (x: number) => `${Math.abs(x * 100).toFixed(1)}%`;
const pctSigned = (x: number) => `${x >= 0 ? "+" : "-"}${pctAbs(x)}`;
const times = (x: number) => `${x.toFixed(1)}x`;
const last = (l: Line): number | null => (l.length ? l[l.length - 1] : null);

function compact(v: number): string {
  const a = Math.abs(v);
  if (a >= 1e9) return `${(v / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return `${Math.round(v)}`;
}

const ago = (n: number, unit: string) => (n === 0 ? `on the last ${unit}` : `${n} ${unit}${n === 1 ? "" : "s"} ago`);

/** Indices where line a moves from one side of line b to the other (equal values keep the previous side). */
function crossings(a: Line, b: Line): { i: number; up: boolean }[] {
  const out: { i: number; up: boolean }[] = [];
  let side = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    if (x === null || y === null) continue;
    const s = Math.sign(x - y);
    if (s === 0) continue;
    if (side !== 0 && s !== side) out.push({ i, up: s > 0 });
    side = s;
  }
  return out;
}

/** All SMA50/SMA200 crosses and MACD(12,26,9)/signal crosses, ascending by bar index. */
export function crossEvents(bars: Bar[]): CrossEvent[] {
  const c = bars.map((b) => b.c);
  const ev: CrossEvent[] = [];
  for (const x of crossings(sma(c, 50), sma(c, 200))) {
    ev.push(x.up
      ? { i: x.i, kind: "golden", text: `${day(bars[x.i].t)}: the 50-day average crossed above the 200-day average (often called a golden cross)` }
      : { i: x.i, kind: "death", text: `${day(bars[x.i].t)}: the 50-day average crossed below the 200-day average (often called a death cross)` });
  }
  const m = macd(c, 12, 26, 9);
  for (const x of crossings(m.macd, m.signal)) {
    ev.push({ i: x.i, kind: x.up ? "macd_up" : "macd_down",
      text: `${day(bars[x.i].t)}: the MACD line crossed ${x.up ? "above" : "below"} its signal line` });
  }
  return ev.sort((a, b) => a.i - b.i);
}

/** Up to 8 descriptive facts about the bars, most useful first. Facts needing more history than given are skipped. */
export function readChart(bars: Bar[], opts: { daily: boolean }): Fact[] {
  const n = bars.length;
  if (n < 2) return [];
  const unit = opts.daily ? "day" : "bar";
  const c = bars.map((b) => b.c);
  const lastBar = bars[n - 1], close = lastBar.c;
  const scored: { p: number; f: Fact }[] = [];
  const add = (p: number, f: Fact) => scored.push({ p, f });
  const toneOf = (x: number, eps = 0.001): Fact["tone"] => (x > eps ? "up" : x < -eps ? "down" : "flat");

  // Price vs the 200- and 50-day averages (daily only).
  if (opts.daily) {
    for (const [len, p] of [[200, 10], [50, 20]] as const) {
      const avg = last(sma(c, len));
      if (avg === null || avg <= 0) continue;
      const d = close / avg - 1;
      const where = Math.abs(d) < 0.0005 ? "at" : d > 0 ? `${pctAbs(d)} above` : `${pctAbs(d)} below`;
      add(p, { id: `sma${len}`, tone: toneOf(d), text: `The price is ${where} its ${len}-day average (${price(avg)}).`,
        detail: `Last close ${price(close)}; ${len}-day simple average ${price(avg)}.` });
    }
    const cross = crossEvents(bars).filter((e) => e.kind === "golden" || e.kind === "death").pop();
    if (cross) {
      const golden = cross.kind === "golden";
      add(30, { id: "cross", tone: golden ? "up" : "down",
        text: `The 50-day average crossed ${golden ? "above" : "below"} the 200-day average on ${day(bars[cross.i].t)} (often called a ${golden ? "golden" : "death"} cross).`,
        detail: `That was ${ago(n - 1 - cross.i, "trading day")}; it is the latest such cross in the data shown.` });
    }
  }

  // Distance from the high and low of the last 252 bars (or of the whole period when shorter).
  const w = Math.min(252, n), from = n - w;
  let hi = from, lo = from;
  for (let i = from; i < n; i++) { if (bars[i].h > bars[hi].h) hi = i; if (bars[i].l < bars[lo].l) lo = i; }
  const H = bars[hi].h, L = bars[lo].l;
  const label = n >= 252 ? (opts.daily ? "52-week" : "252-bar") : "period's";
  const labelNote = n >= 252 ? "" : ` (the high and low of the period shown, ${n} ${unit}s)`;
  if (H > 0 && L > 0) {
    const pos = H > L ? (close - L) / (H - L) : 0.5;
    const below = close / H - 1, above = close / L - 1;
    add(40, { id: "range", tone: pos >= 2 / 3 ? "up" : pos <= 1 / 3 ? "down" : "flat",
      text: `The price is ${below >= 0 ? "at" : `${pctAbs(below)} below`} the ${label} high (${price(H)}, ${day(bars[hi].t)}) and ${pctAbs(above)} above the ${label} low (${price(L)}, ${day(bars[lo].t)})${labelNote}.`,
      detail: `It sits ${Math.round(pos * 100)}% of the way from the low to the high.` });
  }

  // Drawdown from the highest close in the data; only when that peak lies outside the range window above.
  let peak = 0;
  for (let i = 1; i < n; i++) if (c[i] > c[peak]) peak = i;
  if (peak < from && c[peak] > 0) {
    const dd = close / c[peak] - 1;
    add(45, { id: "drawdown", tone: toneOf(dd),
      text: `The last close is ${pctAbs(dd)} below the highest close in the data shown (${price(c[peak])} on ${day(bars[peak].t)}).` });
  }

  // RSI(14).
  const r = last(rsi(c, 14));
  if (r !== null) {
    const zone = r >= 70 ? "above 70, a level often called overbought" : r <= 30 ? "below 30, a level often called oversold" : "in the middle range (between 30 and 70)";
    add(50, { id: "rsi", tone: r >= 70 ? "up" : r <= 30 ? "down" : "flat", text: `RSI(14) is ${r.toFixed(1)}, ${zone}.`,
      detail: "RSI compares the size of recent up moves with recent down moves on a 0 to 100 scale." });
  }

  // MACD vs its signal line.
  const m = macd(c, 12, 26, 9);
  const mv = last(m.macd), sv = last(m.signal);
  if (mv !== null && sv !== null) {
    const above = mv >= sv;
    const lastX = crossEvents(bars).filter((e) => e.kind === "macd_up" || e.kind === "macd_down").pop();
    const since = lastX
      ? `, since it crossed ${lastX.kind === "macd_up" ? "above" : "below"} on ${day(bars[lastX.i].t)} (${ago(n - 1 - lastX.i, unit)})`
      : ", with no cross in the data shown";
    add(60, { id: "macd", tone: above ? "up" : "down", text: `The MACD line is ${above ? "above" : "below"} its signal line${since}.`,
      detail: `MACD(12,26,9) ${mv.toFixed(2)}, signal ${sv.toFixed(2)}.` });
  }

  // Last bar's volume vs the average of the 20 bars before it.
  if (n >= 21) {
    const avgV = bars.slice(n - 21, n - 1).reduce((s, b) => s + b.v, 0) / 20;
    if (avgV > 0) {
      const x = lastBar.v / avgV;
      const notable = x >= 1.5 || x <= 0.5;
      add(notable ? 35 : 70, { id: "volume", tone: "flat",
        text: `Volume on the last ${unit} was ${times(x)} its 20-${unit} average (${compact(lastBar.v)} vs ${compact(avgV)}).` });
    }
  }

  // Last bar's true range vs ATR(14) up to the bar before.
  const a = atr(bars, 14);
  const prevAtr = a[n - 2];
  if (prevAtr !== null && prevAtr !== undefined && prevAtr > 0) {
    const pc = bars[n - 2].c;
    const tr = Math.max(lastBar.h - lastBar.l, Math.abs(lastBar.h - pc), Math.abs(lastBar.l - pc));
    const x = tr / prevAtr;
    add(x >= 1.5 ? 36 : 80, { id: "atr", tone: toneOf(close / pc - 1, 0),
      text: `The last ${unit}'s range was ${times(x)} its usual range (${price(tr)} vs ATR(14) ${price(prevAtr)}).`,
      detail: `The close moved ${pctSigned(close / pc - 1)} from the ${unit} before.` });
  }

  // Streak of up or down closes.
  const dir = Math.sign(close - c[n - 2]);
  if (dir !== 0) {
    let k = 1;
    while (n - 2 - k >= 0 && Math.sign(c[n - 1 - k] - c[n - 2 - k]) === dir) k++;
    if (k >= 3) {
      const run = close / c[n - 1 - k] - 1;
      add(37, { id: "streak", tone: dir > 0 ? "up" : "down",
        text: `The price closed ${dir > 0 ? "higher" : "lower"} ${k} ${unit}s in a row (${pctSigned(run)} over that run).` });
    }
  }

  return scored.sort((x, y) => x.p - y.p).slice(0, 8).map((s) => s.f);
}

const ym = (t: number) => { const d = new Date(t * 1000); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };

/**
 * Per calendar month (UTC month of t): the returns of completed months, close / previous month's close - 1.
 * The last bar is dropped as unfinished only when `now` (epoch seconds) is given and falls in its UTC month;
 * `complete` is false when that happened. Returns across a gap of missing months are skipped.
 * baselineUp is the share of all completed months that were up: the chance level to compare each month with.
 */
export function seasonality(monthly: Bar[], now?: number): { months: MonthStat[]; baselineUp: number | null; years: number; complete: boolean } {
  let bars = [...monthly].sort((a, b) => a.t - b.t);
  let complete = true;
  if (now !== undefined && bars.length && ym(bars[bars.length - 1].t) === ym(now)) { bars = bars.slice(0, -1); complete = false; }
  const rets: number[][] = Array.from({ length: 12 }, () => []);
  const yearSet = new Set<number>();
  let ups = 0, total = 0;
  for (let i = 1; i < bars.length; i++) {
    const prev = bars[i - 1], cur = bars[i];
    if (ym(cur.t) - ym(prev.t) !== 1 || !(prev.c > 0)) continue;
    const r = cur.c / prev.c - 1;
    const d = new Date(cur.t * 1000);
    rets[d.getUTCMonth()].push(r);
    yearSet.add(d.getUTCFullYear());
    total++;
    if (r > 0) ups++;
  }
  const months: MonthStat[] = rets.map((rs, month) => ({
    month, n: rs.length,
    avg: rs.length ? (rs.reduce((s, x) => s + x, 0) / rs.length) * 100 : null,
    upShare: rs.length ? rs.filter((x) => x > 0).length / rs.length : null,
  }));
  return { months, baselineUp: total ? ups / total : null, years: yearSet.size, complete };
}

/** e.g. "Up in 9 of 14 years (64%) vs 58% of all months"; flags small samples. Never calls it a pattern. */
export function monthNote(s: MonthStat, baselineUp: number | null): string {
  if (s.n === 0 || s.upShare === null) return "No completed years for this month in the data";
  const up = Math.round(s.upShare * s.n);
  let out = `Up in ${up} of ${s.n} year${s.n === 1 ? "" : "s"} (${Math.round(s.upShare * 100)}%)`;
  if (baselineUp !== null) out += ` vs ${Math.round(baselineUp * 100)}% of all months`;
  if (s.n < 10) out += " (few years: weak evidence)";
  return out;
}
