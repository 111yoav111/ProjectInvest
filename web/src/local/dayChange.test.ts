import { describe, expect, it } from "vitest";
import { dayChange, snapshot, type Tx } from "./portfolio";

// the same cases as tests/test_portfolio.py (test_today_counts_todays_buys_from_their_buy_price)
const tx = (id: number, side: "buy" | "sell", shares: number, price: number, date: string, fee = 0): Tx =>
  ({ id, ticker: "AAPL", side, shares, price, fee, date, cost_known: 1, source: "trade", note: null });
const today = "2026-03-10";
const old = [tx(1, "buy", 10, 50, "2026-01-01")];

describe("today's change", () => {
  it("counts today's buys from their buy price", () => {
    expect(dayChange(old, today, 110, 100)).toEqual([100, 1000]);
    expect(dayChange([tx(1, "buy", 4, 105, today, 2)], today, 110, 100)).toEqual([18, 422]);
    expect(dayChange([...old, tx(2, "buy", 5, 104, today)], today, 110, 100)).toEqual([130, 1520]);
    const [c, b] = dayChange([...old, tx(2, "sell", 3, 108, today, 1)], today, 110, 100);
    expect(c).toBeCloseTo(7 * 110 + 3 * 108 - 1 - 1000);
    expect(b).toBe(1000);
    expect(dayChange([tx(1, "buy", 2, 30, today)], today, 33, null)).toEqual([6, 60]);
    expect(dayChange(old, today, 110, null)).toEqual([null, null]);
  });

  it("the dashboard: a holding with shares from before and shares bought today", () => {
    const s = snapshot({ txs: [tx(1, "buy", 10, 150, "2025-01-02"), tx(2, "buy", 10, 195, today)], cash: {}, base: "USD", provider: "test", today,
      assets: {}, quotes: { AAPL: { price: 200, prev_close: 196, currency: "USD", change_pct: 200 / 196 - 1, fetched_at: 0 } }, fx: () => 1 });
    const h = s.holdings[0];
    expect(h.day_change).toBeCloseTo(10 * (200 - 196) + 10 * (200 - 195));
    expect(h.day_change_pct).toBeCloseTo(90 / (10 * 196 + 10 * 195));
    expect(s.day_change).toBeCloseTo(90);
    expect(s.day_change_pct).toBeCloseTo(90 / 3910);
  });
});
