import { describe, expect, it } from "vitest";
import { priceCheck } from "./priceCheck";

describe("priceCheck", () => {
  const today = "2026-12-09";
  it("spots a total typed as the per-share price (the $5 fractional buy)", () => {
    const h = priceCheck(5, 0.017593, 290, "2026-11-23", "GOOGL", today);
    expect(h?.kind).toBe("total");
    expect(h!.fix!).toBeCloseTo(284.2, 1);
  });
  it("spots agorot or pence", () => {
    const h = priceCheck(4500, 100, 45, "", "TEVA.TA", today);
    expect(h).toMatchObject({ kind: "minor", fix: 45 });
  });
  it("says how far off anything else is, without a guess", () => {
    expect(priceCheck(1, 10, 300, "", "MSFT", today)).toMatchObject({ kind: "far", fix: null, text: "This is 300x below today's price." });
  });
  it("leaves normal prices, missing data and old buys alone", () => {
    expect(priceCheck(150, 10, 180, "", "AAPL", today)).toBeNull();
    expect(priceCheck(150, 10, null, "", "AAPL", today)).toBeNull();
    expect(priceCheck(undefined, 10, 180, "", "AAPL", today)).toBeNull();
    expect(priceCheck(5, 0.0175, 290, "2020-01-01", "GOOGL", today)).toBeNull();
  });
});
