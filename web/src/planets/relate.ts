// Planets (PC): what a link between two stocks (or two sectors) means. Pure functions (relate.test.ts).
// The link itself comes from the server (planets.links: daily moves beyond the planet's average, one year). Here, from the
// planet's last 6 months of closes: both price lines, how often their extra moves went the same way (against the 50% a coin
// would give), the days they moved together most (to look up in the news), and the most likely reason in plain words.
import type { Member, Series } from "./data";

export type Group = { name: string; members: { t: string; w: number }[] };
export type SharedDay = { d: string; a: number; b: number };
export type Relation = {
  days: number; same: number; share: number | null;        // days with both, days the extra moves had one sign, their share
  lines: { d: string; a: number | null; b: number | null }[]; // both rebased to 0% at the window start (cap-weighted for a sector)
  ret: { a: number | null; b: number | null };
  top: SharedDay[];                                         // the strongest days they moved the same way beyond the planet
};

/** Each day's log return from the stock's own last close, so a move over a day its exchange was shut is kept
 *  (as the server's planets.log_returns). */
function logRet(cs: (number | null)[]): (number | null)[] {
  let prev: number | null = null;
  return cs.map((v) => {
    if (v == null || !(v > 0)) return null;
    const r = prev != null ? Math.log(v / prev) : null;
    prev = v;
    return r;
  });
}

/** The planet's average daily move (each stock alike), the yardstick for "beyond the market". */
export function planetMove(series: Series, tickers: string[]): (number | null)[] {
  const rs = tickers.filter((t) => series.c[t]).map((t) => logRet(series.c[t]));
  return series.dates.map((_, i) => {
    const xs = rs.map((r) => r[i]).filter((x): x is number => x != null);
    return xs.length >= Math.min(3, rs.length) && xs.length ? xs.reduce((a, x) => a + x, 0) / xs.length : null;
  });
}

function groupLines(series: Series, g: Group, market: (number | null)[]) {
  const ms = g.members.filter((m) => series.c[m.t]);
  const rel = (cs: (number | null)[], k: number) => { const f = cs.find((v) => v != null); return f && cs[k] != null ? cs[k]! / f - 1 : null; };
  const rets = ms.map((m) => logRet(series.c[m.t]));
  const tot = ms.reduce((a, m) => a + m.w, 0);
  const index: (number | null)[] = [], extra: (number | null)[] = [];
  series.dates.forEach((_, k) => {
    let acc = 0, w = 0, ex = 0, we = 0;
    ms.forEach((m, j) => {
      const r = rel(series.c[m.t], k);
      if (r != null) { acc += r * m.w; w += m.w; }
      const x = rets[j][k];
      if (x != null && market[k] != null) { ex += (x - market[k]!) * m.w; we += m.w; }
    });
    index.push(w > tot * 0.5 ? acc / w : null);
    extra.push(we > tot * 0.5 ? ex / we : null);
  });
  return { index, extra };
}

/** Two groups (a stock is a group of one) over the planet's window. */
export function relation(series: Series, a: Group, b: Group, all: string[]): Relation {
  const market = planetMove(series, all);
  const A = groupLines(series, a, market), B = groupLines(series, b, market);
  let days = 0, same = 0;
  const shared: SharedDay[] = [];
  series.dates.forEach((d, i) => {
    const x = A.extra[i], y = B.extra[i];
    if (x == null || y == null || (x === 0 && y === 0)) return;
    days++;
    if (Math.sign(x) === Math.sign(y)) { same++; shared.push({ d, a: (Math.exp(x) - 1) * 100, b: (Math.exp(y) - 1) * 100 }); }
  });
  const pct = (v: number | null) => (v == null ? null : +(v * 100).toFixed(2));
  const last = (xs: (number | null)[]) => [...xs].reverse().find((v) => v != null) ?? null;
  return {
    days, same, share: days ? same / days : null,
    lines: series.dates.map((d, i) => ({ d, a: pct(A.index[i]), b: pct(B.index[i]) })),
    ret: { a: pct(last(A.index)), b: pct(last(B.index)) },
    top: shared.sort((p, q) => Math.min(Math.abs(q.a), Math.abs(q.b)) - Math.min(Math.abs(p.a), Math.abs(p.b)))
      .slice(0, 3).map((s) => ({ ...s, a: +s.a.toFixed(1), b: +s.b.toFixed(1) })),
  };
}

/** What moves each sector, in a few words (the usual drivers named by sector research; a guide, not a finding). */
export const DRIVERS: Record<string, string> = {
  Technology: "chip and cloud spending, AI demand, interest rates",
  "Communication Services": "the ad market, subscriber growth, regulation",
  "Consumer Cyclical": "household spending, jobs, interest rates on loans",
  "Consumer Defensive": "input costs (crops, packaging), prices they can pass on, investors seeking safety",
  Healthcare: "drug pricing policy, trial results, patent expiries",
  "Financial Services": "interest rates, credit quality, deal and trading activity",
  Industrials: "the economic cycle, orders and backlogs, defense and infrastructure budgets",
  Energy: "oil and gas prices, OPEC decisions, refining margins",
  Utilities: "interest rates (they borrow a lot and pay dividends), power demand, regulation",
  "Real Estate": "interest rates, rents and occupancy",
  "Basic Materials": "commodity prices (metals, chemicals), China's demand, the dollar",
};
export const drivers = (s: string) => DRIVERS[s] ?? "their own industry news";
const firstWord = (n: string) => n.toLowerCase().replace(/[^a-z0-9 ]/g, "").split(" ")[0];

/** The most likely reason two stocks move together, in one or two plain sentences. */
export function stockReason(a: Member, b: Member): string {
  if (firstWord(a.n) && firstWord(a.n) === firstWord(b.n) && a.s === b.s)
    return `Two share classes of the same company (${a.n.split(/[ (]/)[0]}): one business, so they move as one.`;
  if (a.s === b.s) return `Both are ${a.s}: the same things move them (${drivers(a.s)}), and news about one often says something about the other's business.`;
  return `Different sectors (${a.s}, ${b.s}): the link is usually a shared customer or supplier, the same theme, or both reacting to the same news. The days below show when it happened.`;
}

export function sectorReason(): string {
  return "Investors often trade them as one bet on the economy, rates or costs, so on some days both beat or trail the market together.";
}

/** What it means for the user, in one sentence. */
export function meaning(r: number, ownA: boolean, ownB: boolean, a: string, b: string): string {
  const close = r >= 0.6;
  if (ownA && ownB) return `You own both: ${close ? "together they act more like one bigger bet than two" : "they add less spread than two unrelated stocks"}.`;
  if (ownA || ownB) return `You own ${ownA ? a : b}: ${ownA ? b : a} would add ${close ? "little" : "some, but not much,"} spread; news on one is worth a look for the other.`;
  return `${close ? "Owning both is close to one bigger bet" : "Owning both spreads risk less than two unrelated stocks"}; news on one is worth a look for the other.`;
}

/** A sector as a group: its stocks weighted by market cap (those without a cap count as the smallest). */
export function sectorGroup(name: string, members: Member[]): Group {
  const ms = members.filter((m) => m.s === name);
  const small = Math.min(...ms.map((m) => m.cap ?? Infinity).filter(Number.isFinite), 1e9);
  return { name, members: ms.map((m) => ({ t: m.t, w: m.cap && m.cap > 0 ? m.cap : small })) };
}

/** The stocks that tie two sectors: links that cross between them, strongest first. */
export const bridges = (links: [string, string, number][], by: Map<string, Member>, a: string, b: string, n = 3) =>
  links.filter(([x, y]) => { const sx = by.get(x)?.s, sy = by.get(y)?.s; return (sx === a && sy === b) || (sx === b && sy === a); })
    .sort((p, q) => q[2] - p[2]).slice(0, n);
