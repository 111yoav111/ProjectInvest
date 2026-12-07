// Planets (PC): the server's planet data (backend/invest/planets.py) and the user's saved planets.
import { getBackend } from "../api";
export type Part = { k: "analysts" | "trend" | "momentum" | "outlook" | "scan"; w: number; s: number; text: string; report?: number };
export type Member = {
  t: string; n: string; s: string; mk: string[]; cap: number | null; cur: string | null; chg: number | null;
  score: number | null; parts: Part[]; earn: string | null;
  pos?: number | null;                  // the user's holding (portfolio planets), in the portfolio's base currency
};
export type Series = { dates: string[]; c: Record<string, (number | null)[]> };
export type PlanetData = {
  state: "ready"; members: Member[]; links: [string, string, number][]; sector_links: [string, string, number][];
  series: Series | null; errors: string[]; truncated: boolean; as_of: number; refreshing?: boolean;
};
export type PlanetLoad = PlanetData | { state: "loading"; stage: string; progress: number } | { state: "error"; error: string };
export type Spec = { markets: string[]; tickers: string[]; portfolio: boolean; sectors: string[] };
export type Saved = { id: string; name: string; spec: Spec };
export type Market = { id: string; name: string; region: string };

/** Through the app's own server connection (its address and token), as every other page. */
function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const b = getBackend() as unknown as { req?: <R>(m: string, u: string, body?: unknown) => Promise<R> };
  if (!b.req) return Promise.reject(new Error("Planets need the PC server"));
  return b.req<T>(method, path, body);
}

export const planetApi = {
  markets: () => req<{ markets: Market[]; presets: string[] }>("GET", "/api/planets/markets"),
  saved: () => req<Saved[]>("GET", "/api/planets/saved"),
  save: (list: Saved[]) => req<Saved[]>("PUT", "/api/planets/saved", list),
  load: (spec: Spec) => req<PlanetLoad>("POST", "/api/planets/load", spec),
};

export const spec = (o: Partial<Spec>): Spec => ({ markets: [], tickers: [], portfolio: false, sectors: [], ...o });

/** The planets every user has: the two ready markets and the portfolio. */
export const BUILT_IN: Saved[] = [
  { id: "sp500", name: "S&P 500", spec: spec({ markets: ["sp500"] }) },
  { id: "ndx", name: "NASDAQ-100", spec: spec({ markets: ["ndx"] }) },
  { id: "portfolio", name: "My portfolio", spec: spec({ portfolio: true }) },
];

export const STAGE: Record<string, string> = {
  members: "Reading the member list", quotes: "Prices and ratings", history: "A year of prices", scores: "Scoring", done: "Drawing",
};

export const PART_NAME: Record<Part["k"], string> = { analysts: "Analysts", trend: "Trend", momentum: "Momentum", outlook: "Earnings outlook", scan: "Advisor scan" };

/** The strongest reasons a stock sits where it does: the checks pulling hardest its way, at most `n`. */
export function reasons(m: Member, n = 2): Part[] {
  if (m.score == null) return [];
  const dir = Math.sign(m.score) || 1;
  return [...m.parts].filter((p) => Math.sign(p.s) === dir).sort((a, b) => Math.abs(b.s * b.w) - Math.abs(a.s * a.w)).slice(0, n);
}

/** "bullish" / "leans bullish" / "neutral" ... from a score. */
export function lean(score: number | null): string {
  if (score == null) return "not enough data";
  const a = Math.abs(score);
  return a < 0.12 ? "neutral" : `${a < 0.4 ? "leans " : ""}${score > 0 ? "bullish" : "bearish"}`;
}

export const capText = (v: number | null) => v == null ? "" : v >= 1e12 ? `$${(v / 1e12).toFixed(1)}T` : v >= 1e9 ? `$${(v / 1e9).toFixed(v >= 1e11 ? 0 : 1)}B` : `$${Math.round(v / 1e6)}M`;

/** How closely two stocks' extra moves went together (r: a correlation, 1 = always in step), in words. */
export const together = (r: number) => (r >= 0.8 ? "almost in step" : r >= 0.6 ? "closely" : "often");
