import { describe, expect, it } from "vitest";
import { cleanSymbol, parseImport, parseNumber } from "./importer";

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
    const p = parseImport("AAPL 10 150\n5 NVDA @ 120.50\nMSFT x3\nTEVA.TA 100\nBRK-B: 2 shares at $410\n# comment\n");
    expect(p.format).toBe("text");
    expect(p.rows.map((r) => [r.ticker, r.shares, r.avg_cost])).toEqual([
      ["AAPL", 10, 150], ["NVDA", 5, 120.5], ["MSFT", 3, null], ["TEVA.TA", 100, null], ["BRK-B", 2, 410]]);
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
    expect(p.rows).toEqual([
      { kind: "holding", ticker: "AAPL", shares: 6, avg_cost: 100, date: "2025-01-02", line: 1 },
      { kind: "holding", ticker: "NVDA", shares: 1, avg_cost: null, date: "2025-02-02", line: 2 },
      { kind: "cash", ticker: "", amount: 300, currency: "USD", line: 3 },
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
    expect(p.rows).toEqual([
      { kind: "holding", ticker: "AAPL", shares: 20, avg_cost: 150.05, date: "2025-01-02", line: 1 },
      { kind: "cash", ticker: "", amount: 250, currency: "USD", line: 2 },
      { kind: "watch", ticker: "NVDA", line: 3 },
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
      .toEqual([["MSFT", 6, 450, "2024-03-01"]]);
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
