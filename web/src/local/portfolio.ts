// Portfolio math for the phone: a TypeScript port of backend/invest/portfolio.py
// (same rules, same output shape), so the UI works identically on PC and phone.
import type { Attribution, Group, History, HistoryParts, Holding, Snapshot, SoldRow } from "../api";

export type Tx = {
  id: number; ticker: string; side: "buy" | "sell"; shares: number; price: number; fee: number;
  date: string; cost_known: 0 | 1; source: "trade" | "shares" | "amount"; note: string | null;
  created_at?: string;              // the day a "shares"/"amount" holding was typed (YYYY-MM-DD)
  split_factor?: number;            // set by splitAdjust when a later split applies
};
export type Split = [date: string, ratio: number];
export type Asset = { ticker: string; name: string; kind: string; currency: string; exchange: string | null; sector: string | null; industry: string | null; country: string | null; pending?: boolean };
export type QuoteLike = { price: number; prev_close: number | null; currency: string; change_pct: number | null; fetched_at: number;
                          session?: string | null; day_low?: number | null; day_high?: number | null;
                          market_state?: string; market_time?: number | null; ext?: { session: "pre" | "post" | "night"; price: number; change_pct: number; time: number; source?: string; estimate?: boolean } | null };

const EPS = 1e-9;

export type Sale = { date: string; shares: number; profit: number | null };
export type Position = { ticker: string; shares: number; cost: number; realized: number; cost_known: boolean; first_date: string | null; sales: Sale[] };

// ---- stock splits: same rules as as_of / split_factor / split_adjust in backend/invest/portfolio.py
/** The day a row's share count was true: a trade's own date; a typed holding: the day it was typed. */
/** Where an extended-hours price came from when it was not Yahoo (the optional night-price add-on; the PC's ext_via). */
export function extVia(ext?: { source?: string; estimate?: boolean } | null): string | null {
  return ext?.source ? ext.source + (ext.estimate ? ", estimate" : "") : null;
}

/** A trade's day as YYYY-MM-DD, or a plain refusal: a mistyped year (0202, 2062) would apply every split there ever was, or
 *  count shares not bought yet. One day ahead is allowed (a server on another clock). Same rule as _date on the PC. */
export function tradeDay(v: unknown, today: string): string {
  if (v == null || v === "") return today;
  const s = String(v).slice(0, 10), d = new Date(`${s}T00:00:00Z`);
  const real = /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  if (!real || s < "1900-01-01" || d.getTime() > Date.parse(`${today}T00:00:00Z`) + 86_400_000) throw new Error(`The date ${s} is not possible: check the year.`);
  return s;
}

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
    if (!p) { p = { ticker: t.ticker, shares: 0, cost: 0, realized: 0, cost_known: true, first_date: null, sales: [] }; pos.set(t.ticker, p); }
    p.first_date ??= t.date;
    if (!t.cost_known) p.cost_known = false;
    if (t.side === "buy") {
      p.shares += t.shares;
      p.cost += t.shares * t.price + t.fee;
    } else {
      // tens of millions of a coin leave a rounding rest above EPS: "sell all" is still all
      const tol = Math.max(EPS, 1e-12 * t.shares);
      if (t.shares > p.shares + tol) throw new Error(`${t.ticker}: selling ${t.shares} but only ${+p.shares.toFixed(6)} held on ${t.date}`);
      const avg = p.shares > EPS ? p.cost / p.shares : 0;
      const profit = t.shares * (t.price - avg) - t.fee;
      p.realized += profit;
      p.sales.push({ date: t.date, shares: t.shares, profit: p.cost_known ? profit : null });
      p.cost -= avg * t.shares;
      p.shares -= t.shares;
      if (p.shares < tol) { p.shares = 0; p.cost = 0; p.cost_known = true; }      // sold out: a later buy starts with its own price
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

export type Span = [number, number] | null;
/** What "today" means for one stock, as session_of in backend/invest/portfolio.py: the date of the session its price and
 *  previous close belong to (not the phone's date: after midnight, on a weekend and before the open it is still the last
 *  session's), and the prices it could have been bought at since that previous close. */
export function sessionOf(q: QuoteLike | undefined, today: string): [string, Span] {
  if (!q || !q.price) return [today, null];
  const seen = [q.day_low, q.day_high, q.price, q.prev_close].filter((x): x is number => !!x && x > q.price / 3 && x < q.price * 3);   // not one in agorot
  return [q.session && q.session < today ? q.session : today, [Math.min(...seen) * 0.999, Math.max(...seen) * 1.001]];   // a typed price is rounded
}

/** Does this row count from the last close? As held_before in backend/invest/portfolio.py: a trade made before the session
 *  does, and so does a holding typed in it ("I own N shares at an average of X") when the stock never traded at X since the
 *  last close: not a purchase made today. At a price inside that range it counts as bought today, at X. */
export function heldBefore(t: Tx, day: string, span: Span = null): boolean {
  if (t.date < day) return true;
  if ((t.source || "trade") === "trade") return false;
  return !(t.cost_known && span && span[0] <= t.price && t.price <= span[1]);
}

/** One holding since the last close, as day_change in backend/invest/portfolio.py: [change, the amount it is measured
 *  against]. Shares held before this session count from the last close; shares bought in it from the price paid (fee included,
 *  as in the average cost); shares sold in it at their sale price. Rows in today's share units. */
export function dayChange(txs: Tx[], day: string, price: number, prevClose: number | null, span: Span = null): [number | null, number | null] {
  let s0 = 0, s1 = 0, paid = 0, got = 0;
  for (const t of txs) {
    const n = t.side === "buy" ? t.shares : -t.shares;
    if (heldBefore(t, day, span)) s0 += n;
    else if (t.side === "buy") paid += t.shares * t.price + t.fee;
    else got += t.shares * t.price - t.fee;
    s1 += n;
  }
  if (s0 > EPS && !prevClose) return [null, null];
  const base = (s0 > EPS ? s0 * prevClose! : 0) + paid;
  return [s1 * price - base + got, base || null];
}
/** Tickers no longer held that traded in the last week, as closed_lately in backend/invest/portfolio.py: one sold out in the
 *  session on screen still counts in today's change (its quote says which session that is); one sold before it adds nothing. */
export function closedLately(txs: Tx[], today: string = localToday()): string[] {
  const since = new Date(Date.parse(today + "T00:00:00Z") - 7 * 86400000).toISOString().slice(0, 10);
  const open = openPositions(txs);
  return [...new Set(txs.filter((t) => t.date >= since && !open.has(t.ticker)).map((t) => t.ticker))].sort();
}
function localToday() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }

export function snapshot(args: {
  txs: Tx[]; cash: Record<string, number>; assets: Record<string, Asset>; base: string;
  quotes: Record<string, QuoteLike>; fx: (cur: string) => number | null; provider: string; today?: string;
}): Snapshot {
  const { txs, cash, assets, base, quotes, fx, provider } = args;
  const today = args.today ?? localToday();
  const every = buildPositions(txs);
  const pos = new Map([...every].filter(([, p]) => p.shares > EPS));
  const holdings: Holding[] = [];
  const missing: string[] = [];
  const dayBases: number[] = [];     // what each day change is measured against, base currency (the total's denominator)
  for (const [t, p] of pos) {
    const q = quotes[t];
    const a = assets[t];
    const r = q ? fx(q.currency) : null;
    if (!q || r == null) { missing.push(t); continue; }
    const value = p.shares * q.price * r;
    const cost = p.cost_known ? p.cost * r : null;
    const [dayOf, span] = sessionOf(q, today);
    const [dc, dayBase] = dayChange(txs.filter((x) => x.ticker === t), dayOf, q.price, q.prev_close, span);
    const day = dc == null ? null : dc * r;
    if (day != null && dayBase) dayBases.push(dayBase * r);
    holdings.push({
      ticker: t, name: a?.name || t, kind: a?.kind ?? null, sector: a?.sector ?? null, industry: a?.industry ?? null,
      country: a?.country ?? null, currency: q.currency, shares: p.shares, price: q.price, prev_close: q.prev_close,
      change_pct: q.change_pct, avg_cost: p.cost_known && p.shares > EPS ? p.cost / p.shares : null, value, cost,
      pl: cost == null ? null : value - cost, pl_pct: cost ? value / cost - 1 : null,
      day_change: day, day_change_pct: day != null && dayBase ? day / (dayBase * r) : null, realized: p.realized * r,
      weight: 0, first_date: p.first_date,
      market_state: q.market_state as Holding["market_state"], market_time: q.market_time ?? null, quote_time: q.fetched_at,
      ext_session: q.ext?.session ?? null, ext_price: q.ext?.price ?? null, ext_change_pct: q.ext?.change_pct ?? null,
      ext_change: q.ext ? p.shares * (q.ext.price - q.price) * r : null, ext_time: q.ext?.time ?? null,
      ext_via: extVia(q.ext),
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
  let day = holdings.reduce((a, h) => a + (h.day_change ?? 0), 0);
  for (const t of closedLately(txs, today)) {      // sold out today: its move to the sale price still counts today
    const q = quotes[t];
    const r = q ? fx(q.currency) : null;
    if (!q || r == null) continue;
    const [dayOf, span] = sessionOf(q, today);
    const [c, b] = dayChange(txs.filter((x) => x.ticker === t), dayOf, q.price, q.prev_close, span);
    if (c == null) continue;
    day += c * r;
    if (b) dayBases.push(b * r);
  }
  // Against what each holding was worth at the last close plus today's buys (as each row's own %), not today's value
  // less today's change: that is off as soon as anything was sold today.
  const prev = dayBases.reduce((a, b) => a + b, 0);
  // Market summary over exchange-traded holdings (crypto trades 24/7 and is ignored here).
  const traded = holdings.filter((h) => h.market_state && h.market_state !== "24h");
  const has = (st: string) => traded.some((h) => h.market_state === st);
  const market = traded.length ? {
    state: (has("open") ? "open" : has("post") ? "post" : has("pre") ? "pre" : has("night") ? "night" : "closed") as "open" | "pre" | "post" | "night" | "closed",
    last_trade: Math.max(...traded.map((h) => h.market_time ?? 0)) || null,
  } : undefined;
  // Every sale with its profit (sale price minus the average buy price, minus fees), newest first (as the PC).
  const sales: SoldRow[] = [];
  for (const [t, p] of every) {
    const r = p.sales.length ? fx(assets[t]?.currency || base) : null;
    for (const x of p.sales) sales.push({ ticker: t, name: assets[t]?.name || t, date: x.date, shares: x.shares, profit: x.profit == null || r == null ? null : x.profit * r });
  }
  sales.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const soldKnown = sales.filter((x) => x.profit != null).map((x) => x.profit as number);
  const extH = holdings.filter((h) => h.ext_change != null);
  // Session label: the market's own state when it is an extended session, else the newest trades' session (as the PC).
  const newest = extH.length ? extH.reduce((a, h) => ((h.ext_time ?? 0) > (a.ext_time ?? 0) ? h : a)).ext_session ?? null : null;
  const extSession = market?.state === "pre" || market?.state === "post" || market?.state === "night" ? market.state : newest;
  return {
    market, ext_change: extH.length ? extH.reduce((a, h) => a + (h.ext_change ?? 0), 0) : null, ext_session: extSession,
    base_currency: base, total_value: total, invested_value: invested, cash_value: cashTotal,
    day_change: day, day_change_pct: prev ? day / prev : null,
    total_cost: known.length ? kc : null, total_pl: known.length ? kpl : null, total_pl_pct: known.length && kc ? kpl / kc : null,
    cost_coverage: holdings.length ? known.length / holdings.length : null,
    sales, sales_pl: soldKnown.length ? soldKnown.reduce((a, b) => a + b, 0) : null,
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
  return thinIdx(pts.length).map((i) => pts[i]);
}
/** The positions `thin` keeps out of n (same as _thin_idx in backend/invest/portfolio.py). */
export function thinIdx(n: number): number[] {
  const all = Array.from({ length: n }, (_, i) => i);
  if (n <= MAX_POINTS) return all;
  const k = Math.ceil(n / MAX_POINTS);
  const out = all.filter((i) => i % k === 0);
  return out[out.length - 1] === n - 1 ? out : [...out, n - 1];
}

type Chain = Pick<History, "points" | "joined" | "started_by"> & { line?: number[]; scale?: number[]; first?: number };
export function chained(dates: string[], vals: Map<string, (number | null)[]>): Chain {
  const cols = [...vals.values()];
  const first = dates.findIndex((_, i) => cols.some((c) => c[i] != null));
  if (first < 0) return { points: [], joined: [], started_by: [] };
  const n = dates.length, r = dates.map(() => 1), dens = dates.map(() => 0);
  for (let i = first + 1; i < n; i++) {
    let num = 0, den = 0;
    for (const c of cols) if (c[i] != null && c[i - 1] != null) { num += c[i]!; den += c[i - 1]!; }
    r[i] = den > 0 ? num / den : 1;
    dens[i] = den;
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
  // For the attribution: each day the line moves by total[i-1] / den[i] times the sum of the holdings' own moves.
  const scale = dates.slice(first).map((_, k) => (k === 0 || !(dens[first + k] > 0) ? 1 : total[first + k - 1] / dens[first + k]));
  return { points: thin(points), joined, started_by: [], line: total.slice(first), scale, first };
}

type HistoryArgs = {
  txs: Tx[]; mode: "actual" | "current"; base: string; start: string;
  closes: Record<string, Map<string, number>>;     // ticker -> date -> close (asset currency)
  fxCloses: Record<string, Map<string, number>>;   // currency -> date -> rate to base
  assets: Record<string, Asset>;
  whole?: boolean;                                  // everything since the first record (MAX): a typed holding counts from what was paid
};

/** Daily value of holdings (excludes cash), same two modes as the PC app, with `parts`: what moved the line. */
export function historySeries(args: HistoryArgs): History {
  const { out, frame } = historyBuild(args);
  if (frame && out.points.length) out.parts = lineParts(frame);
  return out;
}

/** The history and the frame its line is made of (same as Portfolio._history in backend/invest/portfolio.py). */
export function historyBuild(args: HistoryArgs): { out: History; frame: Frame | null } {
  const { txs, mode, base, closes, fxCloses, assets } = args;
  const pos = openPositions(txs);
  const tickers = mode === "actual" ? [...new Set(txs.map((t) => t.ticker))] : [...pos.keys()];
  const firstTx = txs.reduce((m, t) => (t.date < m ? t.date : m), "9999-12-31");
  // "actual": nothing is held before the first trade, so those days are not shown
  const dates = [...new Set(tickers.flatMap((t) => [...(closes[t]?.keys() ?? [])]))]
    .filter((d) => d >= args.start && (mode !== "actual" || d >= firstTx)).sort();
  if (!dates.length) return { out: { base_currency: base, mode, points: [] }, frame: null };
  // forward-fill each series over every day read (rates included), then cut: a first trade on a Saturday has Friday's close
  const calendar = [...new Set([...dates, ...[...tickers.map((t) => closes[t]), ...Object.values(fxCloses)].flatMap((m) => [...(m?.keys() ?? [])])])]
    .filter((d) => d >= args.start).sort();
  const ffill = (m: Map<string, number> | undefined) => {
    let last: number | null = null;
    const on = new Map(calendar.map((d) => { const v = m?.get(d); if (v != null) last = v; return [d, last] as const; }));
    return dates.map((d) => on.get(d) ?? null);
  };
  const has = (m: (number | null)[] | null | undefined): m is (number | null)[] => !!m && m.some((v) => v != null);
  const fxs = new Map(Object.entries(fxCloses).map(([c, m]) => [c, ffill(m)]));
  const values = dates.map(() => 0);
  const ok = dates.map(() => true);
  const gaps = new Map<string, boolean[]>();          // per ticker: days it is held but has no price (they push the start)
  const vals = new Map<string, (number | null)[]>();  // per ticker: its value each day, null where it has no price
  const cols = new Map<string, { px: (number | null)[]; fx: (number | null)[]; sh: number[]; cur: string }>();   // for the attribution
  // Start on the first day where every ticker HELD that day has a price and, if needed, an exchange rate
  // (a weekend start: stocks have no price yet, crypto has; no price must not count as 0). A series with
  // no closes at all (a delisted stock, a failed request) is left out, as on the PC
  // (backend/invest/portfolio.py), instead of emptying the whole chart.
  const missing: string[] = [];                      // held in this range, but no closes (or no exchange rate): the line lacks them
  const heldIn = (t: string) => {
    if (mode === "current") return true;
    const mine = txs.filter((x) => x.ticker === t).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    let run = 0;
    return mine.some((x, i) => {                      // shares after this trade, until the next one: is a day of the line in there?
      run += x.side === "buy" ? x.shares : -x.shares;
      return run > EPS && dates.some((d) => d >= x.date && (i + 1 >= mine.length || d < mine[i + 1].date));
    });
  };
  for (const t of tickers) {
    const px = ffill(closes[t]);
    const cur = assets[t]?.currency || "USD";
    const fx = cur === base ? null : fxs.get(cur);
    if (!has(px) || (cur !== base && !has(fx))) {
      if (heldIn(t)) missing.push(t);
      continue;
    }
    const gap = dates.map(() => false);
    gaps.set(t, gap);
    const val: (number | null)[] = dates.map(() => null);
    vals.set(t, val);
    const col = { px, fx: dates.map((_, i) => (cur === base ? 1 : fx![i])), sh: dates.map(() => 0), cur };
    cols.set(t, col);
    // Actual holdings: one pass over this ticker's trades in date order and a running sum (the PC's _held), not every trade per day.
    const mine = mode === "current" ? [] : txs.filter((x) => x.ticker === t).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    let next = 0, run = 0;
    dates.forEach((d, i) => {
      let sh = 0;
      if (mode === "current") sh = pos.get(t)?.shares ?? 0;
      else {
        while (next < mine.length && mine[next].date <= d) { const x = mine[next++]; run += x.side === "buy" ? x.shares : -x.shares; }
        sh = run;
      }
      col.sh[i] = sh;
      const rate = cur === base ? 1 : fx![i];
      if (px[i] == null || rate == null) { if (sh > EPS) { ok[i] = false; gap[i] = true; } return; }
      values[i] += sh * px[i]! * rate;
      val[i] = sh * px[i]! * rate;
    });
  }
  if (mode === "current") {
    const { line, scale, first: f0, ...ch } = chained(dates, vals);
    const out: History = { base_currency: base, mode, ...ch, missing: missing.sort() };
    if (!line || f0 == null) return { out, frame: null };
    return { out, frame: toFrame(dates.slice(f0), f0, line, cols, scale ?? null) };
  }
  const first = Math.max(0, ok.indexOf(true));        // no such day: keep them all (as the PC does)
  const ret = twr(values.slice(first), [...cols.values()].map((c) => ({ px: c.px.slice(first), fx: c.fx.slice(first), sh: c.sh.slice(first) })));
  const points = dates.slice(first).map((date, k) => ({ date, value: values[first + k], ret: ret[k] }));
  // Which holdings made the chart start late (same rule as the PC): held, with no price the day before the start.
  const late = first > 0 && (Date.parse(dates[first]) - Date.parse(dates[0])) / 864e5 > 7;
  const started_by = late ? [...gaps].filter(([, g]) => g[first - 1]).map(([t]) => t).sort() : [];
  return { out: { base_currency: base, mode, points: thin(points), started_by, missing: missing.sort() },
           frame: toFrame(dates.slice(first), first, values.slice(first), cols, null, txs, args.start, args.whole) };
}

export type DividendRow = { ticker: string; currency: string; year: string; amount: number; payments: number };
export type DividendYear = { year: string; total: number; complete: boolean };
export const DIVIDEND_NOTE = (base: string) => "Estimated from your trades: the shares you held the day before each ex-dividend date times the dividend per "
  + `share, before tax and fees. Totals are in ${base} at today's exchange rates.`;

/** Dividend income per holding and year, estimated from the trades (today's share units) and each stock's dividends per
 *  share ([ex-date, amount], in its currency): shares held at the end of the day before the ex-date. Each year's total is
 *  in `base` at today's rates (`rates`: currency -> its price in base); a currency without a rate is left out of the
 *  total and the year is marked incomplete. The PC's dividend_income, line by line (dividends.test.ts mirrors its tests). */
export function dividendIncome(txs: Tx[], divs: Record<string, [string, [string, number][]]>, rates: Record<string, number | null>,
                               base: string, today: string): { base_currency: string; years: DividendYear[]; rows: DividendRow[]; note: string } {
  const by = new Map<string, Tx[]>();
  for (const r of txs) by.set(r.ticker, [...(by.get(r.ticker) ?? []), r]);
  const rows = new Map<string, DividendRow>();
  for (const tk of Object.keys(divs).sort()) {
    const [cur, pays] = divs[tk];
    const trades = [...(by.get(tk) ?? [])].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    for (const [day, amount] of [...pays].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]))) {
      if (day > today || !trades.length || trades[0].date >= day) continue;
      let held = 0;
      for (const r of trades) if (r.date < day) held += r.side === "buy" ? r.shares : -r.shares;
      if (held <= EPS) continue;
      const key = `${day.slice(0, 4)}|${tk}`;
      const row = rows.get(key) ?? { ticker: tk, currency: cur, year: day.slice(0, 4), amount: 0, payments: 0 };
      rows.set(key, row);
      row.amount += held * amount;
      row.payments += 1;
    }
  }
  const years = new Map<string, DividendYear>();
  for (const row of rows.values()) {
    const y = years.get(row.year) ?? { year: row.year, total: 0, complete: true };
    years.set(row.year, y);
    const rate = row.currency === base ? 1 : rates[row.currency];
    if (rate == null) y.complete = false;
    else y.total += row.amount * rate;
  }
  return { base_currency: base, years: [...years.values()].sort((a, b) => (a.year < b.year ? 1 : -1)),
    rows: [...rows.values()].sort((a, b) => Number(b.year) - Number(a.year) || b.amount - a.amount || (a.ticker < b.ticker ? -1 : 1)),
    note: DIVIDEND_NOTE(base) };
}

/** Your return since the line's first day, time-weighted (the PC's _twr, same numbers): each day's change of what was held
 *  the day before, chained. Your own buys and sells move the value but not this; a day after holding nothing is no change.
 *  Prices and exchange rates only (no fees, no dividends). */
export function twr(line: number[], cols: { px: (number | null)[]; fx: (number | null)[]; sh: number[] }[]): number[] {
  const n = line.length, held = new Array<number>(n).fill(0);
  for (const c of cols) {
    for (let i = 1; i < n; i++) {
      const v = c.sh[i - 1] * (c.px[i] ?? NaN) * (c.fx[i] ?? NaN);
      if (Number.isFinite(v)) held[i] += v;
    }
  }
  const out = new Array<number>(n);
  let g = 1;
  for (let i = 0; i < n; i++) {
    if (i > 0 && line[i - 1] > EPS && Number.isFinite(line[i - 1])) g *= held[i] / line[i - 1];
    out[i] = g - 1;
  }
  return out;
}

// ---- what moved the portfolio: same math as attribute / explain / line_parts in backend/invest/portfolio.py
/** A trade inside the range: [day, shares (+ buy / - sell), price, fee]. */
export type FrameTrade = [day: number, shares: number, price: number, fee: number];
export type FrameCol = { px: (number | null)[]; fx: (number | null)[]; sh: number[]; tr: FrameTrade[]; cur: string; fx_known: boolean };
export type Frame = { dates: (string | null)[]; cols: Record<string, FrameCol>; line: number[]; scale: number[] | null; from_empty: boolean; missing: string[] };
export type Parts = Record<string, { price: number[]; fx: number[]; flow: number[] }>;

/** The line's days (from `first` on), for `attribute`. With `txs` (actual holdings): the trades after the first day are
 *  flows, placed on the first shown day on or after their date. When nothing was held before `start`, the line starts
 *  from nothing and the trades up to its first day are flows too. A holding typed without a date ("I own N at X") carries
 *  the day it was typed, which is not the day it was bought: it comes in at that day's close, so its whole past gain is
 *  not shown as that week's (`whole`: it is, from the price paid). */
function toFrame(dates: string[], first: number, line: number[], cols: Map<string, { px: (number | null)[]; fx: (number | null)[]; sh: number[]; cur: string }>,
                 scale: number[] | null, txs?: Tx[], start?: string, whole = false): Frame {
  const out: Record<string, FrameCol> = {};
  let heldBefore = false;
  for (const [t, c] of cols) {
    const tr: FrameTrade[] = [];
    for (const r of txs ?? []) {
      if (r.ticker !== t) continue;
      const q = r.side === "buy" ? r.shares : -r.shares;
      if (start != null && r.date < start) heldBefore = true;
      const i = r.date <= dates[0] ? 0 : dates.findIndex((d) => d >= r.date);
      if (i < 0) continue;
      const close = !whole && (r.source || "trade") !== "trade" && r.date === asOf(r) ? c.px[first + i] : null;
      tr.push(close != null ? [i, q, close, 0] : [i, q, r.price, r.fee]);
    }
    out[t] = { px: c.px.slice(first), fx: c.fx.slice(first), sh: c.sh.slice(first), tr, cur: c.cur, fx_known: true };
  }
  const fromEmpty = txs != null && !heldBefore;
  for (const c of Object.values(out)) c.tr = c.tr.filter((r) => r[0] > 0 || fromEmpty);   // up to the first day: the starting value
  return { dates, cols: out, line, scale, from_empty: fromEmpty, missing: [] };
}

/** Each holding's part of the portfolio's value change, day by day, in the base currency. Shares held from one day to
 *  the next earn the price move at the old rate (price effect) and the rate move on the new price (currency effect).
 *  A trade is money in or out (a flow), not a gain: shares bought at p that close at P that day gained shares x (P - p),
 *  less the fee. So each day: value change = price + currency + flow, exactly. Returns running totals per holding. */
export function attribute(cols: Record<string, FrameCol>, n: number, scale: number[] | null = null, fromEmpty = false): Parts {
  const out: Parts = {};
  for (const [t, c] of Object.entries(cols)) {
    const { px, fx, sh } = c;
    const byDay = new Map<number, [number, number, number][]>();
    for (const [d, q, p, f] of c.tr) { if (!byDay.has(d)) byDay.set(d, []); byDay.get(d)!.push([q, p, f]); }
    let cp = 0, cf = 0, cw = 0;
    const rp: number[] = [], rf: number[] = [], rw: number[] = [];
    for (let i = 0; i < n; i++) {
      if (i > 0) {
        const s0 = sh[i - 1];
        if (s0 > EPS && px[i - 1] != null && fx[i - 1] != null && px[i] != null && fx[i] != null) {
          const k = scale ? scale[i] : 1;
          cp += k * s0 * (px[i]! - px[i - 1]!) * fx[i - 1]!;
          cf += k * s0 * px[i]! * (fx[i]! - fx[i - 1]!);
        }
      }
      if ((i > 0 || fromEmpty) && px[i] != null && fx[i] != null) {
        for (const [q, p, f] of byDay.get(i) ?? []) {
          const flow = (q * p + f) * fx[i]!;
          cw += flow;
          cp += q * px[i]! * fx[i]! - flow;
        }
      }
      rp.push(cp); rf.push(cf); rw.push(cw);
    }
    out[t] = { price: rp, fx: rf, flow: rw };
  }
  return out;
}

/** Do the parts add up to the line's change from its start to day i? */
function addsUp(parts: Parts, line: number[], fromEmpty: boolean, i: number): boolean {
  const got = Object.values(parts).reduce((a, p) => a + p.price[i] + p.fx[i] + p.flow[i], 0);
  const want = line[i] - (fromEmpty ? 0 : line[0]);
  return Math.abs(got - want) <= 0.01 + 1e-9 * Math.max(Math.abs(line[i]), Math.abs(line[0]));
}

const cents = (v: number) => Math.round(v * 100) / 100 || 0;

/** What moved the history line, per holding: running totals since the first point (price + currency effect), plus the
 *  money put in or taken out by trades, one per point (thinned like the points). null when they do not add up. */
export function lineParts(frame: Frame): HistoryParts | null {
  const n = frame.dates.length;
  const parts = attribute(frame.cols, n, frame.scale, frame.from_empty);
  if (!n || !addsUp(parts, frame.line, frame.from_empty, n - 1)) return null;
  let keep = frame.line.map((v, i) => (Number.isFinite(v) ? i : -1)).filter((i) => i >= 0);
  keep = thinIdx(keep.length).map((i) => keep[i]);
  const tickers = Object.keys(parts).sort();
  return {
    tickers,
    gain: tickers.map((t) => keep.map((i) => cents(parts[t].price[i] + parts[t].fx[i]))),
    flow: keep.map((i) => cents(tickers.reduce((a, t) => a + parts[t].flow[i], 0))),
  };
}

/** The attribution of a frame: per holding its gain (price + currency effect) and flows over the whole range, ranked by
 *  size. `pct` is the gain on what was at work (the starting value plus money put in). No rows when it does not add up. */
export function explain(frame: Frame | null, base: string): Attribution {
  const empty: Attribution = { base_currency: base, from: null, to: null, start_value: null, end_value: null, flows: null,
    gain: null, pct: null, exact: false, rows: [], missing: frame?.missing ?? [] };
  if (!frame || frame.dates.length < 2 || !Object.keys(frame.cols).length) return empty;
  const n = frame.dates.length;
  const parts = attribute(frame.cols, n, frame.scale, frame.from_empty);
  if (!addsUp(parts, frame.line, frame.from_empty, n - 1)) return empty;
  const rows: Attribution["rows"] = [];
  let atWork = 0;
  for (const [t, c] of Object.entries(frame.cols)) {
    const p = parts[t];
    const startV = frame.from_empty ? 0 : c.sh[0] * (c.px[0] ?? 0) * (c.fx[0] ?? 0);
    const putIn = c.tr.reduce((a, [d, q, pr, f]) => (c.fx[d] != null ? a + Math.max(0, (q * pr + f) * c.fx[d]!) : a), 0);
    atWork += startV + putIn;
    const gain = p.price[n - 1] + p.fx[n - 1];
    if (Math.abs(gain) < 0.005 && Math.abs(p.flow[n - 1]) < 0.005) continue;
    rows.push({ ticker: t, currency: c.cur, gain, price: p.price[n - 1], fx: c.cur !== base && c.fx_known ? p.fx[n - 1] : null,
                flow: p.flow[n - 1], pct: startV + putIn > EPS ? gain / (startV + putIn) : null });
  }
  rows.sort((a, b) => Math.abs(b.gain) - Math.abs(a.gain) || (a.ticker < b.ticker ? -1 : a.ticker > b.ticker ? 1 : 0));
  const startValue = frame.from_empty ? 0 : frame.line[0];
  const gain = rows.reduce((a, r) => a + r.gain, 0);
  const flows = rows.reduce((a, r) => a + r.flow, 0);
  return { ...empty, from: frame.dates[0], to: frame.dates[n - 1], start_value: startValue, end_value: frame.line[n - 1], flows, gain,
           pct: atWork > EPS ? gain / atWork : null, exact: true, rows };
}

/** Since the last close: two "days", each holding's previous close and its live price (the dashboard's Today), with
 *  today's trades as flows (same as Portfolio._live_frame). `fxQuote(cur)`: the currency's rate to base, now and at the
 *  last close. */
export function liveFrame(args: { txs: Tx[]; today: string; base: string; quotes: Record<string, QuoteLike>;
                                  fxQuote: (cur: string) => { price: number; prev_close: number | null } | null }): Frame | null {
  const { txs, today, base, quotes, fxQuote } = args;
  const before = buildPositions(txs.filter((t) => heldBefore(t, ...sessionOf(quotes[t.ticker], today))));
  const trades = new Map<string, Tx[]>();
  for (const r of txs) if (!heldBefore(r, ...sessionOf(quotes[r.ticker], today))) { if (!trades.has(r.ticker)) trades.set(r.ticker, []); trades.get(r.ticker)!.push(r); }
  const tickers = [...new Set([...[...before].filter(([, p]) => p.shares > EPS).map(([t]) => t), ...trades.keys()])].sort();
  if (!tickers.length) return null;
  const cols: Record<string, FrameCol> = {};
  const missing: string[] = [];
  for (const t of tickers) {
    const q = quotes[t];
    const f = !q || q.currency === base ? null : fxQuote(q.currency);
    if (!q || q.price == null || !q.prev_close || (q.currency !== base && (f == null || f.price == null))) { missing.push(t); continue; }
    // The rate at the last close: the pair's own previous close (none known: no currency effect is shown).
    const x1 = q.currency === base ? 1 : f!.price;
    const x0 = q.currency === base ? 1 : (f!.prev_close || null);
    const s0 = before.get(t)?.shares ?? 0;
    const tr: FrameTrade[] = (trades.get(t) ?? []).map((r) => [1, r.side === "buy" ? r.shares : -r.shares, r.price, r.fee]);
    cols[t] = { px: [q.prev_close, q.price], fx: [x0 ?? x1, x1], sh: [s0, s0 + tr.reduce((a, x) => a + x[1], 0)], tr, cur: q.currency, fx_known: x0 != null };
  }
  const line = [0, 1].map((i) => Object.values(cols).reduce((a, c) => a + c.sh[i] * c.px[i]! * c.fx[i]!, 0));
  return { dates: [null, today], cols, line, scale: null, from_empty: false, missing };
}
