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
