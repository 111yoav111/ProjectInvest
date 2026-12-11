import { describe, expect, it } from "vitest";
import { cleanSymbol, importTrades, orderTrades, parseImport, parseNumber, type TradeSink } from "./importer";

describe("bulk import parser", () => {
  it("reads numbers in the formats brokers use", () => {
    expect(parseNumber("1,234.56")).toBe(1234.56);
    expect(parseNumber("1.234,56")).toBe(1234.56);
    expect(parseNumber("$1,000")).toBe(1000);
    expect(parseNumber("12,5")).toBe(12.5);
    expect(parseNumber("(250.10)")).toBe(-250.1);
    expect(parseNumber("abc")).toBeNaN();
  });
  it("cleans exchange-prefixed symbols", () => {
    expect(cleanSymbol("NASDAQ:AAPL")).toBe("AAPL");
    expect(cleanSymbol("msft US")).toBe("MSFT");
    expect(cleanSymbol("Apple Inc.")).toBe("");
  });
  it("typed lines: symbol, shares, optional buy price", () => {
    const p = parseImport("AAPL 10 150\n5 NVDA @ 120.50\nMSFT x3\nVOD.L 100\nBRK-B: 2 shares at $410\n# comment\n");
    expect(p.format).toBe("text");
    expect(p.rows.map((r) => [r.ticker, r.shares, r.avg_cost])).toEqual([
      ["AAPL", 10, 150], ["NVDA", 5, 120.5], ["MSFT", 3, null], ["VOD.L", 100, null], ["BRK-B", 2, 410]]);
  });
  it("company names become lookups, money amounts become money mode, cash is cash", () => {
    const p = parseImport("apple 10 150\nAMD $5000\ncash 2,500 USD\nMeta Platforms 4\n2025-03-01 INTC 20 22.5");
    expect(p.rows[0]).toMatchObject({ ticker: "", query: "apple", shares: 10, avg_cost: 150 });
    expect(p.rows[1]).toMatchObject({ ticker: "AMD", amount: 5000 });
    expect(p.rows[1].shares).toBeUndefined();
    expect(p.rows[2]).toMatchObject({ kind: "cash", amount: 2500, currency: "USD" });
    expect(p.rows[3]).toMatchObject({ query: "Meta Platforms", shares: 4 });
    expect(p.rows[4]).toMatchObject({ ticker: "INTC", shares: 20, avg_cost: 22.5, date: "2025-03-01" });
  });
  it("broker CSV: header found below a title, quoted numbers, totals skipped, lots merged", () => {
    const csv = [
      "Positions for account XXXX as of today", "",
      'Symbol,Description,Quantity,Last Price,Average Cost,Market Value',
      'AAPL,APPLE INC,10,"$200.00","$150.00","$2,000.00"',
      'AAPL,APPLE INC,10,"$200.00","$170.00","$2,000.00"',
      'NVDA,NVIDIA CORP,"1,200",$100.00,$80.50,"$120,000.00"',
      'Cash & Cash Investments,,,,,"$500.00"',
      'Account Total,,,,,"$124,500.00"',
    ].join("\n");
    const p = parseImport(csv);
    expect(p.format).toBe("table");
    expect(p.rows.map((r) => [r.ticker, r.shares, r.avg_cost])).toEqual([["AAPL", 20, 160], ["NVDA", 1200, 80.5]]);
    expect(p.skipped.length).toBe(2);
  });
  it("spreadsheet paste (tabs), total cost instead of a per-share price, name-only rows", () => {
    const p = parseImport("Company\tShares\tCost basis\nMicrosoft\t4\t1.600,00\nTesla Inc\t2\t");
    expect(p.rows[0]).toMatchObject({ ticker: "", query: "Microsoft", shares: 4, avg_cost: 400 });
    expect(p.rows[1]).toMatchObject({ query: "Tesla Inc", shares: 2, avg_cost: null });
  });
  it("a ProjectInvest backup: positions from its trades, plus cash", () => {
    const backup = { v: 1, next_id: 4, cash: { USD: 300 }, txs: [
      { id: 1, ticker: "AAPL", side: "buy", shares: 10, price: 100, fee: 0, date: "2025-01-02", cost_known: 1, source: "trade", note: null },
      { id: 2, ticker: "AAPL", side: "sell", shares: 4, price: 150, fee: 0, date: "2025-06-02", cost_known: 1, source: "trade", note: null },
      { id: 3, ticker: "NVDA", side: "buy", shares: 1, price: 90, fee: 0, date: "2025-02-02", cost_known: 0, source: "shares", note: null },
    ] };
    const p = parseImport(JSON.stringify(backup));
    expect(p.format).toBe("backup");
    expect(p.rows.map(({ txs, ...r }) => ({ ...r, trades: txs?.map((t) => t.id) }))).toEqual([
      { kind: "holding", ticker: "AAPL", shares: 6, avg_cost: 100, date: "2025-01-02", line: 1, label: undefined, trades: [1, 2] },
      { kind: "holding", ticker: "NVDA", shares: 1, avg_cost: null, date: "2025-02-02", line: 2, label: undefined, trades: [3] },
      { kind: "cash", ticker: "", amount: 300, currency: "USD", line: 3, trades: undefined },
    ]);
  });
  it("reports what it could not read instead of guessing", () => {
    const p = parseImport("AAPL\n10 20\nNVDA 0");
    expect(p.rows).toEqual([]);
    expect(p.skipped.map((s) => s.why)).toEqual(["no share count", "no symbol", "amount must be above zero"]);
  });
});

describe("transfer codes (Export on one device, Import on the other)", () => {
  it("round-trips a backup through a short code, found inside surrounding chat text", async () => {
    const { encodeTransfer, decodeTransfer, holdingsCsv } = await import("./transfer");
    const backup = { v: 1 as const, next_id: 3, settings: {}, cash: { USD: 250 },
      assets: { AAPL: { ticker: "AAPL", name: "Apple Inc.", kind: "stock", currency: "USD", exchange: null, sector: null, industry: null, country: null } },
      watchlist: [{ ticker: "nvda", note: null, added_at: "2026-11-01 10:00:00" }],
      txs: [
        { id: 1, ticker: "AAPL", side: "buy" as const, shares: 10, price: 100, fee: 1, date: "2025-01-02", cost_known: 1 as const, source: "trade" as const, note: null },
        { id: 2, ticker: "AAPL", side: "buy" as const, shares: 10, price: 200, fee: 0, date: "2025-03-02", cost_known: 1 as const, source: "trade" as const, note: null },
      ] };
    const code = await encodeTransfer(backup);
    expect(code.startsWith("PIT1:")).toBe(true);
    expect(code.length).toBeLessThan(JSON.stringify(backup).length);
    const json = await decodeTransfer(`here it is ${code} \nsent from my phone`);
    expect(JSON.parse(json!)).toEqual(backup);
    const p = parseImport(json!);
    expect(p.format).toBe("backup");
    expect(p.rows.map(({ txs, ...r }) => ({ ...r, trades: txs?.length }))).toEqual([
      { kind: "holding", ticker: "AAPL", shares: 20, avg_cost: 150.05, date: "2025-01-02", line: 1, label: "Apple Inc.", trades: 2 },
      { kind: "cash", ticker: "", amount: 250, currency: "USD", line: 2, trades: undefined },
      { kind: "watch", ticker: "NVDA", line: 3, trades: undefined },
    ]);
    expect(holdingsCsv(backup).split("\n")[1]).toBe('"AAPL","Apple Inc.","20","150.05","USD","2025-01-02"');
    await expect(decodeTransfer(code.slice(0, 30))).rejects.toThrow(/cut off or damaged/);
    expect(await decodeTransfer("AAPL 10 150")).toBeNull();
  });
});

describe("import never turns numbers into the wrong thing (review findings)", () => {
  const rows = (t: string) => parseImport(t).rows.map((r) => [r.ticker || r.query, r.shares, r.avg_cost == null ? null : +r.avg_cost.toFixed(4), r.date ?? null]);
  it("a trade history is replayed, sells subtract", () => {
    expect(rows("Date,Action,Symbol,Quantity,Price\n01/05/2024,Buy,AAPL,10,150\n02/05/2024,Sell,AAPL,10,170\n03/01/2024,Buy,MSFT,4,400\n03/02/2024,Buy,MSFT,4,500\n03/09/2024,Sell,MSFT,2,450"))
      .toEqual([["AAPL", 0, null, "2024-01-05"], ["MSFT", 6, 450, "2024-03-01"]]);   // sold out: kept for its realized P/L
    const p = parseImport("Date,Action,Symbol,Quantity,Price\n01/05/2024,Sell,AAPL,10,150");
    expect(p.rows).toEqual([]);
    expect(p.skipped[0].why).toMatch(/does not add up/);
  });
  it("a number with a currency sign is the price, not the share count", () => {
    expect(rows("AAPL\t$1,900.00\t10")).toEqual([["AAPL", 10, 1900, null]]);
    expect(rows("AAPL $150 10")).toEqual([["AAPL", 10, 150, null]]);
  });
  it("negative amounts are skipped, never flipped into other columns", () => {
    expect(rows("AAPL -10 150")).toEqual([]);
    expect(parseImport("AAPL -10 150").skipped[0].why).toMatch(/negative/);
    expect(rows("Symbol,Quantity\nAAPL,-5")).toEqual([]);
  });
  it("European files: 1.000 is a thousand when the file writes decimals with a comma", () => {
    expect(rows("Symbol;Quantity;Avg Price\nSAP;1.000;120,50")).toEqual([["SAP", 1000, 120.5, null]]);
    expect(rows("VOD.L 1.500 72,5")).toEqual([["VOD.L", 1500, 72.5, null]]);
    expect(rows("AAPL 1,500 150.25")).toEqual([["AAPL", 1500, 150.25, null]]);
  });
  it("dates: day-first when it can only be a day, impossible dates dropped", () => {
    expect(rows("Symbol,Quantity,Date\nAAPL,10,25/03/2024")).toEqual([["AAPL", 10, null, "2024-03-25"]]);
    expect(rows("AAPL 10 150 13/01/2024")).toEqual([["AAPL", 10, 150, "2024-01-13"]]);
    expect(rows("AAPL 10 150 03/01/2024")).toEqual([["AAPL", 10, 150, "2024-03-01"]]);
    expect(rows("AAPL 10 150 2024-02-30")).toEqual([["AAPL", 10, 150, null]]);
    expect(rows("SAP 10 120,5 15.03.2024")).toEqual([["SAP", 10, 120.5, "2024-03-15"]]);
  });
});

describe("backups keep the whole trade history (review findings)", () => {
  const tx = (id: number, ticker: string, side: "buy" | "sell", shares: number, price: number, date: string, cost_known: 0 | 1 = 1) =>
    ({ id, ticker, side, shares, price, fee: id === 1 ? 2 : 0, date, cost_known, source: cost_known ? "trade" as const : "shares" as const, note: null });
  /** Records the calls the import makes, like the server would receive them. */
  function sink(failOn?: string) {
    const calls: string[] = [];
    const b: TradeSink = {
      setHolding: async (h) => { calls.push(`hold ${h.ticker} ${h.shares} ${h.avg_cost ?? "-"} ${h.date}`); },
      addTrade: async (t) => { if (t.date === failOn) throw new Error("refused"); calls.push(`${t.side} ${t.ticker} ${t.shares}@${t.price} fee ${t.fee} ${t.date}`); return { id: calls.length }; },
      deleteHolding: async (t) => { calls.push(`delete ${t}`); },
    };
    return { b, calls };
  }
  const backup = { v: 1, next_id: 6, cash: {}, watchlist: [], txs: [
    tx(2, "AAPL", "sell", 4, 150, "2025-06-02"), tx(1, "AAPL", "buy", 10, 100, "2025-01-02"),
    tx(3, "OLD", "buy", 5, 20, "2024-01-02"), tx(4, "OLD", "sell", 5, 30, "2024-05-02"),       // sold out: realized P/L only
    tx(5, "NVDA", "buy", 1, 90, "2025-02-02", 0),
  ] };
  it("every stock comes with its trades, sold-out ones too", () => {
    const p = parseImport(JSON.stringify(backup));
    expect(p.rows.map((r) => [r.ticker, r.shares, r.txs?.map((t) => t.id)])).toEqual([["OLD", 0, [3, 4]], ["AAPL", 6, [1, 2]], ["NVDA", 1, [5]]]);
  });
  it("imports trade by trade in date order (fees, sells and unknown buy prices kept)", async () => {
    const rows = parseImport(JSON.stringify(backup)).rows;
    const { b, calls } = sink();
    for (const r of rows) await importTrades(b, r.ticker, r.txs!);
    expect(calls).toEqual([
      "delete OLD", "buy OLD 5@20 fee 0 2024-01-02", "sell OLD 5@30 fee 0 2024-05-02",
      "delete AAPL", "buy AAPL 10@100 fee 2 2025-01-02", "sell AAPL 4@150 fee 0 2025-06-02",
      "hold NVDA 1 - 2025-02-02",
    ]);
  });
  it("a refused trade leaves no half history and says which trade", async () => {
    const aapl = parseImport(JSON.stringify(backup)).rows.find((r) => r.ticker === "AAPL")!;
    const { b, calls } = sink("2025-06-02");
    await expect(importTrades(b, "AAPL", aapl.txs!)).rejects.toThrow(/sell on 2025-06-02; AAPL was not imported/);
    expect(calls.at(-1)).toBe("delete AAPL");
  });
  it("a backup with one broken stock still imports the others", () => {
    const p = parseImport(JSON.stringify({ ...backup, txs: [...backup.txs, tx(6, "BAD", "sell", 1, 1, "2025-01-01")] }));
    expect(p.rows.map((r) => r.ticker)).toEqual(["OLD", "AAPL", "NVDA"]);
    expect(p.skipped).toMatchObject([{ text: "BAD", why: expect.stringMatching(/does not add up/) }]);
  });
});

describe("broker trade histories: order and partial failures (review findings)", () => {
  const rows = (t: string) => parseImport(t).rows.map((r) => [r.ticker, r.shares]);
  it("newest-first files with a buy and a sell on the same day", () => {
    const csv = "Date,Action,Symbol,Quantity,Price\n03/09/2024,Sell,MSFT,2,450\n03/01/2024,Sell,AAPL,5,170\n03/01/2024,Buy,AAPL,10,150\n02/01/2024,Buy,MSFT,4,400";
    expect(rows(csv)).toEqual([["MSFT", 2], ["AAPL", 5]]);
    expect(parseImport(csv).skipped).toEqual([]);
  });
  it("on one day, buys go before sells even in an oldest-first file", () => {
    const t = (id: number, side: "buy" | "sell", date: string) => ({ id, ticker: "X", side, shares: 1, price: 1, fee: 0, date, cost_known: 1 as const, source: "trade" as const, note: null });
    expect(orderTrades([t(1, "buy", "2024-01-01"), t(2, "sell", "2024-01-05"), t(3, "buy", "2024-01-05")]).map((x) => [x.side, x.date, x.id]))
      .toEqual([["buy", "2024-01-01", 1], ["buy", "2024-01-05", 2], ["sell", "2024-01-05", 3]]);
  });
  it("one ticker that does not add up is reported; the others are kept", () => {
    const p = parseImport("Date,Action,Symbol,Quantity,Price\n01/05/2024,Buy,AAPL,10,150\n01/06/2024,Sell,TSLA,3,200\n01/07/2024,Buy,MSFT,2,400");
    expect(p.rows.map((r) => r.ticker)).toEqual(["AAPL", "MSFT"]);
    expect(p.skipped).toMatchObject([{ text: "TSLA", why: expect.stringMatching(/does not add up/) }]);
  });
});

describe("money formatting (review findings)", () => {
  it("the compact format does not leak into later values, and tiny prices keep their digits", async () => {
    const { price } = await import("./format");
    expect(price(50_000, "EUR", true)).toBe("€50,000.00");      // first: not compact (below 100k)
    expect(price(2_500_000, "EUR", true)).toBe("€2.5M");
    expect(price(60_000, "EUR", true)).toBe("€60,000.00");
    expect(price(0.0000123)).toBe("$0.0000123");
    expect(price(0.5)).toBe("$0.50");
    expect(price(0)).toBe("$0.00");
  });
});

describe("export from the PC (review findings)", () => {
  it("assets cover every ticker in the trades and the watchlist, so currencies survive for sold stocks", async () => {
    const { setBackend, ServerBackend } = await import("./api");
    const { buildBackup } = await import("./transfer");
    const fake = Object.assign(new ServerBackend(), {
      trades: async () => [{ id: 1, ticker: "VOD.L", side: "buy", shares: 1, price: 1, fee: 0, date: "2024-01-01", cost_known: 1, source: "trade", note: null },
                           { id: 2, ticker: "VOD.L", side: "sell", shares: 1, price: 2, fee: 0, date: "2024-02-01", cost_known: 1, source: "trade", note: null }],
      portfolio: async () => ({ holdings: [], cash: [] }),
      watchlist: async () => [{ ticker: "SAP.DE", note: null, added_at: "x", name: "SAP", quote: { ticker: "SAP.DE", price: 1, prev_close: 1, currency: "EUR", change_pct: 0 } }],
      stockSeries: async () => { throw new Error("offline"); },
    });
    setBackend(fake as never);
    try {
      const d = await buildBackup();
      expect(Object.fromEntries(Object.values(d.assets).map((a) => [a.ticker, a.currency]))).toEqual({ "SAP.DE": "EUR", "VOD.L": "GBP" });
    } finally { setBackend(new ServerBackend()); }
  });
});

describe("decimal comma", () => {
  it("reads a comma as the decimal mark when the line is known to use one", () => {
    expect(parseNumber("0,500", true)).toBe(0.5);
    expect(parseNumber("120,50", true)).toBe(120.5);
    expect(parseNumber("1.234,5", true)).toBe(1234.5);
    expect(parseNumber("1,250")).toBe(1250);           // without the flag a 3-digit group stays thousands
  });
  it("imports a European line as written (0,500 shares is half a share)", () => {
    const [r] = parseImport("SAP 0,500 120,50").rows;
    expect([r.shares, r.avg_cost]).toEqual([0.5, 120.5]);
  });
});

describe("broker trade histories keep each trade, its fee and no short sales", () => {
  it("every trade goes in one by one, with its fee", () => {
    const p = parseImport("Date,Action,Symbol,Quantity,Price,Fees & Comm\n01/05/2024,Buy,AAPL,10,150,1.50\n02/05/2024,Sell,AAPL,4,170,1.00");
    expect(p.skipped).toEqual([]);
    const r = p.rows[0];
    expect([r.ticker, r.shares, r.broker]).toEqual(["AAPL", 6, true]);
    expect(r.txs!.map((t) => [t.side, t.shares, t.price, t.fee, t.date])).toEqual([["buy", 10, 150, 1.5, "2024-01-05"], ["sell", 4, 170, 1, "2024-02-05"]]);
    expect(r.avg_cost).toBeCloseTo(150.15, 4);                  // (10*150 + 1.50) / 10: the buy fee is part of the cost
  });
  it("a trade without a date or a price keeps the old way: one holding, no trades", () => {
    const r = parseImport("Action,Symbol,Quantity,Price\nBuy,AAPL,10,150\nBuy,AAPL,5,").rows[0];
    expect([r.ticker, r.shares, r.txs, r.broker]).toEqual(["AAPL", 15, undefined, undefined]);
    const sold = parseImport("Action,Symbol,Quantity,Price\nBuy,AAPL,10,150\nSell,AAPL,10,160");
    expect(sold.rows).toEqual([]);
    expect(sold.skipped[0].why).toMatch(/sold out/);
  });
  it("Sell Short and Buy to Cover are skipped with a reason, not read as a sale and a buy", () => {
    const p = parseImport("Date,Action,Symbol,Quantity,Price\n01/05/2024,Buy,AAPL,10,150\n01/06/2024,Sell Short,TSLA,3,200\n01/09/2024,Buy to Cover,TSLA,3,190");
    expect(p.rows.map((r) => [r.ticker, r.shares])).toEqual([["AAPL", 10]]);
    expect(p.skipped.map((s) => s.why)).toEqual([expect.stringMatching(/short sale or cover/), expect.stringMatching(/short sale or cover/)]);
  });
});
