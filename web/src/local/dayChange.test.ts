import { describe, expect, it } from "vitest";
import { closedLately, dayChange, liveFrame, sessionOf, snapshot, type Tx } from "./portfolio";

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

  // the same cases as tests/test_portfolio.py (test_today_with_a_sale_today_..., test_today_counts_a_holding_sold_out_today)
  const q = (price: number, prev: number) => ({ price, prev_close: prev, currency: "USD", change_pct: price / prev - 1, fetched_at: 0 });
  it("a sale today: the total % is measured against the last close", () => {
    const s = snapshot({ txs: [tx(1, "buy", 20, 150, "2025-01-02"), tx(2, "sell", 10, 199, today)], cash: {}, base: "USD",
      provider: "test", today, assets: {}, quotes: { AAPL: q(200, 196) }, fx: () => 1 });
    const day = 10 * 200 + 10 * 199 - 20 * 196;
    expect(s.day_change).toBeCloseTo(day);
    expect(s.day_change_pct).toBeCloseTo(day / (20 * 196));
  });

  it("a holding sold out today still counts in today's change", () => {
    const nv = (id: number, side: "buy" | "sell", shares: number, price: number, date: string, fee = 0): Tx => ({ ...tx(id, side, shares, price, date, fee), ticker: "NVDA" });
    const txs = [tx(1, "buy", 10, 150, "2025-01-02"), nv(2, "buy", 5, 90, "2025-01-02"), nv(3, "sell", 5, 101, today, 1)];
    expect(closedLately(txs, today)).toEqual(["NVDA"]);
    const s = snapshot({ txs, cash: {}, base: "USD", provider: "test", today, assets: {},
      quotes: { AAPL: q(200, 196), NVDA: q(100, 102) }, fx: () => 1 });
    expect(s.holdings.map((h) => h.ticker)).toEqual(["AAPL"]);
    const nvda = 5 * 101 - 1 - 5 * 102;
    expect(s.day_change).toBeCloseTo(40 + nvda);
    expect(s.day_change_pct).toBeCloseTo((40 + nvda) / (10 * 196 + 5 * 102));
  });

  it("a holding typed today counts from the last close", () => {   // as test_a_holding_typed_today_counts_from_the_last_close
    const typed: Tx = { ...tx(1, "buy", 10, 100, today), source: "shares" };
    expect(dayChange([typed], today, 200, 196)).toEqual([40, 1960]);
    const s = snapshot({ txs: [typed], cash: {}, base: "USD", provider: "test", today, assets: {}, quotes: { AAPL: q(200, 196) }, fx: () => 1 });
    expect(s.day_change).toBeCloseTo(40);
    expect(s.total_pl).toBeCloseTo(1000);
  });

  // as test_today_follows_the_session_not_the_computers_date and test_a_holding_typed_the_day_it_was_bought_...
  const ses = (price: number, prev: number, session: string, day_low = price, day_high = price) => ({ ...q(price, prev), session, day_low, day_high });
  const snap = (txs: Tx[], quote: ReturnType<typeof ses>, now: string) =>
    snapshot({ txs, cash: {}, base: "USD", provider: "test", today: now, assets: {}, quotes: { AAPL: quote }, fx: () => 1 });
  it("follows the session the price belongs to, not the phone's date", () => {
    const bought = [tx(1, "buy", 10, 195, "2026-03-06")];                       // Friday
    for (const now of ["2026-03-06", "2026-03-07", "2026-03-09"])                // that day, Saturday, Monday before the open
      expect(snap(bought, ses(200, 190, "2026-03-06"), now).day_change).toBeCloseTo(50);
    expect(snap(bought, ses(205, 200, "2026-03-09"), "2026-03-09").day_change).toBeCloseTo(50);     // Monday's session: from Friday's close
    const sold = [...old, tx(2, "sell", 10, 198, "2026-03-06")];
    expect(snap(sold, ses(200, 190, "2026-03-06"), "2026-03-07").day_change).toBeCloseTo(80);
    expect(snap(sold, ses(205, 200, "2026-03-09"), "2026-03-09").day_change).toBeCloseTo(0);
    expect(sessionOf(ses(1, 1, "2026-03-11"), "2026-03-10")[0]).toBe("2026-03-10");                 // an exchange a day ahead
  });

  it("a holding typed the day it was bought counts from its price", () => {
    const typed = (price: number): Tx => ({ ...tx(1, "buy", 10, price, today), source: "shares" });
    const quote = ses(200, 190, today, 192, 204);
    expect(snap([typed(202)], quote, today).day_change).toBeCloseTo(-20);
    expect(snap([typed(150)], quote, today).day_change).toBeCloseTo(100);         // never traded there: an older holding
    expect(snap([{ ...typed(202), cost_known: 0 }], quote, today).day_change).toBeCloseTo(100);
    expect(snap([typed(150)], ses(200, 190, today, 19200, 20400), today).day_change).toBeCloseTo(100);   // a range in agorot is not used
    const f = liveFrame({ txs: [typed(202)], today, base: "USD", quotes: { AAPL: quote }, fxQuote: () => null })!;
    expect(f.cols.AAPL.sh).toEqual([0, 10]);
  });
});
