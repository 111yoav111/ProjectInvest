// Dividend income estimated from the trades: the same cases as tests/test_dividends.py (keep them in step).
import { describe, expect, it } from "vitest";
import { dividendIncome, type Tx } from "./portfolio";

const tx = (id: number, ticker: string, side: "buy" | "sell", shares: number, date: string): Tx =>
  ({ id, ticker, side, shares, price: 10, fee: 0, date, cost_known: 1, source: "trade", note: null });
const TXS = [tx(1, "AAA", "buy", 10, "2025-01-10"), tx(2, "AAA", "buy", 5, "2025-03-01"), tx(3, "AAA", "sell", 15, "2025-09-01"),
  tx(4, "BBB.L", "buy", 100, "2024-12-01"), tx(5, "CCC.T", "buy", 100, "2025-01-01")];
const DIVS: Record<string, [string, [string, number][]]> = {
  AAA: ["USD", [["2025-01-10", 1.0], ["2025-03-01", 0.5], ["2025-06-01", 0.5], ["2025-12-01", 0.5], ["2026-06-01", 9.0]]],
  "BBB.L": ["GBP", [["2024-12-15", 0.1], ["2025-06-15", 0.2]]],
  "CCC.T": ["JPY", [["2025-05-01", 10.0]]],
};

describe("dividend income (the PC's tests)", () => {
  it("counts the shares held the day before each ex-date", () => {
    const d = dividendIncome(TXS, DIVS, { GBP: 1.25, JPY: null }, "USD", "2026-03-01");
    expect(d.rows.map((r) => [r.year, r.ticker, r.currency, r.amount, r.payments])).toEqual([
      ["2025", "CCC.T", "JPY", 1000, 1], ["2025", "BBB.L", "GBP", 20, 1], ["2025", "AAA", "USD", 12.5, 2], ["2024", "BBB.L", "GBP", 10, 1]]);
    // a currency without a rate is left out of its year's total, and the year says so
    expect(d.years.map((y) => [y.year, y.complete])).toEqual([["2025", false], ["2024", true]]);
    expect(d.years[0].total).toBeCloseTo(37.5, 9);
    expect(d.years[1].total).toBeCloseTo(12.5, 9);
    expect(d.note).toContain("before tax");
    expect(d.note).toContain("USD");
  });
  it("no trades or no dividends is empty", () => {
    expect(dividendIncome([], DIVS, {}, "USD", "2026-03-01").rows).toEqual([]);
    expect(dividendIncome(TXS, {}, {}, "USD", "2026-03-01").years).toEqual([]);
  });
});
