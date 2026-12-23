// Planets on the phone: the same cases as the PC's tests/test_planets.py. Offline: lists, quotes and closes are written here.
import { beforeEach, describe, expect, it } from "vitest";
import {
  build, clearMemo, type Closes, closesOf, cleanSaved, frameOf, links, load, logReturns, marketMembers, PageGone, pairCorr, parseMembers,
  roundEven, score, sparkMaps, sparkRows, specKey, tables, timing, yahooCloses, yahooSymbol,
} from "./planets";
import { HttpError, setHttp } from "./http";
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
    const quotes = [{ symbol: "A", currency: "USD", marketCap: 2e9, regularMarketChangePercent: 1.5, averageAnalystRating: "2.0 - Buy", earningsTimestamp: soon - 80 * 86400, earningsTimestampStart: soon },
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
    const none = { membersOf: async () => [], quotesOf: async () => [], closesOf: async () => ({ dates: [], c: {} }), fxOf: async () => ({ USD: 1 }), sectorOf: async () => null };
    await expect(build({ markets: [], tickers: [" "], portfolio: false, sectors: [] }, [], () => undefined, none)).rejects.toThrow(/Pick/);
    const lower = await build({ markets: [], tickers: ["msft", "MSFT "], portfolio: false, sectors: [] }, [], () => undefined, none);
    expect(lower.members.map((m) => [m.t, m.mk])).toEqual([["MSFT", ["added"]]]);      // one stock, however it was typed
    expect(d.members.map((m) => [m.t, m.s, m.mk, m.pos])).toEqual([["AAPL", "Technology", ["portfolio"], 1234.5]]);
  });

  // the same cases as tests/test_planets.py (_build and the tests after it)
  const bare = { membersOf: async () => [] as { t: string; n: string; s: string }[], quotesOf: async () => [], closesOf: async () => ({ dates: [], c: {} }),
                 fxOf: async () => ({ USD: 1 }), sectorOf: async () => ({ sector: "Technology" }) };
  const spec = (o: Record<string, unknown>) => ({ markets: [], tickers: [], portfolio: false, sectors: [], ...o });

  it("reads SPY once when it is also a member", async () => {
    const asked: string[][] = [];
    await build(spec({ tickers: ["SPY", "AAPL", "AAPL"] }), [], () => undefined, { ...bare, closesOf: async (s) => { asked.push(s); return { dates: [], c: {} }; } });
    expect(asked).toEqual([["SPY", "AAPL"]]);
  });

  it("counts duplicate tickers and markets once", async () => {
    const d = await build(spec({ markets: ["dow", "dow"], tickers: ["X", "X"] }), [], () => undefined, { ...bare, membersOf: async () => [{ t: "A", n: "A Co", s: "Energy" }] });
    expect(Object.fromEntries(d.members.map((m) => [m.t, m.mk]))).toEqual({ A: ["dow"], X: ["added"] });
  });

  it("filters by sector only once the sector of added stocks is known", async () => {
    const secs: Record<string, string> = { AAPL: "Technology", XOM: "Energy" };
    const d = await build(spec({ tickers: ["AAPL", "XOM"], sectors: ["Technology"] }), [], () => undefined, { ...bare, sectorOf: async (t: string) => ({ sector: secs[t] }) });
    expect(d.members.map((m) => [m.t, m.s])).toEqual([["AAPL", "Technology"]]);
  });

  it("keeps the user's own stocks past the limit", async () => {
    const big = Array.from({ length: 905 }, (_, i) => ({ t: `M${i}`, n: `M${i}`, s: "Energy" }));
    const d = await build(spec({ markets: ["sp500"], tickers: ["MINE"] }), [], () => undefined, { ...bare, membersOf: async () => big });
    expect(d.members.length).toBe(900);
    expect(d.members.slice(0, 2).map((m) => m.t)).toEqual(["MINE", "M0"]);
    expect(d.truncated).toBe(true);
  });

  it("keeps the quotes of the batches that came, and says how many did not", async () => {
    const got = { rows: [{ symbol: "A", currency: "USD", marketCap: 1e9 }], missed: 100, error: "ReadTimeout" };
    const d = await build(spec({ tickers: ["A", "B"] }), [], () => undefined, { ...bare, quotesOf: async () => got });
    expect(d.members.find((m) => m.t === "A")!.cap).toBe(1_000_000_000);
    expect(d.errors).toEqual(["Ratings and market caps (Yahoo) did not load for 100 of 2 stocks (ReadTimeout)"]);
  });

  it("says a price above the 52-week high is a new high", () => {
    expect(score({ regularMarketPrice: 110, twoHundredDayAverage: 100, fiftyTwoWeekHigh: 105 }, null, null).parts[0].text)
      .toBe("Price +10% vs its 200-day average, at a new 52-week high");
    expect(score({ regularMarketPrice: 90, twoHundredDayAverage: 100, fiftyTwoWeekHigh: 100 }, null, null).parts[0].text)
      .toBe("Price -10% vs its 200-day average, 10% below its 52-week high");
  });

  it("rounds a score tie to the even digit, as the PC does", () => {
    // analysts 2.5 (0), trend 15% over the 200-day average at the high (+1), momentum at the median (0), losses (-0.75): 0.25 / 4
    const s = score({ averageAnalystRating: "2.5", regularMarketPrice: 115, twoHundredDayAverage: 100, fiftyTwoWeekHigh: 115,
                      epsTrailingTwelveMonths: -1, epsForward: -1 }, 0.1, 0.1);
    expect(s.score).toBe(0.062);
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
    expect(sparkRows({ AAPL: { timestamp: [1, 2], close: [10, 11] } })).toEqual([["AAPL", [1, 2], [10, 11], null]]);
    expect(sparkRows({ spark: { result: [{ symbol: "MSFT", response: [{ timestamp: [3], indicators: { quote: [{ close: [5] }] } }] }] } }))
      .toEqual([["MSFT", [3], [5], null]]);
    expect(sparkRows(null)).toEqual([]);
  });

  it("dates spark bars by the exchange's clock and drops bad prints", () => {
    const ts = (iso: string) => Date.parse(iso) / 1000;
    // Tokyo: a bar at 00:00 UTC is 09:00 that day there; the UTC date is the day before... at 23:00 UTC.
    const tokyo = { spark: { result: [{ symbol: "7203.T", response: [{ meta: { gmtoffset: 32400 }, timestamp: [ts("2026-03-01T23:00:00Z")], indicators: { quote: [{ close: [2500] }] } }] }] } };
    expect([...sparkMaps(tokyo, ["7203.T"], "2026-01-01").got.get("7203.T")!.keys()]).toEqual(["2026-03-02"]);
    // The flat shape has no clock: a US or European stock is dated by UTC, an Asian one is read on its own.
    const days = ["2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05", "2026-03-06"].map((d) => ts(d + "T14:30:00Z"));
    const flat = { AAPL: { timestamp: days, close: [100, 101, 10100, 102, 103] }, "7203.T": { timestamp: days, close: [1, 1, 1, 1, 1] } };
    const r = sparkMaps(flat, ["AAPL", "7203.T", "MSFT"], "2026-01-01");
    expect([...r.got.get("AAPL")!.values()]).toEqual([100, 101, 101, 102, 103]);       // the bad print: the close before it
    expect(r.missing).toEqual(["7203.T", "MSFT"]);
  });

  it("spark failures: a bad group is read one by one, a busy one is asked once more then skipped", async () => {
    timing.backoff = 0;
    const asked: string[] = [], alone: string[] = [];
    const at = Math.floor(Date.now() / 86400_000 - 3) * 86400 + 15 * 3600, day = new Date(at * 1000).toISOString().slice(0, 10);   // inside the window, whatever today is
    const ok = { A: { timestamp: [at], close: [5] } };
    const get = (async (url: string) => {
      const syms = decodeURIComponent(/symbols=([^&]+)/.exec(url)![1]);
      asked.push(syms);
      if (syms.startsWith("A,")) return ok;
      if (syms.startsWith("BAD")) throw new HttpError(404, "q", "gone");
      throw new HttpError(429, "q", "busy");
    }) as never;
    const one = (async (t: string) => { alone.push(t); if (t === "BAD2") throw new HttpError(429, "q", "busy"); return new Map([["2026-03-02", 1]]); }) as never;
    const syms = ["A", ...Array.from({ length: 19 }, (_, i) => `Z${i}`), "BAD1", "BAD2", "BAD3", ...Array.from({ length: 17 }, (_, i) => `Y${i}`), "BUSY"];
    const got = await yahooCloses(syms, get, one);
    expect(asked.filter((s) => s.startsWith("BUSY")).length).toBe(2);             // asked again once, then skipped
    expect(alone.slice(0, 2)).toEqual(["Z0", "Z1"]);                              // left out of a good answer: alone
    expect(alone).not.toContain("BUSY");
    expect(got.get("A")!.get(day)).toBe(5);
    expect(alone.length).toBeLessThan(19 + 20);                                   // stopped after Yahoo said busy
    timing.backoff = 2000;
  });

  it("table cells: a '>' or tag inside a quoted attribute, and a lone '<', are text handling", () => {
    const t = tables(`<table class="wikitable"><tr><th>Ticker</th><th>Name</th></tr>
      <tr><td>ACME</td><td><span data-mw='{"wt":"Acme<br>Inc"}' title="a > b">Acme Inc</span> &lt;1 &rsquo;s</td></tr>
      <tr><td>X</td><td>a < b</td></tr></table>`);
    expect(t[0]![1]).toEqual(["ACME", "Acme Inc <1 ’s"]);
    expect(t[0]![2]).toEqual(["X", "a < b"]);
  });

  it("rounds like the PC: a tie goes to the even number", () => {
    expect(roundEven(2.5)).toBe(2); expect(roundEven(3.5)).toBe(4); expect(roundEven(-2.5)).toBe(-2); expect(roundEven(2.6)).toBe(3);
    expect(score({ averageAnalystRating: "2.5 - Buy", epsTrailingTwelveMonths: 1, epsForward: 1 }, null, null).parts[0].text)
      .toBe("Analysts' mean rating 2.5 (Buy)");
  });

  it("the fast correlation path gives the pairwise answer", () => {
    const g = rng(9);
    const xs = Array.from({ length: 6 }, () => Float64Array.from({ length: 220 }, () => g(0.02)));
    for (const x of xs.slice(0, 4)) x[0] = NaN;                   // same gaps: the fast path
    xs[4][7] = NaN; xs[4][0] = NaN;                               // its own gaps: summed pair by pair
    const slow = (a: Float64Array, b: Float64Array) => {
      const ix = [...a.keys()].filter((d) => !Number.isNaN(a[d]) && !Number.isNaN(b[d]));
      const ma = ix.reduce((s, d) => s + a[d], 0) / ix.length, mb = ix.reduce((s, d) => s + b[d], 0) / ix.length;
      let cv = 0, va = 0, vb = 0; for (const d of ix) { cv += (a[d] - ma) * (b[d] - mb); va += (a[d] - ma) ** 2; vb += (b[d] - mb) ** 2; }
      return cv / Math.sqrt(va * vb);
    };
    const c = pairCorr(xs, 100);
    for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) expect(c[i][j]).toBeCloseTo(slow(xs[i], xs[j]), 10);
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
    expect(specKey({ ...spec, tickers: ["msft", " AAPL "] })).toBe("sp500|AAPL,MSFT||");
  });

  it("saved planets: only names and what they hold, checked; kept on the phone", async () => {
    expect(cleanSaved([{ id: "p1", name: " Mine ", spec: { markets: ["sp500", "nope"], tickers: ["AAPL", "<b>"], portfolio: true, sectors: ["Energy"] } },
                       { id: "bad id!", name: "x", spec: {} }, "junk"]))
      .toEqual([{ id: "p1", name: "Mine", spec: { markets: ["sp500"], tickers: ["AAPL"], portfolio: true, sectors: ["Energy"] } }]);
    expect(cleanSaved([{ id: "p3", name: "L", spec: { tickers: [" msft", "MSFT", "aapl"] } }])[0].spec.tickers).toEqual(["MSFT", "AAPL"]);
    setKV(memoryKV());
    setHttp(async () => ({ status: 500, data: {} }));
    const b = new LocalBackend();
    expect((await b.planets.markets()).markets.map((m) => m.id)).toContain("ta35");
    await b.planets.save([{ id: "p2", name: "Two", spec: { markets: [], tickers: ["MSFT"], portfolio: false, sectors: [] } }]);
    expect((await b.planets.saved())[0].name).toBe("Two");
  });
});

describe("earnings in two currencies (same sample as the PC)", () => {
  it("are not compared", () => {
    const q = { currency: "ILA", financialCurrency: "USD", epsTrailingTwelveMonths: 4, epsForward: 2.5 };
    const kinds = (o = {}) => score({ ...q, ...o }, null, null).parts.map((p) => p.k);
    expect([kinds(), kinds({ financialCurrency: "ILS" }), kinds({ currency: "USD" })]).toEqual([[], ["outlook"], ["outlook"]]);
  });
});
