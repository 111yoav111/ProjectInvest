// What moved a stretch of the history line: the holdings' parts between two points (see HistoryParts in api.ts).
import type { History } from "./api";

export type Move = { ticker: string; gain: number };

/** Each holding's gain from point a to point b, biggest first, or null when the parts do not add up to the line's
 *  change over that stretch (then nothing is shown: never a guess). Parts are rounded to cents, hence the tolerance. */
export function periodMoves(h: History | null | undefined, a: number, b: number): Move[] | null {
  const p = h?.parts, pts = h?.points;
  if (!p || !pts || a < 0 || b >= pts.length || a >= b || p.flow.length !== pts.length) return null;
  const moves = p.tickers.map((ticker, k) => ({ ticker, gain: p.gain[k][b] - p.gain[k][a] }));
  const got = moves.reduce((s, m) => s + m.gain, 0) + p.flow[b] - p.flow[a];
  const want = pts[b].value - pts[a].value;
  if (Math.abs(got - want) > 0.01 * (p.tickers.length + 2) + 1e-7 * Math.max(Math.abs(pts[a].value), Math.abs(pts[b].value))) return null;
  return moves.filter((m) => Math.abs(m.gain) >= 0.005).sort((x, y) => Math.abs(y.gain) - Math.abs(x.gain) || (x.ticker < y.ticker ? -1 : 1));
}
