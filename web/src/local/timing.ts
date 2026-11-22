// Time-of-day statistics on the phone: a TypeScript port of
// packages/intraday_timing/intraday_timing/core.py (same steps, same output shape).
// Keep the two in sync: the PC branch's packages/intraday_timing/tests/fixture.json pins both; a copy of it is
// timing.fixture.json here (copy it again whenever the PC regenerates it).
//
// The idea in one paragraph: count where each day's low fell, then compare with a
// no-pattern baseline that replays every real day with the same bar sizes at the
// same times but a random direction per bar. Volatility piles lows (and highs) up
// at the open in every stock; the baseline reproduces that, so only a real
// directional habit beats it. The p-value is corrected for searching all windows,
// and the window must also hold on the newest 40% of days it was not chosen on.
import type { Overnight, Timing, TimingWindow } from "../api";

export const TIMING_VERSION = "1.1.0";
const MIN_DAYS = 20;
const WINDOW_MINUTES = [60, 90, 120, 180];
const TRAIN_SHARE = 0.6;
const P_STRONG = 0.05, P_WEAK = 0.10, P_HOLDOUT = 0.10, MIN_EXCESS = 0.05, COMMON_MINUTES = 120;

export type TimingInput = {
  open: number[][]; high: number[][]; low: number[][]; close: number[][];
  dates: string[]; slot_starts: number[]; close_min: number;
  today?: { date: string; open: number[]; high: number[]; low: number[]; close: number[] } | null;
  n_sims?: number; seed?: number; recent_days?: number;
};

/** Equal prices must compare equal: a low hit twice goes to the FIRST bar (same rule as core.py _tie). */
const tie = (x: number) => Math.round(x * 1e10) / 1e10;
const label = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const rd = (x: number | null | undefined, nd = 4): number | null => {
  if (x == null || !isFinite(x)) return null;
  const k = 10 ** nd;
  return Math.round(x * k) / k;
};
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
}
/** numpy.quantile (linear interpolation) of an unsorted list. */
function quantile(v: number[], q: number): number {
  const s = [...v].sort((a, b) => a - b);
  const pos = (s.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

function windows(starts: number[], closeMin: number): [number, number][] {
  const S = starts.length, ends = [...starts.slice(1), closeMin];
  const out: [number, number][] = [];
  for (let a = 0; a < S; a++) for (let b = a + 1; b <= S; b++) {
    if (b - a === S) continue;
    if (WINDOW_MINUTES.includes(ends[b - 1] - starts[a])) out.push([a, b]);
  }
  if (!out.length) for (let w = 1; w < Math.max(2, Math.floor(S / 2) + 1); w++) for (let a = 0; a + w <= S; a++) out.push([a, a + w]);
  return out;
}

export function analyzeTiming(inp: TimingInput): Timing {
  const D = inp.open.length, S = D ? inp.open[0].length : 0;
  const starts = inp.slot_starts, closeMin = inp.close_min;
  const nSims = inp.n_sims ?? 2000, recentDays = inp.recent_days ?? 40;
  if (starts.length !== S || inp.dates.length !== D) throw new Error("slot_starts must have one entry per slot and dates one per day");
  for (const g of [inp.open, inp.high, inp.low, inp.close]) {
    if (g.length !== D || g.some((r) => r.length !== S)) throw new Error("open/high/low/close must have the same shape (days, slots)");
    if (g.some((r) => r.some((x) => !isFinite(x) || x <= 0))) throw new Error("prices must be finite and positive");
  }
  const ends = [...starts.slice(1), closeMin];
  const labels = starts.map(label);
  const endLabel = (m: number) => label(m < 1440 ? m : 0);
  const base = { version: TIMING_VERSION, days: D, n_slots: S, slot_minutes: S > 1 ? starts[1] - starts[0] : null,
    from: D ? inp.dates[0] : null, to: D ? inp.dates[D - 1] : null, labels, close_label: endLabel(closeMin) };
  if (D < MIN_DAYS || S < 3) {
    return { ...base, verdict: { level: "insufficient", reason: `need at least ${MIN_DAYS} full trading days, got ${D}` } } as Timing;
  }

  // Per-bar pieces in logs (relative to the bar's own open); h/l repaired to contain open and close.
  const N = D * S;
  const LO = new Float64Array(N), HI = new Float64Array(N), R = new Float64Array(N), GAP = new Float64Array(N);
  for (let d = 0; d < D; d++) for (let s = 0; s < S; s++) {
    const o = inp.open[d][s], c = inp.close[d][s];
    const h = Math.max(inp.high[d][s], o, c), l = Math.min(inp.low[d][s], o, c);
    const i = d * S + s;
    LO[i] = Math.log(l / o); HI[i] = Math.log(h / o); R[i] = Math.log(c / o);
    GAP[i] = s > 0 ? Math.log(o / inp.close[d][s - 1]) : 0;
  }
  const wins = windows(starts, closeMin), W = wins.length;

  // ---------------------------------------------------------------- what happened
  const lowSlot = new Int16Array(D), highSlot = new Int16Array(D);
  const bo = new Float64Array(N), bl = new Float64Array(N), bh = new Float64Array(N), bc = new Float64Array(N);
  const rel = new Float64Array(N);
  for (let d = 0; d < D; d++) {
    let level = 0, mn = Infinity, mx = -Infinity, sumC = 0;
    for (let s = 0; s < S; s++) {
      const i = d * S + s;
      level += GAP[i];
      bo[i] = level; bl[i] = level + LO[i]; bh[i] = level + HI[i];
      level += R[i];
      bc[i] = level; sumC += level;
      if (tie(bl[i]) < mn) { mn = tie(bl[i]); lowSlot[d] = s; }
      if (tie(bh[i]) > mx) { mx = tie(bh[i]); highSlot[d] = s; }
    }
    const avg = sumC / S;
    for (let s = 0; s < S; s++) rel[d * S + s] = bo[d * S + s] - avg;
  }
  const relMean = new Float64Array(S), relSe = new Float64Array(S), obsT = new Float64Array(S);
  for (let s = 0; s < S; s++) {
    let m = 0;
    for (let d = 0; d < D; d++) m += rel[d * S + s];
    m /= D;
    let v = 0;
    for (let d = 0; d < D; d++) v += (rel[d * S + s] - m) ** 2;
    relMean[s] = m; relSe[s] = Math.max(Math.sqrt(v / (D - 1)) / Math.sqrt(D), 1e-12); obsT[s] = m / relSe[s];
  }

  // ---------------------------------------------------------------- no-pattern baseline (sign flips)
  const rand = mulberry32(inp.seed ?? 7);
  // Both signs of every bar side by side ([2i] = mirrored, [2i+1] = as is), indexed by the random bit:
  // no branch in the hot loop, and exact (negating a float is exact).
  const G2 = new Float64Array(2 * N), L2 = new Float64Array(2 * N), H2 = new Float64Array(2 * N), R2 = new Float64Array(2 * N);
  for (let i = 0; i < N; i++) {
    G2[2 * i] = -GAP[i]; G2[2 * i + 1] = GAP[i]; L2[2 * i] = -HI[i]; L2[2 * i + 1] = LO[i];
    H2[2 * i] = -LO[i]; H2[2 * i + 1] = HI[i]; R2[2 * i] = -R[i]; R2[2 * i + 1] = R[i];
  }
  const simLow = new Int16Array(nSims * D), simHigh = new Int16Array(nSims * D), simTmin = new Float64Array(nSims);
  const sum = new Float64Array(S), sq = new Float64Array(S), so = new Float64Array(S);
  for (let k = 0; k < nSims; k++) {
    sum.fill(0); sq.fill(0);
    for (let d = 0; d < D; d++) {
      let level = 0, mn = Infinity, mx = -Infinity, sumC = 0, lowAt = 0, highAt = 0, bits = 0, left = 0;
      for (let s = 0; s < S; s++) {
        if (!left) { bits = rand(); left = 32; }
        const j = 2 * (d * S + s) + (bits & 1);
        bits >>>= 1; left--;
        level += G2[j];
        so[s] = level;
        const lo = tie(level + L2[j]), hi = tie(level + H2[j]);
        level += R2[j];
        sumC += level;
        if (lo < mn) { mn = lo; lowAt = s; }
        if (hi > mx) { mx = hi; highAt = s; }
      }
      simLow[k * D + d] = lowAt; simHigh[k * D + d] = highAt;
      const avg = sumC / S;
      for (let s = 0; s < S; s++) { const x = so[s] - avg; sum[s] += x; sq[s] += x * x; }
    }
    let tmin = Infinity;
    for (let s = 0; s < S; s++) {
      const m = sum[s] / D, sd = Math.sqrt(Math.max(0, (sq[s] - D * m * m) / (D - 1)));
      const t = m / Math.max(sd / Math.sqrt(D), 1e-12);
      if (t < tmin) tmin = t;
    }
    simTmin[k] = tmin;
  }

  /** Days (from `idx`) whose extreme fell inside each window. `at(d)` = the slot for day d. */
  const hist = new Float64Array(S + 1);
  function counts(idx: number[], at: (d: number) => number, out: Float64Array, off: number) {
    hist.fill(0);
    for (const d of idx) hist[at(d) + 1]++;
    for (let s = 1; s <= S; s++) hist[s] += hist[s - 1];
    for (let w = 0; w < W; w++) out[off + w] = hist[wins[w][1]] - hist[wins[w][0]];
  }
  function windowTest(idx: number[], which: "low" | "high") {
    const obsSlot = which === "low" ? lowSlot : highSlot, simSlot = which === "low" ? simLow : simHigh;
    const obs = new Float64Array(W), sim = new Float64Array(nSims * W);
    counts(idx, (d) => obsSlot[d], obs, 0);
    for (let k = 0; k < nSims; k++) counts(idx, (d) => simSlot[k * D + d], sim, k * W);
    const mu = new Float64Array(W), sd = new Float64Array(W), z = new Float64Array(W);
    for (let w = 0; w < W; w++) {
      let m = 0;
      for (let k = 0; k < nSims; k++) m += sim[k * W + w];
      m /= nSims;
      let v = 0;
      for (let k = 0; k < nSims; k++) v += (sim[k * W + w] - m) ** 2;
      mu[w] = m; sd[w] = Math.max(Math.sqrt(v / nSims), 1e-9); z[w] = (obs[w] - m) / sd[w];
    }
    let best = 0;
    for (let w = 1; w < W; w++) if (z[w] > z[best]) best = w;
    let ge = 0;
    for (let k = 0; k < nSims; k++) {
      let mz = -Infinity;
      for (let w = 0; w < W; w++) { const x = (sim[k * W + w] - mu[w]) / sd[w]; if (x > mz) mz = x; }
      if (mz >= z[best] - 1e-12) ge++;
    }
    return { obs, sim, z, mu, best, p: (1 + ge) / (nSims + 1) };
  }
  const all = Array.from({ length: D }, (_, i) => i);
  const L = windowTest(all, "low"), H = windowTest(all, "high");
  const mins = wins.map(([a, b]) => ends[b - 1] - starts[a]);
  let pick = mins[0];
  for (const m of mins) if (Math.abs(m - COMMON_MINUTES) < Math.abs(pick - COMMON_MINUTES)) pick = m;
  let common = -1;
  for (let w = 0; w < W; w++) if (mins[w] === pick && (common < 0 || L.obs[w] > L.obs[common])) common = w;

  const winDict = (w: number, obs: Float64Array, mu: Float64Array, n: number, p?: number | null, z?: Float64Array): TimingWindow => {
    const [a, b] = wins[w];
    const d: TimingWindow = { start: labels[a], end: endLabel(ends[b - 1]), slot_from: a, slot_to: b, minutes: ends[b - 1] - starts[a],
      share: rd(obs[w] / n)!, count: Math.round(obs[w]), days: n, chance: rd(mu[w] / n)!, excess: rd((obs[w] - mu[w]) / n)! };
    if (z) d.z = rd(z[w], 2)!;
    if (p != null) d.p = rd(p)!;
    return d;
  };
  const headline = winDict(L.best, L.obs, L.mu, D, L.p, L.z);
  headline.high_share = rd(H.obs[L.best] / D)!;
  headline.high_chance = rd(H.mu[L.best] / D)!;
  const mostCommon = winDict(common, L.obs, L.mu, D, null, L.z);
  mostCommon.high_share = rd(H.obs[common] / D)!;
  let geC = 0;
  for (let k = 0; k < nSims; k++) if (L.sim[k * W + common] >= L.obs[common]) geC++;
  mostCommon.p_single = rd((1 + geC) / (nSims + 1))!;

  // ---------------------------------------------------------------- out-of-sample
  const nTr = Math.round(D * TRAIN_SHARE);
  const tr = all.slice(0, nTr), te = all.slice(nTr);
  const hold: Timing["holdout"] = { train_days: tr.length, test_days: te.length };
  if (te.length >= 8) {
    const bestTr = windowTest(tr, "low").best;
    const T = windowTest(te, "low");
    let ge = 0;
    for (let k = 0; k < nSims; k++) if (T.sim[k * W + bestTr] >= T.obs[bestTr]) ge++;
    hold.window = winDict(bestTr, T.obs, T.mu, te.length, (1 + ge) / (nSims + 1));
    hold.same_as_headline = Math.max(wins[bestTr][0], wins[L.best][0]) < Math.min(wins[bestTr][1], wins[L.best][1]);
    hold.headline_in_test = winDict(L.best, T.obs, T.mu, te.length);
    let sTr = 0, bestMean = Infinity;
    for (let s = 0; s < S; s++) {
      let m = 0;
      for (const d of tr) m += rel[d * S + s];
      if (m / tr.length < bestMean) { bestMean = m / tr.length; sTr = s; }
    }
    const x = te.map((d) => rel[d * S + sTr]);
    const xm = x.reduce((a, b) => a + b, 0) / x.length;
    const xs = Math.sqrt(x.reduce((a, b) => a + (b - xm) ** 2, 0) / (x.length - 1));
    hold.entry = { slot: labels[sTr], vs_day_avg_pct: rd(Math.expm1(xm) * 100, 3)!, cheaper_share: rd(x.filter((v) => v < 0).length / x.length)!,
                   t: rd(xm / Math.max(xs / Math.sqrt(x.length), 1e-12), 2)! };
  }
  const half = Math.floor(D / 2);
  const halves = ([[0, half], [half, D]] as const).map(([i0, i1]) => {
    let n = 0;
    for (let d = i0; d < i1; d++) if (lowSlot[d] >= wins[L.best][0] && lowSlot[d] < wins[L.best][1]) n++;
    return { from: inp.dates[i0], to: inp.dates[i1 - 1], share: rd(n / (i1 - i0))! };
  });

  // ---------------------------------------------------------------- entry price by time of day
  let sMin = 0;
  for (let s = 1; s < S; s++) if (obsT[s] < obsT[sMin]) sMin = s;
  let le = 0;
  for (let k = 0; k < nSims; k++) if (simTmin[k] <= obsT[sMin] + 1e-12) le++;
  const pEntry = (1 + le) / (nSims + 1);
  const SL = new Float64Array(S), SH = new Float64Array(S);
  for (let i = 0; i < nSims * D; i++) { SL[simLow[i]]++; SH[simHigh[i]]++; }
  const slots: Timing["slots"] = [];
  for (let s = 0; s < S; s++) {
    const col: number[] = [], fromOpen: number[] = [];
    let nl = 0, nh = 0, cheaper = 0;
    const sl = SL[s], sh = SH[s];
    for (let d = 0; d < D; d++) {
      const v = rel[d * S + s];
      col.push(v); fromOpen.push(bo[d * S + s] - bo[d * S]);
      if (lowSlot[d] === s) nl++;
      if (highSlot[d] === s) nh++;
      if (v < 0) cheaper++;
    }
    slots.push({
      label: labels[s], end: label(ends[s]),
      low_share: rd(nl / D)!, low_chance: rd(sl / (nSims * D))!, high_share: rd(nh / D)!, high_chance: rd(sh / (nSims * D))!,
      vs_day_avg_pct: rd(Math.expm1(relMean[s]) * 100, 3)!, se_pct: rd(relSe[s] * 100, 3)!, t: rd(obsT[s], 2)!,
      cheaper_share: rd(cheaper / D)!,
      p25_pct: rd(Math.expm1(quantile(col, 0.25)) * 100, 3)!, p75_pct: rd(Math.expm1(quantile(col, 0.75)) * 100, 3)!,
      from_open_pct: [0.1, 0.25, 0.5, 0.75, 0.9].map((q) => rd(Math.expm1(quantile(fromOpen, q)) * 100, 3)!),
    });
  }
  const entry = { slot: labels[sMin], slot_index: sMin, vs_day_avg_pct: slots[sMin].vs_day_avg_pct, cheaper_share: slots[sMin].cheaper_share,
                  t: slots[sMin].t, p: rd(pEntry)! };

  // ---------------------------------------------------------------- verdict
  const hp = hold.window?.p ?? null;
  const confirmed = hp != null && hp < P_HOLDOUT && !!hold.same_as_headline;
  const bigEnough = (L.obs[L.best] - L.mu[L.best]) / D >= MIN_EXCESS;
  const level = L.p < P_STRONG && confirmed && bigEnough ? "tendency" : bigEnough && (L.p < P_WEAK || (confirmed && L.p < 0.25)) ? "weak" : "none";
  let entryLevel: "tendency" | "weak" | "none" = pEntry < P_STRONG ? "tendency" : pEntry < P_WEAK ? "weak" : "none";
  const eh = hold.entry;
  if (entryLevel === "tendency" && !(eh && eh.slot === labels[sMin] && eh.t < -1.3)) entryLevel = "weak";
  const verdict = { level, p_search_corrected: rd(L.p)!, holdout_p: hp == null ? null : rd(hp), holdout_confirms: confirmed, entry_level: entryLevel } as Timing["verdict"];

  // ---------------------------------------------------------------- recent days
  const recent: Timing["recent"] = [];
  for (let d = Math.max(0, D - recentDays); d < D; d++) {
    let mx = -Infinity, mn = Infinity;
    const row: number[] = [];
    for (let s = 0; s < S; s++) { const i = d * S + s; if (bh[i] > mx) mx = bh[i]; if (bl[i] < mn) mn = bl[i]; row.push(rd(Math.expm1(rel[i]) * 100, 2)!); }
    recent.push({ date: inp.dates[d], low_slot: lowSlot[d], high_slot: highSlot[d], rel_pct: row, day_range_pct: rd(Math.expm1(mx - mn) * 100, 2)! });
  }
  const out: Timing = { ...base, n_sims: nSims, headline, most_common: mostCommon, high_window: winDict(H.best, H.obs, H.mu, D, H.p, H.z),
    holdout: hold, halves, entry, slots, verdict, recent };
  const t = inp.today;
  if (t && t.open.length) {
    const n = Math.min(t.open.length, S);
    let level = 0, mn = Infinity, mx = -Infinity, lowAt = 0, highAt = 0;
    const path: number[] = [];
    for (let s = 0; s < n; s++) {
      const o = t.open[s], c = t.close[s], h = Math.max(t.high[s], o, c), l = Math.min(t.low[s], o, c);
      if (s > 0) level += Math.log(o / t.close[s - 1]);
      path.push(rd(Math.expm1(level) * 100, 3)!);
      const lo = tie(level + Math.log(l / o)), hi = tie(level + Math.log(h / o));
      if (lo < mn) { mn = lo; lowAt = s; }
      if (hi > mx) { mx = hi; highAt = s; }
      level += Math.log(c / o);
    }
    out.today = { date: t.date, bars: n, from_open_pct: path, last_pct: rd((t.close[n - 1] / t.open[0] - 1) * 100, 3)!,
                  low_so_far: labels[lowAt], high_so_far: labels[highAt] };
  }
  return out;
}

// ---------------------------------------------------------------- bars -> days
export type RawBars = { t: number[]; minute: number[]; date: string[]; o: number[]; h: number[]; l: number[]; c: number[]; close_min?: number | null };

/** Group bars into full trading days (port of backend/invest/timing.py to_days). */
export function toDays(b: RawBars, step: number, now = Date.now() / 1000): TimingInput & { dropped_days: number } {
  const by = new Map<string, number[]>();
  b.date.forEach((d, i) => { if (!by.has(d)) by.set(d, []); by.get(d)!.push(i); });
  const shapeOf = (ix: number[]) => ix.map((i) => b.minute[i]).join(",");
  const tally = new Map<string, number>();
  for (const ix of by.values()) tally.set(shapeOf(ix), (tally.get(shapeOf(ix)) ?? 0) + 1);
  let shapeKey = "", top = -1;
  for (const [k, n] of tally) if (n > top) { top = n; shapeKey = k; }
  const shape = shapeKey.split(",").map(Number);
  let closeMin = b.close_min ?? 0;
  if (!closeMin || closeMin <= shape[shape.length - 1]) closeMin = Math.min(shape[shape.length - 1] + step, 1440);
  const dates = [...by.keys()].sort();
  const last = dates[dates.length - 1];
  let lastIx = by.get(last)!;
  const live = now - b.t[lastIx[lastIx.length - 1]] < step * 60 * 1.5;
  const full = dates.filter((d) => shapeOf(by.get(d)!) === shapeKey && !(d === last && live));
  const grid = (k: "o" | "h" | "l" | "c") => full.map((d) => by.get(d)!.map((i) => b[k][i]));
  let today: TimingInput["today"] = null;
  // Keep today's bars that sit on the usual grid (the source may append one odd "right now" bar).
  let k = 0;
  while (k < Math.min(lastIx.length, shape.length) && b.minute[lastIx[k]] === shape[k]) k++;
  lastIx = lastIx.slice(0, k);
  if (!full.includes(last) && lastIx.length && now - b.t[lastIx[lastIx.length - 1]] < 36 * 3600) {
    const col = (k: "o" | "h" | "l" | "c") => lastIx.map((i) => b[k][i]);
    today = { date: last, open: col("o"), high: col("h"), low: col("l"), close: col("c") };
  }
  return { open: grid("o"), high: grid("h"), low: grid("l"), close: grid("c"), dates: full, slot_starts: shape, close_min: closeMin, today,
           dropped_days: dates.length - full.length - (today ? 1 : 0) };
}

// ---------------------------------------------------------------- overnight vs daytime (port of core.overnight)
const MIN_NIGHTS = 120, OVERNIGHT_MIN_PCT = 0.03;
/** Complementary error function (Numerical Recipes erfc; relative error < 1.2e-7). */
function erfc(x: number): number {
  const z = Math.abs(x), t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 +
            t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}
function meanT(x: number[]): [number, number] {
  const m = x.reduce((a, b) => a + b, 0) / x.length;
  const sd = Math.sqrt(x.reduce((a, b) => a + (b - m) ** 2, 0) / (x.length - 1));
  return [m, m / Math.max(sd / Math.sqrt(x.length), 1e-12)];
}

export function overnightGap(open: (number | null)[], close: (number | null)[], dates: string[]): Overnight {
  const o: number[] = [], c: number[] = [], ds: string[] = [];
  open.forEach((v, i) => { const w = close[i]; if (v != null && w != null && isFinite(v) && isFinite(w) && v > 0 && w > 0) { o.push(v); c.push(w); ds.push(dates[i]); } });
  const n = o.length - 1;
  if (n < MIN_NIGHTS) return { level: "insufficient", nights: Math.max(n, 0), reason: `need at least ${MIN_NIGHTS} nights of daily prices` };
  const night: number[] = [], day: number[] = [];
  for (let i = 1; i <= n; i++) { night.push(Math.log(o[i] / c[i - 1])); day.push(Math.log(c[i] / o[i])); }
  const [mn, tn] = meanT(night), [md, td] = meanT(day);
  const p = erfc(Math.abs(tn) / Math.SQRT2);
  const k = Math.round(n * TRAIN_SHARE);
  const [mOld, tOld] = meanT(night.slice(0, k)), [mNew, tNew] = meanT(night.slice(k));
  const pct = (x: number) => rd(Math.expm1(x) * 100, 3)!;
  const sum = (x: number[]) => x.reduce((a, b) => a + b, 0);
  const big = Math.abs(Math.expm1(mn) * 100) >= OVERNIGHT_MIN_PCT;
  const confirmed = Math.sign(mNew) === Math.sign(mn) && Math.abs(tNew) > 1.64;
  const level = p < 0.01 && big && confirmed ? "tendency" : p < 0.05 && big ? "weak" : "none";
  const years: NonNullable<Overnight["years"]> = [];
  const yr = ds.slice(1).map((d) => d.slice(0, 4));
  for (const y of [...new Set(yr)].sort()) {
    const ni = night.filter((_, i) => yr[i] === y), di = day.filter((_, i) => yr[i] === y);
    if (ni.length >= 20) years.push({ year: y, nights: ni.length, night_pct: pct(sum(ni) / ni.length), day_pct: pct(sum(di) / di.length),
      night_total_pct: rd(Math.expm1(sum(ni)) * 100, 1)!, day_total_pct: rd(Math.expm1(sum(di)) * 100, 1)! });
  }
  return { level, direction: mn > 0 ? "up" : "down", nights: n, from: ds[0], to: ds[ds.length - 1],
    night_pct: pct(mn), night_t: rd(tn, 2)!, p: rd(p)!, night_up_share: rd(night.filter((x) => x > 0).length / n)!,
    day_pct: pct(md), day_t: rd(td, 2)!, day_up_share: rd(day.filter((x) => x > 0).length / n)!,
    night_total_pct: rd(Math.expm1(sum(night)) * 100, 1)!, day_total_pct: rd(Math.expm1(sum(day)) * 100, 1)!,
    older: { nights: k, night_pct: pct(mOld), t: rd(tOld, 2)! }, newer: { nights: n - k, night_pct: pct(mNew), t: rd(tNew, 2)! },
    confirmed, years };
}
