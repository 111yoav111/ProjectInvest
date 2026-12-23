import { describe, expect, it } from "vitest";
import { parseImport, parseNumber } from "./importer";
import { holdingsCsv } from "./transfer";
import { buildPositions, historySeries, tradeDay, type Tx } from "./local/portfolio";

const tx = (o: Partial<Tx>): Tx => ({ id: 1, ticker: "X", side: "buy", shares: 10, price: 400, fee: 0, date: "2023-03-01", cost_known: 1, source: "trade", note: null, ...o });
const rows = (t: string) => parseImport(t).rows.map((r) => [r.ticker, r.shares, r.avg_cost == null ? null : +r.avg_cost.toFixed(4), r.date ?? null]);

describe("numbers and dates as brokers write them", () => {
  it("fractions, currencies around the number, European thousands", () => {
    expect(parseNumber("0,125")).toBe(0.125);
    expect(parseNumber("1,234")).toBe(1234);
    expect(["US$300.50", "USD 180.00", "150.00 USD", "(USD 12.50)"].map((s) => parseNumber(s))).toEqual([300.5, 180, 150, -12.5]);
    expect(rows("Symbol;Quantity;Average Cost\nSAP.DE;1.000;45.000,00")).toEqual([["SAP.DE", 1000, 45000, null]]);
  });
  it("one row decides day/month order for the whole file; named months and short years are read", () => {
    const h = "Date,Action,Symbol,Quantity,Price\n";
    expect(rows(`${h}05/03/2024,Buy,AAPL,10,150\n25/03/2024,Buy,AAPL,10,170`)).toEqual([["AAPL", 20, 160, "2024-03-05"]]);
    expect(rows(`${h}05/03/2024,Buy,AAPL,10,150\n03/25/2024,Buy,AAPL,10,170`)).toEqual([["AAPL", 20, 160, "2024-03-25"]]);
    for (const d of ["10-Mar-2024", "10 March 2024", "\"Mar 10, 2024\"", "3/10/24"]) expect(rows(`${h}${d},Buy,AAPL,10,150`), d).toEqual([["AAPL", 10, 150, "2024-03-10"]]);
  });
  it("a trade whose date cannot be read is never put in a made-up order", () => {
    const p = parseImport("Date,Action,Symbol,Quantity,Price\nsoon,Buy,AAPL,10,150\n2024-05-01,Sell,AAPL,5,170\n2024-05-01,Buy,MSFT,1,400");
    expect(p.rows.map((r) => r.ticker)).toEqual(["MSFT"]);
    expect(p.skipped).toMatchObject([{ text: "AAPL", why: expect.stringMatching(/date could not be read/) }]);
  });
});

describe("broker files", () => {
  it("transaction codes, quoted cells over two lines, 'Price / share', 'T. Price' and 'Time'", () => {
    expect(rows('Activity Date,Instrument,Description,Trans Code,Quantity,Price\n3/10/2024,AAPL,"Apple\nCUSIP 000",Buy,10,$150.00\n3/12/2024,AAPL,"Apple ""A""\nCUSIP 000",Sell,4,$170.00'))
      .toEqual([["AAPL", 6, 150, "2024-03-10"]]);
    expect(rows("Action,Time,Ticker,No. of shares,Price / share\nMarket buy,2024-03-10 09:00:00,AAPL,2,150")).toEqual([["AAPL", 2, 150, "2024-03-10"]]);
  });
  it("signed quantities without an action column: a minus is a sale", () => {
    expect(rows("Symbol,Date/Time,Quantity,T. Price\nAAPL,2024-03-10,10,150\nAAPL,2024-04-10,-4,170")).toEqual([["AAPL", 6, 150, "2024-03-10"]]);
  });
  it("an account type (Cash, Margin) is not an action: positions stay positions", () => {
    expect(rows("Symbol,Quantity,Average Cost Basis,Type\nAAPL,10,150,Cash\nMSFT,5,400,Margin")).toEqual([["AAPL", 10, 150, null], ["MSFT", 5, 400, null]]);
  });
});

describe("a portfolio moved to another device", () => {
  const backup = (txs: Tx[]) => ({ v: 1 as const, next_id: 9, settings: {}, cash: {}, assets: {}, watchlist: [], txs });
  it("a stock sold after a split is kept, and counted in today's shares when the split is known", () => {
    const list = [tx({ split_factor: 10 }), tx({ id: 2, side: "sell", shares: 50, price: 120, date: "2024-09-01" })];
    const p = parseImport(JSON.stringify(backup(list)));
    expect(p.skipped).toEqual([]);
    expect(p.rows[0]).toMatchObject({ ticker: "X", shares: 50, avg_cost: 40 });
    expect(holdingsCsv(backup(list)).split("\n")[1]).toContain('"50","40"');
    const old = parseImport(JSON.stringify(backup(list.map(({ split_factor: _f, ...t }) => t))));        // from an older version: the import itself checks
    expect(old.skipped).toEqual([]);
    expect(old.rows[0].shares).toBeUndefined();
    expect(old.rows[0].txs).toHaveLength(2);
  });
});

describe("portfolio rules (same as tests/test_portfolio_rules.py)", () => {
  it("after selling everything, a new buy has its own known price", () => {
    const p = buildPositions([tx({ cost_known: 0, date: "2023-01-01" }), tx({ id: 2, side: "sell", date: "2024-01-01" }), tx({ id: 3, shares: 2, price: 50, date: "2025-01-01" })]).get("X")!;
    expect([p.shares, p.cost, p.cost_known, p.sales[0].profit]).toEqual([2, 100, true, null]);
  });
  it("selling all of a very large number of coins leaves nothing", () => {
    const p = buildPositions([tx({ shares: 33333333.1, price: 1e-5 }), tx({ id: 2, shares: 11111111.2, price: 1e-5 }), tx({ id: 3, side: "sell", shares: 44444444.300000004, price: 2e-5, date: "2024-01-01" })]).get("X")!;
    expect([p.shares, p.cost]).toEqual([0, 0]);
    expect(() => buildPositions([tx({}), tx({ id: 2, side: "sell", shares: 10.001, date: "2024-01-01" })])).toThrow(/only 10 held/);
  });
  it("an impossible date is refused, tomorrow (another clock) is not", () => {
    for (const d of ["0202-01-06", "2062-01-06", "2026-02-30", "soon"]) expect(() => tradeDay(d, "2026-12-01"), d).toThrow(/not possible/);
    expect(["", null, "1990-05-01", "2026-12-02"].map((d) => tradeDay(d, "2026-12-01"))).toEqual(["2026-12-01", "2026-12-01", "1990-05-01", "2026-12-02"]);
  });
  it("a first buy on a Saturday counts Friday's close of the stock bought with it", () => {
    const h = historySeries({ mode: "actual", base: "USD", start: "2026-10-01", fxCloses: {}, assets: {},
      txs: [tx({ ticker: "BTC-USD", shares: 1, price: 100, date: "2026-10-10" }), tx({ id: 2, ticker: "AAPL", shares: 1, price: 50, date: "2026-10-10" })],
      closes: { "BTC-USD": new Map([["2026-10-09", 99], ["2026-10-10", 100], ["2026-10-11", 101], ["2026-10-12", 102]]), AAPL: new Map([["2026-10-09", 50], ["2026-10-12", 51]]) } });
    expect(h.points[0]).toMatchObject({ date: "2026-10-10", value: 150 });
  });
});
