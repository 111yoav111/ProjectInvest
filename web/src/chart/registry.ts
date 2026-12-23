// The indicators the chart page offers: name, parameters, where they draw, and how to compute them.
// The math is in indicators.ts (standard published formulas, written for this app).
import * as I from "./indicators";
import type { Bar, Line } from "./indicators";

export type Param = { key: string; label: string; def: number; min: number; max: number; step?: number };
export type Out = {
  name: string; data: Line; color: string;
  kind?: "line" | "hist" | "dots" | "zone";   // zone: a shaded band from `base` up to the line (support / resistance)
  base?: number;
  colors?: (string | null)[];          // per-point colors (histograms, Supertrend)
  dashed?: boolean;
};
export type Group = "Moving averages" | "Bands & channels" | "Support & resistance" | "Trend" | "Momentum" | "Volume" | "Volatility";
export type Def = {
  id: string; name: string; group: Group; overlay: boolean; params: Param[];
  levels?: number[];                   // guide lines in the pane (RSI 30/70 ...)
  about: string;
  calc: (bars: Bar[], p: Record<string, number>) => Out[];
};
export type Instance = { uid: string; id: string; params: Record<string, number>; hidden?: boolean };

const P = (key: string, label: string, def: number, min = 1, max = 500, step = 1): Param => ({ key, label, def, min, max, step });
const closes = (b: Bar[]) => b.map((x) => x.c);
const UP = "#0ca30c", DOWN = "#e66767";
const C = { blue: "#3987e5", orange: "#d95926", green: "#199e70", gold: "#c98500", pink: "#d55181", violet: "#9085e9", grey: "#a8a79f" };
const signColors = (l: Line) => l.map((v) => (v == null ? null : v >= 0 ? UP : DOWN));

export const DEFS: Def[] = [
  { id: "sma", name: "Simple moving average", group: "Moving averages", overlay: true, params: [P("n", "Length", 50)],
    about: "Average close of the last N bars. 50 and 200 are the common long-term ones.",
    calc: (b, p) => [{ name: `SMA ${p.n}`, data: I.sma(closes(b), p.n), color: C.gold }] },
  { id: "ema", name: "Exponential moving average", group: "Moving averages", overlay: true, params: [P("n", "Length", 21)],
    about: "Moving average that weighs recent bars more. 9/21 for short-term, 50/200 for trend.",
    calc: (b, p) => [{ name: `EMA ${p.n}`, data: I.ema(closes(b), p.n), color: C.pink }] },
  { id: "wma", name: "Weighted moving average", group: "Moving averages", overlay: true, params: [P("n", "Length", 20)],
    about: "Linearly weighted average: the newest bar counts N times, the oldest once.",
    calc: (b, p) => [{ name: `WMA ${p.n}`, data: I.wma(closes(b), p.n), color: C.violet }] },
  { id: "hma", name: "Hull moving average", group: "Moving averages", overlay: true, params: [P("n", "Length", 21, 2)],
    about: "A moving average that follows the price closely with little lag (Alan Hull's formula).",
    calc: (b, p) => [{ name: `HMA ${p.n}`, data: I.hma(closes(b), p.n), color: C.green }] },
  { id: "vwap", name: "VWAP (volume-weighted average price)", group: "Moving averages", overlay: true, params: [],
    about: "Average price paid, weighted by volume. Restarts each day on intraday bars.",
    calc: (b) => [{ name: "VWAP", data: I.vwap(b), color: C.orange }] },
  { id: "bb", name: "Bollinger Bands®", group: "Bands & channels", overlay: true, params: [P("n", "Length", 20), P("k", "Std dev", 2, 0.5, 5, 0.1)],
    about: "Moving average ± K standard deviations. Bollinger Bands is a registered trademark of John Bollinger.",
    calc: (b, p) => { const r = I.bollinger(closes(b), p.n, p.k); return [
      { name: "Upper", data: r.upper, color: C.blue }, { name: "Mid", data: r.mid, color: C.gold, dashed: true }, { name: "Lower", data: r.lower, color: C.blue }]; } },
  { id: "keltner", name: "Keltner channels", group: "Bands & channels", overlay: true,
    params: [P("n", "EMA length", 20), P("mult", "ATR multiplier", 2, 0.5, 10, 0.1), P("atrN", "ATR length", 10)],
    about: "EMA ± a multiple of the average true range.",
    calc: (b, p) => { const r = I.keltner(b, p.n, p.mult, p.atrN); return [
      { name: "Upper", data: r.upper, color: C.green }, { name: "Mid", data: r.mid, color: C.grey, dashed: true }, { name: "Lower", data: r.lower, color: C.green }]; } },
  { id: "donchian", name: "Donchian channels", group: "Bands & channels", overlay: true, params: [P("n", "Length", 20)],
    about: "Highest high and lowest low of the last N bars: breakouts above or below.",
    calc: (b, p) => { const r = I.donchian(b, p.n); return [
      { name: "Upper", data: r.upper, color: C.violet }, { name: "Mid", data: r.mid, color: C.grey, dashed: true }, { name: "Lower", data: r.lower, color: C.violet }]; } },
  { id: "sr", name: "Support & resistance zones", group: "Support & resistance", overlay: true,
    params: [P("strength", "Swing strength (bars each side)", 5, 2, 50), P("lookback", "Look back (bars)", 300, 50, 5000, 10),
             P("width", "Zone height (× ATR)", 0.6, 0.1, 3, 0.1), P("touches", "Min. touches", 2, 2, 10), P("count", "Zones shown", 6, 1, 12)],
    about: "Price bands where the price turned several times: swing highs and lows (the extreme of N bars on each side) grouped "
      + "into bands about one ATR tall. Green below the price (support), red above it (resistance), grey around it. Stronger "
      + "bands (more and newer touches) are more opaque. Past turning points, not a forecast: a band can break.",
    calc: (b, p) => I.supportResistance(b, p.strength, p.lookback, p.width, p.touches, p.count).map((z, k, all) => {
      const top = Math.max(...all.map((x) => x.score)), a = 0.10 + 0.22 * (z.score / top);
      const rgb = z.side === "support" ? "12,163,12" : z.side === "resistance" ? "230,103,103" : "168,167,159";
      return { name: `${z.side === "support" ? "S" : z.side === "resistance" ? "R" : "S/R"}${k + 1} ×${z.touches}`, kind: "zone" as const, base: z.lo,
               color: `rgba(${rgb},${a.toFixed(2)})`, data: b.map((_, i) => (i >= z.first ? z.hi : null)) };
    }) },
  { id: "ichimoku", name: "Ichimoku cloud", group: "Trend", overlay: true,
    params: [P("conv", "Conversion", 9), P("base", "Base", 26), P("spanB", "Span B", 52), P("disp", "Displacement", 26)],
    about: "Conversion and base lines, a cloud shifted forward, and the close shifted back.",
    calc: (b, p) => { const r = I.ichimoku(b, p.conv, p.base, p.spanB, p.disp); return [
      { name: "Conversion", data: r.conversion, color: C.blue }, { name: "Base", data: r.base, color: C.orange },
      { name: "Span A", data: r.spanA, color: UP }, { name: "Span B", data: r.spanB, color: DOWN }, { name: "Lagging", data: r.lagging, color: C.grey, dashed: true }]; } },
  { id: "psar", name: "Parabolic SAR", group: "Trend", overlay: true, params: [P("step", "Step", 0.02, 0.001, 0.5, 0.001), P("max", "Max", 0.2, 0.01, 1, 0.01)],
    about: "Dots that trail the price: below it in an uptrend, above it in a downtrend.",
    calc: (b, p) => [{ name: "SAR", data: I.parabolicSAR(b, p.step, p.max), color: C.gold, kind: "dots" }] },
  { id: "supertrend", name: "Supertrend", group: "Trend", overlay: true, params: [P("n", "ATR length", 10), P("mult", "Multiplier", 3, 0.5, 10, 0.1)],
    about: "An ATR-based trailing line: green while the trend is up, red while it is down.",
    calc: (b, p) => { const r = I.supertrend(b, p.n, p.mult); return [
      { name: "Supertrend", data: r.line, color: UP, colors: r.line.map((v, i) => (v == null ? null : r.up[i] ? UP : DOWN)) }]; } },
  { id: "adx", name: "ADX / directional movement", group: "Trend", overlay: false, params: [P("n", "Length", 14)], levels: [25],
    about: "Trend strength (ADX above 25 = trending) with the +DI / −DI direction lines.",
    calc: (b, p) => { const r = I.adx(b, p.n); return [
      { name: "ADX", data: r.adx, color: C.gold }, { name: "+DI", data: r.plusDI, color: UP }, { name: "−DI", data: r.minusDI, color: DOWN }]; } },
  { id: "rsi", name: "RSI (relative strength index)", group: "Momentum", overlay: false, params: [P("n", "Length", 14)], levels: [30, 50, 70],
    about: "0-100 momentum. Above 70 is often called overbought, below 30 oversold.",
    calc: (b, p) => [{ name: `RSI ${p.n}`, data: I.rsi(closes(b), p.n), color: C.violet }] },
  { id: "macd", name: "MACD", group: "Momentum", overlay: false, params: [P("fast", "Fast", 12), P("slow", "Slow", 26), P("signal", "Signal", 9)], levels: [0],
    about: "Fast EMA minus slow EMA, its signal line, and the gap between them as bars.",
    calc: (b, p) => { const r = I.macd(closes(b), p.fast, p.slow, p.signal); return [
      { name: "Histogram", data: r.hist, color: C.grey, kind: "hist", colors: signColors(r.hist) },
      { name: "MACD", data: r.macd, color: C.blue }, { name: "Signal", data: r.signal, color: C.orange }]; } },
  { id: "stoch", name: "Stochastic oscillator", group: "Momentum", overlay: false, params: [P("k", "%K length", 14), P("smoothK", "%K smoothing", 3), P("d", "%D length", 3)], levels: [20, 80],
    about: "Where the close sits in the recent high-low range (0-100).",
    calc: (b, p) => { const r = I.stoch(b, p.k, p.smoothK, p.d); return [{ name: "%K", data: r.k, color: C.blue }, { name: "%D", data: r.d, color: C.orange }]; } },
  { id: "cci", name: "Commodity channel index", group: "Momentum", overlay: false, params: [P("n", "Length", 20)], levels: [-100, 0, 100],
    about: "How far the typical price is from its average, in mean deviations.",
    calc: (b, p) => [{ name: `CCI ${p.n}`, data: I.cci(b, p.n), color: C.green }] },
  { id: "willr", name: "Williams %R", group: "Momentum", overlay: false, params: [P("n", "Length", 14)], levels: [-80, -20],
    about: "Close vs the recent high-low range, from 0 (at the high) to −100 (at the low).",
    calc: (b, p) => [{ name: `%R ${p.n}`, data: I.williamsR(b, p.n), color: C.pink }] },
  { id: "roc", name: "Rate of change", group: "Momentum", overlay: false, params: [P("n", "Length", 12)], levels: [0],
    about: "Percent change over the last N bars.",
    calc: (b, p) => [{ name: `ROC ${p.n}`, data: I.roc(closes(b), p.n), color: C.blue }] },
  { id: "waves", name: "Momentum waves (WaveTrend + money flow)", group: "Momentum", overlay: false,
    params: [P("channel", "Channel length", 10, 2, 100), P("avg", "Average length", 21, 2, 100), P("mfi", "Money flow length", 14, 2, 100)],
    levels: [-60, -53, 0, 53, 60],
    about: "Our own momentum panel from public formulas. Green/red wave: money flow (MFI centred on 0, x2). Lines: the "
      + "WaveTrend oscillator (formula published by LazyBear, 2014). Dots: the fast line crossing the slow one, green up and "
      + "red down; bigger past ±53, the zones often read as oversold / overbought. A description of momentum, not a signal to trade.",
    calc: (b, p) => {
      const w = I.waveTrend(b, p.channel, p.avg), x = I.crosses(w.wt1, w.wt2);
      const flow = I.mfi(b, p.mfi).map((v) => (v == null ? null : (v - 50) * 2));
      const big = (i: number) => Math.abs(w.wt2[i] ?? 0) >= 53;
      return [
        { name: "Money flow", data: flow, color: C.green, kind: "hist" as const, colors: flow.map((v) => (v == null ? null : v >= 0 ? "#2f9e8f" : "#c2556e")) },
        { name: "Wave fast", data: w.wt1, color: "#5ec8e5" },
        { name: "Wave slow", data: w.wt2, color: "#3a63d8", dashed: true },
        { name: "Cross up", data: w.wt2.map((v, i) => (x[i] === 1 ? v : null)), color: UP, kind: "dots" as const,
          colors: x.map((c, i) => (c === 1 ? (big(i) ? "#26d07c" : UP) : null)) },
        { name: "Cross down", data: w.wt2.map((v, i) => (x[i] === -1 ? v : null)), color: DOWN, kind: "dots" as const,
          colors: x.map((c, i) => (c === -1 ? (big(i) ? "#ff5a5a" : DOWN) : null)) },
      ];
    } },
  { id: "obv", name: "On-balance volume", group: "Volume", overlay: false, params: [],
    about: "Running total of volume: added on up days, taken away on down days.",
    calc: (b) => [{ name: "OBV", data: I.obv(b), color: C.blue }] },
  { id: "cmf", name: "Chaikin money flow", group: "Volume", overlay: false, params: [P("n", "Length", 20)], levels: [0],
    about: "Buying vs selling pressure from where each bar closes in its range, weighted by volume (−1 to +1).",
    calc: (b, p) => [{ name: `CMF ${p.n}`, data: I.cmf(b, p.n), color: C.gold }] },
  { id: "mfi", name: "Money flow index", group: "Volume", overlay: false, params: [P("n", "Length", 14)], levels: [20, 80],
    about: "A volume-weighted RSI (0-100).",
    calc: (b, p) => [{ name: `MFI ${p.n}`, data: I.mfi(b, p.n), color: C.green }] },
  { id: "atr", name: "Average true range", group: "Volatility", overlay: false, params: [P("n", "Length", 14)],
    about: "Average size of a bar's move, gaps included: useful for stop distances.",
    calc: (b, p) => [{ name: `ATR ${p.n}`, data: I.atr(b, p.n), color: C.orange }] },
  { id: "stddev", name: "Standard deviation", group: "Volatility", overlay: false, params: [P("n", "Length", 20)],
    about: "Spread of the closes around their average over N bars.",
    calc: (b, p) => [{ name: `StdDev ${p.n}`, data: I.stddev(closes(b), p.n), color: C.violet }] },
];

/** Each moving average its own colour, in list order: the kind's usual colour, or the next one no earlier average uses
 *  (the chart opens with SMA 50 and SMA 200, which must not look the same). */
const AVERAGE: Record<string, string> = { sma: C.gold, ema: C.pink, wma: C.violet, hma: C.green, vwap: C.orange };
export function averageColors(list: Instance[]): Record<string, string> {
  const spare = [C.blue, C.gold, C.pink, C.violet, C.green, C.orange], out: Record<string, string> = {}, used = new Set<string>();
  for (const x of list) {
    const own = AVERAGE[x.id];
    if (!own) continue;
    out[x.uid] = used.has(own) ? spare.find((c) => !used.has(c)) ?? own : own;
    used.add(out[x.uid]);
  }
  return out;
}

export const defOf = (id: string) => DEFS.find((d) => d.id === id);
export const defaults = (d: Def) => Object.fromEntries(d.params.map((p) => [p.key, p.def]));
const SHORT: Record<string, string> = { bb: "BB", psar: "SAR", willr: "%R", waves: "Waves", keltner: "KC", donchian: "DC", supertrend: "ST",
  ichimoku: "Ichimoku", sr: "S/R", stoch: "Stoch", stddev: "StdDev" };
export const label = (d: Def, p: Record<string, number>) => {
  const short = SHORT[d.id] ?? d.id.toUpperCase();
  return d.params.length ? `${short} ${d.params.map((x) => p[x.key] ?? x.def).join(" ")}` : short;
};
/** A parameter as typed -> a valid value (clamped to its range). */
export function clampParam(x: Param, v: number): number {
  if (!Number.isFinite(v)) return x.def;
  const r = Math.min(x.max, Math.max(x.min, v));
  return (x.step ?? 1) >= 1 ? Math.round(r) : r;
}
