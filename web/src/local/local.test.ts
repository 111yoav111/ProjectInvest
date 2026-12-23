import { beforeEach, describe, expect, it, vi } from "vitest";
import { BROKEN, LocalBackend } from "./backend";
import { setHttp } from "./http";
import { buildPositions, historySeries, snapshot, twr, type Tx } from "./portfolio";
import { memoryKV, setKV, store } from "./storage";
import { readExtras, writeExtras } from "./extras";
import { normCurrency, parseQuote, previousClose, quoteWithMeta, search, sectorConfig, series, technicals, wikiAbout } from "./yahoo";
import { guessCurrency } from "./backend";

// ---------------------------------------------------------------- fake Yahoo
const DAY = 86400;
const T0 = Date.UTC(2026, 10, 2) / 1000;          // Mon 2026-11-02 00:00 UTC
const PX: Record<string, { cur: string; closes: number[]; type: string; name: string }> = {
  AAPL: { cur: "USD", closes: [190, 192, 194, 196, 200], type: "EQUITY", name: "Apple Inc." },
  NVDA: { cur: "USD", closes: [110, 108, 104, 102, 100], type: "EQUITY", name: "NVIDIA" },
  "XYZ.TA": { cur: "ILA", closes: [4800, 4850, 4900, 4900, 5000], type: "EQUITY", name: "Xyz" },   // agorot
  "BTC-USD": { cur: "USD", closes: [59000, 59500, 60000, 59000, 60000], type: "CRYPTOCURRENCY", name: "Bitcoin USD" },
  "ILSUSD=X": { cur: "USD", closes: [0.25, 0.25, 0.25, 0.25, 0.25], type: "CURRENCY", name: "ILS/USD" },
  XLK: { cur: "USD", closes: [250, 252, 255, 258, 260], type: "ETF", name: "Technology Select Sector SPDR" },
  SPY: { cur: "USD", closes: [700, 705, 710, 715, 720], type: "ETF", name: "SPDR S&P 500" },
};
// Last session: Fri-like day T0+4d, regular hours 14:30-21:00 UTC.
const SESSION = T0 + 4 * DAY;
const REG = { start: SESSION + 14.5 * 3600, end: SESSION + 21 * 3600 };
const AFTER: Record<string, number> = { AAPL: 202 };          // after-hours trade for AAPL
let NOW_STATE: "open" | "closed" = "closed";

function chartJson(sym: string, url: string) {
  const p = PX[sym];
  const last = p.closes[p.closes.length - 1], prev = p.closes[p.closes.length - 2];
  if (url.includes("interval=5m")) {            // quote request: intraday incl. pre/post
    const ts = [REG.start, REG.start + 3600, REG.end - 300];
    const cl = [prev, (prev + last) / 2, last];
    if (AFTER[sym]) { ts.push(REG.end + 1800); cl.push(AFTER[sym]); }
    const cur = NOW_STATE === "open" ? REG : { start: REG.start + 400 * DAY, end: REG.end + 400 * DAY };   // next session: far away, so "now" is never inside it
    return { chart: { error: null, result: [{
      meta: { symbol: sym, currency: p.cur, regularMarketPrice: last, regularMarketTime: REG.end, previousClose: prev, chartPreviousClose: prev,
              gmtoffset: 0, instrumentType: p.type, longName: p.name, exchangeName: "X", dataGranularity: "5m",
              currentTradingPeriod: { pre: { start: cur.start - 5.5 * 3600, end: cur.start }, regular: cur, post: { start: cur.end, end: cur.end + 4 * 3600 } },
              tradingPeriods: { regular: [[REG]] } },
      timestamp: ts, indicators: { quote: [{ close: cl }] } }] } };
  }
  const ts = p.closes.map((_, i) => T0 + i * DAY + 14 * 3600);
  return { chart: { error: null, result: [{
    meta: { symbol: sym, currency: p.cur, regularMarketPrice: last, regularMarketTime: ts[ts.length - 1] + 3600,
            gmtoffset: 0, instrumentType: p.type, longName: p.name, exchangeName: "X", dataGranularity: "1d" },
    timestamp: ts, indicators: { quote: [{ close: p.closes }] } }] } };
}
let calls: string[] = [];
// Simulated failures: host -> HTTP status (0 = no connection), for every request to that host.
let FAIL: Record<string, number> = {};
function fakeYahoo() {
  calls = [];
  FAIL = {};
  NOW_STATE = "closed";
  setHttp(async (url) => {
    calls.push(url);
    const u = new URL(url);
    if (FAIL[u.host] === 0) throw new Error("timeout");
    if (FAIL[u.host]) return { status: FAIL[u.host], data: "Too Many Requests" };
    if (u.host === "en.wikipedia.org") {
      if (u.pathname.includes("/search/page")) {
        const q = u.searchParams.get("q") || "";
        return { status: 200, data: { pages: [
          { key: `${q}_(film)`, title: `${q} (film)`, description: "2019 film" },
          { key: q.replace(/ /g, "_"), title: q, description: q.includes("Bitcoin") ? "Decentralized cryptocurrency" : "American multinational technology company" }] } };
      }
      const key = decodeURIComponent(u.pathname.split("/").pop()!);
      return { status: 200, data: { type: "standard", extract: `${key} makes things.`, content_urls: { desktop: { page: `https://en.wikipedia.org/wiki/${key}` } } } };
    }
    if (u.pathname.startsWith("/v8/finance/chart/")) {
      const sym = decodeURIComponent(u.pathname.split("/").pop()!);
      return PX[sym] ? { status: 200, data: chartJson(sym, url) }
                     : { status: 404, data: { chart: { result: null, error: { code: "Not Found", description: "No data found, symbol may be delisted" } } } };
    }
    if (u.pathname.startsWith("/v1/finance/search")) {
      const q = (u.searchParams.get("q") || "").toUpperCase();
      return { status: 200, data: {
        quotes: Object.keys(PX).filter((s) => s.includes(q) || PX[s].name.toUpperCase().includes(q)).map((s) => ({ symbol: s, shortname: PX[s].name, quoteType: PX[s].type, sector: s === "AAPL" ? "Technology" : undefined, industry: s === "AAPL" ? "Consumer Electronics" : undefined })),
        news: u.searchParams.get("newsCount") !== "0" ? [{ title: `${q} beats estimates`, publisher: "Wire", link: "https://example.com/a", providerPublishTime: SESSION },
                                                          { title: "bad link", link: "javascript:alert(1)" }] : [] } };
    }
    return { status: 404, data: null };
  });
}

beforeEach(() => { setKV(memoryKV()); fakeYahoo(); });

// ---------------------------------------------------------------- math
const tx = (id: number, side: "buy" | "sell", shares: number, price: number, date = "2026-01-01", fee = 0): Tx =>
  ({ id, ticker: "AAPL", side, shares, price, fee, date, cost_known: 1, source: "trade", note: null });

describe("portfolio math (same rules as portfolio.py)", () => {
  it("average cost and realized P/L", () => {
    const p = buildPositions([tx(1, "buy", 10, 100), tx(2, "buy", 10, 200, "2026-02-01"), tx(3, "sell", 5, 300, "2026-03-01", 1)]).get("AAPL")!;
    expect(p.shares).toBe(15);
    expect(p.cost / p.shares).toBeCloseTo(150);
    expect(p.realized).toBeCloseTo(5 * 150 - 1);
  });
  it("refuses to oversell", () => {
    expect(() => buildPositions([tx(1, "buy", 1, 10), tx(2, "sell", 2, 10, "2026-01-02")])).toThrow(/only 1 held/);
  });
  it("snapshot converts currencies and includes cash", () => {
    const s = snapshot({
      txs: [{ ...tx(1, "buy", 100, 40), ticker: "XYZ.TA" }], cash: { USD: 900, ILS: 400 }, base: "USD", provider: "t",
      assets: { "XYZ.TA": { ticker: "XYZ.TA", name: "Xyz", kind: "stock", currency: "ILS", exchange: null, sector: "Healthcare", industry: null, country: null } },
      quotes: { "XYZ.TA": { price: 50, prev_close: 49, currency: "ILS", change_pct: 50 / 49 - 1, fetched_at: 0 } },
      fx: (c) => (c === "USD" ? 1 : c === "ILS" ? 0.25 : null),
    });
    expect(s.invested_value).toBeCloseTo(1250);
    expect(s.cash_value).toBeCloseTo(1000);
    expect(s.holdings[0].pl).toBeCloseTo(250);
    expect(s.by_sector.map((g) => g.name).sort()).toEqual(["Cash", "Healthcare"]);
  });
  it("every sale keeps its profit, even when sold out (as test_portfolio.py)", () => {
    const nv = (id: number, side: "buy" | "sell", shares: number, price: number, date: string): Tx => ({ ...tx(id, side, shares, price, date), ticker: "NVDA" });
    const quotes = { AAPL: { price: 110, prev_close: 100, currency: "USD", change_pct: 0.1, fetched_at: 0 } };
    const s = snapshot({
      txs: [tx(1, "buy", 10, 100, "2025-01-02"), tx(2, "sell", 4, 150, "2025-02-03", 1), nv(3, "buy", 5, 80, "2025-01-02"), nv(4, "sell", 5, 70, "2025-03-04")],
      cash: {}, base: "USD", provider: "t", assets: {}, quotes, fx: () => 1,
    });
    expect(s.holdings.map((h) => h.ticker)).toEqual(["AAPL"]);
    expect(s.sales!.map((x) => [x.ticker, x.date])).toEqual([["NVDA", "2025-03-04"], ["AAPL", "2025-02-03"]]);
    expect(s.sales![0].profit).toBeCloseTo(-50);
    expect(s.sales![1].profit).toBeCloseTo(4 * 50 - 1);
    expect(s.sales_pl).toBeCloseTo(149);
    const none = snapshot({ txs: [tx(1, "buy", 10, 100, "2025-01-02")], cash: {}, base: "USD", provider: "t", assets: {}, quotes, fx: () => 1 });
    expect(none.sales).toEqual([]);
    expect(none.sales_pl).toBeNull();
  });
  it("history: weekend start does not count stocks as zero", () => {
    const closes = { AAPL: new Map([["2026-11-02", 100], ["2026-11-03", 110]]), "BTC-USD": new Map([["2026-11-01", 50], ["2026-11-02", 50], ["2026-11-03", 60]]) };
    const txs: Tx[] = [{ ...tx(1, "buy", 1, 100, "2026-10-01") }, { ...tx(2, "buy", 1, 50, "2026-10-01"), ticker: "BTC-USD" }];
    const h = historySeries({ txs, mode: "current", base: "USD", start: "2026-11-01", closes, fxCloses: {}, assets: {} });
    // Sunday: only crypto has a price. The stock is not counted as zero (that would show 50): the day is
    // chained from Monday's full value with the change of what was priced on both days.
    expect(h.points.map((p) => p.date)).toEqual(["2026-11-01", "2026-11-02", "2026-11-03"]);
    expect(h.points.map((p) => p.value)).toEqual([150, 150, 170]);
  });
});

describe("Yahoo parsing", () => {
  it("normalizes agorot/pence", () => {
    expect(normCurrency("ILA", 13300)).toEqual(["ILS", 133]);
    expect(normCurrency("GBp", 250)).toEqual(["GBP", 2.5]);
  });
  it("previous close is the last close before today's session", () => {
    const ts = [0, 1, 2].map((i) => T0 + i * DAY);
    expect(previousClose(ts, [1, 2, 3], T0 + 2 * DAY + 100)).toBe(2);       // today's bar exists
    expect(previousClose(ts.slice(0, 2), [1, 2], T0 + 2 * DAY + 100)).toBe(2); // pre-market: no bar yet today
  });
  it("parses a chart response", () => {
    const { quote, meta } = parseQuote("XYZ.TA", chartJson("XYZ.TA", "range=5d&interval=1d").chart.result[0] as never);
    expect(quote.price).toBe(50);
    expect(quote.currency).toBe("ILS");
    expect(quote.prev_close).toBe(49);
    expect(meta.kind).toBe("stock");
  });
});

describe("LocalBackend (phone mode)", () => {
  it("all three entry modes + persistence", async () => {
    const kv = memoryKV();
    setKV(kv);
    const b = new LocalBackend();
    await b.setHolding({ mode: "shares", ticker: "aapl", shares: 10, avg_cost: 150 });
    await b.setHolding({ mode: "amount", ticker: "NVDA", amount: 5000 });
    await b.addTrade({ ticker: "BTC-USD", side: "buy", shares: 0.1, price: 50000, date: "2026-01-05" });
    await expect(b.addTrade({ ticker: "BTC-USD", side: "sell", shares: 1, price: 1 })).rejects.toThrow(/held/);
    await b.setCash("usd", 1000);
    const s = await b.portfolio();
    expect(s.holdings.map((h) => h.ticker)).toEqual(["BTC-USD", "NVDA", "AAPL"]);
    expect(s.holdings.find((h) => h.ticker === "NVDA")!.shares).toBeCloseTo(50);
    expect(s.total_value).toBeCloseTo(2000 + 5000 + 6000 + 1000);
    expect((await b.trades("AAPL"))[0].source).toBe("shares");
    // a fresh instance reads the same phone storage
    const again = await new LocalBackend().portfolio();
    expect(again.total_value).toBeCloseTo(s.total_value);
  });
  it("rejects unknown tickers and bad settings", async () => {
    const b = new LocalBackend();
    await expect(b.setHolding({ mode: "shares", ticker: "ZZZZ", shares: 1 })).rejects.toThrow(/wasn't found/);
    await expect(b.patchSettings({ refresh_seconds: 1 })).rejects.toThrow();
    await expect(b.patchSettings({ bogus: 1 })).rejects.toThrow(/Unknown/);
    const st = await b.patchSettings({ base_currency: "ils", profile: { risk_tolerance: "low" } as never });
    expect(st.base_currency).toBe("ILS");
    expect(st.profile.risk_tolerance).toBe("low");
    expect(st.layout.show_table).toBe(true);
  });
  it("only fetches what you hold, and caches", async () => {
    const b = new LocalBackend();
    await b.setHolding({ mode: "shares", ticker: "AAPL", shares: 1, avg_cost: 1 });
    calls = [];
    await b.portfolio();
    await b.portfolio();
    expect(calls.length).toBe(0);                      // cached within refresh_seconds
    await b.portfolio(true);
    expect(calls.every((u) => u.includes("AAPL"))).toBe(true);
  });
});

describe("prices when the market is closed / after hours", () => {
  it("closed market: last close as price, last session change, after-hours trade", async () => {
    const { quote } = await quoteWithMeta("AAPL");
    expect(quote.market_state).toBe("closed");
    expect(quote.price).toBe(200);                       // regular close
    expect(quote.prev_close).toBe(196);
    expect(quote.change_pct).toBeCloseTo(200 / 196 - 1);  // the last session's change
    expect(quote.ext?.session).toBe("post");
    expect(quote.ext?.price).toBe(202);
    expect(quote.ext?.change_pct).toBeCloseTo(0.01);
  });
  it("open market: no stale after-hours number", async () => {
    NOW_STATE = "open";
    const { quote } = parseQuote("NVDA", chartJson("NVDA", "interval=5m").chart.result[0] as never, REG.start + 7200);
    expect(quote.market_state).toBe("open");
    expect(quote.ext).toBeNull();
  });
  it("crypto trades 24/7 and agorot are converted", async () => {
    expect((await quoteWithMeta("BTC-USD")).quote.market_state).toBe("24h");
    expect((await quoteWithMeta("XYZ.TA")).quote.price).toBe(50);
  });
  it("portfolio shows market state and the after-hours change", async () => {
    const b = new LocalBackend();
    await b.setHolding({ mode: "shares", ticker: "AAPL", shares: 10, avg_cost: 150 });
    const s = await b.portfolio();
    expect(s.market?.state).toBe("closed");
    expect(s.ext_session).toBe("post");
    expect(s.ext_change).toBeCloseTo(20);                // 10 shares x (202 - 200)
    expect(s.holdings[0].ext_change_pct).toBeCloseTo(0.01);
  });
});

describe("finding and adding stocks", () => {
  it("search by company name", async () => {
    expect((await search("apple")).map((h) => h.ticker)).toEqual(["AAPL"]);
  });
  it("falls back to Yahoo's second host when the first refuses", async () => {
    FAIL["query1.finance.yahoo.com"] = 429;
    expect((await quoteWithMeta("AAPL")).quote.price).toBe(200);
    expect(calls.some((u) => u.includes("query2"))).toBe(true);
    FAIL = { "query2.finance.yahoo.com": 429 };
    expect((await search("apple")).length).toBe(1);      // search tries query2 first, then query1
  });
  it("unknown symbol: a clear 'not found' message", async () => {
    const b = new LocalBackend();
    await expect(b.setHolding({ mode: "shares", ticker: "ZZZZ", shares: 1, avg_cost: 5 })).rejects.toThrow(/wasn't found.*VOD\.L/);
  });
  it("Yahoo unreachable: the real reason is shown, and a holding with a buy price is saved anyway", async () => {
    FAIL = { "query1.finance.yahoo.com": 0, "query2.finance.yahoo.com": 0 };
    const b = new LocalBackend();
    await expect(b.setHolding({ mode: "shares", ticker: "NVDA", shares: 3 })).rejects.toThrow(/Can't reach.*enter your average buy price/);
    await b.setHolding({ mode: "shares", ticker: "NVDA", shares: 3, avg_cost: 90 });
    let s = await b.portfolio();
    expect(s.missing_quotes).toEqual(["NVDA"]);
    expect(Object.values(s.price_errors ?? {})[0]).toMatch(/Can't reach/);
    await expect(search("nvidia")).rejects.toThrow(/Can't reach/);
    FAIL = {};                                            // back online: price and details fill in
    s = await b.portfolio(true);
    expect(s.holdings[0].value).toBeCloseTo(300);
    expect(s.price_errors).toBeUndefined();
  });
  it("a failed refresh keeps showing the last good price", async () => {
    const b = new LocalBackend();
    await b.setHolding({ mode: "shares", ticker: "AAPL", shares: 1, avg_cost: 1 });
    FAIL = { "query1.finance.yahoo.com": 503, "query2.finance.yahoo.com": 503 };
    const s = await b.portfolio(true);
    expect(s.holdings[0].price).toBe(200);
    expect(s.price_errors?.AAPL).toMatch(/503/);
  });
  it("guesses currency from the symbol until Yahoo answers", () => {
    expect(guessCurrency("XYZ.TA")).toBe("ILS");
    expect(guessCurrency("BTC-USD")).toBe("USD");
    expect(guessCurrency("BRK-B")).toBe("USD");
    expect(guessCurrency("VOD.L")).toBe("GBP");
  });
});

describe("stock page data (phone)", () => {
  it("1D series marks after-hours bars and has the previous close", async () => {
    const sr = await series("AAPL", "1D");
    expect(sr.prev_close).toBe(196);
    expect(sr.points.filter((p) => p.ext).map((p) => p.p)).toEqual([202]);
    expect(sr.points[0].ext).toBeUndefined();
    await expect(series("AAPL", "forever")).rejects.toThrow(/range must be/);
  });
  it("detail: sector, ranges, returns, safe news links", async () => {
    const b = new LocalBackend();
    await b.setHolding({ mode: "shares", ticker: "AAPL", shares: 1, avg_cost: 1 });
    const d = await b.stock("aapl");
    expect(d.ticker).toBe("AAPL");
    expect(d.sector).toBe("Technology");
    expect(d.industry).toBe("Consumer Electronics");
    expect(d.quote?.ext?.session).toBe("post");
    expect(d.range_52w).toEqual([190, 200]);
    expect(d.stats?.off_high).toBeCloseTo(0);
    expect(d.news.map((n) => n.title)).toContain("AAPL beats estimates");     // by ticker (+ by company name)
    expect(d.news.every((n) => n.url.startsWith("https://"))).toBe(true);       // javascript: link dropped
  });
  it("detail works for a stock you don't own (watchlist)", async () => {
    const d = await new LocalBackend().stock("NVDA");
    expect(d.quote?.price).toBe(100);
  });
});

describe("sector page data (phone)", () => {
  it("Technology: index fund, benchmark, big companies + yours, de-duplicated news", async () => {
    const b = new LocalBackend();
    await b.setHolding({ mode: "shares", ticker: "AAPL", shares: 1, avg_cost: 1 });   // stored sector: Technology
    const d = await b.sector("Technology");
    expect(d.etf).toEqual({ ticker: "XLK", name: sectorConfig("Technology")!.etf_name });
    expect(d.etf_detail?.quote?.price).toBe(260);
    expect(d.benchmark?.ticker).toBe("SPY");
    expect(d.members.map((m) => m.ticker).sort()).toEqual(["AAPL", "NVDA"]);    // the leaders our fake Yahoo knows
    const nv = d.members.find((m) => m.ticker === "NVDA")!;
    expect(nv.price).toBe(100);
    expect(nv.change_pct).toBeCloseTo(100 / 102 - 1);
    expect(new Set(d.news.map((n) => n.title)).size).toBe(d.news.length);
  });
  it("unknown sector: no index, still works", async () => {
    const d = await new LocalBackend().sector("Space Mining");
    expect(d.etf).toBeNull();
    expect(d.members).toEqual([]);
  });
});

describe("stock page: about + analysis", () => {
  it("trend facts follow the same rules as the PC server", () => {
    const up = Array.from({ length: 260 }, (_, i) => 100 + i);
    const t = technicals(up);
    expect(t.trend).toBe("up");
    expect(t.rsi14).toBe(100);
    expect(t.vs_sma200!).toBeGreaterThan(t.vs_sma50!);
    expect(technicals([...up].reverse()).trend).toBe("down");
    expect(technicals(up.slice(0, 20)).sma50).toBeNull();
  });
  it("about: picks the company article, not a film with the same name", async () => {
    const a = await wikiAbout("Apple Inc.", "stock");
    expect(a?.summary).toBe("Apple makes things.");
    expect(a?.source).toBe("Wikipedia");
    expect((await wikiAbout("Bitcoin USD", "crypto"))?.url).toContain("Bitcoin");
  });
  it("stock detail includes about + technicals", async () => {
    const d = await new LocalBackend().stock("AAPL");
    expect(d.about?.summary).toContain("makes things");
    expect(d).toHaveProperty("technicals");
  });
});

describe("hide money amounts", () => {
  it("hides your amounts and share counts, keeps market prices and percentages", async () => {
    const f = await import("../format");
    f.setHideAmounts(true);
    try {
      expect(f.money(1234.5)).toBe("••••");
      expect(f.signedMoney(-50)).toBe("••••");
      expect(f.shares(12)).toBe("••");
      expect(f.price(186.64)).toBe("$186.64");
      expect(f.signedPrice(-6.04)).toBe("−$6.04");
      expect(f.pct(0.0123)).toBe("+1.23%");
    } finally {
      f.setHideAmounts(false);
    }
    expect(f.money(1234.5)).toBe("$1,234.50");
  });
});

describe("app updates", () => {
  it("finds the newest phone build among releases", async () => {
    const { parseReleases } = await import("./updates");
    const r = parseReleases([
      { tag_name: "phone-v0.1.5-b8", html_url: "u8", published_at: "2026-11-10T08:00:00Z" },
      { tag_name: "phone-v0.1.6-b10", html_url: "u10", published_at: "2026-11-10T08:38:00Z" },
      { tag_name: "v9.9.9", html_url: "x", published_at: "2026-11-11T00:00:00Z" },
      { tag_name: "phone-v0.2.0-b12", html_url: "u12", published_at: null, draft: true },
    ]);
    expect(r).toMatchObject({ tag: "phone-v0.1.6-b10", build: 10, version: "0.1.6", url: "u10" });
    expect(parseReleases([])).toBeNull();
  });
  it("reads the build of a release made from a plain tag from its app file's name", async () => {
    const { parseReleases } = await import("./updates");
    const apk = (n: string) => [{ name: n, url: "a", browser_download_url: "d", size: 1 }];
    const r = parseReleases([
      { tag_name: "phone-v0.1.6-b10", html_url: "u10", published_at: "2026-11-10T08:38:00Z" },
      { tag_name: "phone-v0.2.0", html_url: "u20", published_at: "2026-11-11T08:00:00Z", assets: apk("ProjectInvest-0.2.0-14.apk") },
    ]);
    expect(r).toMatchObject({ tag: "phone-v0.2.0", build: 14 });
  });
  it("takes the release's app file: the API address (private repo, with the token) and the plain download", async () => {
    const { parseReleases } = await import("./updates");
    const r = parseReleases([{ tag_name: "phone-v0.8.4-b73", html_url: "u", published_at: null, assets: [
      { name: "notes.txt", url: "api/1", browser_download_url: "dl/1", size: 1 },
      { name: "ProjectInvest-0.8.4-73.apk", url: "api/2", browser_download_url: "dl/2", size: 9000000 }] }]);
    expect(r?.apk).toEqual({ name: "ProjectInvest-0.8.4-73.apk", api: "api/2", download: "dl/2", size: 9000000 });
    expect(parseReleases([{ tag_name: "phone-v0.8.4-b73", html_url: "u", published_at: null, assets: [] }])?.apk).toBeUndefined();   // still building
  });
});

describe("no connection: nothing is stored, the reason is shown", () => {
  it("an app start with Yahoo unreachable lists every holding as missing, with why, and keeps the holdings", async () => {
    const first = new LocalBackend();
    await first.setHolding({ mode: "shares", ticker: "AAPL", shares: 10, avg_cost: 150 });
    expect((await first.portfolio(true)).holdings.length).toBe(1);
    setHttp(async () => { throw new Error("Failed to fetch"); });           // offline
    const restarted = new LocalBackend();                                   // app reopened
    const snap = await restarted.portfolio(true);
    expect(snap.missing_quotes).toEqual(["AAPL"]);
    expect(Object.keys(snap.price_errors ?? {})).toContain("AAPL");
  });
});

describe("review findings (phone)", () => {
  it("history: a series with no closes (delisted, failed request) does not empty the chart", () => {
    const closes = { AAPL: new Map([["2026-11-02", 100], ["2026-11-03", 110]]), GONE: new Map<string, number>() };
    const txs: Tx[] = [tx(1, "buy", 1, 100, "2026-10-01"), { ...tx(2, "buy", 2, 5, "2026-10-01"), ticker: "GONE" }, { ...tx(3, "sell", 2, 6, "2026-10-05"), ticker: "GONE" },
                       { ...tx(4, "buy", 1, 50, "2026-10-01"), ticker: "XYZ.TA" }];
    const assets = { "XYZ.TA": { ticker: "XYZ.TA", name: "Xyz", kind: "stock", currency: "ILS", exchange: null, sector: null, industry: null, country: null } };
    const h = historySeries({ txs, mode: "actual", base: "USD", start: "2026-11-01", closes, fxCloses: { ILS: new Map() }, assets });
    expect(h.points.map(({ date, value }) => ({ date, value }))).toEqual([{ date: "2026-11-02", value: 100 }, { date: "2026-11-03", value: 110 }]);
    expect(h.missing).toEqual(["XYZ.TA"]);           // held, but its exchange rate did not load; GONE was sold before the range
  });
  it("history: a stock listed later (not held yet) does not cut the start of the chart", () => {
    const closes = { AAPL: new Map([["2026-11-02", 100], ["2026-11-03", 110], ["2026-11-04", 120]]), NEW: new Map([["2026-11-04", 10]]) };
    const txs: Tx[] = [tx(1, "buy", 1, 100, "2026-10-01"), { ...tx(2, "buy", 1, 10, "2026-11-04"), ticker: "NEW" }];
    const h = historySeries({ txs, mode: "actual", base: "USD", start: "2026-11-01", closes, fxCloses: {}, assets: {} });
    expect(h.points.map(({ date, value }) => ({ date, value }))).toEqual([{ date: "2026-11-02", value: 100 }, { date: "2026-11-03", value: 110 }, { date: "2026-11-04", value: 130 }]);
  });
  it("history: trades stored out of date order count from their own day (actual holdings)", () => {
    const closes = { AAPL: new Map([["2026-11-02", 100], ["2026-11-03", 100], ["2026-11-04", 100], ["2026-11-05", 100]]) };
    const txs: Tx[] = [tx(3, "sell", 2, 100, "2026-11-04"), tx(1, "buy", 1, 100, "2026-10-01"), tx(2, "buy", 3, 100, "2026-11-03"), tx(4, "buy", 1, 100, "2026-11-05")];
    const h = historySeries({ txs, mode: "actual", base: "USD", start: "2026-11-01", closes, fxCloses: {}, assets: {} });
    expect(h.points.map((p) => p.value)).toEqual([100, 400, 200, 300]);
  });
  it("your return (time-weighted) leaves out your own buys and sells (the PC's test, same days)", () => {
    const px = [100, 110, 110, 99, 100, 120, 130, 143], sh = [10, 10, 20, 20, 0, 0, 5, 5];
    const ret = twr(px.map((p, i) => p * sh[i]), [{ px, fx: px.map(() => 1), sh }]);
    [0, 0.1, 0.1, -0.01, 0, 0, 0, 0.1].forEach((r, i) => expect(ret[i]).toBeCloseTo(r, 12));
  });
  it("history: actual points carry your return; with no trade after the first day it is the price's own change", () => {
    const closes = { AAPL: new Map([["2026-11-02", 100], ["2026-11-03", 110], ["2026-11-04", 121]]) };
    const h = historySeries({ txs: [tx(1, "buy", 2, 100, "2026-10-01")], mode: "actual", base: "USD", start: "2026-11-01", closes, fxCloses: {}, assets: {} });
    expect(h.points.map((p) => p.ret)).toEqual([0, expect.closeTo(0.1, 12), expect.closeTo(0.21, 12)]);
  });
  it("numbers that are not numbers are refused with a readable error, never stored as null", async () => {
    const b = new LocalBackend();
    await expect(b.setHolding({ mode: "shares", ticker: "AAPL", shares: NaN, avg_cost: 1 })).rejects.toThrow(/shares must be a number/);
    await expect(b.setHolding({ mode: "shares", ticker: "AAPL", shares: 1, avg_cost: "150,25" })).rejects.toThrow(/avg buy price must be a number/);
    await expect(b.addTrade({ ticker: "AAPL", side: "buy", shares: 1, price: Infinity })).rejects.toThrow(/price must be a number/);
    await expect(b.setCash("USD", NaN)).rejects.toThrow(/cash amount must be a number/);
    expect((await b.exportData()).txs).toEqual([]);
    expect((await b.exportData()).cash).toEqual({});
  });
  it("restoring a code from the PC keeps this phone's settings", async () => {
    const b = new LocalBackend();
    await b.patchSettings({ base_currency: "EUR" });
    await b.importData({ v: 1, next_id: 2, txs: [tx(1, "buy", 1, 100)], cash: {}, assets: {}, watchlist: [], settings: {} });
    expect((await b.settings()).base_currency).toBe("EUR");
    expect((await b.exportData()).txs.length).toBe(1);
    await b.importData({ v: 1, next_id: 1, txs: [], cash: {}, assets: {}, watchlist: [], settings: { base_currency: "ILS" } });
    expect((await b.settings()).base_currency).toBe("ILS");      // a phone backup brings its own settings
  });
  it("an Alpaca key never leaves in a backup, and a restored backup keeps this device's key", async () => {
    const b = new LocalBackend();
    await b.patchSettings({ sources: { alpaca_key_id: "PKTESTKEY1", alpaca_secret: "abcdefghij1234" } });
    const out = await b.exportData();
    expect(JSON.stringify(out)).not.toContain("abcdefghij1234");
    expect(JSON.stringify(out)).not.toContain("PKTESTKEY1");
    await b.importData({ ...out, settings: { base_currency: "ILS" } });
    expect((await b.settings()).sources?.alpaca_secret).toBe("abcdefghij1234");
  });
});

describe("quotes while a market is closed", () => {
  it("are asked again every 10 minutes, not on each refresh; a forced refresh still asks", async () => {
    const b = new LocalBackend();
    await b.patchSettings({ refresh_seconds: 15 });
    const start = Date.now();
    const asked = () => calls.filter((u) => u.includes("/v8/finance/chart/XYZ.TA") && u.includes("interval=5m")).length;
    try {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(start);
      expect((await b.quotes(["XYZ.TA"]))["XYZ.TA"].market_state).toBe("closed");
      expect(asked()).toBe(1);
      vi.setSystemTime(start + 120_000);                     // past the 15 s refresh, inside the 10 minutes
      await b.quotes(["XYZ.TA"]);
      expect(asked()).toBe(1);
      await b.quotes(["XYZ.TA"], true);
      expect(asked()).toBe(2);
      vi.setSystemTime(start + 120_000 + 601_000);
      await b.quotes(["XYZ.TA"]);
      expect(asked()).toBe(3);
    } finally { vi.useRealTimers(); }
  });
});

describe("dividends on the phone", () => {
  it("reads each stock's dividends once (agorot as shekels), estimates the income and lists what failed", async () => {
    const day = (d: string) => Date.parse(`${d}T13:30:00Z`) / 1000;
    const asked: string[] = [];
    setHttp(async (url) => {
      const u = new URL(url);
      const sym = decodeURIComponent(u.pathname.split("/").pop()!);
      if (url.includes("events=div")) {
        asked.push(sym);
        if (sym === "NVDA") return { status: 500, data: "down" };
        const cur = sym === "XYZ.TA" ? "ILA" : "USD";
        return { status: 200, data: { chart: { error: null, result: [{ meta: { symbol: sym, currency: cur }, timestamp: [],
          events: { dividends: { a: { date: day("2025-06-02"), amount: sym === "XYZ.TA" ? 50 : 0.25 } } }, indicators: { quote: [{ close: [] }] } }] } } };
      }
      if (u.pathname.startsWith("/v8/finance/chart/") && PX[sym]) return { status: 200, data: chartJson(sym, url) };
      return { status: 404, data: null };
    });
    const b = new LocalBackend();
    await b.importData({ v: 1, next_id: 4, txs: [tx(1, "buy", 4, 100, "2025-01-02"), { ...tx(2, "buy", 10, 50, "2025-01-02"), ticker: "XYZ.TA" },
      { ...tx(3, "buy", 1, 100, "2025-01-02"), ticker: "NVDA" }], cash: {}, assets: {}, watchlist: [], settings: {} });
    const d = await b.dividends();
    expect(d.rows.map((r) => [r.year, r.ticker, r.currency, r.amount])).toEqual([["2025", "XYZ.TA", "ILS", 5], ["2025", "AAPL", "USD", 1]]);
    expect(d.unread).toEqual(["NVDA"]);
    const n = asked.length;
    expect((await b.dividends()).unread).toEqual(["NVDA"]);
    expect(asked.length).toBe(n);                                    // kept in memory (a failed one is asked again after 10 minutes)
  });
});

describe("watchlist notes and price alerts on the phone (the PC's test_price_alerts)", () => {
  it("keeps a note when watched again, and checks the levels", async () => {
    const b = new LocalBackend();
    await b.watch("NVDA");
    await b.watchNote("NVDA", "  wait for earnings  ");
    await b.watch("NVDA");
    expect((await b.watchlist())[0].note).toBe("wait for earnings");
    await b.watchNote("NVDA", "");
    expect((await b.watchlist())[0].note).toBeNull();
    await expect(b.watchNote("AAPL", "x")).rejects.toThrow(/not on the watchlist/);
    expect((await b.setPriceAlert("aapl", 210, 300)).ticker).toBe("AAPL");
    await expect(b.setPriceAlert("NVDA", 120, 110)).rejects.toThrow(/under/);
    await expect(b.setPriceAlert("NVDA", -1, null)).rejects.toThrow(/above 0/);
    await expect(b.setPriceAlert("NVDA", null, NaN)).rejects.toThrow(/must be a number/);
    expect((await b.priceAlerts()).map((a) => a.ticker)).toEqual(["AAPL"]);
    await b.setPriceAlert("AAPL", null, null);
    expect(await b.priceAlerts()).toEqual([]);
  });
  it("a backup carries the price alerts", async () => {
    const b = new LocalBackend();
    await b.setPriceAlert("AAPL", 150, null);
    const x = await readExtras();
    setKV(memoryKV());
    expect(await writeExtras(JSON.parse(JSON.stringify({ ...x, "pi.price-alerts": { ...(x["pi.price-alerts"] as object), "bad ticker": { below: 1 }, NVDA: { below: -5 } } }))))
      .toContain("price alerts");
    expect((await new LocalBackend().priceAlerts()).map((a) => [a.ticker, a.below, a.above])).toEqual([["AAPL", 150, null]]);
  });
});

describe("officials on the Filings card (phone)", () => {
  it("are read from memory only: nothing before the Insiders tab has read the reports", async () => {
    const before = calls.length;
    expect(await new LocalBackend().officialsIfRead("NVDA")).toBeNull();
    expect(calls.length).toBe(before);                               // no request started
  });
});

describe("a saved portfolio that cannot be read", () => {
  it("is never replaced by an empty one: a copy is kept and writes are refused", async () => {
    const kv = memoryKV(); setKV(kv);
    await kv.set("pi.data.v1", '{"v":1,"txs":[{"id":1');           // cut short
    const b = new LocalBackend();
    await expect(b.portfolio()).rejects.toThrow(/could not be read/);
    await expect(b.addTrade({ ticker: "AAPL", side: "buy", shares: 1, price: 1 })).rejects.toThrow(/could not be read/);
    expect(await kv.get("pi.data.v1")).toBe('{"v":1,"txs":[{"id":1');
    expect(await kv.get(BROKEN)).toBe('{"v":1,"txs":[{"id":1');
  });
  it("a restored backup replaces it, and the copy stays", async () => {
    const kv = memoryKV(); setKV(kv);
    await kv.set("pi.data.v1", "not json");
    const b = new LocalBackend();
    await b.importData({ v: 1, next_id: 2, txs: [tx(1, "buy", 1, 100)], cash: {}, assets: {}, watchlist: [], settings: {} });
    expect((await b.exportData()).txs.length).toBe(1);
    expect(await kv.get(BROKEN)).toBe("not json");
  });
  it("a missing one is simply empty", async () => {
    expect((await new LocalBackend().exportData()).txs).toEqual([]);
  });
  it("an import keeps only the document's own fields", async () => {
    const b = new LocalBackend();
    await b.importData({ v: 1, next_id: 1, txs: [], cash: {}, assets: {}, watchlist: [], settings: {}, extras: { x: 1 }, junk: 2 } as never);
    expect(Object.keys(await b.exportData()).sort()).toEqual(["assets", "cash", "next_id", "settings", "txs", "v", "watchlist"]);
  });
});

describe("phone backup extras", () => {
  it("carries theses, planets, alert choices and the recap; alerts come back off", async () => {
    const kv = memoryKV(); setKV(kv);
    await kv.set("pi.theses.v1", JSON.stringify({ AAPL: { ticker: "AAPL", why: "moat" } }));
    await kv.set("pi.planets", JSON.stringify([{ id: "p1", name: "Mine", spec: { kind: "custom", tickers: ["AAPL"] } }]));
    await kv.set("pi.notify", JSON.stringify({ enabled: true, follow: ["NVDA"] }));
    await kv.set("pi.notify.market", JSON.stringify({ on: true, preset: "calm" }));
    await kv.set("pi.notify.ingested", JSON.stringify({ AAPL: 1 }));          // device bookkeeping: not part of a backup
    const x = await readExtras();
    expect(Object.keys(x).sort()).toEqual(["pi.notify", "pi.notify.market", "pi.planets", "pi.theses.v1"]);
    setKV(memoryKV());
    const done = await writeExtras(JSON.parse(JSON.stringify({ ...x, "pi.other": 1, "pi.theses.v1": { ...(x["pi.theses.v1"] as object), BAD: 5 } })));
    expect(done).toEqual(["theses", "planets", "alert choices"]);
    expect(await store.getJson("pi.notify", {})).toEqual({ enabled: false, follow: ["NVDA"] });
    expect(await store.getJson<{ on: boolean }>("pi.notify.market", { on: true })).toMatchObject({ on: false });
    expect(Object.keys(await store.getJson("pi.theses.v1", {}))).toEqual(["AAPL"]);
    expect(await store.get("pi.other")).toBeNull();
  });
  it("ignores anything that is not an object", async () => {
    expect(await writeExtras(null)).toEqual([]);
    expect(await writeExtras([1, 2])).toEqual([]);
  });
});

// ---------------------------------------------------------------- stock splits (same cases as tests/test_splits.py)
import { asOf, splitAdjust, splitFactor } from "./portfolio";

describe("stock splits", () => {
  const tx = (o: Partial<Tx>): Tx => ({ id: 1, ticker: "X", side: "buy", shares: 10, price: 400, fee: 0, date: "2023-03-01", cost_known: 1, source: "trade", note: null, ...o });
  it("counts a trade from before a split in today's shares, money unchanged", () => {
    const [a, b] = splitAdjust([tx({}), tx({ id: 2, shares: 5, price: 50, date: "2024-09-01" })], { X: [["2024-06-10", 10]] });
    expect([a.shares, a.price, a.split_factor]).toEqual([100, 40, 10]);
    expect(a.shares * a.price).toBe(4000);
    expect(b.shares).toBe(5);
    expect(buildPositions([a, b]).get("X")!.shares).toBe(105);
  });
  it("several splits, reverse splits, and the split day itself", () => {
    const sp: [string, number][] = [["2020-08-31", 4], ["2024-06-10", 10]];
    expect(splitFactor(tx({ date: "2019-01-01" }), sp)).toBe(40);
    expect(splitFactor(tx({ date: "2024-06-10" }), sp)).toBe(1);          // a trade on the split day is already post-split
    expect(splitFactor(tx({ date: "2024-06-09" }), sp)).toBe(10);
    expect(splitAdjust([tx({ shares: 1, date: "2019-01-01" })], { X: [["2022-01-01", 0.1]] })[0].shares).toBeCloseTo(0.1);
  });
  it("a typed holding is only adjusted for splits after the day it was typed", () => {
    const sp: [string, number][] = [["2024-06-10", 10]];
    expect(splitFactor(tx({ source: "shares", date: "2023-01-01", created_at: "2023-01-01" }), sp)).toBe(10);
    expect(splitFactor(tx({ source: "shares", date: "2023-01-01", created_at: "2026-11-01" }), sp)).toBe(1);
    expect(splitFactor(tx({ source: "shares", date: "2023-01-01" }), sp)).toBe(1);        // unknown: left alone
    expect(asOf(tx({ source: "amount", created_at: "2025-02-03" }))).toBe("2025-02-03");
  });
});

// ---------------------------------------------------------------- news relevance
import { newsRelevance, pickNews } from "./yahoo";

describe("stock news is about the stock", () => {
  const n = (title: string, tags: string[], t = 0) => ({ title, link: "https://x.test/" + title.length, relatedTickers: tags, providerPublishTime: t });
  it("drops headlines that neither carry the ticker nor name the company", () => {
    const items = [n("Oil prices jump as tensions rise", ["CL=F", "XOM"], 9), n("MetLife tops insurer ranking", ["MET"], 1),
                   n("Meta unveils new headset", ["META"], 8), n("Insurers rally; MetLife leads", [], 2)];
    expect(pickNews(items, "MET", "MetLife, Inc.").map((x) => x.title)).toEqual(["MetLife tops insurer ranking", "Insurers rally; MetLife leads"]);
  });
  it("counts a market round-up tagged with many tickers less than a story about the stock", () => {
    const roundup = n("Stocks to watch this week", ["AAPL", "MSFT", "T", "VZ", "KO", "PEP"], 9), own = n("AT&T raises its dividend", ["T"], 1);
    expect(newsRelevance(own, "T", "AT&T Inc.")).toBeGreaterThan(newsRelevance(roundup, "T", "AT&T Inc."));
    expect(pickNews([roundup, own], "T", "AT&T Inc.")[0].title).toBe("AT&T raises its dividend");
  });
  it("matches foreign listings by their base symbol and never matches a one-letter word in a title", () => {
    expect(newsRelevance(n("Barclays wins approval", ["BARC"]), "BARC.L", "Barclays PLC")).toBeGreaterThan(0);
    expect(newsRelevance(n("What a week for markets", []), "T", "AT&T Inc.")).toBe(0);
  });
});

describe("value over time goes back past a recent IPO (same rule as the PC)", () => {
  it("follows the other holdings before the new one existed, and ends at today's value", () => {
    const dates = Array.from({ length: 40 }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10));
    const m = (from: number, f: (i: number) => number) => new Map(dates.slice(from).map((d, i) => [d, f(from + i)] as [string, number]));
    const tx = (id: number, t: string, sh: number): Tx => ({ id, ticker: t, side: "buy", shares: sh, price: 1, fee: 0, date: "2025-06-01", cost_known: 1, source: "trade", note: null });
    const A = (t: string) => ({ ticker: t, name: t, kind: "stock", currency: "USD", exchange: null, sector: null, industry: null, country: null });
    const aaa = (i: number) => 100 + i, neu = (i: number) => 50 + 2 * i;
    const h = historySeries({ txs: [tx(1, "AAA", 2), tx(2, "NEW", 3)], mode: "current", base: "USD", start: dates[0],
                              closes: { AAA: m(0, aaa), NEW: m(15, neu) }, fxCloses: {}, assets: { AAA: A("AAA"), NEW: A("NEW") } });
    const v = new Map(h.points.map((p) => [p.date, p.value]));
    expect(h.points[0].date).toBe(dates[0]);                                       // not cut at the listing
    expect(h.joined).toEqual([{ ticker: "NEW", from: dates[15] }]);
    expect(v.get(dates[39])).toBeCloseTo(2 * aaa(39) + 3 * neu(39), 9);             // today's real value
    expect(v.get(dates[10])! / v.get(dates[11])!).toBeCloseTo(aaa(10) / aaa(11), 12);   // before: AAA's change
    expect(v.get(dates[20])! / v.get(dates[21])!).toBeCloseTo((2 * aaa(20) + 3 * neu(20)) / (2 * aaa(21) + 3 * neu(21)), 12);
  });
});

import { parseCalendar } from "./yahoo";
describe("stock calendar", () => {
  const today = new Date(2020, 4, 1, 12);                    // local noon: the phone's own calendar day
  const at = (d: string) => ({ raw: Date.parse(`${d}T00:00:00Z`) / 1000 });
  it("takes the next earnings day and the dividend, in major units", () => {
    const c = parseCalendar("X.L", {
      calendarEvents: { earnings: { earningsDate: [at("2020-04-20"), at("2020-07-30")] }, exDividendDate: at("2020-05-08"), dividendDate: at("2020-05-20") },
      summaryDetail: { dividendRate: { raw: 120 }, dividendYield: { raw: 0.0312 } },
      defaultKeyStatistics: { lastDividendValue: { raw: 30 }, lastDividendDate: at("2020-02-10") }, price: { currency: "GBp", regularMarketPrice: { raw: 3846 } },
    }, today);
    expect(c.earnings).toEqual({ next: "2020-07-30", in_days: 90, last: null });
    expect(c.dividends?.rate).toBeCloseTo(1.2, 9);
    expect(c.dividends?.yield_pct).toBeCloseTo(3.12, 9);
    expect(c.dividends).toMatchObject({ ex_date: "2020-05-08", pay_date: "2020-05-20", last: { date: "2020-02-10", amount: 0.3 } });
  });
  it("gives nothing it does not know", () => {
    expect(parseCalendar("Y", {}, today)).toEqual({ ticker: "Y", earnings: { next: null, in_days: null, last: null }, dividends: null });
  });
});

// ---------------------------------------------------------------- what moved the portfolio
// The same sample as tests/test_attribution.py on the PC: the phone's port must give the same numbers.
import { attribute, explain, historyBuild, lineParts, liveFrame, type Frame } from "./portfolio";
describe("attribution (same math and sample as tests/test_attribution.py)", () => {
  // AAA (USD) is held, then 3 more are bought on day 2 at 11.50 (fee 1). BBB (EUR, base USD) is sold on day 3 at 22.50
  // (fee 0.50) while the euro falls from 1.20 to 1.00.
  const SAMPLE: Frame = {
    dates: ["2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05"],
    cols: {
      AAA: { px: [10, 11, 12, 11], fx: [1, 1, 1, 1], sh: [5, 5, 8, 8], tr: [[2, 3, 11.5, 1]], cur: "USD", fx_known: true },
      BBB: { px: [20, 20, 21, 22], fx: [1.1, 1.2, 1.2, 1.0], sh: [2, 2, 2, 0], tr: [[3, -2, 22.5, 0.5]], cur: "EUR", fx_known: true },
    },
    line: [94, 103, 146.4, 88], scale: null, from_empty: false, missing: [],
  };
  const close = (got: number[], want: number[]) => got.forEach((g, i) => expect(g).toBeCloseTo(want[i], 9));

  it("each day: price + currency + flow is the value change", () => {
    const p = attribute(SAMPLE.cols, 4);
    close(p.AAA.price, [0, 5, 10.5, 2.5]); close(p.AAA.fx, [0, 0, 0, 0]); close(p.AAA.flow, [0, 0, 35.5, 35.5]);
    close(p.BBB.price, [0, 0, 2.4, 5.3]); close(p.BBB.fx, [0, 4, 4, -4.8]); close(p.BBB.flow, [0, 0, 0, -44.5]);
    for (let i = 0; i < 4; i++) {
      const got = Object.values(p).reduce((a, x) => a + x.price[i] + x.fx[i] + x.flow[i], 0);
      expect(got).toBeCloseTo(SAMPLE.line[i] - SAMPLE.line[0], 9);
    }
  });
  it("ranks holdings and adds up", () => {
    const a = explain(SAMPLE, "USD");
    expect(a.exact).toBe(true);
    expect([a.from, a.to]).toEqual(["2026-03-02", "2026-03-05"]);
    expect(a.rows.map((r) => r.ticker)).toEqual(["AAA", "BBB"]);
    const [aaa, bbb] = a.rows;
    expect(aaa.gain).toBeCloseTo(2.5, 9); expect(aaa.fx).toBeNull(); expect(aaa.flow).toBeCloseTo(35.5, 9);
    expect(aaa.pct!).toBeCloseTo(2.5 / (50 + 35.5), 12);
    expect(bbb.gain).toBeCloseTo(0.5, 9); expect(bbb.price).toBeCloseTo(5.3, 9); expect(bbb.fx!).toBeCloseTo(-4.8, 9);
    expect(bbb.pct!).toBeCloseTo(0.5 / 44, 12);
    expect(a.gain!).toBeCloseTo(3, 9); expect(a.flows!).toBeCloseTo(-9, 9);
    expect(a.start_value! + a.gain! + a.flows!).toBeCloseTo(a.end_value!, 9);
    expect(a.pct!).toBeCloseTo(3 / (94 + 35.5), 12);
  });
  it("parts that do not add up show nothing", () => {
    const broken = { ...SAMPLE, line: [94, 103, 146.4, 90] };
    const a = explain(broken, "USD");
    expect(a.exact).toBe(false); expect(a.rows).toEqual([]); expect(a.gain).toBeNull();
    expect(lineParts(broken)).toBeNull();
  });
  it("line parts are running totals per point", () => {
    expect(lineParts(SAMPLE)).toEqual({ tickers: ["AAA", "BBB"], gain: [[0, 5, 10.5, 2.5], [0, 4, 6.4, 0.5]], flow: [0, 0, 35.5, -9] });
  });
  it("from nothing, the first day's buys are flows", () => {
    const a = explain({ dates: ["d0", "d1"], cols: { AAA: { px: [10, 12], fx: [1, 1], sh: [4, 4], tr: [[0, 4, 9, 0]], cur: "USD", fx_known: true } },
                        line: [40, 48], scale: null, from_empty: true, missing: [] }, "USD");
    expect(a.start_value).toBe(0); expect(a.flows!).toBeCloseTo(36, 9); expect(a.gain!).toBeCloseTo(12, 9);
  });
  it("since the last close: live prices, today's trades as flows (as test_since_the_last_close...)", () => {
    const tx = (id: number, t: string, sh: number, p: number, date: string): Tx => ({ id, ticker: t, side: "buy", shares: sh, price: p, fee: 0, date, cost_known: 1, source: "trade", note: null });
    const q = (price: number, prev: number) => ({ price, prev_close: prev, currency: "USD", change_pct: null, fetched_at: 0 });
    const a = explain(liveFrame({ txs: [tx(1, "AAPL", 10, 150, "2024-01-02"), tx(2, "NVDA", 5, 95, "2026-11-28")], today: "2026-11-28", base: "USD",
                                  quotes: { AAPL: q(200, 196), NVDA: q(100, 102) }, fxQuote: () => null }), "USD");
    const rows = Object.fromEntries(a.rows.map((r) => [r.ticker, r]));
    expect(rows.AAPL.gain).toBeCloseTo(40, 9);
    expect(rows.NVDA.gain).toBeCloseTo(25, 9); expect(rows.NVDA.flow).toBeCloseTo(475, 9);
    expect(a.start_value).toBeCloseTo(1960, 9); expect(a.end_value).toBeCloseTo(2500, 9);
  });
  it("the history's parts follow the chained line past a recent IPO, and actual holdings count trades as flows", () => {
    const dates = Array.from({ length: 40 }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10));
    const m = (from: number, f: (i: number) => number) => new Map(dates.slice(from).map((d, i) => [d, f(from + i)] as [string, number]));
    const tx = (id: number, t: string, sh: number, side: "buy" | "sell" = "buy", date = "2025-06-01", price = 1): Tx =>
      ({ id, ticker: t, side, shares: sh, price, fee: 0, date, cost_known: 1, source: "trade", note: null });
    const A = (t: string, currency = "USD") => ({ ticker: t, name: t, kind: "stock", currency, exchange: null, sector: null, industry: null, country: null });
    const aaa = (i: number) => 100 + i, neu = (i: number) => 50 + 2 * i;
    const h = historySeries({ txs: [tx(1, "AAA", 2), tx(2, "NEW", 3)], mode: "current", base: "USD", start: dates[0],
                              closes: { AAA: m(0, aaa), NEW: m(15, neu) }, fxCloses: {}, assets: { AAA: A("AAA"), NEW: A("NEW") } });
    const lp = h.parts!;
    for (let i = 1; i < h.points.length; i++)
      expect(lp.gain.reduce((s, g) => s + g[i] - g[0], 0)).toBeCloseTo(h.points[i].value - h.points[0].value, 1);
    expect(lp.flow.every((f) => f === 0)).toBe(true);
    const act = historySeries({ txs: [tx(1, "AAA", 2, "buy", dates[0], 100), tx(2, "EUX", 10, "buy", dates[5], 20), tx(3, "AAA", 1, "sell", dates[30], 131)],
                                mode: "actual", base: "USD", start: dates[0], closes: { AAA: m(0, aaa), EUX: m(0, (i) => 20 + i / 4) },
                                fxCloses: { EUR: m(0, (i) => 1.1 + i / 200) }, assets: { AAA: A("AAA"), EUX: A("EUX", "EUR") } });
    const ap = act.parts!, pts = act.points;
    const moved = ap.gain.reduce((s, g) => s + g[pts.length - 1] - g[0], 0) + ap.flow[pts.length - 1] - ap.flow[0];
    expect(moved).toBeCloseTo(pts[pts.length - 1].value - pts[0].value, 1);
  });
});
describe("LocalBackend.attribution", () => {
  it("1D: each holding's move since the last close, adding up to the change", async () => {
    const b = new LocalBackend();
    await b.setHolding({ mode: "shares", ticker: "AAPL", shares: 10, avg_cost: 150, date: "2024-01-02" });
    await b.setHolding({ mode: "shares", ticker: "NVDA", shares: 5, avg_cost: 90, date: "2024-01-02" });
    const a = await b.attribution("1d");
    expect(a.range).toBe("1D");
    expect(a.exact).toBe(true);
    expect(a.rows.map((r) => [r.ticker, Math.round(r.gain * 100) / 100])).toEqual([["AAPL", 40], ["NVDA", -10]]);
    expect(a.start_value! + a.gain! + a.flows!).toBeCloseTo(a.end_value!, 9);
  });
});

describe("a holding typed without a date", () => {
  const closes = { AAPL: new Map([["2026-11-02", 100], ["2026-11-03", 110], ["2026-11-04", 121]]), VOO: new Map([["2026-11-02", 600], ["2026-11-03", 610], ["2026-11-04", 620]]) };
  const txs: Tx[] = [tx(1, "buy", 1, 90, "2026-10-01"),
    { ...tx(2, "buy", 2, 400, "2026-11-03"), ticker: "VOO", source: "shares", created_at: "2026-11-03 10:00:00" }];
  const gain = (whole: boolean) => {
    const f = historyBuild({ txs, mode: "actual", base: "USD", start: "2026-11-01", closes, fxCloses: {}, assets: {}, whole }).frame;
    return explain(f, "USD").rows.find((r) => r.ticker === "VOO")!.gain;
  };
  it("comes in at that day's close: its past gain is not this week's; MAX still counts from the price paid", () => {
    expect(gain(false)).toBeCloseTo(20, 9);              // 2 x (620 - 610)
    expect(gain(true)).toBeCloseTo(440, 9);              // 2 x (620 - 400)
  });
});

describe("extended hours", () => {
  it("only for US listings, and never while the US market is open", () => {
    const at = (iso: string) => Date.parse(iso) / 1000;
    const res = (tz: string, end: number, bar: number) => ({ meta: { currency: "USD", regularMarketPrice: 100, previousClose: 99, exchangeTimezoneName: tz, instrumentType: "EQUITY",
      dataGranularity: "5m", regularMarketTime: end, gmtoffset: 0, currentTradingPeriod: { regular: { start: end - 23400, end } } },
      timestamp: [end - 23400 - 3600, bar], indicators: { quote: [{ close: [100, 101] }] } }) as never;
    const close = at("2026-12-14T21:00:00Z"), bar = close + 1800;                       // a Monday, 16:00 and 16:30 New York
    expect(parseQuote("NVDA", res("America/New_York", close, bar), bar + 60).quote.ext?.session).toBe("post");
    expect(parseQuote("NVDA", res("America/New_York", close, bar - 2400), close - 3600).quote.ext).toBeNull();
    expect(parseQuote("ASML.AS", res("Europe/Amsterdam", close, bar), bar + 60).quote.ext).toBeNull();
  });
});
