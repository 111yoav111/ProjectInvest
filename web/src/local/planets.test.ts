// Planets on the phone: the same cases as the PC's tests/test_planets.py. Offline: lists, quotes and closes are written here.
import { beforeEach, describe, expect, it } from "vitest";
import {
  build, clearMemo, type Closes, closesOf, cleanSaved, frameOf, links, load, logReturns, marketMembers, PageGone, pairCorr, parseMembers,
  score, sparkRows, specKey, yahooSymbol,
} from "./planets";
import { setHttp } from "./http";
import { LocalBackend } from "./backend";
import { memoryKV, setKV } from "./storage";

const SP = `<div><table class="wikitable sortable" id="constituents"><tbody>
<tr><th>Symbol</th><th>Security</th><th>GICS Sector</th><th>GICS Sub-Industry</th></tr>
<tr><td><a href="#">MMM</a></td><td>3M</td><td>Industrials</td><td>Industrial Conglomerates</td></tr>
<tr><td>BRK.B</td><td>Berkshire Hathaway<sup>[5]</sup></td><td>Financials</td><td>Multi-Sector Holdings</td></tr>
<tr><td>AAPL</td><td>Apple Inc.</td><td>Information Technology</td><td>Technology Hardware</td></tr>
<tr><td>AAPL</td><td>Apple again</td><td>Information Technology</td><td>x</td></tr>
</tbody></table>
<table class="wikitable"><tr><th>Date</th><th>Ticker</th></tr><tr><td>2025</td><td>XYZ</td></tr></table></div>`;
const FTSE = `<table class="wikitable"><tr><th>Company</th><th>EPIC</th><th>FTSE industry classification benchmark sector</th></tr>
<tr><td>BT Group</td><td>BT.A</td><td>Telecommunications</td></tr>
<tr><td>Shell</td><td>SHEL</td><td>Oil &amp; Gas Producers</td></tr>
<tr><td>Barclays</td><td>BARC</td><td>Banks</td></tr></table>`;
const TA = `<table class="wikitable"><tr><th colspan="3">TA-35 Components</th></tr>
<tr><th>Corporation</th><th>Ticker</th><th>Industry</th></tr>
<tr><td>OPC Energy Ltd [he]</td><td>OPCE</td><td>Energy</td></tr>
<tr><td>Airbus</td><td>AIR.PA</td><td>Aerospace &amp; Defence</td></tr>
<tr><td>Bank Leumi</td><td>LUMI</td><td>Banking</td></tr></table>`;
const NDX = `<table class="wikitable"><tr><th>Ticker</th><th>Company</th><th>ICB Industry</th><th>ICB Subsector</th></tr>
<tr><td>AMD</td><td>Advanced Micro Devices</td><td>Technology</td><td>Semiconductors</td></tr>
<tr><td>ABNB</td><td>Airbnb</td><td>Consumer Discretionary</td><td>Diversified Commercial Services</td></tr></table>`;

/** Seeded normal numbers (the tests never depend on chance or the date). */
function rng(seed: number) {
  let s = seed >>> 0;
  const u = () => { s = (s * 1664525 + 1013904223) >>> 0; return (s + 1) / 4294967297; };
  return (sd: number) => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u()) * sd;
}
/** A and B move together beyond the market; C and D only with the market. 300 weekdays from 2025-01-01. */
function closes(n = 300, seed = 1): Closes {
  const g = rng(seed);
  const mkt = Array.from({ length: n }, () => g(0.01)), pair = Array.from({ length: n }, () => g(0.01));
  const r: Record<string, number[]> = {
    A: mkt.map((m, i) => m + pair[i]), B: mkt.map((m, i) => m + pair[i] + g(0.002)), C: mkt.map((m) => m + g(0.01)), D: mkt.map((m) => m + g(0.01)),
  };
  const dates: string[] = [];
  for (let d = Date.parse("2025-01-01T00:00:00Z"); dates.length < n; d += 86400_000) { const w = new Date(d).getUTCDay(); if (w && w < 6) dates.push(new Date(d).toISOString().slice(0, 10)); }
  const c: Record<string, (number | null)[]> = {};
  for (const [k, v] of Object.entries(r)) { let acc = 0; c[k] = v.map((x) => 100 * Math.exp((acc += x))); }
  return { dates, c };
}

beforeEach(() => clearMemo());

describe("planets on the phone", () => {
  it("reads a member table with its sectors", () => {
    expect(parseMembers(SP, "")).toEqual([{ t: "MMM", n: "3M", s: "Industrials" }, { t: "BRK-B", n: "Berkshire Hathaway", s: "Financial Services" },
                                          { t: "AAPL", n: "Apple Inc.", s: "Technology" }]);
    expect(parseMembers(FTSE, ".L").map((r) => [r.t, r.s])).toEqual([["BT-A.L", "Communication Services"], ["SHEL.L", "Energy"], ["BARC.L", "Financial Services"]]);
    expect(parseMembers(TA, ".TA")).toEqual([{ t: "OPCE.TA", n: "OPC Energy Ltd", s: "Energy" }, { t: "AIR.PA", n: "Airbus", s: "Industrials" },
                                             { t: "LUMI.TA", n: "Bank Leumi", s: "Financial Services" }]);
    expect(parseMembers(NDX, "").map((r) => [r.t, r.s])).toEqual([["AMD", "Technology"], ["ABNB", "Consumer Cyclical"]]);
  });

  it("a member list moved to its own page", async () => {
    const asked: string[] = [];
    const rows = await marketMembers("ndx", async (page) => {
      asked.push(page);
      if (page === "List of NASDAQ-100 companies") throw new PageGone("gone");
      return SP.replace("</tbody>", Array.from({ length: 10 }, (_, i) => `<tr><td>T${i}</td><td>Co ${i}</td><td>Energy</td></tr>`).join("") + "</tbody>");
    });
    expect(asked).toEqual(["List of NASDAQ-100 companies", "Nasdaq-100"]);
    expect(rows.length).toBe(13);
    await expect(marketMembers("dow", async () => "<p>no table</p>")).rejects.toThrow(/member table was not found/);
  });

  it("Yahoo symbols", () => {
    expect(yahooSymbol("NYSE: XOM", "")).toBe("XOM");
    expect(yahooSymbol("AI.PA", ".PA")).toBe("AI.PA");
    expect(yahooSymbol("TEVA", ".TA")).toBe("TEVA.TA");
    expect(yahooSymbol("—", "")).toBeNull();
  });

  it("the score explains each check and needs two (no AI: the phone has no advisor scans)", () => {
    const q = { averageAnalystRating: "1.8 - Buy", regularMarketPrice: 110, twoHundredDayAverage: 100, fiftyTwoWeekHigh: 115, epsTrailingTwelveMonths: 4, epsForward: 5 };
    const s = score(q, 0.3, 0.1);
    expect(s.parts.map((p) => p.k)).toEqual(["analysts", "trend", "momentum", "outlook"]);
    expect(s.parts[0].text).toBe("Analysts' mean rating 1.8 (Buy)");
    expect(s.parts[1].text).toBe("Price +10% vs its 200-day average, 4% below its 52-week high");
    expect(s.parts[2].text).toBe("12-month return +30% (this planet's median +10%)");
    expect(s.parts[3].s).toBe(1);
    expect(s.score! > 0 && s.score! <= 1).toBe(true);
    expect(score({ averageAnalystRating: "4.6 - Sell" }, null, null).score).toBeNull();
    expect(score({ averageAnalystRating: "4.0 - Underperform", epsTrailingTwelveMonths: -1, epsForward: -0.5 }, null, null).score!).toBeLessThan(-0.5);
  });

  it("finds stocks that move together beyond the market, also across holidays on one exchange", () => {
    const sec = { A: "Tech", B: "Tech", C: "Energy", D: "Energy" };
    const [st] = links(closes(), sec);
    expect(st[0].slice(0, 2)).toEqual(["A", "B"]);
    expect(st[0][2]).toBeGreaterThan(0.9);
    expect(st.every(([a, b, r]) => !(new Set([a, b]).has("C") && new Set([a, b]).has("D")) || r < 0.45)).toBe(true);
    const c = closes();
    c.c.A = c.c.A.map((v, i) => (i % 12 === 0 ? null : v)); c.c.B = c.c.B.map((v, i) => (i % 12 === 0 ? null : v));
    const [st2] = links(c, sec);
    expect(st2[0].slice(0, 2)).toEqual(["A", "B"]);
    expect(st2[0][2]).toBeGreaterThan(0.9);
  });

  it("a return spans a day the stock did not trade; a zero close is no price", () => {
    const [a, b] = logReturns([[100, null, 110, 121], [50, 50, 0, 55]]);
    expect(Number.isNaN(a[0]) && Number.isNaN(a[1])).toBe(true);
    expect(a[2]).toBeCloseTo(Math.log(1.1), 12); expect(a[3]).toBeCloseTo(Math.log(1.1), 12);
    expect(b[1]).toBe(0); expect(Number.isNaN(b[2])).toBe(true); expect(b[3]).toBeCloseTo(Math.log(1.1), 12);
  });

  it("pair correlation: pairwise complete Pearson, too few shared days or a flat line give none", () => {
    const g = rng(4);
    const xs = Array.from({ length: 4 }, () => Float64Array.from({ length: 200 }, () => g(0.01)));
    xs[1] = Float64Array.from(xs[0], (v, i) => (i % 10 === 0 ? NaN : v * 2 + 1));
    xs[2].fill(0);
    for (let i = 0; i < 120; i++) xs[3][i] = NaN;
    const c = pairCorr(xs, 100);
    expect(c[0][1]).toBeCloseTo(1, 12);
    expect(Number.isNaN(c[0][2])).toBe(true);
    expect(Number.isNaN(c[0][3])).toBe(true);
    expect(c[0][0]).toBeCloseTo(1, 12);
  });

  it("builds a planet: markets merge, caps in dollars, a stock without a quote scored from its closes", async () => {
    const lists: Record<string, { t: string; n: string; s: string }[]> = {
      sp500: [{ t: "A", n: "A Co", s: "Technology" }, { t: "B", n: "B Co", s: "Technology" }],
      ftse100: [{ t: "C", n: "C plc", s: "Energy" }, { t: "A", n: "A Co", s: "Technology" }],
    };
    const soon = Date.parse("2026-03-05T21:00:00Z") / 1000;
    const quotes = [{ symbol: "A", currency: "USD", marketCap: 2e9, regularMarketChangePercent: 1.5, averageAnalystRating: "2.0 - Buy", earningsTimestamp: soon },
                    { symbol: "C", currency: "GBp", marketCap: 1e11, regularMarketChangePercent: -0.4 }];
    const stages: string[] = [];
    const cl = closes();
    const d = await build({ markets: ["sp500", "ftse100"], tickers: [], portfolio: false, sectors: [] }, [], (s) => stages.push(s), {
      membersOf: async (m) => lists[m], quotesOf: async () => quotes, closesOf: async () => cl, fxOf: async () => ({ USD: 1, GBP: 1.25 }),
      sectorOf: async () => null,
    }, "2026-03-02");
    const by = new Map(d.members.map((m) => [m.t, m]));
    expect(by.get("A")!.mk).toEqual(["sp500", "ftse100"]);
    expect(by.get("C")!.cur).toBe("GBP");
    expect(by.get("C")!.cap).toBe(125_000_000_000);
    expect(by.get("A")!.earn).toBe("2026-03-05");
    const b = cl.c.B as number[];
    expect(by.get("B")!.cap).toBeNull();
    expect(by.get("B")!.chg).toBeCloseTo((b[b.length - 1] / b[b.length - 2] - 1) * 100, 9);
    expect(by.get("B")!.parts.map((p) => p.k)).toEqual(["trend"]);
    expect(d.series!.c.A.length).toBe(130);
    expect(stages[0]).toBe("members"); expect(stages[stages.length - 1]).toBe("done");
  });

  it("one list failing is an error; the portfolio still comes", async () => {
    const d = await build({ markets: ["dax"], tickers: [], portfolio: true, sectors: [] }, [{ ticker: "AAPL", name: "Apple", sector: "Technology", value: 1234.5 }],
      () => undefined, { membersOf: async () => { throw new Error("no answer"); }, quotesOf: async () => [], closesOf: async () => ({ dates: [], c: {} }),
                         fxOf: async () => ({ USD: 1 }), sectorOf: async () => null });
    expect(d.errors).toEqual(["DAX 40: no answer"]);
    expect(d.members.map((m) => [m.t, m.s, m.mk, m.pos])).toEqual([["AAPL", "Technology", ["portfolio"], 1234.5]]);
  });

  it("closes shared between planets come from memory for 15 minutes", async () => {
    const cl = closes();
    const asked: string[][] = [];
    const fetch = async (syms: string[]) => {
      asked.push(syms);
      return new Map(syms.filter((t) => cl.c[t]).map((t) => [t, new Map(cl.dates.map((d, i) => [d, cl.c[t][i] as number]))] as const));
    };
    const first = await closesOf(["A", "B", "C"], fetch, 1_000_000);
    const again = await closesOf(["B", "C", "D"], fetch, 1_060_000);
    expect(asked).toEqual([["A", "B", "C"], ["D"]]);
    expect(Object.keys(again.c)).toEqual(["B", "C", "D"]);
    expect(again.c.B).toEqual(first.c.B);
    await closesOf(["A"], fetch, 1_000_000 + 15 * 60_000 + 1);
    expect(asked[asked.length - 1]).toEqual(["A"]);
    expect(frameOf([["X", new Map([["2026-01-02", 1]])], ["Y", new Map([["2026-01-05", 2]])]])).toEqual({ dates: ["2026-01-02", "2026-01-05"], c: { X: [1, null], Y: [null, 2] } });
  });

  it("reads Yahoo's spark in both of its shapes", () => {
    expect(sparkRows({ AAPL: { timestamp: [1, 2], close: [10, 11] } })).toEqual([["AAPL", [1, 2], [10, 11]]]);
    expect(sparkRows({ spark: { result: [{ symbol: "MSFT", response: [{ timestamp: [3], indicators: { quote: [{ close: [5] }] } }] }] } }))
      .toEqual([["MSFT", [3], [5]]]);
    expect(sparkRows(null)).toEqual([]);
  });

  it("jobs report progress, then the data; a planet with a part missing is built again soon", async () => {
    const spec = { markets: ["sp500"], tickers: [], portfolio: false, sectors: [] };
    let release: () => void = () => undefined;
    const run = (_s: unknown, prog: (st: string, p: number) => void) => new Promise<never>((ok) => {
      prog("quotes", 0.2);
      release = () => ok({ state: "ready", members: [], links: [], sector_links: [], series: null, errors: ["S&P 500: busy"], truncated: false, as_of: 1000 } as never);
    });
    const first = load(spec, run, 1_000_000);
    expect(first).toEqual({ state: "loading", stage: "quotes", progress: 0.2 });
    release(); await new Promise((r) => setTimeout(r, 0));
    const ready = load(spec, run, 1_000_000 + 1000);
    expect(ready.state).toBe("ready");
    expect((load(spec, run, 1_000_000 + 1000 + 121_000) as { refreshing?: boolean }).refreshing).toBe(true);
    expect(specKey({ ...spec, tickers: ["msft", "AAPL"] })).toBe("sp500|AAPL,MSFT||");
  });

  it("saved planets: only names and what they hold, checked; kept on the phone", async () => {
    expect(cleanSaved([{ id: "p1", name: " Mine ", spec: { markets: ["sp500", "nope"], tickers: ["AAPL", "<b>"], portfolio: true, sectors: ["Energy"] } },
                       { id: "bad id!", name: "x", spec: {} }, "junk"]))
      .toEqual([{ id: "p1", name: "Mine", spec: { markets: ["sp500"], tickers: ["AAPL"], portfolio: true, sectors: ["Energy"] } }]);
    setKV(memoryKV());
    setHttp(async () => ({ status: 500, data: {} }));
    const b = new LocalBackend();
    expect((await b.planets.markets()).markets.map((m) => m.id)).toContain("ta35");
    await b.planets.save([{ id: "p2", name: "Two", spec: { markets: [], tickers: ["MSFT"], portfolio: false, sectors: [] } }]);
    expect((await b.planets.saved())[0].name).toBe("Two");
  });
});
