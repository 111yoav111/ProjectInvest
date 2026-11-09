// Yahoo Finance public data for the phone build: the same source the PC app
// uses (via yfinance), called with plain requests from the phone.
// Only tickers you hold or watch are ever requested.
import { getJson, pool } from "./http";

export type Quote = { ticker: string; price: number; prev_close: number | null; currency: string; change_pct: number | null; fetched_at: number };
export type Meta = { ticker: string; name: string; kind: string; currency: string; exchange: string | null; sector: string | null; industry: string | null; country: string | null };
export type Hit = { ticker: string; name: string | null; exchange: string | null; kind: string; sector?: string | null; industry?: string | null };

const CHART = "https://query1.finance.yahoo.com/v8/finance/chart/";
const SEARCH = "https://query2.finance.yahoo.com/v1/finance/search";
const HEADERS = { Accept: "application/json" };

// Exchanges quoting in minor units (agorot, pence, cents) -> major unit.
export const MINOR: Record<string, [string, number]> = { ILA: ["ILS", 100], GBp: ["GBP", 100], GBX: ["GBP", 100], ZAc: ["ZAR", 100] };
export const KIND: Record<string, string> = { EQUITY: "stock", ETF: "etf", CRYPTOCURRENCY: "crypto", MUTUALFUND: "fund", INDEX: "index", CURRENCY: "fx", FUTURE: "future" };

export function normCurrency(cur: string | undefined, v: number | null): [string, number | null] {
  const c = cur || "USD";
  if (MINOR[c]) return [MINOR[c][0], v == null ? null : v / MINOR[c][1]];
  return [c.toUpperCase(), v];
}

type ChartResp = {
  chart: {
    result: {
      meta: {
        symbol: string; currency?: string; regularMarketPrice?: number; regularMarketTime?: number; gmtoffset?: number;
        chartPreviousClose?: number; previousClose?: number; instrumentType?: string; longName?: string; shortName?: string;
        exchangeName?: string; fullExchangeName?: string;
      };
      timestamp?: number[];
      indicators: { quote: { close: (number | null)[] }[]; adjclose?: { adjclose: (number | null)[] }[] };
    }[] | null;
    error: { description?: string } | null;
  };
};

async function chart(ticker: string, params: string) {
  const r = await getJson<ChartResp>(`${CHART}${encodeURIComponent(ticker)}?${params}`, HEADERS);
  const res = r?.chart?.result?.[0];
  if (!res) throw new Error(r?.chart?.error?.description || `No data for ${ticker}`);
  return res;
}

/** Previous close = last daily close on a day BEFORE the current trading day. */
export function previousClose(timestamps: number[], closes: (number | null)[], marketTime: number, gmtoffset = 0): number | null {
  const day = (t: number) => Math.floor((t + gmtoffset) / 86400);
  const today = day(marketTime);
  for (let i = timestamps.length - 1; i >= 0; i--) {
    const c = closes[i];
    if (c != null && day(timestamps[i]) < today) return c;
  }
  return null;
}

export function parseQuote(ticker: string, res: Awaited<ReturnType<typeof chart>>): { quote: Quote; meta: Meta } {
  const m = res.meta;
  const closes = res.indicators?.quote?.[0]?.close ?? [];
  const ts = res.timestamp ?? [];
  const rawPrice = m.regularMarketPrice ?? [...closes].reverse().find((c) => c != null) ?? null;
  if (rawPrice == null) throw new Error(`No price for ${ticker}`);
  const rawPrev = previousClose(ts, closes, m.regularMarketTime ?? ts[ts.length - 1] ?? 0, m.gmtoffset ?? 0) ?? m.previousClose ?? null;
  const [cur, price] = normCurrency(m.currency, rawPrice);
  const [, prev] = normCurrency(m.currency, rawPrev);
  const kind = KIND[m.instrumentType ?? ""] ?? "other";
  return {
    quote: { ticker, price: price!, prev_close: prev, currency: cur, fetched_at: Date.now() / 1000,
             change_pct: prev ? price! / prev - 1 : null },
    meta: { ticker, name: m.longName || m.shortName || ticker, kind, currency: cur, exchange: m.fullExchangeName || m.exchangeName || null,
            sector: kind === "crypto" ? "Crypto" : kind === "etf" ? "ETF" : null, industry: null, country: null },
  };
}

export async function quoteWithMeta(ticker: string) {
  return parseQuote(ticker, await chart(ticker, "range=5d&interval=1d"));
}

/** Quotes for many tickers (4 at a time). Failed tickers are simply missing. */
export async function quotes(tickers: string[]): Promise<Record<string, Quote>> {
  const res = await pool(tickers, 4, async (t) => { try { return (await quoteWithMeta(t)).quote; } catch { return null; } });
  const out: Record<string, Quote> = {};
  res.forEach((q) => { if (q) out[q.ticker] = q; });
  return out;
}

/** Daily closes (major currency units) since `start` (YYYY-MM-DD). */
export async function history(ticker: string, start: string): Promise<Map<string, number>> {
  const p1 = Math.floor(new Date(start + "T00:00:00Z").getTime() / 1000);
  const p2 = Math.floor(Date.now() / 1000) + 86400;
  const res = await chart(ticker, `period1=${p1}&period2=${p2}&interval=1d`);
  const closes = res.indicators?.quote?.[0]?.close ?? [];
  const off = res.meta.gmtoffset ?? 0;
  const out = new Map<string, number>();
  (res.timestamp ?? []).forEach((t, i) => {
    const c = closes[i];
    if (c == null) return;
    const [, v] = normCurrency(res.meta.currency, c);
    out.set(new Date((t + off) * 1000).toISOString().slice(0, 10), v!);
  });
  return out;
}

type SearchResp = { quotes?: { symbol?: string; shortname?: string; longname?: string; exchDisp?: string; exchange?: string; quoteType?: string; sector?: string; industry?: string; sectorDisp?: string; industryDisp?: string }[] };

export async function search(q: string): Promise<Hit[]> {
  const r = await getJson<SearchResp>(`${SEARCH}?q=${encodeURIComponent(q)}&quotesCount=8&newsCount=0`, HEADERS);
  return (r.quotes ?? []).filter((x) => x.symbol).map((x) => ({
    ticker: x.symbol!, name: x.shortname || x.longname || null, exchange: x.exchDisp || x.exchange || null,
    kind: KIND[x.quoteType ?? ""] ?? "other", sector: x.sectorDisp || x.sector || null, industry: x.industryDisp || x.industry || null,
  }));
}

export const fxTicker = (from: string, to: string) => `${from}${to}=X`;
