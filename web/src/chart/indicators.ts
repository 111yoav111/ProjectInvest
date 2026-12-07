// Technical indicators written from their textbook formulas. Pure functions, no dependencies.
// Every Line has the same length as its input (except ichimoku spans, see below); null means "not defined yet".

export type Bar = { t: number; o: number; h: number; l: number; c: number; v: number }; // t = epoch seconds
export type Line = (number | null)[]; // same length as input, null during warm-up

const nulls = (len: number): Line => new Array<number | null>(len).fill(null);
const closes = (bars: Bar[]) => bars.map((b) => b.c);
const typical = (b: Bar) => (b.h + b.l + b.c) / 3;

/** Applies fn to the non-null tail of a line (values after its first non-null) and aligns the result back. */
function onTail(line: Line, fn: (v: number[]) => Line): Line {
  const start = line.findIndex((x) => x !== null);
  if (start < 0) return nulls(line.length);
  const tail = line.slice(start);
  if (tail.some((x) => x === null || !Number.isFinite(x))) return nulls(line.length);   // a gap: nothing drawn, not a crash
  return [...nulls(start), ...fn(tail as number[])];
}

/** Rolling highest high and lowest low over n bars (current bar included). */
function rollingHL(bars: Bar[], n: number): { hh: Line; ll: Line } {
  // Monotonic queues of bar indexes: O(n) for any window length (a plain re-scan is O(n * window)).
  const len = bars.length, hh = nulls(len), ll = nulls(len);
  if (n < 1) return { hh, ll };
  const qh = new Int32Array(len), ql = new Int32Array(len);
  let hh0 = 0, hh1 = 0, lh0 = 0, lh1 = 0;              // [head, tail) of each queue
  for (let i = 0; i < len; i++) {
    while (hh1 > hh0 && bars[qh[hh1 - 1]].h <= bars[i].h) hh1--;
    qh[hh1++] = i;
    while (lh1 > lh0 && bars[ql[lh1 - 1]].l >= bars[i].l) lh1--;
    ql[lh1++] = i;
    if (qh[hh0] <= i - n) hh0++;
    if (ql[lh0] <= i - n) lh0++;
    if (i >= n - 1) { hh[i] = bars[qh[hh0]].h; ll[i] = bars[ql[lh0]].l; }
  }
  return { hh, ll };
}

/** Wilder's smoothing (RMA): seeded with the SMA of the first n values, then prev + (x - prev) / n. */
function rma(values: number[], n: number): Line {
  const out = nulls(values.length);
  if (n < 1 || values.length < n) return out;
  let prev = values.slice(0, n).reduce((a, b) => a + b, 0) / n;
  out[n - 1] = prev;
  for (let i = n; i < values.length; i++) { prev += (values[i] - prev) / n; out[i] = prev; }
  return out;
}

/** True range: h - l on the first bar, then max(h - l, |h - prevClose|, |l - prevClose|). */
function trueRange(bars: Bar[]): number[] {
  return bars.map((b, i) => i === 0 ? b.h - b.l
    : Math.max(b.h - b.l, Math.abs(b.h - bars[i - 1].c), Math.abs(b.l - bars[i - 1].c)));
}

/** Simple moving average over n values. */
export function sma(values: number[], n: number): Line {
  const out = nulls(values.length);
  if (n < 1) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= n) sum -= values[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

/** Exponential moving average, alpha = 2 / (n + 1), seeded with the SMA of the first n values. */
export function ema(values: number[], n: number): Line {
  const out = nulls(values.length);
  if (n < 1 || values.length < n) return out;
  const a = 2 / (n + 1);
  let prev = values.slice(0, n).reduce((s, x) => s + x, 0) / n;
  out[n - 1] = prev;
  for (let i = n; i < values.length; i++) { prev = a * values[i] + (1 - a) * prev; out[i] = prev; }
  return out;
}

// Rolling sums are O(n) for any window; they are summed afresh every RESYNC bars so rounding never builds up.
const RESYNC = 1024;

/** Linearly weighted moving average (weights 1..n, newest heaviest). Running sums: O(n) for any length. */
export function wma(values: number[], n: number): Line {
  const out = nulls(values.length);
  if (n < 1 || values.length < n) return out;
  const denom = (n * (n + 1)) / 2;
  let S = 0, W = 0;
  const exact = (i: number) => { S = 0; W = 0; for (let j = 0; j < n; j++) { const x = values[i - n + 1 + j]; S += x; W += x * (j + 1); } };
  for (let i = n - 1; i < values.length; i++) {
    if (i === n - 1 || (i - n + 1) % RESYNC === 0) exact(i);
    else { const x = values[i], old = values[i - n]; W += n * x - S; S += x - old; }   // every weight drops by one, the new value gets n
    out[i] = W / denom;
  }
  return out;
}

/** Rolling population standard deviation over n values (sums of the values less the first one: no cancellation). */
export function stddev(values: number[], n: number): Line {
  const out = nulls(values.length);
  if (n < 1 || values.length < n) return out;
  const x0 = values[0];
  let s1 = 0, s2 = 0;
  const exact = (i: number) => { s1 = 0; s2 = 0; for (let j = i - n + 1; j <= i; j++) { const d = values[j] - x0; s1 += d; s2 += d * d; } };
  for (let i = n - 1; i < values.length; i++) {
    if (i === n - 1 || (i - n + 1) % RESYNC === 0) exact(i);
    else { const a = values[i] - x0, b = values[i - n] - x0; s1 += a - b; s2 += a * a - b * b; }
    out[i] = Math.sqrt(Math.max(0, s2 / n - (s1 / n) ** 2));
  }
  return out;
}

/** Bollinger Bands: SMA(n) +/- k population standard deviations. */
export function bollinger(values: number[], n = 20, k = 2): { mid: Line; upper: Line; lower: Line } {
  const mid = sma(values, n), sd = stddev(values, n);
  return {
    mid,
    upper: mid.map((m, i) => (m === null ? null : m + k * (sd[i] as number))),
    lower: mid.map((m, i) => (m === null ? null : m - k * (sd[i] as number))),
  };
}

/** VWAP of the typical price; resets each UTC day for intraday bars (median gap < 1 day), else cumulative. */
export function vwap(bars: Bar[]): Line {
  const gaps = bars.slice(1).map((b, i) => b.t - bars[i].t).sort((a, b) => a - b);
  const intraday = gaps.length > 0 && gaps[Math.floor(gaps.length / 2)] < 86400;
  let pv = 0, vol = 0, day = NaN;
  return bars.map((b) => {
    const d = Math.floor(b.t / 86400);
    if (intraday && d !== day) { pv = 0; vol = 0; day = d; }
    pv += typical(b) * b.v; vol += b.v;
    return vol > 0 ? pv / vol : null;
  });
}

/** RSI with Wilder smoothing; 100 when there are gains but no losses, 50 when there is no movement. */
export function rsi(values: number[], n = 14): Line {
  const ch = values.slice(1).map((x, i) => x - values[i]);
  const g = rma(ch.map((d) => Math.max(d, 0)), n), l = rma(ch.map((d) => Math.max(-d, 0)), n);
  return [null, ...g.map((ag, i) => {
    const al = l[i];
    if (ag === null || al === null) return null;
    if (al === 0) return ag === 0 ? 50 : 100;
    return 100 - 100 / (1 + ag / al);
  })];
}

/** MACD: EMA(fast) - EMA(slow), signal = EMA(signal) of MACD, hist = MACD - signal. */
export function macd(values: number[], fast = 12, slow = 26, signal = 9): { macd: Line; signal: Line; hist: Line } {
  const f = ema(values, fast), s = ema(values, slow);
  const m: Line = f.map((x, i) => (x === null || s[i] === null ? null : x - (s[i] as number)));
  const sig = onTail(m, (v) => ema(v, signal));
  return { macd: m, signal: sig, hist: m.map((x, i) => (x === null || sig[i] === null ? null : x - (sig[i] as number))) };
}

/** Slow stochastic: raw %K over k bars smoothed by SMA(smoothK), %D = SMA(d) of %K; a flat range repeats the last %K. */
export function stoch(bars: Bar[], k = 14, smoothK = 3, d = 3): { k: Line; d: Line } {
  const { hh, ll } = rollingHL(bars, k);
  // a flat range (high = low) keeps the last reading (50 before any): one quiet stretch must not blank %K and %D
  let prev: number | null = null;
  const raw: Line = bars.map((b, i) => {
    const h = hh[i], l = ll[i];
    if (h === null || l === null) return null;
    prev = h === l ? prev ?? 50 : (100 * (b.c - l)) / (h - l);
    return prev;
  });
  // running mean of the last n values, null while the window holds a null (O(n), no per-bar copies)
  const smaLine = (line: Line, n: number): Line => {
    const out = nulls(line.length);
    let sum = 0, nullsIn = 0;
    for (let i = 0; i < line.length; i++) {
      const x = line[i];
      if (x === null) nullsIn++; else sum += x;
      if (i >= n) { const y = line[i - n]; if (y === null) nullsIn--; else sum -= y; }
      if (i >= n - 1 && nullsIn === 0) out[i] = sum / n;
    }
    return out;
  };
  const kk = smaLine(raw, smoothK);
  return { k: kk, d: smaLine(kk, d) };
}

/** Average True Range with Wilder smoothing (first value at index n - 1). */
export function atr(bars: Bar[], n = 14): Line {
  return rma(trueRange(bars), n);
}

/** On-Balance Volume, starting at 0: adds volume on up closes, subtracts it on down closes. */
export function obv(bars: Bar[]): Line {
  let acc = 0;
  return bars.map((b, i) => {
    if (i > 0) acc += b.c > bars[i - 1].c ? b.v : b.c < bars[i - 1].c ? -b.v : 0;
    return acc;
  });
}

/** ADX with +DI/-DI (Wilder); DI is 0 when the smoothed range is 0, DX is 0 when both DI are 0. */
export function adx(bars: Bar[], n = 14): { adx: Line; plusDI: Line; minusDI: Line } {
  const len = bars.length;
  const plus: number[] = [], minus: number[] = [], tr = trueRange(bars).slice(1);
  for (let i = 1; i < len; i++) {
    const up = bars[i].h - bars[i - 1].h, down = bars[i - 1].l - bars[i].l;
    plus.push(up > down && up > 0 ? up : 0);
    minus.push(down > up && down > 0 ? down : 0);
  }
  const sp = rma(plus, n), sm = rma(minus, n), st = rma(tr, n);
  const di = (s: Line): Line => [null, ...s.map((x, i) => (x === null ? null : st[i] ? (100 * x) / (st[i] as number) : 0))];
  const plusDI = di(sp), minusDI = di(sm);
  const dx: Line = plusDI.map((p, i) => {
    const m = minusDI[i];
    if (p === null || m === null) return null;
    return p + m === 0 ? 0 : (100 * Math.abs(p - m)) / (p + m);
  });
  return { adx: onTail(dx, (v) => rma(v, n)), plusDI, minusDI };
}

/** Money Flow Index over n bars (typical price x volume); 100 with no negative flow, 50 with no flow at all. */
export function mfi(bars: Bar[], n = 14): Line {
  const tp = bars.map(typical);
  const out = nulls(bars.length);
  const up = (j: number) => (tp[j] > tp[j - 1] ? tp[j] * bars[j].v : 0), dn = (j: number) => (tp[j] < tp[j - 1] ? tp[j] * bars[j].v : 0);
  let pos = 0, neg = 0;
  for (let i = n; i < bars.length; i++) {
    if (i === n || (i - n) % RESYNC === 0) { pos = 0; neg = 0; for (let j = i - n + 1; j <= i; j++) { pos += up(j); neg += dn(j); } }
    else { pos += up(i) - up(i - n); neg += dn(i) - dn(i - n); }                     // running sums: O(n) for any length
    const p = Math.max(0, pos), q = Math.max(0, neg);
    out[i] = q <= p * 1e-12 ? (p === 0 ? 50 : 100) : 100 - 100 / (1 + p / q);
  }
  return out;
}

/** Commodity Channel Index: (TP - SMA(TP)) / (0.015 x mean deviation); null when the deviation is 0. */
export function cci(bars: Bar[], n = 20): Line {
  const tp = bars.map(typical), m = sma(tp, n);
  return m.map((mean, i) => {
    if (mean === null) return null;
    let md = 0;
    for (let j = i - n + 1; j <= i; j++) md += Math.abs(tp[j] - mean);
    md /= n;
    return md === 0 ? null : (tp[i] - mean) / (0.015 * md);
  });
}

/** Williams %R over n bars, from -100 (at the low) to 0 (at the high); null on a flat range. */
export function williamsR(bars: Bar[], n = 14): Line {
  const { hh, ll } = rollingHL(bars, n);
  return bars.map((b, i) => {
    const h = hh[i], l = ll[i];
    return h === null || l === null || h === l ? null : (-100 * (h - b.c)) / (h - l);
  });
}

/** Donchian channel: highest high, lowest low and their midpoint over n bars. */
export function donchian(bars: Bar[], n = 20): { upper: Line; lower: Line; mid: Line } {
  const { hh, ll } = rollingHL(bars, n);
  return { upper: hh, lower: ll, mid: hh.map((h, i) => (h === null ? null : (h + (ll[i] as number)) / 2)) };
}

/** Keltner channel: EMA(n) of close +/- mult x ATR(atrN). */
export function keltner(bars: Bar[], n = 20, mult = 2, atrN = 10): { mid: Line; upper: Line; lower: Line } {
  const mid = ema(closes(bars), n), a = atr(bars, atrN);
  const band = (sign: number): Line => mid.map((m, i) => (m === null || a[i] === null ? null : m + sign * mult * (a[i] as number)));
  return { mid, upper: band(1), lower: band(-1) };
}

/**
 * Ichimoku. conversion/base/lagging have length bars.length. spanA/spanB have length bars.length + disp:
 * the value computed on bar i sits at index i + disp (plotted disp bars into the future).
 * lagging[i] = close[i + disp] (the close plotted disp bars back), null for the last disp bars.
 */
export function ichimoku(bars: Bar[], conv = 9, base = 26, spanB = 52, disp = 26):
  { conversion: Line; base: Line; spanA: Line; spanB: Line; lagging: Line } {
  const mid = (n: number): Line => {
    const { hh, ll } = rollingHL(bars, n);
    return hh.map((h, i) => (h === null ? null : (h + (ll[i] as number)) / 2));
  };
  const cl = mid(conv), bl = mid(base), sb = mid(spanB);
  const a = nulls(bars.length + disp), b = nulls(bars.length + disp);
  for (let i = 0; i < bars.length; i++) {
    if (cl[i] !== null && bl[i] !== null) a[i + disp] = ((cl[i] as number) + (bl[i] as number)) / 2;
    b[i + disp] = sb[i];
  }
  const lagging: Line = bars.map((_, i) => (i + disp < bars.length ? bars[i + disp].c : null));
  return { conversion: cl, base: bl, spanA: a, spanB: b, lagging };
}

/** Parabolic SAR (Wilder): starts on bar 1 in the direction of the first close change; null on bar 0. */
export function parabolicSAR(bars: Bar[], step = 0.02, max = 0.2): Line {
  const out = nulls(bars.length);
  if (bars.length < 2) return out;
  let up = bars[1].c >= bars[0].c;
  let sar = up ? Math.min(bars[0].l, bars[1].l) : Math.max(bars[0].h, bars[1].h);
  let ep = up ? Math.max(bars[0].h, bars[1].h) : Math.min(bars[0].l, bars[1].l);
  let af = step;
  out[1] = sar;
  for (let i = 2; i < bars.length; i++) {
    const b = bars[i];
    sar += af * (ep - sar);
    if (up) {
      sar = Math.min(sar, bars[i - 1].l, bars[i - 2].l);
      if (b.l < sar) { up = false; sar = ep; ep = b.l; af = step; }
      else if (b.h > ep) { ep = b.h; af = Math.min(af + step, max); }
    } else {
      sar = Math.max(sar, bars[i - 1].h, bars[i - 2].h);
      if (b.h > sar) { up = true; sar = ep; ep = b.h; af = step; }
      else if (b.l < ep) { ep = b.l; af = Math.min(af + step, max); }
    }
    out[i] = sar;
  }
  return out;
}

/** Heikin-Ashi candles: close = OHLC/4, open = midpoint of the previous HA candle (first: (o + c) / 2). */
export function heikinAshi(bars: Bar[]): Bar[] {
  const out: Bar[] = [];
  bars.forEach((b, i) => {
    const c = (b.o + b.h + b.l + b.c) / 4;
    const o = i === 0 ? (b.o + b.c) / 2 : (out[i - 1].o + out[i - 1].c) / 2;
    out.push({ t: b.t, o, h: Math.max(b.h, o, c), l: Math.min(b.l, o, c), c, v: b.v });
  });
  return out;
}

/** Rate of change in percent versus n values back; null when that value is 0. */
export function roc(values: number[], n = 12): Line {
  return values.map((x, i) => (i < n || values[i - n] === 0 ? null : (100 * (x - values[i - n])) / values[i - n]));
}

/** Supertrend: ATR(n) bands around (h + l) / 2; line follows the lower band in an uptrend, upper in a downtrend. up[i] is false while line[i] is null. */
export function supertrend(bars: Bar[], n = 10, mult = 3): { line: Line; up: boolean[] } {
  const a = atr(bars, n);
  const line = nulls(bars.length), up = new Array<boolean>(bars.length).fill(false);
  let fu = NaN, fl = NaN, trendUp = true, started = false;
  for (let i = 0; i < bars.length; i++) {
    const av = a[i];
    if (av === null) continue;
    const b = bars[i], hl2 = (b.h + b.l) / 2, bu = hl2 + mult * av, bl = hl2 - mult * av;
    if (!started) { fu = bu; fl = bl; trendUp = b.c >= hl2; started = true; }
    else {
      const pc = bars[i - 1].c, pu = fu, pl = fl;
      fu = bu < pu || pc > pu ? bu : pu;
      fl = bl > pl || pc < pl ? bl : pl;
      if (trendUp && b.c < pl) trendUp = false;
      else if (!trendUp && b.c > pu) trendUp = true;
    }
    line[i] = trendUp ? fl : fu;
    up[i] = trendUp;
  }
  return { line, up };
}

/** An average over a series with a warm-up of nulls: the defined part only, aligned back to the full length. */
function onDefined(line: Line, f: (v: number[]) => Line): Line {
  const start = line.findIndex((v) => v != null);
  const out = nulls(line.length);
  if (start < 0) return out;
  const part = f(line.slice(start).map((v) => v ?? 0));
  part.forEach((v, i) => { out[start + i] = v; });
  return out;
}

/**
 * WaveTrend oscillator, from its published formula (LazyBear, 2014), written for this app: the typical price's
 * distance from its EMA, in units of its average distance (like CCI), smoothed (wt1) and averaged again (wt2).
 * wt1 crossing above wt2 low down (below about -53) is the classic oversold turn; crossing below high up, overbought.
 */
export function waveTrend(bars: Bar[], channel = 10, avg = 21, signal = 4): { wt1: Line; wt2: Line } {
  const hlc3 = bars.map(typical);
  const esa = ema(hlc3, channel);
  const dist = esa.map((e, i) => (e == null ? null : Math.abs(hlc3[i] - e)));
  const d = onDefined(dist, (v) => ema(v, channel));
  const ci = hlc3.map((x, i) => { const e = esa[i], dd = d[i]; return e == null || dd == null || dd === 0 ? null : (x - e) / (0.015 * dd); });
  const wt1 = onDefined(ci, (v) => ema(v, avg));
  const wt2 = onDefined(wt1, (v) => sma(v, signal));
  return { wt1, wt2 };
}

/** Where wt1 crosses wt2: +1 up, -1 down, 0 no cross (index of the bar where it happened). */
export function crosses(a: Line, b: Line): number[] {
  return a.map((v, i) => {
    const pa = a[i - 1], pb = b[i - 1], w = b[i];
    if (i === 0 || v == null || w == null || pa == null || pb == null) return 0;
    return pa <= pb && v > w ? 1 : pa >= pb && v < w ? -1 : 0;
  });
}

/** A support or resistance zone: a price band where the price turned several times. */
export type Zone = {
  lo: number; hi: number;
  side: "support" | "resistance" | "at";   // below the last close, above it, or the price is inside it
  touches: number;                         // swing highs and lows inside the band
  first: number; last: number;             // bar indexes of the first and the latest touch
  score: number;
};

/**
 * Support and resistance zones, from the classic method: swing points (a bar whose high or low is the extreme of
 * `strength` bars on each side), grouped into bands about `width` ATRs tall; a band needs `minTouches` swings.
 * Scored by touches, weighted by recency (a touch at the newest bar counts 1, one `lookback` bars ago 0.5), and
 * kept at most `count`, strongest first, from the last `lookback` bars. Our own code from the published method.
 */
export function supportResistance(bars: Bar[], strength = 5, lookback = 300, width = 0.6, minTouches = 2, count = 6): Zone[] {
  const len = bars.length;
  if (len < 2 * strength + 3) return [];
  const from = Math.max(0, len - lookback);
  const a = atr(bars, 14);
  const unit = a[len - 1] ?? (bars.slice(from).reduce((s, b) => s + b.h - b.l, 0) / (len - from) || bars[len - 1].c * 0.01);
  const band = Math.max(unit * width, bars[len - 1].c * 0.001);
  // swing points: a high above (or a low below) every other bar `strength` bars either side; ties count once (the first)
  const { hh, ll } = rollingHL(bars, 2 * strength + 1);
  const pts: { p: number; i: number }[] = [];
  for (let i = Math.max(from, strength); i < len - strength; i++) {
    const j = i + strength;                                  // the window [i - strength, i + strength] ends at j
    const b = bars[i];
    if (hh[j] === b.h && !bars.slice(i - strength, i).some((x) => x.h === b.h)) pts.push({ p: b.h, i });
    if (ll[j] === b.l && !bars.slice(i - strength, i).some((x) => x.l === b.l)) pts.push({ p: b.l, i });
  }
  // the newest unfinished swing (fewer than `strength` bars after it) is not a swing yet
  pts.sort((x, y) => x.p - y.p);
  const groups: { p: number; i: number }[][] = [];
  for (const pt of pts) {
    const g = groups[groups.length - 1];
    if (g && pt.p - g[0].p <= band) g.push(pt); else groups.push([pt]);
  }
  const last = bars[len - 1].c, span = Math.max(1, len - 1 - from);
  const zones: Zone[] = groups.filter((g) => g.length >= minTouches).map((g) => {
    const ps = g.map((x) => x.p), mid = (Math.min(...ps) + Math.max(...ps)) / 2;
    const half = Math.max((Math.max(...ps) - Math.min(...ps)) / 2, band * 0.25);
    const lo = mid - half, hi = mid + half;
    const score = g.reduce((s, x) => s + 0.5 + 0.5 * (1 - (len - 1 - x.i) / span), 0);
    return { lo, hi, side: last > hi ? "support" : last < lo ? "resistance" : "at", touches: g.length,
             first: Math.min(...g.map((x) => x.i)), last: Math.max(...g.map((x) => x.i)), score } as Zone;
  });
  return zones.sort((x, y) => y.score - x.score).slice(0, count).sort((x, y) => y.hi - x.hi);
}

/** Bars every indicator can read: a bar without a finite close is left out; a missing high, low or open is the close;
 *  a missing volume is 0. One broken bar (a halt, a bad print) must not turn every later value into NaN. */
export function cleanBars(bars: Bar[]): Bar[] {
  const ok = (x: number) => Number.isFinite(x);
  if (bars.every((b) => ok(b.c) && ok(b.h) && ok(b.l) && ok(b.o) && ok(b.v))) return bars;
  return bars.filter((b) => ok(b.c) && b.c > 0).map((b) => {
    const o = ok(b.o) ? b.o : b.c;
    return { t: b.t, o, c: b.c, h: Math.max(ok(b.h) ? b.h : b.c, o, b.c), l: Math.min(ok(b.l) ? b.l : b.c, o, b.c), v: ok(b.v) ? b.v : 0 };
  });
}

/** Hull moving average: WMA(2·WMA(n/2) − WMA(n)) over √n bars (Alan Hull's published formula): smooth with little lag. */
export function hma(values: number[], n = 21): Line {
  const half = wma(values, Math.max(1, Math.round(n / 2))), full = wma(values, n);
  const diff = values.map((_, i) => (half[i] == null || full[i] == null ? null : 2 * half[i]! - full[i]!));
  return onTail(diff, (v) => wma(v, Math.max(1, Math.round(Math.sqrt(n)))));
}

/** Chaikin money flow over n bars: the sum of each bar's money flow volume ((c−l)−(h−c))/(h−l)·v over the sum of
 *  volume (−1 to +1). A bar with no range adds its volume, not its flow. */
export function cmf(bars: Bar[], n = 20): Line {
  const mfv = bars.map((b) => (b.h > b.l ? (((b.c - b.l) - (b.h - b.c)) / (b.h - b.l)) * b.v : 0));
  const f = sma(mfv, n), v = sma(bars.map((b) => b.v), n);
  return f.map((x, i) => (x == null || v[i] == null || !(v[i]! > 0) ? null : x / v[i]!));
}
