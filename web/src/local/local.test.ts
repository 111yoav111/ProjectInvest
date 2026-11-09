import { beforeEach, describe, expect, it } from "vitest";
import { buildPrompt, decodeReport, encodeReport } from "./advisor";
import { LocalBackend } from "./backend";
import { setHttp } from "./http";
import { buildPositions, historySeries, snapshot, type Tx } from "./portfolio";
import { memoryKV, setKV } from "./storage";
import { normCurrency, parseQuote, previousClose } from "./yahoo";

// ---------------------------------------------------------------- fake Yahoo
const DAY = 86400;
const T0 = Date.UTC(2026, 10, 2) / 1000;          // Mon 2026-11-02 00:00 UTC
const PX: Record<string, { cur: string; closes: number[]; type: string; name: string }> = {
  AAPL: { cur: "USD", closes: [190, 192, 194, 196, 200], type: "EQUITY", name: "Apple Inc." },
  NVDA: { cur: "USD", closes: [110, 108, 104, 102, 100], type: "EQUITY", name: "NVIDIA" },
  "TEVA.TA": { cur: "ILA", closes: [4800, 4850, 4900, 4900, 5000], type: "EQUITY", name: "Teva" },   // agorot
  "BTC-USD": { cur: "USD", closes: [59000, 59500, 60000, 59000, 60000], type: "CRYPTOCURRENCY", name: "Bitcoin USD" },
  "ILSUSD=X": { cur: "USD", closes: [0.25, 0.25, 0.25, 0.25, 0.25], type: "CURRENCY", name: "ILS/USD" },
};
function chartJson(sym: string) {
  const p = PX[sym];
  const ts = p.closes.map((_, i) => T0 + i * DAY + 14 * 3600);
  return { chart: { error: null, result: [{
    meta: { symbol: sym, currency: p.cur, regularMarketPrice: p.closes[p.closes.length - 1], regularMarketTime: ts[ts.length - 1] + 3600,
            gmtoffset: 0, instrumentType: p.type, longName: p.name, exchangeName: "X" },
    timestamp: ts, indicators: { quote: [{ close: p.closes }] } }] } };
}
let calls: string[] = [];
function fakeYahoo() {
  calls = [];
  setHttp(async (url) => {
    calls.push(url);
    const u = new URL(url);
    if (u.pathname.startsWith("/v8/finance/chart/")) {
      const sym = decodeURIComponent(u.pathname.split("/").pop()!);
      return PX[sym] ? { status: 200, data: chartJson(sym) } : { status: 404, data: { chart: { result: null, error: { description: "Not found" } } } };
    }
    if (u.pathname.startsWith("/v1/finance/search")) {
      const q = (u.searchParams.get("q") || "").toUpperCase();
      return { status: 200, data: { quotes: Object.keys(PX).filter((s) => s.includes(q)).map((s) => ({ symbol: s, shortname: PX[s].name, quoteType: PX[s].type, sector: s === "AAPL" ? "Technology" : undefined })) } };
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
      txs: [{ ...tx(1, "buy", 100, 40), ticker: "TEVA.TA" }], cash: { USD: 900, ILS: 400 }, base: "USD", provider: "t",
      assets: { "TEVA.TA": { ticker: "TEVA.TA", name: "Teva", kind: "stock", currency: "ILS", exchange: null, sector: "Healthcare", industry: null, country: null } },
      quotes: { "TEVA.TA": { price: 50, prev_close: 49, currency: "ILS", change_pct: 50 / 49 - 1, fetched_at: 0 } },
      fx: (c) => (c === "USD" ? 1 : c === "ILS" ? 0.25 : null),
    });
    expect(s.invested_value).toBeCloseTo(1250);
    expect(s.cash_value).toBeCloseTo(1000);
    expect(s.holdings[0].pl).toBeCloseTo(250);
    expect(s.by_sector.map((g) => g.name).sort()).toEqual(["Cash", "Healthcare"]);
  });
  it("history: weekend start does not count stocks as zero", () => {
    const closes = { AAPL: new Map([["2026-11-02", 100], ["2026-11-03", 110]]), "BTC-USD": new Map([["2026-11-01", 50], ["2026-11-02", 50], ["2026-11-03", 60]]) };
    const txs: Tx[] = [{ ...tx(1, "buy", 1, 100, "2026-10-01") }, { ...tx(2, "buy", 1, 50, "2026-10-01"), ticker: "BTC-USD" }];
    const h = historySeries({ txs, mode: "current", base: "USD", start: "2026-11-01", closes, fxCloses: {}, assets: {} });
    expect(h.points.map((p) => p.date)).toEqual(["2026-11-02", "2026-11-03"]);
    expect(h.points[1].value).toBe(170);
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
    const { quote, meta } = parseQuote("TEVA.TA", chartJson("TEVA.TA").chart.result[0]);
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
    await expect(b.setHolding({ mode: "shares", ticker: "ZZZZ", shares: 1 })).rejects.toThrow(/No price/);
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
  it("imports reports once (dedupe by id)", async () => {
    const b = new LocalBackend();
    const r = { title: "NVDA", body: { summary: "x", sections: [] } };
    expect(await b.addReport(r, "sha1")).toBeTypeOf("number");
    expect(await b.addReport(r, "sha1")).toBeNull();
    expect((await b.reports()).length).toBe(1);
  });
});

describe("advisor handoff", () => {
  it("weights-only prompt has no money amounts; full has them", async () => {
    const b = new LocalBackend();
    await b.setHolding({ mode: "shares", ticker: "AAPL", shares: 10, avg_cost: 150 });
    await b.setCash("USD", 1000);
    const snap = await b.portfolio();
    const settings = await b.settings();
    const wq = buildPrompt({ question: "What to buy?", snap, settings, watchlist: ["NVDA"], share: "weights", reportsVia: "code", date: "2026-11-09" });
    expect(wq).toContain("/invest [phone reports=code] What to buy?");
    expect(wq).toContain("AAPL 66.7% pl+33%");
    expect(wq).not.toMatch(/2000|1000|USD,? total|=\d/);
    expect(wq).toContain("Profile: not set");
    const fq = buildPrompt({ question: "x", snap, settings, watchlist: [], share: "full", reportsVia: "github" });
    expect(fq).toContain("10sh @150USD =2000USD");
    expect(wq.length).toBeLessThan(400);                // compact: costs few tokens
  });
  it("report codes round-trip", async () => {
    const p = { v: 1 as const, title: "T", body: { summary: "hello", sections: [{ title: "1", signal: "neutral" as const }] } };
    const code = await encodeReport(p);
    expect(code.startsWith("PIR1:")).toBe(true);
    expect((await decodeReport(`blah ${code} blah`)).body.summary).toBe("hello");
    await expect(decodeReport("PIR1:abc")).rejects.toThrow(/incomplete/);
  });
  it("decodes codes made by the Python tool (invest.tools report pack)", async () => {
    const fromPython = "PIR1:PY4xCgIxFESvEqbehcRCMJ1gKwiWskhMoht2k0gSxbDsKWw9hxfwJp7EpBGm-DP_ff5MuIOzBsmkUYNjl4kVSqPBYJwqgXBizNFEVEYOOkTwA9bbDboGMmiRtDqKVMgFXSxbxlq6IoxyWlWOTl5l8AnxZq0IZcRe9p-3I9_Xk5yDt-SaU-9dQaOWyXhXH0z_QqwuzKW0KMaah1aYu3n-AQ";
    const p = await decodeReport(fromPython);
    expect(p.title).toBe("Py made");
    expect(p.body.summary).toBe("Schön ✓ from python");
    expect(p.tickers).toEqual(["AMD"]);
  });
});
