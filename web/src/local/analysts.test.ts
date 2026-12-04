import { describe, expect, it } from "vitest";
import { parseAnalysts } from "./yahoo";

const NOW = Date.UTC(2025, 5, 30);
const day = (d: string) => Date.parse(`${d}T00:00:00Z`) / 1000;
const SAMPLE = {
  recommendationTrend: { trend: [{ period: "0m", strongBuy: 10, buy: 20, hold: 8, sell: 1, strongSell: 1 }, { period: "-1m", strongBuy: 1 }] },
  upgradeDowngradeHistory: { history: [
    { epochGradeDate: day("2025-06-20"), firm: "Firm A", toGrade: "Buy", action: "up" },
    { epochGradeDate: day("2025-06-25"), firm: "Firm B", toGrade: "Hold", action: "down" },
    { epochGradeDate: day("2024-12-01"), firm: "Old Firm", toGrade: "Sell", action: "down" },
  ] },
  financialData: { targetMeanPrice: { raw: 220 }, numberOfAnalystOpinions: { raw: 38 }, recommendationKey: "buy", revenueGrowth: { raw: 0.12 },
    operatingMargins: { raw: 0.3 }, profitMargins: { raw: 0.25 }, debtToEquity: { raw: 150.5 }, freeCashflow: { raw: 98_765_000_000 }, financialCurrency: "USD" },
  price: { currency: "USD" },
};

describe("analyst ratings on the phone", () => {
  it("reads this month's mix, the target, the last 120 days of changes and financial health", () => {
    const { analysts: a, fundamentals: f } = parseAnalysts(SAMPLE, 200, NOW);
    expect(a?.mix).toEqual({ strong_buy: 10, buy: 20, hold: 8, sell: 1, strong_sell: 1 });
    expect(a?.buy_pct).toBeCloseTo(0.75);
    expect(a?.n).toBe(38);
    expect(a?.rating).toBe("buy");
    expect(a?.target_mean).toBe(220);
    expect(a?.upside_pct).toBeCloseTo(0.1);
    expect(a?.recent?.map((r) => r.firm)).toEqual(["Firm B", "Firm A"]);
    expect(a?.recent?.[0]).toEqual({ date: "2025-06-25", firm: "Firm B", action: "down", grade: "Hold" });
    expect(f).toEqual({ rev_growth: 0.12, op_margin: 0.3, net_margin: 0.25, debt_to_equity: 150.5, free_cash_flow: "98.77B" });
  });

  it("puts a target in agorot into shekels and leaves out cash flow in another currency", () => {
    const r = parseAnalysts({ ...SAMPLE, price: { currency: "ILA" }, financialData: { ...SAMPLE.financialData, targetMeanPrice: { raw: 52_000 } } }, 500, NOW);
    expect(r.analysts?.target_mean).toBe(520);
    expect(r.fundamentals?.free_cash_flow).toBeNull();
  });

  it("shows no mix when there are no ratings", () => {
    const r = parseAnalysts({ recommendationTrend: { trend: [] }, financialData: { recommendationKey: "none" } }, 10, NOW);
    expect(r.analysts?.mix).toBeNull();
    expect(r.analysts?.rating).toBeNull();
    expect(r.analysts?.recent).toEqual([]);
  });
});
