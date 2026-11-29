// Offline mode (phone): the last good portfolio and watchlist are kept beside the portfolio data (the same private
// app storage, so the same no-backup rules apply), and shown when the network or the data source is gone, under
// an "As of 10:42 · offline" bar. A cached price is never shown as live: the market line, the pre-market and
// after-hours parts and the error notes are left out, and the bar stays until a fresh price arrives.
import type { Snapshot, WatchItem } from "./api";
import { store } from "./local/storage";

const K = { snap: "pi.cache.snapshot", watch: "pi.cache.watchlist" };
export type Cached<T> = { at: number; data: T };              // at: seconds, when the data was saved

/** Every saved holding came back without a fresh price (nothing was reachable). */
export function pricesDead(s: Snapshot): boolean {
  const total = s.holdings.length + s.missing_quotes.length;
  if (total === 0) return false;
  const errs = s.price_errors ?? {};
  return s.holdings.every((h) => h.ticker in errs);
}

/** The same holdings (and share counts where both know them): a cached snapshot may stand in for this one. */
export function sameHoldings(fresh: Snapshot, cached: Snapshot): boolean {
  const tickers = (s: Snapshot) => [...s.holdings.map((h) => h.ticker), ...s.missing_quotes].sort().join(",");
  if (tickers(fresh) !== tickers(cached)) return false;
  const shares = new Map(cached.holdings.map((h) => [h.ticker, h.shares]));
  return fresh.holdings.every((h) => !shares.has(h.ticker) || Math.abs(shares.get(h.ticker)! - h.shares) < 1e-9);
}

/** A cached snapshot as shown offline: its numbers, without anything that would read as live. */
export function offlineView(s: Snapshot): Snapshot {
  return {
    ...s, market: undefined, ext_change: null, ext_session: null, price_errors: undefined,
    holdings: s.holdings.map((h) => ({ ...h, ext_session: null, ext_price: null, ext_change_pct: null, ext_change: null, ext_time: null })),
  };
}

/** A fetch that never reached anyone (no network, server down), as opposed to an answer with an error. */
export function isNetworkError(e: unknown): boolean {
  return e instanceof TypeError || /failed to fetch|network|load failed|can't reach/i.test(String((e as Error)?.message ?? e));
}

const now = () => Date.now() / 1000;
export async function saveSnap(s: Snapshot) { if (!pricesDead(s)) await store.setJson(K.snap, { at: now(), data: s }); }
export const loadSnap = () => store.getJson<Cached<Snapshot> | null>(K.snap, null);
export async function saveWatch(w: WatchItem[]) { if (!w.length || w.some((x) => x.quote)) await store.setJson(K.watch, { at: now(), data: w }); }
export const loadWatch = () => store.getJson<Cached<WatchItem[]> | null>(K.watch, null);
export async function clearCache() { await store.remove(K.snap); await store.remove(K.watch); }

/** "As of 10:42 · offline" (a weekday too when it is not from today). */
export function asOfText(at: number, online: boolean, today = new Date()): string {
  const d = new Date(at * 1000);
  const t = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const day = d.toDateString() === today.toDateString() ? "" : `${d.toLocaleDateString(undefined, { weekday: "short" })} `;
  return `As of ${day}${t} · ${online ? "can't reach prices" : "offline"}`;
}
