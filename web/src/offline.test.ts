import { beforeEach, describe, expect, it } from "vitest";
import type { Holding, Snapshot } from "./api";
import { asOfText, isNetworkError, loadSnap, offlineView, pricesDead, sameHoldings, saveSnap } from "./offline";
import { memoryKV, setKV } from "./local/storage";

const h = (ticker: string, shares: number, extra: Partial<Holding> = {}): Holding => ({
  ticker, name: ticker, kind: "stock", sector: null, industry: null, country: null, currency: "USD", shares, price: 10, prev_close: 9,
  change_pct: 0.1, avg_cost: 5, value: shares * 10, cost: shares * 5, pl: shares * 5, pl_pct: 1, day_change: shares, realized: 0, weight: 0.5,
  first_date: "2025-01-02", ...extra });
const snap = (holdings: Holding[], extra: Partial<Snapshot> = {}): Snapshot => ({
  base_currency: "USD", total_value: 100, invested_value: 100, cash_value: 0, day_change: 1, day_change_pct: 0.01, total_cost: 50, total_pl: 50,
  total_pl_pct: 1, cost_coverage: 1, holdings, cash: [], missing_quotes: [], by_sector: [], by_kind: [], provider: "test", as_of: 1000, ...extra });

beforeEach(() => setKV(memoryKV()));

describe("offline cache", () => {
  it("calls prices dead only when no holding got a fresh price", () => {
    expect(pricesDead(snap([]))).toBe(false);
    expect(pricesDead(snap([], { missing_quotes: ["AAPL"] }))).toBe(true);
    expect(pricesDead(snap([h("A", 1), h("B", 2)], { price_errors: { A: "x" } }))).toBe(false);
    expect(pricesDead(snap([h("A", 1)], { price_errors: { A: "x" }, missing_quotes: ["B"] }))).toBe(true);
  });
  it("stands in only for the same holdings and share counts", () => {
    const cached = snap([h("A", 1), h("B", 2)]);
    expect(sameHoldings(snap([], { missing_quotes: ["B", "A"] }), cached)).toBe(true);
    expect(sameHoldings(snap([h("A", 1)], { missing_quotes: ["B"] }), cached)).toBe(true);
    expect(sameHoldings(snap([h("A", 3)], { missing_quotes: ["B"] }), cached)).toBe(false);
    expect(sameHoldings(snap([], { missing_quotes: ["A", "B", "C"] }), cached)).toBe(false);
  });
  it("never shows cached prices as live", () => {
    const v = offlineView(snap([h("A", 1, { ext_session: "pre", ext_price: 11, ext_change: 1 })],
      { market: { state: "open", last_trade: 5 }, ext_session: "pre", ext_change: 1, price_errors: { A: "x" } }));
    expect(v.market).toBeUndefined();
    expect(v.ext_session).toBeNull();
    expect(v.price_errors).toBeUndefined();
    expect(v.holdings[0].ext_price).toBeNull();
    expect(v.holdings[0].price).toBe(10);
  });
  it("saves only snapshots with live prices", async () => {
    await saveSnap(snap([], { missing_quotes: ["A"] }));
    expect(await loadSnap()).toBeNull();
    await saveSnap(snap([h("A", 1)]));
    expect((await loadSnap())?.data.holdings[0].ticker).toBe("A");
  });
  it("tells a network failure from an answer", () => {
    expect(isNetworkError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isNetworkError(new Error("401 Unauthorized"))).toBe(false);
  });
  it("labels the time, with the weekday when not from today", () => {
    const today = new Date(2026, 5, 10, 15, 0);
    expect(asOfText(new Date(2026, 5, 10, 10, 42).getTime() / 1000, false, today)).toMatch(/^As of \S+.* · offline$/);
    expect(asOfText(new Date(2026, 5, 10, 10, 42).getTime() / 1000, false, today)).not.toMatch(/Tue|Wed/);
    expect(asOfText(new Date(2026, 5, 9, 10, 42).getTime() / 1000, true, today)).toMatch(/^As of Tue .* · can't reach prices$/);
  });
});
