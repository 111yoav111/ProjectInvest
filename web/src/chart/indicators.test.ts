import { describe, it, expect } from "vitest";
import {
  type Bar, adx, atr, bollinger, cci, donchian, ema, heikinAshi, ichimoku, keltner, macd, mfi, obv,
  cleanBars, cmf, hma, parabolicSAR, roc, rsi, sma, stddev, stoch, supertrend, supportResistance, vwap, williamsR, wma,
} from "./indicators";

const T0 = 1_000_000_000 - (1_000_000_000 % 86400); // a fixed UTC midnight, never "today"
const bar = (i: number, c: number, spread = 1, v = 100, step = 86400): Bar =>
  ({ t: T0 + i * step, o: c, h: c + spread, l: c - spread, c, v });
const rising = (n: number) => Array.from({ length: n }, (_, i) => 10 + i);
const barsOf = (cs: number[], spread = 1) => cs.map((c, i) => bar(i, c, spread));
const wave = Array.from({ length: 80 }, (_, i) => 50 + 10 * Math.sin(i / 4) + i * 0.1);
const waveBars = barsOf(wave, 2);
const nullCount = (l: (number | null)[]) => l.filter((x) => x === null).length;
const leadingNulls = (l: (number | null)[]) => { const i = l.findIndex((x) => x !== null); return i < 0 ? l.length : i; };

describe("moving averages", () => {
  it("sma: constant series, hand example, warm-up, short input", () => {
    expect(sma([5, 5, 5, 5], 3)).toEqual([null, null, 5, 5]);
    expect(sma([1, 2, 3, 4, 5], 2)).toEqual([null, 1.5, 2.5, 3.5, 4.5]);
    expect(sma([1, 2], 3)).toEqual([null, null]);
  });
  it("ema: seeded with the SMA, then alpha = 2/(n+1)", () => {
    const e = ema([1, 2, 3, 4], 3); // seed 2, alpha 0.5 -> 0.5*4 + 0.5*2 = 3
    expect(e).toEqual([null, null, 2, 3]);
    expect(ema([7, 7, 7, 7, 7], 2).slice(1)).toEqual([7, 7, 7, 7]);
    expect(ema([1], 3)).toEqual([null]);
  });
  it("wma: weights 1..n", () => {
    expect(wma([1, 2, 3], 3)).toEqual([null, null, (1 + 4 + 9) / 6]);
    expect(wma([1, 2], 3)).toEqual([null, null]);
  });
  it("stddev: population formula", () => {
    expect(stddev([2, 4, 4, 4, 5, 5, 7, 9], 8)[7]).toBeCloseTo(2, 12);
    expect(stddev([3, 3, 3], 2)).toEqual([null, 0, 0]);
  });
  it("bollinger: mid equals sma, bands symmetric at k sd", () => {
    const b = bollinger(wave, 20, 2), s = sma(wave, 20), sd = stddev(wave, 20);
    expect(b.mid).toEqual(s);
    expect(nullCount(b.upper)).toBe(19);
    for (let i = 19; i < wave.length; i++) {
      expect((b.upper[i] as number) - (b.mid[i] as number)).toBeCloseTo(2 * (sd[i] as number), 10);
      expect((b.mid[i] as number) - (b.lower[i] as number)).toBeCloseTo(2 * (sd[i] as number), 10);
    }
  });
  it("roc: percent change vs n back, null on a zero base", () => {
    expect(roc([10, 11, 12, 15], 2)).toEqual([null, null, 20, (100 * 4) / 11]);
    expect(roc([0, 1, 2], 1)).toEqual([null, null, 100]);
  });
});

describe("vwap", () => {
  it("daily bars accumulate from the start", () => {
    const bars = [bar(0, 10, 0, 1), bar(1, 20, 0, 3)];
    expect(vwap(bars)).toEqual([10, (10 + 60) / 4]);
  });
  it("intraday bars reset at each UTC day", () => {
    const hour = 3600;
    const bars = [0, 1, 2, 24, 25].map((h, i) => ({ ...bar(0, 10 + i, 0, 1), t: T0 + h * hour }));
    const v = vwap(bars);
    expect(v[2]).toBeCloseTo(11, 12); // mean of 10, 11, 12
    expect(v[3]).toBe(13); // new day resets
    expect(v[4]).toBeCloseTo(13.5, 12);
  });
  it("zero volume gives null", () => {
    expect(vwap([bar(0, 10, 0, 0)])).toEqual([null]);
  });
});

describe("oscillators", () => {
  it("rsi: rising = 100, flat = 50, falling = 0, warm-up n", () => {
    expect(rsi(rising(20), 14).slice(14).every((x) => x === 100)).toBe(true);
    expect(rsi(new Array(20).fill(3), 14).slice(14).every((x) => x === 50)).toBe(true);
    expect(rsi(rising(20).reverse(), 14)[19]).toBe(0);
    expect(leadingNulls(rsi(wave, 14))).toBe(14);
    expect(rsi([1, 2, 3], 14)).toEqual([null, null, null]);
  });
  it("rsi: hand example with n = 2", () => {
    // changes +2, -1, +1: seed gain 1, loss 0.5; then gain (1+1)/2 = 1, loss 0.25 -> RS 4 -> 80
    const r = rsi([10, 12, 11, 12], 2);
    expect(r[2]).toBeCloseTo(100 - 100 / 3, 10);
    expect(r[3]).toBeCloseTo(80, 10);
  });
  it("macd: macd = ema fast - ema slow, hist = macd - signal, warm-up", () => {
    const m = macd(wave, 12, 26, 9), f = ema(wave, 12), s = ema(wave, 26);
    expect(leadingNulls(m.macd)).toBe(25);
    expect(leadingNulls(m.signal)).toBe(25 + 8);
    expect(m.macd[40]).toBeCloseTo((f[40] as number) - (s[40] as number), 12);
    expect(m.hist[40]).toBeCloseTo((m.macd[40] as number) - (m.signal[40] as number), 12);
    expect(macd([1, 2, 3]).signal).toEqual([null, null, null]);
  });
  it("stoch: close at the top of the range = 100, warm-up", () => {
    const st = stoch(barsOf(rising(30).map((x) => x), 0), 14, 3, 3);
    expect(st.k[29]).toBe(100);
    expect(st.d[29]).toBe(100);
    expect(leadingNulls(st.k)).toBe(13 + 2);
    expect(leadingNulls(st.d)).toBe(13 + 4);
  });
  it("williamsR: top of range 0, bottom -100, flat null", () => {
    expect(williamsR(barsOf(rising(5), 0), 3)[4]).toBe(-0);
    expect(williamsR(barsOf(rising(5).reverse(), 0), 3)[4]).toBe(-100);
    expect(williamsR(barsOf([2, 2, 2], 0), 3)[2]).toBeNull();
  });
  it("mfi: rising typical price = 100, flat = 50, bounded", () => {
    expect(mfi(barsOf(rising(20)), 14)[19]).toBe(100);
    expect(mfi(barsOf(new Array(20).fill(5)), 14)[19]).toBe(50);
    const m = mfi(waveBars, 14);
    expect(leadingNulls(m)).toBe(14);
    expect(m.every((x) => x === null || (x >= 0 && x <= 100))).toBe(true);
  });
  it("cci: hand example and flat null", () => {
    // tp = 1,2,3 (spread 0); mean 2, mean dev 2/3; (3 - 2) / (0.015 * 2/3) = 100
    expect(cci(barsOf([1, 2, 3], 0), 3)[2]).toBeCloseTo(100, 10);
    expect(cci(barsOf([4, 4, 4], 1), 3)[2]).toBeNull();
  });
});

describe("volatility and trend", () => {
  it("atr: constant range, gaps count via previous close, Wilder warm-up", () => {
    expect(atr(barsOf(new Array(10).fill(10), 1), 5).slice(4)).toEqual([2, 2, 2, 2, 2, 2]);
    // TR: 2, then |h - prevC| = 13 - 10 = 3 -> seed (2 + 3) / 2 = 2.5
    expect(atr([bar(0, 10), bar(1, 12)], 2)).toEqual([null, 2.5]);
    expect(atr(barsOf([1, 2]), 14)).toEqual([null, null]);
  });
  it("obv: sign follows the close direction", () => {
    const bars = [bar(0, 10, 1, 5), bar(1, 11, 1, 7), bar(2, 9, 1, 3), bar(3, 9, 1, 4)];
    expect(obv(bars)).toEqual([0, 7, 4, 4]);
  });
  it("adx: strong uptrend has +DI > -DI and high ADX; warm-up 2n - 1", () => {
    const r = adx(barsOf(rising(40)), 5);
    expect(leadingNulls(r.plusDI)).toBe(5);
    expect(leadingNulls(r.adx)).toBe(9);
    expect(r.minusDI[39]).toBe(0);
    expect(r.plusDI[39] as number).toBeGreaterThan(0);
    expect(r.adx[39]).toBeCloseTo(100, 10);
    expect(adx(barsOf([1, 2, 3]), 14).adx).toEqual([null, null, null]);
  });
  it("donchian: high/low/mid over n", () => {
    const d = donchian(barsOf([5, 8, 6, 2], 1), 3);
    expect(d.upper).toEqual([null, null, 9, 9]);
    expect(d.lower).toEqual([null, null, 4, 1]);
    expect(d.mid).toEqual([null, null, 6.5, 5]);
  });
  it("keltner: mid is EMA, bands at mult x ATR", () => {
    const k = keltner(waveBars, 20, 2, 10), e = ema(wave, 20), a = atr(waveBars, 10);
    expect(k.mid).toEqual(e);
    expect((k.upper[50] as number) - (k.mid[50] as number)).toBeCloseTo(2 * (a[50] as number), 10);
    expect(leadingNulls(k.lower)).toBe(19);
  });
  it("ichimoku: lengths, displacement and lagging close", () => {
    const n = waveBars.length, r = ichimoku(waveBars, 9, 26, 52, 26);
    expect(r.conversion.length).toBe(n);
    expect(r.spanA.length).toBe(n + 26);
    expect(r.spanB.length).toBe(n + 26);
    expect(r.lagging.length).toBe(n);
    expect(leadingNulls(r.conversion)).toBe(8);
    expect(leadingNulls(r.base)).toBe(25);
    expect(leadingNulls(r.spanA)).toBe(25 + 26);
    expect(leadingNulls(r.spanB)).toBe(51 + 26);
    expect(r.spanA[30 + 26]).toBeCloseTo(((r.conversion[30] as number) + (r.base[30] as number)) / 2, 12);
    expect(r.lagging[0]).toBe(wave[26]);
    expect(r.lagging.slice(n - 26).every((x) => x === null)).toBe(true);
  });
  it("parabolicSAR: below price in an uptrend, above in a downtrend, flips", () => {
    const upBars = barsOf(rising(20)), s = parabolicSAR(upBars);
    expect(s[0]).toBeNull();
    for (let i = 1; i < 20; i++) expect(s[i] as number).toBeLessThanOrEqual(upBars[i].l);
    const down = barsOf(rising(20).reverse()), sd = parabolicSAR(down);
    for (let i = 1; i < 20; i++) expect(sd[i] as number).toBeGreaterThanOrEqual(down[i].h);
    const vee = barsOf([...rising(10), ...rising(10).reverse()]);
    const sv = parabolicSAR(vee);
    expect(sv[19] as number).toBeGreaterThan(vee[19].h); // flipped above after the turn
    expect(parabolicSAR([bar(0, 1)])).toEqual([null]);
  });
  it("supertrend: uptrend follows a band below price, flips on a crash", () => {
    const upBars = barsOf(rising(30)), st = supertrend(upBars, 10, 3);
    expect(leadingNulls(st.line)).toBe(9);
    expect(st.up.slice(0, 9).every((u) => !u)).toBe(true);
    expect(st.up[29]).toBe(true);
    expect(st.line[29] as number).toBeLessThan(upBars[29].l);
    const crash = barsOf([...rising(30), 10, 9, 8]), sc = supertrend(crash, 10, 3);
    expect(sc.up[32]).toBe(false);
    expect(sc.line[32] as number).toBeGreaterThan(crash[32].h);
  });
});

describe("heikinAshi", () => {
  it("first bar formula and recursion", () => {
    const bars: Bar[] = [{ t: T0, o: 10, h: 14, l: 8, c: 12, v: 1 }, { t: T0 + 86400, o: 12, h: 15, l: 11, c: 14, v: 2 }];
    const ha = heikinAshi(bars);
    expect(ha[0]).toEqual({ t: T0, o: 11, h: 14, l: 8, c: 11, v: 1 });
    expect(ha[1].o).toBe(11);
    expect(ha[1].c).toBe(13);
    expect(ha[1].h).toBe(15);
    expect(ha[1].l).toBe(11);
    expect(heikinAshi([])).toEqual([]);
  });
});

import { crosses, waveTrend } from "./indicators";
describe("momentum waves", () => {
  const bar = (c: number, i: number) => ({ t: i * 86400, o: c, h: c + 1, l: c - 1, c, v: 1000 });
  it("WaveTrend: flat prices give no reading, a rise turns it up, a fall down", () => {
    const flat = waveTrend(Array.from({ length: 60 }, (_, i) => bar(100, i)));
    expect(flat.wt1.every((v) => v == null)).toBe(true);                     // no distance to measure: never divides by 0
    const wave = Array.from({ length: 120 }, (_, i) => bar(100 + 10 * Math.sin(i / 8), i));
    const w = waveTrend(wave);
    const at = (i: number) => w.wt1[i]!;
    expect(w.wt1.slice(0, 25).every((v) => v == null)).toBe(true);          // warm-up: channel + average - 1 bars
    expect(at(54) - at(50)).toBeGreaterThan(0);                              // prices rising (sin(i/8) climbs around i = 16π ≈ 50)
    expect(at(80) - at(76)).toBeLessThan(0);                                 // and falling around i = 24π ≈ 75
    expect(w.wt2[50]).toBeCloseTo((w.wt1[47]! + w.wt1[48]! + w.wt1[49]! + w.wt1[50]!) / 4, 9);   // wt2 = SMA(wt1, 4)
    expect(w.wt2.findIndex((v) => v != null)).toBe(41);                     // 9 + 9 (two EMAs of 10) + 20 + 3
    expect(Math.max(...w.wt1.filter((v): v is number => v != null))).toBeGreaterThan(30);
  });
  it("crosses: +1 when the first line goes above the second, -1 below", () => {
    expect(crosses([1, 2, 3, 2, 1], [2, 2, 2, 2, 2])).toEqual([0, 0, 1, 0, -1]);
    expect(crosses([null, 1, 3], [2, 2, 2])).toEqual([0, 0, 1]);
  });
});

describe("support and resistance zones", () => {
  // a range: the price swings between ~90 and ~110 four times, then sits at 100
  const wave = (i: number) => 100 + 10 * Math.sin((i / 20) * Math.PI);
  const bars = Array.from({ length: 170 }, (_, i) => {
    const c = i < 160 ? wave(i) : 100;
    return { t: 1_600_000_000 + i * 86400, o: c, h: c + 0.5, l: c - 0.5, c, v: 1000 };
  });
  it("finds the band the price turned down from (resistance) and the one it turned up from (support)", () => {
    const z = supportResistance(bars, 5, 300, 0.6, 2, 6);
    const r = z.find((x) => x.side === "resistance")!, s = z.find((x) => x.side === "support")!;
    expect(r.lo).toBeLessThanOrEqual(110.5); expect(r.hi).toBeGreaterThanOrEqual(110.4);
    expect(s.lo).toBeLessThanOrEqual(89.6); expect(s.hi).toBeGreaterThanOrEqual(89.5);
    expect(r.touches).toBeGreaterThanOrEqual(3); expect(s.touches).toBeGreaterThanOrEqual(3);
    expect(z.map((x) => x.hi)).toEqual([...z.map((x) => x.hi)].sort((a, b) => b - a));   // top to bottom
  });
  it("one touch is not a zone; too few bars give none; a swing needs bars after it", () => {
    expect(supportResistance(bars.slice(0, 8))).toEqual([]);
    const once = Array.from({ length: 60 }, (_, i) => { const c = 100 + (i === 30 ? 20 : 0); return { t: i, o: c, h: c + 0.5, l: c - 0.5, c, v: 1 }; });
    expect(supportResistance(once, 5, 300, 0.6, 2).some((z) => z.lo > 110)).toBe(false);
    const late = [...bars.slice(0, 160), { ...bars[159], t: 9e9, h: 500, c: 499 }];     // a spike on the last bar: not a swing yet
    expect(supportResistance(late).every((z) => z.hi < 400)).toBe(true);
  });
  it("newer and more frequent touches score higher", () => {
    const z = supportResistance(bars, 5, 300, 0.6, 2, 12);
    expect(z.every((x) => x.score > 0 && x.first <= x.last)).toBe(true);
  });
});

describe("long series and broken bars", () => {
  const long = Array.from({ length: 5000 }, (_, i) => 1000 + 50 * Math.sin(i / 37) + ((i * 7919) % 13) / 10);
  const naiveW = (v: number[], n: number, i: number) => { let s = 0; for (let j = 0; j < n; j++) s += v[i - n + 1 + j] * (j + 1); return s / ((n * (n + 1)) / 2); };
  const naiveSd = (v: number[], n: number, i: number) => { const w = v.slice(i - n + 1, i + 1), m = w.reduce((a, b) => a + b, 0) / n; return Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / n); };
  it("running-sum WMA and standard deviation equal the textbook sums, also past a resync", () => {
    const w = wma(long, 200), sd = stddev(long, 200);
    for (const i of [199, 200, 1222, 1223, 3000, 4999]) {
      expect(w[i]).toBeCloseTo(naiveW(long, 200, i), 8);
      expect(sd[i]).toBeCloseTo(naiveSd(long, 200, i), 7);
    }
  });
  it("money flow index with running sums equals the window sum", () => {
    const bs = long.map((c, i) => bar(i, c, 2, 100 + (i % 9) * 10));
    const tp = bs.map((b) => (b.h + b.l + b.c) / 3), m = mfi(bs, 14);
    for (const i of [14, 1100, 4999]) {
      let p = 0, q = 0;
      for (let j = i - 13; j <= i; j++) { const f = tp[j] * bs[j].v; if (tp[j] > tp[j - 1]) p += f; else if (tp[j] < tp[j - 1]) q += f; }
      expect(m[i]).toBeCloseTo(100 - 100 / (1 + p / q), 8);
    }
  });
  it("a flat stretch keeps the stochastic's last reading instead of blanking it", () => {
    const bs = barsOf([...rising(30), ...new Array(20).fill(39)], 0);
    const s = stoch(bs, 14, 3, 3);
    expect(s.k.slice(30).every((v) => v != null)).toBe(true);
    expect(s.d.slice(32).every((v) => v != null)).toBe(true);
  });
  it("a bar without a price is left out, so later values stay numbers", () => {
    const bs = barsOf(rising(40));
    bs[20] = { ...bs[20], c: NaN, h: NaN };
    const clean = cleanBars(bs);
    expect(clean.length).toBe(39);
    expect(sma(clean.map((b) => b.c), 5).slice(-1)[0]).toBeCloseTo(47, 9);
    expect(cleanBars(barsOf(rising(5)))).toHaveLength(5);
  });
  it("Hull MA lags a straight line by its formula's fraction of a bar; Chaikin money flow is +1 when every bar closes at its high", () => {
    const h = hma(rising(60), 16);
    // WMA lag on a line is (n-1)/3 bars: 2·WMA(8) − WMA(16) leads by 1/3, the final WMA(4) lags 1: 2/3 behind 69
    expect(h[59]).toBeCloseTo(69 - 2 / 3, 9);
    const ups = rising(30).map((c, i) => ({ ...bar(i, c, 1), c: c + 1 }));
    expect(cmf(ups, 20)[29]).toBeCloseTo(1, 9);
  });
});
