// Portfolio math for the phone: a TypeScript port of backend/invest/portfolio.py
// (same rules, same output shape), so the UI works identically on PC and phone.
import type { Group, History, Holding, Snapshot } from "../api";

export type Tx = {
  id: number; ticker: string; side: "buy" | "sell"; shares: number; price: number; fee: number;
  date: string; cost_known: 0 | 1; source: "trade" | "shares" | "amount"; note: string | null;
  created_at?: string;              // the day a "shares"/"amount" holding was typed (YYYY-MM-DD)
  split_factor?: number;            // set by splitAdjust when a later split applies
};
export type Split = [date: string, ratio: number];
export type Asset = { ticker: string; name: string; kind: string; currency: string; exchange: string | null; sector: string | null; industry: string | null; country: string | null; pending?: boolean };
export type QuoteLike = { price: number; prev_close: number | null; currency: string; change_pct: number | null; fetched_at: number;
                          market_state?: string; market_time?: number | null; ext?: { session: "pre" | "post"; price: number; change_pct: number; time: number } | null };

const EPS = 1e-9;

export type Position = { ticker: string; shares: number; cost: number; realized: number; cost_known: boolean; first_date: string | null };

// ---- stock splits: same rules as as_of / split_factor / split_adjust in backend/invest/portfolio.py
/** The day a row's share count was true: a trade's own date; a typed holding: the day it was typed. */
export function asOf(t: Tx): string {
  return (t.source || "trade") === "trade" ? t.date : (t.created_at || "9999-12-31").slice(0, 10);
}

/** How many of today's shares one share of this row became: the product of every split after it. */
export function splitFactor(t: Tx, splits: Split[]): number {
  const day = asOf(t);
  return splits.reduce((f, [date, ratio]) => (date > day ? f * ratio : f), 1);
}

/** Rows in today's share units (prices are already split-adjusted by the data source). */
export function splitAdjust(txs: Tx[], splits: Record<string, Split[]>): Tx[] {
  return txs.map((t) => {
    const f = splitFactor(t, splits[t.ticker] ?? []);
    return f !== 1 ? { ...t, shares: t.shares * f, price: t.price / f, split_factor: f } : t;
  });
}

/** Average-cost method; throws if a sell exceeds what was held at that date. */
export function buildPositions(txs: Tx[]): Map<string, Position> {
  const pos = new Map<string, Position>();
  const sorted = [...txs].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id));
  for (const t of sorted) {
    let p = pos.get(t.ticker);
    if (!p) { p = { ticker: t.ticker, shares: 0, cost: 0, realized: 0, cost_known: true, first_date: null }; pos.set(t.ticker, p); }
    p.first_date ??= t.date;
    if (!t.cost_known) p.cost_known = false;
    if (t.side === "buy") {
      p.shares += t.shares;
      p.cost += t.shares * t.price + t.fee;
    } else {
      if (t.shares > p.shares + EPS) throw new Error(`${t.ticker}: selling ${t.shares} but only ${+p.shares.toFixed(6)} held on ${t.date}`);
      const avg = p.shares > EPS ? p.cost / p.shares : 0;
      p.realized += t.shares * (t.price - avg) - t.fee;
      p.cost -= avg * t.shares;
      p.shares -= t.shares;
      if (p.shares < EPS) { p.shares = 0; p.cost = 0; }
    }
  }
  return pos;
}

export function openPositions(txs: Tx[]): Map<string, Position> {
  return new Map([...buildPositions(txs)].filter(([, p]) => p.shares > EPS));
}

function group(holdings: Holding[], key: "sector" | "kind", cash: number): Group[] {
  const g = new Map<string, number>();
  for (const h of holdings) {
    const k = (h[key] as string | null) || "Unknown";
    g.set(k, (g.get(k) ?? 0) + h.value);
  }
  if (cash) g.set("Cash", (g.get("Cash") ?? 0) + cash);
  const total = [...g.values()].reduce((a, b) => a + b, 0);
  return [...g].map(([name, value]) => ({ name, value, weight: total ? value / total : 0 })).sort((a, b) => b.value - a.value);
}

export function snapshot(args: {
  txs: Tx[]; cash: Record<string, number>; assets: Record<string, Asset>; base: string;
  quotes: Record<string, QuoteLike>; fx: (cur: string) => number | null; provider: string;
}): Snapshot {
  const { txs, cash, assets, base, quotes, fx, provider } = args;
  const pos = openPositions(txs);
  const holdings: Holding[] = [];
  const missing: string[] = [];
  for (const [t, p] of pos) {
    const q = quotes[t];
    const a = assets[t];
    const r = q ? fx(q.currency) : null;
    if (!q || r == null) { missing.push(t); continue; }
    const value = p.shares * q.price * r;
    const cost = p.cost_known ? p.cost * r : null;
    holdings.push({
      ticker: t, name: a?.name || t, kind: a?.kind ?? null, sector: a?.sector ?? null, industry: a?.industry ?? null,
      country: a?.country ?? null, currency: q.currency, shares: p.shares, price: q.price, prev_close: q.prev_close,
      change_pct: q.change_pct, avg_cost: p.cost_known && p.shares > EPS ? p.cost / p.shares : null, value, cost,
      pl: cost == null ? null : value - cost, pl_pct: cost ? value / cost - 1 : null,
      day_change: q.prev_close ? p.shares * (q.price - q.prev_close) * r : null, realized: p.realized * r,
      weight: 0, first_date: p.first_date,
      market_state: q.market_state as Holding["market_state"], market_time: q.market_time ?? null, quote_time: q.fetched_at,
      ext_session: q.ext?.session ?? null, ext_price: q.ext?.price ?? null, ext_change_pct: q.ext?.change_pct ?? null,
      ext_change: q.ext ? p.shares * (q.ext.price - q.price) * r : null, ext_time: q.ext?.time ?? null,
    });
  }
  const cashRows = Object.entries(cash).map(([currency, amount]) => {
    const r = fx(currency);
    return { currency, amount, value: r == null ? null : amount * r };
  });
  const invested = holdings.reduce((a, h) => a + h.value, 0);
  const cashTotal = cashRows.reduce((a, c) => a + (c.value ?? 0), 0);
  const total = invested + cashTotal;
  holdings.forEach((h) => { h.weight = total ? h.value / total : 0; });
  holdings.sort((a, b) => b.value - a.value);
  const known = holdings.filter((h) => h.cost != null);
  const kc = known.reduce((a, h) => a + (h.cost ?? 0), 0);
  const kpl = known.reduce((a, h) => a + (h.pl ?? 0), 0);
  const day = holdings.reduce((a, h) => a + (h.day_change ?? 0), 0);
  const prev = invested - day;
  // Market summary over exchange-traded holdings (crypto trades 24/7 and is ignored here).
  const traded = holdings.filter((h) => h.market_state && h.market_state !== "24h");
  const has = (st: string) => traded.some((h) => h.market_state === st);
  const market = traded.length ? {
    state: (has("open") ? "open" : has("post") ? "post" : has("pre") ? "pre" : "closed") as "open" | "pre" | "post" | "closed",
    last_trade: Math.max(...traded.map((h) => h.market_time ?? 0)) || null,
  } : undefined;
  const extH = holdings.filter((h) => h.ext_change != null);
  // Session label: the market's own state when it's in pre/post, else what the trades were.
  const extSession = market?.state === "pre" || market?.state === "post" ? market.state
    : extH.some((h) => h.ext_session === "post") ? "post" : extH.length ? "pre" : null;
  return {
    market, ext_change: extH.length ? extH.reduce((a, h) => a + (h.ext_change ?? 0), 0) : null, ext_session: extSession,
    base_currency: base, total_value: total, invested_value: invested, cash_value: cashTotal,
    day_change: day, day_change_pct: prev ? day / prev : null,
    total_cost: known.length ? kc : null, total_pl: known.length ? kpl : null, total_pl_pct: known.length && kc ? kpl / kc : null,
    cost_coverage: holdings.length ? known.length / holdings.length : null,
    holdings, cash: cashRows, missing_quotes: missing,
    by_sector: group(holdings, "sector", cashTotal), by_kind: group(holdings, "kind", cashTotal),
    provider, as_of: Date.now() / 1000,
  };
}

/** Daily value of holdings (excludes cash), same two modes as the PC app. */
/** Today's holdings valued back in time, as far back as ANY of them has prices (same rule as _chained in
 *  backend/invest/portfolio.py): each day's change is measured on the holdings priced on both days and the line
 *  is chained back from today's value, so a holding that started trading later (a recent IPO) neither cuts the
 *  chart nor adds a jump the day it appears. `joined` says which holdings start later, and from when. */
const MAX_POINTS = 1500;      // same as backend/invest/portfolio.py: a chart is ~1,000 px wide
/** Every k-th point of a very long series (decades of days), always keeping the last one. */
export function thin<T>(pts: T[]): T[] {
  if (pts.length <= MAX_POINTS) return pts;
  const k = Math.ceil(pts.length / MAX_POINTS);
  const out = pts.filter((_, i) => i % k === 0);
  return out[out.length - 1] === pts[pts.length - 1] ? out : [...out, pts[pts.length - 1]];
}

export function chained(dates: string[], vals: Map<string, (number | null)[]>): Pick<History, "points" | "joined" | "started_by"> {
  const cols = [...vals.values()];
  const first = dates.findIndex((_, i) => cols.some((c) => c[i] != null));
  if (first < 0) return { points: [], joined: [], started_by: [] };
  const n = dates.length, r = dates.map(() => 1);
  for (let i = first + 1; i < n; i++) {
    let num = 0, den = 0;
    for (const c of cols) if (c[i] != null && c[i - 1] != null) { num += c[i]!; den += c[i - 1]!; }
    r[i] = den > 0 ? num / den : 1;
  }
  const last = cols.reduce((a, c) => a + (c[n - 1] ?? 0), 0);
  const total: number[] = new Array(n);
  total[n - 1] = last;
  for (let i = n - 2; i >= first; i--) total[i] = total[i + 1] / r[i + 1];
  const points = dates.slice(first).map((date, k) => ({ date, value: total[first + k] })).filter((p) => Number.isFinite(p.value));
  const joined: { ticker: string; from: string }[] = [];
  for (const [t, c] of vals) {
    const f = c.findIndex((x, i) => i >= first && x != null);
    if (f >= 0 && (Date.parse(dates[f]) - Date.parse(dates[first])) / 864e5 > 7) joined.push({ ticker: t, from: dates[f] });
  }
  joined.sort((a, b) => (a.from === b.from ? (a.ticker < b.ticker ? -1 : 1) : a.from < b.from ? -1 : 1));
  return { points: thin(points), joined, started_by: [] };
}

export function historySeries(args: {
  txs: Tx[]; mode: "actual" | "current"; base: string; start: string;
  closes: Record<string, Map<string, number>>;     // ticker -> date -> close (asset currency)
  fxCloses: Record<string, Map<string, number>>;   // currency -> date -> rate to base
  assets: Record<string, Asset>;
}): History {
  const { txs, mode, base, closes, fxCloses, assets } = args;
  const pos = openPositions(txs);
  const tickers = mode === "actual" ? [...new Set(txs.map((t) => t.ticker))] : [...pos.keys()];
  const firstTx = txs.reduce((m, t) => (t.date < m ? t.date : m), "9999-12-31");
  // "actual": nothing is held before the first trade, so those days are not shown
  const dates = [...new Set(tickers.flatMap((t) => [...(closes[t]?.keys() ?? [])]))]
    .filter((d) => d >= args.start && (mode !== "actual" || d >= firstTx)).sort();
  if (!dates.length) return { base_currency: base, mode, points: [] };
  // forward-fill each series over the shared calendar
  const ffill = (m: Map<string, number> | undefined) => {
    let last: number | null = null;
    return dates.map((d) => { const v = m?.get(d); if (v != null) last = v; return last; });
  };
  const has = (m: (number | null)[] | null | undefined): m is (number | null)[] => !!m && m.some((v) => v != null);
  const fxs = new Map(Object.entries(fxCloses).map(([c, m]) => [c, ffill(m)]));
  const values = dates.map(() => 0);
  const ok = dates.map(() => true);
  const gaps = new Map<string, boolean[]>();          // per ticker: days it is held but has no price (they push the start)
  const vals = new Map<string, (number | null)[]>();  // per ticker: its value each day, null where it has no price
  // Start on the first day where every ticker HELD that day has a price and, if needed, an exchange rate
  // (a weekend start: stocks have no price yet, crypto has; no price must not count as 0). A series with
  // no closes at all (a delisted stock, a failed request) is left out, as on the PC
  // (backend/invest/portfolio.py), instead of emptying the whole chart.
  for (const t of tickers) {
    const px = ffill(closes[t]);
    const cur = assets[t]?.currency || "USD";
    const fx = cur === base ? null : fxs.get(cur);
    if (!has(px) || (cur !== base && !has(fx))) continue;
    const gap = dates.map(() => false);
    gaps.set(t, gap);
    const val: (number | null)[] = dates.map(() => null);
    vals.set(t, val);
    dates.forEach((d, i) => {
      let sh = 0;
      if (mode === "current") sh = pos.get(t)?.shares ?? 0;
      else for (const x of txs) if (x.ticker === t && x.date <= d) sh += x.side === "buy" ? x.shares : -x.shares;
      const rate = cur === base ? 1 : fx![i];
      if (px[i] == null || rate == null) { if (sh > EPS) { ok[i] = false; gap[i] = true; } return; }
      values[i] += sh * px[i]! * rate;
      val[i] = sh * px[i]! * rate;
    });
  }
  if (mode === "current") return { base_currency: base, mode, ...chained(dates, vals) };
  const first = Math.max(0, ok.indexOf(true));        // no such day: keep them all (as the PC does)
  const points = dates.slice(first).map((date, k) => ({ date, value: values[first + k] }));
  // Which holdings made the chart start late (same rule as the PC): held, with no price the day before the start.
  const late = first > 0 && (Date.parse(dates[first]) - Date.parse(dates[0])) / 864e5 > 7;
  const started_by = late ? [...gaps].filter(([, g]) => g[first - 1]).map(([t]) => t).sort() : [];
  return { base_currency: base, mode, points: thin(points), started_by };
}
