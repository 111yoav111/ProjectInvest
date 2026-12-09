// Planets (PC): where every sector and stock sits. Pure functions, no DOM (tested in layout.test.ts).
// Sectors mode: each sector a cluster inside the planet, its stocks packed inside it, the biggest in the middle.
// Bull/bear mode: sectors drop away; a stock's x is its code score (bearish left, bullish right), y only spreads them.
import type { Member } from "./data";

export const R = 500;                                   // the planet's radius (world units)
export type Dot = { t: string; x: number; y: number; r: number; s: string };
export type Cluster = { s: string; x: number; y: number; r: number; n: number; cap: number };
export type Placed = { dots: Dot[]; clusters: Cluster[]; off: string[] };

const GOLD = Math.PI * (3 - Math.sqrt(5));
const DENSITY = 0.46;                                  // share of a sector circle its dots fill

/** Dot radii from market caps: areas in proportion, all dots together ~40% of the planet. No cap: the smallest.
 *  The cap on a dot's size grows as there are fewer stocks, so a small planet (a portfolio) keeps its proportions. */
export function radii(ms: Member[], fill = 0.4, min = 3, max = Math.max(34, (R * 0.9) / Math.sqrt(Math.max(1, ms.length)))): Map<string, number> {
  const caps = ms.map((m) => (m.cap && m.cap > 0 ? m.cap : 0));
  const known = caps.filter((c) => c > 0);
  const median = known.length ? [...known].sort((a, b) => a - b)[Math.floor(known.length / 2)] : 1;
  const tot = caps.reduce((a, c) => a + (c || median * 0.3), 0) || 1;
  const top = Math.max(0, ...caps);
  // a small planet (up to 60 stocks: a portfolio, a hand-made list) keeps exact proportions: nothing hits the size cap
  const k = Math.min(Math.sqrt((fill * R * R) / tot), ms.length <= 60 && top > 0 ? max / Math.sqrt(top) : Infinity);
  return new Map(ms.map((m, i) => [m.t, Math.max(min, Math.min(max, k * Math.sqrt(caps[i] || median * 0.3)))]));
}

/** Pushes circles apart (and inside a boundary circle around (cx, cy) of radius `bound`), a fixed number of rounds:
 *  the same input always gives the same picture. `pull` draws them gently to the centre, `lockX` keeps their x. */
export function relax(cs: { x: number; y: number; r: number }[], bound: number, opts: { cx?: number; cy?: number; gap?: number; rounds?: number;
  pull?: number; lockX?: boolean } = {}) {
  const { cx = 0, cy = 0, gap = 1.5, rounds = 140, pull = 0.01, lockX = false } = opts;
  const n = cs.length;
  // lockX: x stays put while pairs are pushed, so the pairs close enough in x to touch are known before a round:
  // each dot's later neighbours (ascending, the order of the full loop, so the picture is exactly the same) are
  // listed once and again only after a round moved an x. 900 dots: 590 -> ~20 ms.
  let near: Int32Array[] | null = null;
  const listNear = () => {
    const rmax = cs.reduce((m, c) => Math.max(m, c.r), 0);
    const ord = Array.from({ length: n }, (_, i) => i).sort((p, q) => cs[p].x - cs[q].x);
    const xs = ord.map((i) => cs[i].x);
    const at = new Int32Array(n);
    ord.forEach((i, k) => { at[i] = k; });
    return cs.map((a, i) => {
      const reach = a.r + rmax + gap, out: number[] = [];
      for (let k = at[i] + 1; k < n && xs[k] - a.x <= reach; k++) if (ord[k] > i) out.push(ord[k]);
      for (let k = at[i] - 1; k >= 0 && a.x - xs[k] <= reach; k--) if (ord[k] > i) out.push(ord[k]);
      return Int32Array.from(out).sort();
    });
  };
  for (let it = 0; it < rounds; it++) {
    const pl = it < rounds * 0.65 ? pull : 0;          // the last rounds only separate
    if (lockX && !near) near = listNear();
    for (let i = 0; i < n; i++) {
      const a = cs[i];
      const js = near ? near[i] : null, m = js ? js.length : n;
      for (let k = js ? 0 : i + 1; k < m; k++) {
        const j = js ? js[k] : k;
        const b = cs[j];
        let dx = b.x - a.x, dy = b.y - a.y;
        const min = a.r + b.r + gap;
        if (Math.abs(dx) > min || Math.abs(dy) > min) continue;
        let d = Math.hypot(dx, dy);
        if (d >= min) continue;
        if (d < 1e-6) { dx = Math.cos(i + j); dy = Math.sin(i + j); d = 1; }
        const push = (min - d) / 2 / d;
        if (lockX) { const s = Math.sign(dy) || (i % 2 ? 1 : -1); a.y -= s * (min - d) / 2; b.y += s * (min - d) / 2; }
        else { a.x -= dx * push; a.y -= dy * push; b.x += dx * push; b.y += dy * push; }
      }
    }
    for (const c of cs) {
      if (!lockX && pl) { c.x += (cx - c.x) * pl; c.y += (cy - c.y) * pl; }
      else if (pl) c.y += (cy - c.y) * pl;
      const dx = c.x - cx, dy = c.y - cy, d = Math.hypot(dx, dy), lim = bound - c.r;
      if (lim <= 0) { c.x = cx; c.y = cy; continue; }
      if (d > lim) {
        if (lockX) { const h = Math.sqrt(Math.max(0, lim * lim - dx * dx)); c.y = cy + Math.sign(dy || 1) * h; if (Math.abs(dx) > lim) { c.x = cx + Math.sign(dx) * lim; near = null; } }
        else { c.x = cx + (dx / d) * lim; c.y = cy + (dy / d) * lim; }
      }
    }
  }
}

/** Sectors mode: a cluster per sector (area from its stocks, biggest first on a spiral), stocks inside each. */
export function sectorLayout(ms: Member[]): Placed {
  const by = new Map<string, Member[]>();
  for (const m of ms) by.set(m.s, [...(by.get(m.s) ?? []), m]);
  let rad = radii(ms);
  const groups = [...by.entries()].map(([s, list]) => {
    const sorted = [...list].sort((a, b) => (b.cap ?? 0) - (a.cap ?? 0) || a.t.localeCompare(b.t));
    return { s, list: sorted, area: sorted.reduce((a, m) => a + rad.get(m.t)! ** 2, 0), cap: sorted.reduce((a, m) => a + (m.cap ?? 0), 0) };
  }).sort((a, b) => b.area - a.area || a.s.localeCompare(b.s));
  // shrink everything when the clusters would not fit the planet
  const need = groups.reduce((a, g) => a + g.area / DENSITY, 0);
  const f = Math.min(1, Math.sqrt((0.6 * R * R) / Math.max(1, need)));
  if (f < 1) rad = new Map([...rad].map(([t, r]) => [t, Math.max(2, r * f)]));
  const clusters: Cluster[] = groups.map((g, i) => {
    const area = g.list.reduce((a, m) => a + rad.get(m.t)! ** 2, 0);
    const r = Math.sqrt(area / DENSITY) + 8;
    const d = i === 0 ? 0 : R * 0.2 * Math.sqrt(i);
    return { s: g.s, x: d * Math.cos(i * GOLD), y: d * Math.sin(i * GOLD), r, n: g.list.length, cap: g.cap };
  });
  relax(clusters, R - 6, { gap: 12, rounds: 260, pull: 0.02 });
  const dots: Dot[] = [];
  groups.forEach((g, gi) => {
    const c = clusters[gi];
    const mine = g.list.map((m, j) => {
      const rr = rad.get(m.t)!;
      const d = Math.sqrt(j + 0.5) * Math.sqrt(area0(g.list, rad) / g.list.length) * 1.05;
      return { t: m.t, s: m.s, r: rr, x: c.x + d * Math.cos(j * GOLD), y: c.y + d * Math.sin(j * GOLD) };
    });
    relax(mine, c.r - 4, { cx: c.x, cy: c.y, gap: 1.2, rounds: 180, pull: 0.01 });
    dots.push(...mine);
  });
  return { dots, clusters, off: [] };
}
const area0 = (list: Member[], rad: Map<string, number>) => list.reduce((a, m) => a + rad.get(m.t)! ** 2, 0);

/** Bull/bear mode: x from the score (-1 left ... +1 right), y spread so no dots overlap, all inside the planet.
 *  Stocks without a score stay off the planet (listed in `off`). */
export function splitLayout(ms: Member[]): Placed {
  const on = ms.filter((m) => m.score != null);
  const rad = radii(on, 0.26, 2.5, Math.max(22, (R * 0.5) / Math.sqrt(Math.max(1, on.length))));
  const W = R * 0.86;
  const dots: Dot[] = on.map((m, i) => ({ t: m.t, s: m.s, r: rad.get(m.t)!, x: m.score! * W, y: ((i * 37) % 11 - 5) * 3 }));
  dots.sort((a, b) => b.r - a.r || a.t.localeCompare(b.t));
  relax(dots, R - 4, { gap: 1, rounds: 220, pull: 0.012, lockX: true });
  return { dots, clusters: [], off: ms.filter((m) => m.score == null).map((m) => m.t) };
}

/** Is (x, y) inside the polygon (even-odd rule)? */
export function inPoly(x: number, y: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Heat: a move in % to a colour, red (down) through grey to green (up), full at ±`full`%. */
export function heat(pct: number | null | undefined, full = 3): string {
  if (pct == null || !Number.isFinite(pct)) return "#4a4a52";
  const t = Math.max(-1, Math.min(1, pct / full));
  return HEAT[Math.round((t + 1) * 32)];
}
// 65 colours from red (-1) through grey (0) to green (+1): a time-lapse frame paints hundreds of dots, so no string building per dot.
const HEAT = Array.from({ length: 65 }, (_, i) => {
  const t = i / 32 - 1, from = [74, 74, 82], to = t >= 0 ? [12, 163, 12] : [230, 103, 103];
  const a = Math.abs(t) ** 0.8;
  return `rgb(${from.map((c, k) => Math.round(c + (to[k] - c) * a)).join(",")})`;
});

/** The whole planet's move against the previous close, weighted by value (market cap; on a portfolio planet, the holding):
 *  the planet's total value now over its total value at the previous close, minus 1 (each stock's previous value is its
 *  value now divided by 1 + its move). Stocks with no value or no move are left out (`n` of `of` counted); when they hold
 *  half the value or more, there is no move (null). */
export type PlanetMove = { pct: number | null; n: number; of: number };
export function todayMove(ms: { cap: number | null; chg: number | null }[]): PlanetMove {
  let now = 0, prev = 0, all = 0, n = 0, of = 0;
  for (const m of ms) {
    if (!(m.cap != null && m.cap > 0)) continue;
    of++; all += m.cap;
    if (m.chg == null || !Number.isFinite(m.chg) || m.chg <= -100) continue;
    n++; now += m.cap; prev += m.cap / (1 + m.chg / 100);
  }
  return { pct: now > all * 0.5 && prev > 0 ? (now / prev - 1) * 100 : null, n, of };
}

/** The planet's move on each day of the series against the day before, by the same rule: each stock weighs its value
 *  that day (today's value scaled by its close that day over its last close, so a constant share count). A stock counts on
 *  a day when it has both closes. Day 0 has no day before it: null. Worked out once per series, not per frame. */
export function dayMoves(series: { dates: string[]; c: Record<string, (number | null)[]> }, ms: { t: string; cap: number | null }[]): PlanetMove[] {
  const ws: { cs: (number | null)[]; sh: number; cap: number }[] = [];
  let all = 0;
  for (const m of ms) {
    if (!(m.cap != null && m.cap > 0)) continue;
    all += m.cap;
    const cs = series.c[m.t];
    if (!cs) continue;
    let last: number | null = null;
    for (let i = cs.length - 1; i >= 0 && last == null; i--) if (cs[i] != null && cs[i]! > 0) last = cs[i];
    if (last != null) ws.push({ cs, sh: m.cap / last, cap: m.cap });
  }
  const of = ms.filter((m) => m.cap != null && m.cap > 0).length;
  return series.dates.map((_, i) => {
    let now = 0, prev = 0, w = 0, n = 0;
    if (i > 0) for (const x of ws) {
      const a = x.cs[i - 1], b = x.cs[i];
      if (a == null || b == null || !(a > 0)) continue;
      now += x.sh * b; prev += x.sh * a; w += x.cap; n++;
    }
    return { pct: n && w > all * 0.5 ? (now / prev - 1) * 100 : null, n, of };
  });
}

/** The planet's outline: green when it is up, red when down, stronger with a bigger move (full at 2%, never fainter than half
 *  way, so a small move still reads as up or down). No move, or flat to two decimals: none (the planet's own colour). */
export function edge(pct: number | null | undefined): string | null {
  if (pct == null || !Number.isFinite(pct) || Math.abs(pct) < 0.005) return null;
  const t = Math.sign(pct) * Math.max(0.5, Math.min(1, Math.abs(pct) / 2));
  return HEAT[Math.round((t + 1) * 32)];
}

/** Each stock's first and last day with a close: worked out once per series, not per frame. */
export type FrameIndex = Map<string, { first: number | null; last: number | null }>;
export function frameIndex(series: { c: Record<string, (number | null)[]> }): FrameIndex {
  const out: FrameIndex = new Map();
  for (const [t, cs] of Object.entries(series.c)) {
    let a = -1, b = -1;
    for (let i = 0; i < cs.length; i++) if (cs[i] != null) { if (a < 0) a = i; b = i; }
    out.set(t, { first: a >= 0 ? cs[a] : null, last: b >= 0 ? cs[b] : null });
  }
  return out;
}

/** The time-lapse frame: each stock's return (%) from the window's first close to day `i`, and its price ratio to the
 *  last close (to scale its dot). Missing closes: null. */
export function frame(series: { dates: string[]; c: Record<string, (number | null)[]> }, i: number, idx: FrameIndex = frameIndex(series)): Map<string, { pct: number | null; scale: number }> {
  const out = new Map<string, { pct: number | null; scale: number }>();
  for (const [t, cs] of Object.entries(series.c)) {
    const { first, last } = idx.get(t) ?? { first: null, last: null }, now = cs[Math.min(i, cs.length - 1)];
    out.set(t, { pct: first && now != null ? (now / first - 1) * 100 : null, scale: now != null && last ? Math.sqrt(now / last) : 1 });
  }
  return out;
}

/** A sector's cap-weighted index (weights: today's caps) and the benchmark, both rebased to 0% at the window start. */
export function sectorIndex(series: { dates: string[]; c: Record<string, (number | null)[]> }, members: Member[], bench = "SPY") {
  const ws = members.filter((m) => series.c[m.t] && (m.cap ?? 0) > 0);
  const tot = ws.reduce((a, m) => a + m.cap!, 0);
  const rel = (cs: (number | null)[], k: number) => { const f = cs.find((v) => v != null); return f && cs[k] != null ? cs[k]! / f - 1 : null; };
  return series.dates.map((d, k) => {
    let acc = 0, w = 0;
    for (const m of ws) { const r = rel(series.c[m.t], k); if (r != null) { acc += r * m.cap!; w += m.cap!; } }
    const b = series.c[bench] ? rel(series.c[bench], k) : null;
    return { d, sector: w > tot * 0.5 ? +(acc / w * 100).toFixed(2) : null, bench: b == null ? null : +(b * 100).toFixed(2) };
  });
}
