import { describe, expect, it } from "vitest";
import { confirmPe, evaluate, factsFrom, fmtG, monthsAfter, reviewDue, saved, textOf, validate } from "./thesis";

// Expected values are the PC's (backend/invest/thesis.py, prices.confirm_pe) for the same inputs.
describe("thesis tracker (port of the PC's thesis.py)", () => {
  it("writes numbers and conditions as the PC does", () => {
    expect([15, 15.5, 1e6, 123456.7, 0.0001, 0.00001, -3, 2.25, 1234567].map(fmtG))
      .toEqual(["15", "15.5", "1e+06", "123457", "0.0001", "1e-05", "-3", "2.25", "1.23457e+06"]);
    expect(textOf({ metric: "revenue_growth", op: ">", value: 15 })).toBe("Revenue growth y/y > 15%");
    expect(textOf({ metric: "pe", op: "<", value: 40.5 })).toBe("P/E (trailing) < 40.5");
  });

  it("accepts up to 4 conditions of a known metric, > or <, and a number", () => {
    expect(validate([{ metric: "price", op: ">", value: 10 }])).toEqual([{ metric: "price", op: ">", value: 10 }]);
    expect(() => validate(new Array(5).fill({ metric: "price", op: ">", value: 1 }))).toThrow("at most 4");
    expect(() => validate([{ metric: "mood", op: ">", value: 1 }])).toThrow("a condition is a metric");
    expect(() => validate([{ metric: "price", op: ">=", value: 1 }])).toThrow("a condition is a metric");
    for (const value of ["5", NaN, true, 2e12]) expect(() => validate([{ metric: "price", op: ">", value }])).toThrow("must be a number");
  });

  it("keeps the first day and trims the text when rewritten", () => {
    const a = saved(undefined, "X", "  because  ", [], "2026-01-31");
    const b = saved({ ...a, reviewed_at: "2026-05-01" }, "X", "x".repeat(2100), [{ metric: "price", op: "<", value: 9 }], "2026-06-01");
    expect([a.why, a.created_at, b.created_at, b.updated_at, b.reviewed_at, b.why.length]).toEqual(["because", "2026-01-31", "2026-01-31", "2026-06-01", "2026-05-01", 2000]);
  });

  it("asks for a review 3 and 12 months on (month ends clamped)", () => {
    expect([monthsAfter("2026-01-31", 1), monthsAfter("2026-01-31", 3), monthsAfter("2024-02-29", 12), monthsAfter("2025-11-30", 3)])
      .toEqual(["2026-02-28", "2026-04-30", "2025-02-28", "2026-02-28"]);
    const t = { created_at: "2026-01-31", reviewed_at: null };
    expect(["2026-04-29", "2026-04-30", "2027-01-31"].map((d) => reviewDue(t, d))).toEqual([null, "3-month", "12-month"]);
    const r = { created_at: "2026-01-31", reviewed_at: "2026-05-01" };
    expect([reviewDue(r, "2026-06-01"), reviewDue(r, "2027-02-01")]).toEqual([null, "12-month"]);
  });

  it("tests each condition against the number shown; no number is unknown, never holds", () => {
    const f = factsFrom("X", { financialData: { revenueGrowth: { raw: 0.1234 }, grossMargins: { raw: 0.5 }, financialCurrency: "USD" },
      summaryDetail: { trailingPE: { raw: 24 } }, defaultKeyStatistics: { trailingEps: { raw: 0.4 } } },
      { value: 10, currency: "USD", as_of: "2026-06-01" });
    expect([f.revenue_growth.value, f.gross_margin.value, f.op_margin, f.pe.value, f.price.value]).toEqual([12.3, 50, undefined, 24, 10]);
    const rows = evaluate([{ metric: "revenue_growth", op: ">", value: 15 }, { metric: "gross_margin", op: ">", value: 40 },
      { metric: "op_margin", op: ">", value: 10 }], f);
    expect(rows.map((r) => r.status)).toEqual(["failed", "holds", "unknown"]);
    expect(rows[0]).toMatchObject({ text: "Revenue growth y/y > 15%", value: 12.3, as_of: "latest quarter vs a year earlier" });
  });

  it("double-checks the P/E like the PC", () => {
    expect([confirmPe(2500, 0.4, 10, "GBP", "GBP"), confirmPe(24, 0.4, 10, "", "USD"), confirmPe(24, -1, 10, "", "USD"),
      confirmPe(24, 2, 100, "USD", "ILS")]).toEqual([25, 24, null, 24]);
  });
});
