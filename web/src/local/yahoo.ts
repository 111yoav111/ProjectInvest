// Yahoo Finance public data for the phone build: the same source the PC app
// uses (via yfinance), called with plain requests from the phone.
// Only tickers you hold or watch are ever requested.
import { usSession } from "./usCalendar";
import type { StockCalendar, SectorDetail, SectorMember, StockDetail, StockSeries, TimingView } from "../api";
import type { RawBars } from "./timing";
import SECTORS from "../sectors.json";
import { getRaw, getJson, HttpError, pool } from "./http";
import { spanDays } from "../format";

export type MarketState = "open" | "pre" | "post" | "night" | "closed" | "24h";
/** Extended-hours trade (pre-market, after hours or the night session), compared with the regular close. */
export type Ext = { session: "pre" | "post" | "night"; price: number; change_pct: number; time: number; source?: string; estimate?: boolean };

export { usSession };
/** A US listing: New York exchange clock, no exchange suffix (the PC's us_extended_eligible). */
const usListed = (ticker: string, m: ChartResult["meta"]) =>
  m.exchangeTimezoneName === "America/New_York" && !/[.=^]/.test(ticker) && !/-(USD|EUR|GBP)$/.test(ticker);
export type Quote = {
  ticker: string; price: number; prev_close: number | null; currency: string; change_pct: number | null; fetched_at: number;
  market_state?: MarketState; market_time?: number | null; ext?: Ext | null;
  session?: string | null; day_low?: number | null; day_high?: number | null;   // the session the price belongs to (exchange date) and its range
};
export type Meta = { ticker: string; name: string; kind: string; currency: string; exchange: string | null; sector: string | null; industry: string | null; country: string | null };
export type Hit = { ticker: string; name: string | null; exchange: string | null; kind: string; sector?: string | null; industry?: string | null };

// Yahoo serves the same API from two hosts; if one refuses or fails, try the other.
const HOSTS = ["https://query1.finance.yahoo.com", "https://query2.finance.yahoo.com"];
const HEADERS = { Accept: "application/json" };

// Exchanges quoting in minor units (agorot, pence, cents) -> major unit.
export const MINOR: Record<string, [string, number]> = { ILA: ["ILS", 100], GBp: ["GBP", 100], GBX: ["GBP", 100], ZAc: ["ZAR", 100] };
export const KIND: Record<string, string> = { EQUITY: "stock", ETF: "etf", CRYPTOCURRENCY: "crypto", MUTUALFUND: "fund", INDEX: "index", CURRENCY: "fx", FUTURE: "future" };

// Double checks: two readings of the same thing from Yahoo must agree before either is used. The PC's prices.unit_fix,
// confirm_quote and confirm_yield, line by line (tests pin both to the same samples).
const UNIT_LO = 80, UNIT_HI = 125;
/** v brought to ref's units when it is about 100x off it (agorot vs shekels, pence vs pounds); otherwise v as is. */
export function unitFix(v: number | null | undefined, ref: number | null | undefined): number | null {
  if (v == null) return null;
  if (!v || !ref || v <= 0 || ref <= 0) return v;
  const r = v / ref;
  return r >= UNIT_LO && r <= UNIT_HI ? v / 100 : 1 / r >= UNIT_LO && 1 / r <= UNIT_HI ? v * 100 : v;
}
/** A quote's price and previous close checked against each other; a third reading from the same answer (the latest
 *  bar, today's low) settles which one is 100x off. Without one, no previous close (no day change) rather than -99%. */
export function confirmQuote(price: number | null, prev: number | null, third: number | null | undefined): [number | null, number | null] {
  if (!price || !prev || unitFix(prev, price) === prev) return [price, prev];
  if (third && unitFix(third, price) === third) return [price, unitFix(prev, price)];
  if (third && unitFix(third, prev) === third) return [unitFix(price, prev), prev];
  return [price, null];
}
/** A dividend yield (percent) double-checked against the yearly dividend over the price (same units): kept when they
 *  agree within 1.5x, fixed when 100x off for a known reason, none at all when they disagree otherwise. */
export function confirmYield(yieldPct: number | null | undefined, rate: number | null | undefined, price: number | null | undefined): number | null {
  if (!rate || !price || rate <= 0 || price <= 0) return yieldPct ?? null;
  const implied = rate / price * 100;
  if (yieldPct == null || yieldPct <= 0) return implied;
  const near = (a: number, b: number) => a / b >= 1 / 1.5 && a / b <= 1.5;
  if (near(yieldPct, implied)) return yieldPct;
  if (near(yieldPct * 100, implied)) return yieldPct * 100;        // a fraction given as a percent
  if (near(yieldPct, implied * 100)) return yieldPct < 25 ? yieldPct : implied;   // a units mix-up on one side
  return null;
}

export function normCurrency(cur: string | undefined, v: number | null): [string, number | null] {
  const c = cur || "USD";
  if (MINOR[c]) return [MINOR[c][0], v == null ? null : v / MINOR[c][1]];
  return [c.toUpperCase(), v];
}

type Period = { start: number; end: number };
type ChartResp = {
  chart: {
    result: {
      meta: {
        symbol: string; currency?: string; regularMarketPrice?: number; regularMarketTime?: number; gmtoffset?: number; exchangeTimezoneName?: string;
        chartPreviousClose?: number; previousClose?: number; instrumentType?: string; longName?: string; shortName?: string;
        exchangeName?: string; fullExchangeName?: string; dataGranularity?: string;
        fiftyTwoWeekHigh?: number; fiftyTwoWeekLow?: number; regularMarketDayHigh?: number; regularMarketDayLow?: number;
        regularMarketVolume?: number;
        currentTradingPeriod?: { pre?: Period; regular?: Period; post?: Period };
        tradingPeriods?: { pre?: Period[][]; regular?: Period[][]; post?: Period[][] } | Period[][];
      };
      timestamp?: number[];
      events?: { splits?: Record<string, { date: number; numerator: number; denominator: number }>; dividends?: Record<string, { date: number; amount: number }> };
      indicators: { quote: { close: (number | null)[]; open?: (number | null)[]; high?: (number | null)[]; low?: (number | null)[] }[]; adjclose?: { adjclose: (number | null)[] }[] };
    }[] | null;
    error: { code?: string; description?: string } | null;
  };
};
type ChartResult = NonNullable<ChartResp["chart"]["result"]>[number];

/** The symbol does not exist (as opposed to: the data source is unreachable). */
export class NotFoundError extends Error {}

const retryable = (e: unknown) => !(e instanceof HttpError) || [0, 401, 403, 429].includes(e.status) || e.status >= 500;

async function chart(ticker: string, params: string): Promise<ChartResult> {
  let last: unknown;
  for (const host of HOSTS) {
    try {
      const r = await getJson<ChartResp>(`${host}/v8/finance/chart/${encodeURIComponent(ticker)}?${params}`, HEADERS);
      const res = r?.chart?.result?.[0];
      if (res) return res;
      throw new NotFoundError(notFoundMsg(ticker, r?.chart?.error?.description));
    } catch (e) {
      if (e instanceof NotFoundError) throw e;
      if (e instanceof HttpError && e.status === 404) {
        const d = (e.data as ChartResp | undefined)?.chart?.error?.description;
        throw new NotFoundError(notFoundMsg(ticker, d));
      }
      last = e;
      if (!retryable(e)) break;
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

const notFoundMsg = (t: string, why?: string) =>
  `"${t}" wasn't found${why ? ` (${why})` : ""}. Search by company name, or add the exchange suffix (London: VOD.L, Tel Aviv: .TA, crypto: BTC-USD).`;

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

/** Is the market open right now? Uses the exchange's own session times from Yahoo; a US listing outside them during
 *  21:00-04:00 New York is in the night session. */
export function marketState(m: ChartResult["meta"], kind: string, now: number, ticker = ""): MarketState {
  if (kind === "crypto") return "24h";
  const p = m.currentTradingPeriod;
  const inside = (x?: Period) => !!x && now >= x.start && now < x.end;
  if (inside(p?.regular)) return "open";
  if (inside(p?.pre)) return "pre";
  if (inside(p?.post)) return "post";
  return ticker && usListed(ticker, m) && usSession(now) === "night" ? "night" : "closed";
}

/** Regular session (start, end) of the last day in the response. */
function lastRegular(m: ChartResult["meta"]): Period | null {
  const tp = m.tradingPeriods;
  const reg = Array.isArray(tp) ? tp : tp?.regular;
  const lastDay = reg?.[reg.length - 1];
  return lastDay?.[0] ?? m.currentTradingPeriod?.regular ?? null;
}

export function parseQuote(ticker: string, res: ChartResult, now = Date.now() / 1000): { quote: Quote; meta: Meta } {
  const m = res.meta;
  const closes = res.indicators?.quote?.[0]?.close ?? [];
  const ts = res.timestamp ?? [];
  const kind = KIND[m.instrumentType ?? ""] ?? "other";
  const intraday = !!m.dataGranularity && m.dataGranularity !== "1d" && !m.dataGranularity.endsWith("d");
  const rawPrice = m.regularMarketPrice ?? [...closes].reverse().find((c) => c != null) ?? null;
  if (rawPrice == null) throw new NotFoundError(`No price available for ${ticker} right now.`);
  // Intraday (range=1d): Yahoo gives the previous session's close directly.
  // Daily bars: take the last close from a day before the current session.
  const rawPrev = intraday
    ? (m.previousClose ?? m.chartPreviousClose ?? null)
    : (previousClose(ts, closes, m.regularMarketTime ?? ts[ts.length - 1] ?? 0, m.gmtoffset ?? 0) ?? m.previousClose ?? null);
  const [cur, price0] = normCurrency(m.currency, rawPrice);
  const [, prev0] = normCurrency(m.currency, rawPrev);
  const lastBar = [...closes].reverse().find((c) => c != null) ?? null;
  const [price, prev] = confirmQuote(price0, prev0, normCurrency(m.currency, lastBar)[1] ?? normCurrency(m.currency, m.regularMarketDayLow ?? null)[1]);

  // Extended hours: the newest 5-minute bar outside the regular session.
  let ext: Ext | null = null;
  // As on the PC: US listings only, and none while the market is open (another exchange's late bar is no US after-hours trade).
  const abroad = /[.=^]/.test(ticker) || (!!m.exchangeTimezoneName && m.exchangeTimezoneName !== "America/New_York");
  const reg = intraday && !abroad && marketState(m, kind, now, ticker) !== "open" ? lastRegular(m) : null;
  if (reg && kind !== "crypto") {
    for (let i = ts.length - 1; i >= 0; i--) {
      const c = closes[i];
      if (c == null) continue;
      const outside = ts[i] >= reg.end ? "post" : ts[i] < reg.start ? "pre" : null;
      const us = outside && usListed(ticker, m) ? usSession(ts[i]) : null;
      const session = !outside ? null : us === "night" || us === "pre" || us === "post" ? us : outside;
      if (session) {
        const [, v] = normCurrency(m.currency, c);
        // A real trade outside regular hours: show it even when it equals the close (0.00%).
        if (v) ext = { session, price: v, change_pct: v / price! - 1, time: ts[i] };
      }
      break;              // only the newest bar matters
    }
  }
  return {
    quote: { ticker, price: price!, prev_close: prev, currency: cur, fetched_at: Date.now() / 1000,
             change_pct: prev ? price! / prev - 1 : null, market_state: marketState(m, kind, now, ticker),
             market_time: m.regularMarketTime ?? null, ext,
             session: m.regularMarketTime && m.gmtoffset != null ? new Date((m.regularMarketTime + m.gmtoffset) * 1000).toISOString().slice(0, 10) : null,
             day_low: normCurrency(m.currency, m.regularMarketDayLow ?? null)[1], day_high: normCurrency(m.currency, m.regularMarketDayHigh ?? null)[1] },
    meta: { ticker, name: m.longName || m.shortName || ticker, kind, currency: cur, exchange: m.fullExchangeName || m.exchangeName || null,
            sector: kind === "crypto" ? "Crypto" : kind === "etf" ? "ETF" : null, industry: null, country: null },
  };
}

/** One request per ticker: today's 5-minute bars incl. pre/after-market. Works the
 *  same when the market is closed (Yahoo returns the last session). */
export async function quoteWithMeta(ticker: string) {
  return parseQuote(ticker, await chart(ticker, "range=1d&interval=5m&includePrePost=true"));
}

/** Quotes for many tickers (4 at a time). Failures are returned per ticker, never hidden. */
export async function quotes(tickers: string[]): Promise<{ quotes: Record<string, Quote>; errors: Record<string, string> }> {
  const out: Record<string, Quote> = {};
  const errors: Record<string, string> = {};
  await pool(tickers, 4, async (t) => {
    try { out[t] = (await quoteWithMeta(t)).quote; } catch (e) { errors[t] = (e as Error).message; }
  });
  return { quotes: out, errors };
}

/** Yahoo's units mistakes, cleaned before anything is drawn or added up: the PC's prices.drop_bad_prints, line by line
 *  (tests pin both to the same sample). A jump of about 100x that jumps back by about 100x later is a units mix-up
 *  (shekels vs agorot): the run between is scaled back; a real 1-for-100 reverse split never jumps back and is left
 *  alone. Then a single close 4x above or below both neighbours, which agree within 1.5x, is dropped (null). */
export function dropBadPrints(xs: (number | null)[]): (number | null)[] {
  const idx: number[] = [];
  xs.forEach((x, i) => { if (x != null && Number.isFinite(x)) idx.push(i); });
  if (idx.length < 3) return xs.slice();
  const a = idx.map((i) => xs[i] as number);
  const [lo, hi] = [80, 125];
  for (let i = 1; i < a.length; i++) {
    const r = a[i - 1] > 0 && a[i] > 0 ? a[i] / a[i - 1] : 1;
    const k = lo <= r && r <= hi ? 100 : lo <= 1 / r && 1 / r <= hi ? 0.01 : null;
    if (k == null) continue;
    let back: number | null = null;
    for (let j = i + 1; j < Math.min(a.length, i + 1500); j++) {
      if (!(a[j - 1] > 0 && a[j] > 0)) continue;
      const q = k === 100 ? a[j - 1] / a[j] : a[j] / a[j - 1];
      if (lo <= q && q <= hi) { back = j; break; }
    }
    if (back != null) { for (let j = i; j < back; j++) a[j] = a[j] / k; i = back; }
  }
  const out = xs.slice();
  idx.forEach((orig, n) => { out[orig] = a[n]; });
  for (let n = 1; n < a.length - 1; n++) {
    const p = a[n - 1], x = a[n], q = a[n + 1];
    if (p <= 0 || x <= 0 || q <= 0 || Math.max(p, q) / Math.min(p, q) > 1.5) continue;
    if ((x > 4 * p && x > 4 * q) || (x * 4 < p && x * 4 < q)) out[idx[n]] = null;
  }
  return out;
}

/** Daily closes (major currency units) since `start` (YYYY-MM-DD). */
export async function history(ticker: string, start: string): Promise<Map<string, number>> {
  const p1 = Math.floor(new Date(start + "T00:00:00Z").getTime() / 1000);
  const p2 = Math.floor(Date.now() / 1000) + 86400;
  const res = await chart(ticker, `period1=${p1}&period2=${p2}&interval=1d&includePrePost=false`);
  const closes = dropBadPrints(res.indicators?.quote?.[0]?.close ?? []);
  // each bar's day by the exchange's time zone: by today's offset, a summer day of the currencies was one day early in winter
  const days = localClock(res.timestamp ?? [], res.meta.exchangeTimezoneName, res.meta.gmtoffset ?? 0).date;
  const out = new Map<string, number>();
  days.forEach((day, i) => {
    const c = closes[i];
    if (c == null) return;
    const [, v] = normCurrency(res.meta.currency, c);
    out.set(day, v!);
  });
  return out;
}

type SearchResp = {
  quotes?: { symbol?: string; shortname?: string; longname?: string; exchDisp?: string; exchange?: string; quoteType?: string; sector?: string; industry?: string; sectorDisp?: string; industryDisp?: string }[];
  news?: NewsItem[];
};
type NewsItem = { title?: string; publisher?: string; link?: string; providerPublishTime?: number; relatedTickers?: string[] };

const GENERIC = new Set(["the", "inc", "corp", "corporation", "company", "co", "ltd", "limited", "plc", "group", "holdings", "holding", "sa", "ag", "nv",
  "se", "class", "common", "stock", "shares", "ordinary", "trust", "fund", "etf", "usd", "international", "global", "industries", "technologies", "technology"]);

/** How much a headline is about this stock: 0 = not at all (dropped). Yahoo's search returns anything that
 *  matches the text typed, so a headline counts only if Yahoo tagged it with the ticker or it names the company.
 *  A headline tagged with many tickers (a market round-up) counts less than one tagged with just this one. */
export function newsRelevance(n: NewsItem, ticker: string, name: string): number {
  const base = ticker.split(/[.\-=]/)[0].toUpperCase();
  const tags = (n.relatedTickers ?? []).map((t) => t.toUpperCase());
  const tagged = tags.includes(ticker.toUpperCase()) || tags.some((t) => t.split(/[.\-=]/)[0] === base && base.length > 1);
  const title = (n.title ?? "").toLowerCase();
  const words = name.toLowerCase().replace(/[^a-z0-9& ]+/g, " ").split(/\s+/).filter((w) => w.length >= 3 && !GENERIC.has(w));
  const named = words.length > 0 && title.includes(words[0]) || (base.length >= 3 && new RegExp(`\\b${base.toLowerCase()}\\b`).test(title));
  return (tagged ? (tags.length <= 3 ? 3 : 1.5) : 0) + (named ? 3 : 0);
}

/** The headlines about this stock, most relevant first, then newest. */
export function pickNews(items: NewsItem[], ticker: string, name: string, limit = 8): NewsItem[] {
  const seen = new Set<string>();
  return items.filter((n) => n.title && n.link && /^https?:\/\//.test(n.link) && !seen.has(n.title) && !!seen.add(n.title))
    .map((n) => ({ n, r: newsRelevance(n, ticker, name) })).filter((x) => x.r > 0)
    .sort((a, b) => (Math.round(b.r) - Math.round(a.r)) || ((b.n.providerPublishTime ?? 0) - (a.n.providerPublishTime ?? 0)))
    .slice(0, limit).map((x) => x.n);
}

/** Stock splits as [date, ratio]: ["2024-06-10", 10] = each share became 10. */
export async function splits(ticker: string): Promise<[string, number][]> {
  const res = await chart(ticker, "range=max&interval=3mo&events=split");
  return Object.values(res.events?.splits ?? {})
    .filter((s) => s.numerator > 0 && s.denominator > 0 && s.numerator !== s.denominator)
    // the exchange's own day (as the PC's yfinance gives it): Sydney's or Auckland's morning is still yesterday in UTC
    .map((s): [string, number] => [new Date((s.date + (res.meta.gmtoffset ?? 0)) * 1000).toISOString().slice(0, 10), s.numerator / s.denominator])
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

/** Dividends per share as [ex-date, amount] in the major currency unit (pence and agorot read as pounds and shekels), and
 *  that currency. Amounts are per today's share (Yahoo adjusts them for splits). Throws on a failed lookup. */
export async function dividends(ticker: string): Promise<[string, [string, number][]]> {
  const res = await chart(ticker, "range=max&interval=3mo&events=div");
  const cur = normCurrency(res.meta.currency, null)[0];
  const list = Object.values(res.events?.dividends ?? {})
    .filter((d) => d.amount > 0 && Number.isFinite(d.amount))
    .map((d): [string, number] => [new Date((d.date + (res.meta.gmtoffset ?? 0)) * 1000).toISOString().slice(0, 10), normCurrency(res.meta.currency, d.amount)[1]!])
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return [cur, list];
}

export async function search(q: string): Promise<Hit[]> {
  let last: unknown;
  for (const host of [...HOSTS].reverse()) {          // query2 first: that's what Yahoo's own site uses for search
    try {
      const r = await getJson<SearchResp>(`${host}/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=8&newsCount=0&listsCount=0`, HEADERS);
      return (r.quotes ?? []).filter((x) => x.symbol).map((x) => ({
        ticker: x.symbol!, name: x.shortname || x.longname || null, exchange: x.exchDisp || x.exchange || null,
        kind: KIND[x.quoteType ?? ""] ?? "other", sector: x.sectorDisp || x.sector || null, industry: x.industryDisp || x.industry || null,
      }));
    } catch (e) {
      last = e;
      if (!retryable(e)) break;
    }
  }
  throw last instanceof Error ? last : new Error("Search failed");
}

export const fxTicker = (from: string, to: string) => `${from}${to}=X`;

// ---------------------------------------------------------------- stock page

const SERIES: Record<string, string> = {
  "1D": "range=1d&interval=5m&includePrePost=true", "5D": "range=5d&interval=30m",
  "1M": "range=1mo&interval=1d", "6M": "range=6mo&interval=1d", "1Y": "range=1y&interval=1d", "5Y": "range=5y&interval=1wk",
};

// ---------------------------------------------------------------- intraday bars for the time-of-day page
const TIMING_VIEWS: Record<TimingView, { params: string; step: number }> = {
  "15m": { params: "range=60d&interval=15m", step: 15 }, "30m": { params: "range=60d&interval=30m", step: 30 },
  "1h": { params: "range=730d&interval=60m", step: 60 },
};

/** Local date and minute-of-day of each bar in the exchange's own time zone (handles summer/winter time). */
export function localClock(timestamps: number[], timeZone: string | undefined, fallbackOffset = 0): { date: string[]; minute: number[] } {
  const date: string[] = [], minute: number[] = [];
  let fmt: Intl.DateTimeFormat | null = null;
  try {
    if (timeZone) fmt = new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  } catch { fmt = null; }
  for (const t of timestamps) {
    if (fmt) {
      const p: Record<string, string> = {};
      for (const x of fmt.formatToParts(new Date(t * 1000))) p[x.type] = x.value;
      date.push(`${p.year}-${p.month}-${p.day}`); minute.push((Number(p.hour) % 24) * 60 + Number(p.minute));
    } else {
      const d = new Date((t + fallbackOffset) * 1000);
      date.push(d.toISOString().slice(0, 10)); minute.push(d.getUTCHours() * 60 + d.getUTCMinutes());
    }
  }
  return { date, minute };
}

export async function intradayBars(ticker: string, view: TimingView): Promise<{ bars: RawBars; step: number; timezone: string | null }> {
  const cfg = TIMING_VIEWS[view];
  if (!cfg) throw new Error(`view must be one of ${Object.keys(TIMING_VIEWS).join(", ")}`);
  const res = await chart(ticker, cfg.params);
  const m = res.meta, q = res.indicators?.quote?.[0];
  const ts = res.timestamp ?? [];
  const keep: number[] = [];
  ts.forEach((_, i) => { if (q?.open?.[i] != null && q.high?.[i] != null && q.low?.[i] != null && q.close?.[i] != null) keep.push(i); });
  if (!keep.length) throw new NotFoundError(`No intraday history for ${ticker}`);
  const t = keep.map((i) => ts[i]);
  const clock = localClock(t, m.exchangeTimezoneName, m.gmtoffset ?? 0);
  const end = m.currentTradingPeriod?.regular?.end;
  const closeMin = end ? localClock([end], m.exchangeTimezoneName, m.gmtoffset ?? 0).minute[0] || 1440 : null;
  const col = (k: "open" | "high" | "low" | "close") => keep.map((i) => q![k]![i] as number);
  return { bars: { t, minute: clock.minute, date: clock.date, o: col("open"), h: col("high"), l: col("low"), c: col("close"), close_min: closeMin },
           step: cfg.step, timezone: m.exchangeTimezoneName ?? null };
}

/** Five years of daily opens and closes (for the close-vs-next-open comparison). */
export async function dailyOpenClose(ticker: string): Promise<{ dates: string[]; open: (number | null)[]; close: (number | null)[] }> {
  const res = await chart(ticker, "range=5y&interval=1d");
  const q = res.indicators?.quote?.[0], ts = res.timestamp ?? [];
  const clock = localClock(ts, res.meta.exchangeTimezoneName, res.meta.gmtoffset ?? 0);
  return { dates: clock.date, open: ts.map((_, i) => q?.open?.[i] ?? null), close: ts.map((_, i) => q?.close?.[i] ?? null) };
}

// A typed span: Yahoo serves fixed periods, so fetch the smallest one that covers it (same table as
// backend/invest/ranges.py) and cut it to the span.
const FETCH: [number, string, string][] = [[5, "5d", "30m"], [31, "1mo", "1d"], [92, "3mo", "1d"], [183, "6mo", "1d"], [366, "1y", "1d"],
  [731, "2y", "1d"], [1827, "5y", "1wk"], [3653, "10y", "1wk"], [50 * 366, "max", "1mo"]];

export async function series(ticker: string, range: string): Promise<StockSeries> {
  let params = SERIES[range], cut: number | null = null;
  if (!params) {
    const now = new Date();
    const days = range === "YTD" ? Math.ceil((now.getTime() - new Date(now.getFullYear(), 0, 1).getTime()) / 864e5) : spanDays(range);
    if (!days) throw new Error(`range must be one of ${Object.keys(SERIES).join(", ")} or a span like 90D, 6W, 18M, 2Y`);
    const [, period, interval] = FETCH.find(([limit]) => days <= limit) ?? FETCH[FETCH.length - 1];
    params = `range=${period}&interval=${interval}`;
    cut = now.getTime() / 1000 - days * 86400;
  }
  const res = await chart(ticker, params);
  const m = res.meta;
  const raw = res.indicators?.quote?.[0]?.close ?? [];
  const closes = /interval=1(d|wk|mo)\b/.test(params) ? dropBadPrints(raw) : raw;   // daily and longer bars: Yahoo's units mistakes out
  const reg = range === "1D" ? lastRegular(m) : null;
  const points: StockSeries["points"] = [];
  (res.timestamp ?? []).forEach((t, i) => {
    const c = closes[i];
    if (c == null || (cut != null && t < cut)) return;
    const [, v] = normCurrency(m.currency, c);
    points.push(reg && (t < reg.start || t >= reg.end) ? { t, p: v!, ext: true } : { t, p: v! });
  });
  const rawPrev = range === "1D" ? (m.previousClose ?? m.chartPreviousClose ?? null) : (m.chartPreviousClose ?? null);
  const [cur, prev] = normCurrency(m.currency, rawPrev);
  return { range, currency: cur, prev_close: prev, points, utc_offset: m.gmtoffset ?? 0 };
}

/** Where "`months` ago" is in daily closes: the last close on or before that calendar day (not a count of bars: Tel Aviv trades
 *  other days, crypto all seven). null when the history starts later (a week's slack). The PC's months_back. */
export function monthsBack(dates: string[], months: number): number | null {
  if (!dates.length) return null;
  const [y, m, d] = dates[dates.length - 1].split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m - months, 0)).getUTCDate();                          // 31 May less 3 months: 28 February
  const day = new Date(Date.UTC(y, m - 1 - months, Math.min(d, lastDay))).toISOString().slice(0, 10);
  let at = -1;
  while (at + 1 < dates.length && dates[at + 1] <= day) at++;
  return at >= 0 ? at : Date.parse(dates[0]) - Date.parse(day) <= 7 * 86_400_000 ? 0 : null;
}

/** Page details: 1y of daily bars (returns, range, volatility) + news/sector from search. */
export async function stockDetail(ticker: string, quote: Quote | null): Promise<StockDetail> {
  const [res, found] = await Promise.all([
    chart(ticker, "range=1y&interval=1d"),
    getJson<SearchResp>(`${HOSTS[1]}/v1/finance/search?q=${encodeURIComponent(ticker)}&quotesCount=3&newsCount=6&listsCount=0`, HEADERS)
      .catch(() => ({} as SearchResp)),
  ]);
  const m = res.meta;
  const norm = (v: number | null | undefined) => (v == null ? null : normCurrency(m.currency, v)[1]);
  const raw = res.indicators?.quote?.[0]?.close ?? [], ts = (res.timestamp ?? []).filter((_, i) => raw[i] != null);
  const closes = raw.filter((c): c is number => c != null).map((c) => norm(c)!);
  const last = closes[closes.length - 1];
  const dates = localClock(ts, m.exchangeTimezoneName, m.gmtoffset ?? 0).date;
  const back = (months: number) => { const p = monthsBack(dates, months); return p == null ? null : last / closes[p] - 1; };
  const rets = closes.slice(1).map((c, i) => Math.log(c / closes[i]));
  const recent = rets.slice(-63);
  const mean = recent.reduce((a, b) => a + b, 0) / (recent.length || 1);
  const vol = recent.length > 10 ? Math.sqrt(recent.reduce((a, b) => a + (b - mean) ** 2, 0) / (recent.length - 1) * 252) : null;
  const ref = quote?.price ?? last;          // the other price fields are double-checked against it (units)
  const hi = unitFix(norm(m.fiftyTwoWeekHigh), ref) ?? (closes.length ? Math.max(...closes) : null);
  const lo = unitFix(norm(m.fiftyTwoWeekLow), ref) ?? (closes.length ? Math.min(...closes) : null);
  const hit = found.quotes?.find((q) => q.symbol === ticker);
  const kind = KIND[m.instrumentType ?? ""] ?? "other";
  const name = m.longName || m.shortName || ticker;
  const [about, byName] = await Promise.all([
    wikiAbout(name, kind),
    name !== ticker ? getJson<SearchResp>(`${HOSTS[1]}/v1/finance/search?q=${encodeURIComponent(name)}&quotesCount=0&newsCount=6&listsCount=0`, HEADERS)
      .catch(() => ({} as SearchResp)) : Promise.resolve({} as SearchResp),
  ]);
  const allNews = pickNews([...(found.news ?? []), ...(byName.news ?? [])], ticker, name);
  return {
    ticker, name, exchange: m.fullExchangeName || m.exchangeName || null,
    currency: normCurrency(m.currency, null)[0], kind,
    sector: hit?.sectorDisp || hit?.sector || (kind === "crypto" ? "Crypto" : kind === "etf" ? "ETF" : null),
    industry: hit?.industryDisp || hit?.industry || null,
    quote: quote ? { price: quote.price, prev_close: quote.prev_close, change_pct: quote.change_pct, market_state: quote.market_state,
                     market_time: quote.market_time, ext: quote.ext } : null,
    day: { high: unitFix(norm(m.regularMarketDayHigh), ref), low: unitFix(norm(m.regularMarketDayLow), ref), volume: m.regularMarketVolume ?? null },
    range_52w: hi != null && lo != null ? [lo, hi] : null,
    stats: { ret_1m: back(1), ret_3m: back(3), ret_1y: back(12),
             off_high: hi ? (quote?.price ?? last) / hi - 1 : null, volatility: vol },
    technicals: closes.length > 30 ? technicals(closes) : null,
    about,
    news: allNews.map((n) => ({ title: n.title!, publisher: n.publisher ?? null, url: n.link!, time: n.providerPublishTime ?? null })),
    source: "Yahoo Finance (public data)",
  };
}

// ---------------------------------------------------------------- sector page
type DailyStats = SectorMember & { ret_1m: number | null };

/** One year of daily closes -> price, change and the comparison numbers. */
export async function dailyStats(ticker: string): Promise<DailyStats> {
  const res = await chart(ticker, "range=1y&interval=1d");
  const m = res.meta;
  const ts = res.timestamp ?? [];
  const raw = res.indicators?.quote?.[0]?.close ?? [];
  const pts = ts.map((t, i) => [t, raw[i]] as const).filter((x): x is readonly [number, number] => x[1] != null);
  const closes = pts.map(([, c]) => normCurrency(m.currency, c)[1]!);
  const last = m.regularMarketPrice != null ? normCurrency(m.currency, m.regularMarketPrice)[1]! : closes[closes.length - 1];
  const prevRaw = previousClose(pts.map(([t]) => t), pts.map(([, c]) => c), m.regularMarketTime ?? 0, m.gmtoffset ?? 0);
  const prev = prevRaw == null ? null : normCurrency(m.currency, prevRaw)[1];
  const dates = localClock(pts.map(([t]) => t), m.exchangeTimezoneName, m.gmtoffset ?? 0).date;
  const back = (months: number) => { const p = monthsBack(dates, months); return p == null ? null : last / closes[p] - 1; };
  const rets = closes.slice(1).map((c, i) => Math.log(c / closes[i])).slice(-63);
  const mu = rets.reduce((a, b) => a + b, 0) / (rets.length || 1);
  const vol = rets.length > 10 ? Math.sqrt(rets.reduce((a, b) => a + (b - mu) ** 2, 0) / (rets.length - 1) * 252) : null;
  return {
    ticker, name: m.shortName || m.longName || ticker, currency: normCurrency(m.currency, null)[0],
    price: last ?? null, change_pct: prev ? last / prev - 1 : null,
    ret_1m: back(1), ret_3m: back(3), ret_1y: back(12), volatility: vol,
  };
}

type SectorCfg = { etf: string; etf_name: string; news: string; leaders: string[] };
export const sectorConfig = (name: string): SectorCfg | null =>
  (SECTORS.sectors as Record<string, SectorCfg>)[name] ?? null;

async function newsFor(q: string, n: number): Promise<StockDetail["news"]> {
  try {
    const r = await getJson<SearchResp>(`${HOSTS[1]}/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=0&newsCount=${n}&listsCount=0`, HEADERS);
    return (r.news ?? []).filter((x) => x.title && x.link && /^https?:\/\//.test(x.link))
      .map((x) => ({ title: x.title!, publisher: x.publisher ?? null, url: x.link!, time: x.providerPublishTime ?? null }));
  } catch {
    return [];
  }
}

export async function sectorDetail(name: string, etfQuote: Quote | null, extra: string[] = []): Promise<SectorDetail> {
  const cfg = sectorConfig(name);
  const tickers = [...new Set([...(cfg?.leaders ?? []), ...extra])];
  const [etfDetail, bench, members, n1, n2] = await Promise.all([
    cfg ? stockDetail(cfg.etf, etfQuote).catch(() => null) : Promise.resolve(null),
    cfg && cfg.etf !== SECTORS.benchmark ? dailyStats(SECTORS.benchmark).catch(() => null) : Promise.resolve(null),
    pool(tickers, 4, (t) => dailyStats(t).catch(() => null)),
    newsFor(cfg?.news ?? `${name} stocks`, 8),
    cfg ? newsFor(cfg.etf, 4) : Promise.resolve([]),
  ]);
  const seen = new Set<string>();
  const news = [...n1, ...n2, ...(etfDetail?.news ?? [])].filter((x) => !seen.has(x.title) && !!seen.add(x.title))
    .sort((a, b) => (b.time ?? 0) - (a.time ?? 0)).slice(0, 8);
  return {
    sector: name, etf: cfg ? { ticker: cfg.etf, name: cfg.etf_name } : null,
    etf_detail: etfDetail ? { ...etfDetail, news: [] } : null,
    benchmark: bench ? { ticker: SECTORS.benchmark, ret_1m: bench.ret_1m, ret_3m: bench.ret_3m, ret_1y: bench.ret_1y } : null,
    members: members.filter((x): x is DailyStats => !!x).map(({ ret_1m: _r, ...m }) => m),
    news, source: "Yahoo Finance (public data)",
  };
}

// ---------------------------------------------------------------- analysis + about
/** Moving averages, RSI and a plain trend label from daily closes (oldest first). */
export function technicals(closes: number[]): NonNullable<StockDetail["technicals"]> {
  const last = closes[closes.length - 1];
  const sma = (n: number) => (closes.length >= n ? closes.slice(-n).reduce((a, b) => a + b, 0) / n : null);
  const s50 = sma(50), s200 = sma(200);
  let rsi: number | null = null;
  if (closes.length > 15) {
    let up = 0, dn = 0;
    const a = 1 / 14;
    for (let i = 1; i < closes.length; i++) {            // Wilder's smoothing
      const d = closes[i] - closes[i - 1];
      up = up + a * (Math.max(d, 0) - up);
      dn = dn + a * (Math.max(-d, 0) - dn);
    }
    rsi = dn === 0 ? 100 : 100 - 100 / (1 + up / dn);
  }
  const trend = s50 && s200 ? (last > s50 && s50 > s200 ? "up" : last < s50 && s50 < s200 ? "down" : "mixed") : null;
  return { sma50: s50, sma200: s200, vs_sma50: s50 ? last / s50 - 1 : null, vs_sma200: s200 ? last / s200 - 1 : null, rsi14: rsi, trend };
}

const WIKI = "https://en.wikipedia.org";
type WikiSearch = { pages?: { key: string; title: string; description?: string | null }[] };
type WikiSummary = { extract?: string; type?: string; content_urls?: { desktop?: { page?: string } } };

/** What the company does, from Wikipedia (free, public). Picks the result that
 *  Wikipedia itself describes as a company/fund/currency. */
export async function wikiAbout(name: string, kind: string): Promise<StockDetail["about"]> {
  const q = name.replace(/,?\s+(Inc\.?|Corporation|Corp\.?|Ltd\.?|plc|Holdings?|Class [A-Z])$/i, "").trim();
  if (!q) return null;
  try {
    const r = await getJson<WikiSearch>(`${WIKI}/w/rest.php/v1/search/page?q=${encodeURIComponent(q)}&limit=5`);
    const want = kind === "crypto" ? /currency|crypto|blockchain/i : kind === "etf" ? /fund|ETF|index/i
      : /compan|corporation|conglomerate|manufacturer|bank|retailer|insurer|firm|business|group|airline|maker|provider|operator|developer|producer/i;
    const page = (r.pages ?? []).find((p) => want.test(p.description ?? "")) ?? null;
    if (!page) return null;
    const s = await getJson<WikiSummary>(`${WIKI}/api/rest_v1/page/summary/${encodeURIComponent(page.key)}`);
    if (!s.extract || s.type === "disambiguation") return null;
    return { summary: s.extract, url: s.content_urls?.desktop?.page ?? null, source: "Wikipedia" };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- the stock page's calendar (earnings, dividends)
type Raw = { raw?: number; fmt?: string };
type CalSummary = { calendarEvents?: { earnings?: { earningsDate?: Raw[] }; exDividendDate?: Raw; dividendDate?: Raw };
  summaryDetail?: { dividendRate?: Raw; dividendYield?: Raw; exDividendDate?: Raw };
  defaultKeyStatistics?: { lastDividendValue?: Raw; lastDividendDate?: Raw }; price?: { currency?: string; regularMarketPrice?: Raw } };
const isoDay = (s?: number) => (s ? new Date(s * 1000).toISOString().slice(0, 10) : null);
/** Yahoo's calendar modules -> the stock page's calendar (amounts in major units: agorot and pence divided by 100). */
/** A yearly dividend and the last payment in the major unit: for most stocks quoted in pence, agorot or cents Yahoo already
 *  gives them in pounds, shekels or rand, so they are divided only when the yield says otherwise. The PC's dividend_units. */
export function dividendUnits(rate: number | undefined, last: number | undefined, yieldPct: number | undefined, rawPrice: number | undefined,
                              div: number): [number | undefined, number | undefined] {
  const r = div !== 1 && rate && yieldPct && rawPrice ? (rate / rawPrice) * 100 / yieldPct : 0;
  return r >= 1 / 1.5 && r <= 1.5 ? [rate! / div, last ? last / div : last] : [rate, last];
}
export function parseCalendar(ticker: string, r: CalSummary, today = new Date()): StockCalendar {
  // today on the phone's own calendar (Yahoo's dates are calendar days, given as midnight UTC)
  const day = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`, e = r.calendarEvents ?? {}, sd = r.summaryDetail ?? {}, ks = r.defaultKeyStatistics ?? {};
  const next = (e.earnings?.earningsDate ?? []).map((d) => isoDay(d.raw)).filter((d): d is string => !!d && d >= day).sort()[0] ?? null;
  const minor = ["ILA", "GBp", "GBX", "ZAc"].includes(r.price?.currency ?? "") ? 100 : 1;
  const yld = sd.dividendYield?.raw, px = r.price?.regularMarketPrice?.raw;
  const [rate, last] = dividendUnits(sd.dividendRate?.raw, ks.lastDividendValue?.raw, yld != null ? yld * 100 : undefined, px, minor);
  const exDay = isoDay(e.exDividendDate?.raw ?? sd.exDividendDate?.raw), lastDay = isoDay(ks.lastDividendDate?.raw);
  const newest = [exDay, lastDay].filter((d): d is string => !!d).sort().pop();
  const paying = rate || yld || (last && (!newest || Date.parse(day) - Date.parse(newest) < 400 * 86_400_000));     // stopped years ago: none
  return {
    ticker,
    earnings: { next, in_days: next ? Math.round((Date.parse(next) - Date.parse(day)) / 86400000) : null, last: null },
    dividends: paying ? {
      yield_pct: confirmYield(yld != null ? yld * 100 : null, sd.dividendRate?.raw, px), rate: rate || null,
      ex_date: exDay, pay_date: isoDay(e.dividendDate?.raw),
      last: last ? { date: lastDay, amount: last } : null,
    } : null,
  };
}
/** The next earnings day and the dividend, from Yahoo's calendar (inside the visitor session the insiders use too). */
export async function stockCalendar(ticker: string): Promise<StockCalendar> {
  const { open, dropSession } = await import("./insiders/company");
  const ask = async () => {
    const s = await open();
    return getRaw(`${HOSTS[1]}/v10/finance/quoteSummary/${encodeURIComponent(ticker)}?modules=calendarEvents,summaryDetail,defaultKeyStatistics,price&crumb=${encodeURIComponent(s.crumb)}`,
      s.cookie ? { Cookie: s.cookie } : undefined);
  };
  let r = await ask();
  if (r.status === 401 || r.status === 403) { dropSession(); r = await ask(); }     // a refused session: once with a new one
  const res = (r.data as { quoteSummary?: { result?: CalSummary[] } } | undefined)?.quoteSummary?.result?.[0];
  if (r.status !== 200 || !res) throw new Error(`Yahoo's calendar for ${ticker}: HTTP ${r.status}`);
  return parseCalendar(ticker, res);
}

// ---------------------------------------------------------------- analyst ratings + financial health
type Rec = { strongBuy?: number; buy?: number; hold?: number; sell?: number; strongSell?: number; period?: string };
type Grade = { epochGradeDate?: number; firm?: string; toGrade?: string; action?: string };
export type AnalystSummary = {
  recommendationTrend?: { trend?: Rec[] }; upgradeDowngradeHistory?: { history?: Grade[] };
  financialData?: { targetMeanPrice?: Raw; numberOfAnalystOpinions?: Raw; recommendationKey?: string; revenueGrowth?: Raw;
    operatingMargins?: Raw; profitMargins?: Raw; debtToEquity?: Raw; freeCashflow?: Raw; financialCurrency?: string };
  price?: { currency?: string };
};
const big = (v?: number) => v == null ? null : Math.abs(v) >= 1e12 ? `${(v / 1e12).toFixed(2)}T` : Math.abs(v) >= 1e9 ? `${(v / 1e9).toFixed(2)}B`
  : Math.abs(v) >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : String(Math.round(v));
/** Yahoo's analyst modules -> the stock page's Analysts and Financial health blocks (the PC reads the same data via yfinance:
 *  stock.py analyst_mix). `price` is the live price in major units; `today` sets the 120-day window of rating changes. */
export function parseAnalysts(r: AnalystSummary, price: number | null, today = Date.now()): Pick<StockDetail, "analysts" | "fundamentals"> {
  const fd = r.financialData ?? {};
  const t = (r.recommendationTrend?.trend ?? []).find((x) => x.period === "0m") ?? r.recommendationTrend?.trend?.[0];
  const mix = t ? { strong_buy: t.strongBuy ?? 0, buy: t.buy ?? 0, hold: t.hold ?? 0, sell: t.sell ?? 0, strong_sell: t.strongSell ?? 0 } : null;
  const n = mix ? mix.strong_buy + mix.buy + mix.hold + mix.sell + mix.strong_sell : 0;
  const since = today / 1000 - 120 * 86400;
  const recent = (r.upgradeDowngradeHistory?.history ?? []).filter((g) => (g.epochGradeDate ?? 0) >= since && g.firm)
    .sort((a, b) => (b.epochGradeDate ?? 0) - (a.epochGradeDate ?? 0)).slice(0, 5)
    .map((g) => ({ date: new Date(g.epochGradeDate! * 1000).toISOString().slice(0, 10), firm: g.firm!, action: g.action ?? "", grade: g.toGrade || null }));
  const target = unitFix(normCurrency(r.price?.currency, fd.targetMeanPrice?.raw ?? null)[1], price);
  const fcfOwn = !fd.financialCurrency || fd.financialCurrency === normCurrency(r.price?.currency, null)[0];
  return {
    analysts: { n: fd.numberOfAnalystOpinions?.raw ?? (n || null), target_mean: target, upside_pct: target && price ? target / price - 1 : null,
      rating: fd.recommendationKey && fd.recommendationKey !== "none" ? fd.recommendationKey : null,
      mix: n ? mix : null, recent, buy_pct: n ? (mix!.strong_buy + mix!.buy) / n : null },
    fundamentals: { rev_growth: fd.revenueGrowth?.raw ?? null, op_margin: fd.operatingMargins?.raw ?? null, net_margin: fd.profitMargins?.raw ?? null,
      debt_to_equity: fd.debtToEquity?.raw ?? null, free_cash_flow: fcfOwn ? big(fd.freeCashflow?.raw) : null },
  };
}
/** Analyst ratings and financial health from Yahoo (inside the visitor session the calendar uses too). */
export async function stockAnalysts(ticker: string, price: number | null): Promise<Pick<StockDetail, "analysts" | "fundamentals">> {
  const { open, dropSession } = await import("./insiders/company");
  const ask = async () => {
    const s = await open();
    return getRaw(`${HOSTS[1]}/v10/finance/quoteSummary/${encodeURIComponent(ticker)}?modules=recommendationTrend,upgradeDowngradeHistory,financialData,price&crumb=${encodeURIComponent(s.crumb)}`,
      s.cookie ? { Cookie: s.cookie } : undefined);
  };
  let r = await ask();
  if (r.status === 401 || r.status === 403) { dropSession(); r = await ask(); }
  const res = (r.data as { quoteSummary?: { result?: AnalystSummary[] } } | undefined)?.quoteSummary?.result?.[0];
  if (r.status !== 200 || !res) throw new Error(`Yahoo's analyst data for ${ticker}: HTTP ${r.status}`);
  return parseAnalysts(res, price);
}

/** The thesis tracker's numbers: growth, margins and the trailing P/E (inside the same visitor session). */
export async function thesisSummary(ticker: string): Promise<import("./thesis").FactSummary> {
  const { open, dropSession } = await import("./insiders/company");
  const ask = async () => {
    const s = await open();
    return getRaw(`${HOSTS[1]}/v10/finance/quoteSummary/${encodeURIComponent(ticker)}?modules=financialData,summaryDetail,defaultKeyStatistics,price&crumb=${encodeURIComponent(s.crumb)}`,
      s.cookie ? { Cookie: s.cookie } : undefined);
  };
  let r = await ask();
  if (r.status === 401 || r.status === 403) { dropSession(); r = await ask(); }
  const res = (r.data as { quoteSummary?: { result?: import("./thesis").FactSummary[] } } | undefined)?.quoteSummary?.result?.[0];
  if (r.status !== 200 || !res) throw new Error(`Yahoo's figures for ${ticker}: HTTP ${r.status}`);
  return res;
}

