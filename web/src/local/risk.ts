// The portfolio's risk card: concentration, what moves together and the worst drop, from data the app already has
// (the snapshot, and the one-year history of today's holdings with its per-holding parts). Pure math, no new requests.
import type { History, Snapshot } from "../api";

export type Pair = { a: string; b: string; corr: number };
export type Risk = {
  top: { ticker: string; weight: number } | null;
  top3: number | null;                                   // weight of the 3 largest (only with 4+ holdings)
  sector: { name: string; weight: number } | null;
  country: { name: string; weight: number } | null;      // only when most of the value has a known country
  pairs: Pair[];                                          // daily moves correlated at TOGETHER or more, strongest first
  drop: { pct: number; from: string; to: string } | null; // the largest fall from a high, in the history's range
  days: number;                                           // trading days behind the pairs and the drop
};

export const TOGETHER = 0.7;     // a correlation of daily moves this high means two holdings mostly move as one
const MIN_DAYS = 60;             // fewer common days than this: no pair is called

/** Pearson correlation of two equal-length series (null when either never moves). */
export function correlation(x: number[], y: number[]): number | null {
  const n = Math.min(x.length, y.length);
  if (n < 3) return null;
  let mx = 0, my = 0;
  for (let i = 0; i < n; i++) { mx += x[i]; my += y[i]; }
  mx /= n; my /= n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { const dx = x[i] - mx, dy = y[i] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null;
}

/** The largest fall from a running high to a later low (as a negative fraction), with its two dates. */
export function maxDrop(points: { date: string; value: number }[]): { pct: number; from: string; to: string } | null {
  let peak = -Infinity, peakAt = "", best: { pct: number; from: string; to: string } | null = null;
  for (const p of points) {
    if (!(p.value > 0)) continue;
    if (p.value > peak) { peak = p.value; peakAt = p.date; continue; }
    const d = p.value / peak - 1;
    if (!best || d < best.pct) best = { pct: d, from: peakAt, to: p.date };
  }
  return best && best.pct < 0 ? best : null;
}

/** Pairs of holdings whose daily money moves (from the history's parts: today's shares, so no trades in them) are
 *  correlated at TOGETHER or more over at least MIN_DAYS days, strongest first, at most `max`. */
export function movePairs(h: History | null, held: Set<string>, max = 3): Pair[] {
  const parts = h?.parts;
  if (!parts || parts.gain.length < 2) return [];
  const diffs = parts.gain.map((g) => g.slice(1).map((v, i) => v - g[i]));
  if ((diffs[0]?.length ?? 0) < MIN_DAYS) return [];
  const out: Pair[] = [];
  for (let i = 0; i < parts.tickers.length; i++) {
    for (let j = i + 1; j < parts.tickers.length; j++) {
      const a = parts.tickers[i], b = parts.tickers[j];
      if (!held.has(a) || !held.has(b)) continue;
      const c = correlation(diffs[i], diffs[j]);
      if (c != null && c >= TOGETHER) out.push({ a, b, corr: c });
    }
  }
  return out.sort((x, y) => y.corr - x.corr).slice(0, max);
}

export function riskOf(snap: Snapshot, hist: History | null): Risk {
  const total = snap.total_value || 0;
  const hs = [...snap.holdings].filter((h) => h.value > 0).sort((a, b) => b.value - a.value);
  const w = (v: number) => (total > 0 ? v / total : 0);
  const sector = [...snap.by_sector].filter((g) => g.name && g.name !== "Cash").sort((a, b) => b.value - a.value)[0];
  const byCountry = new Map<string, number>();
  let known = 0;
  for (const h of hs) if (h.country) { byCountry.set(h.country, (byCountry.get(h.country) ?? 0) + h.value); known += h.value; }
  const country = [...byCountry].sort((a, b) => b[1] - a[1])[0];
  const pts = hist?.points ?? [];
  return {
    top: hs[0] ? { ticker: hs[0].ticker, weight: w(hs[0].value) } : null,
    top3: hs.length >= 4 ? w(hs.slice(0, 3).reduce((s, h) => s + h.value, 0)) : null,
    sector: sector && hs.length > 1 ? { name: sector.name, weight: w(sector.value) } : null,
    country: country && known >= 0.5 * (snap.invested_value || 0) ? { name: country[0], weight: w(country[1]) } : null,
    pairs: movePairs(hist, new Set(hs.map((h) => h.ticker))),
    drop: pts.length >= MIN_DAYS ? maxDrop(pts) : null,
    days: pts.length,
  };
}
