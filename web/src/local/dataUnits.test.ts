import { afterEach, describe, expect, it } from "vitest";
import { setHttp } from "./http";
import { dividendUnits, history, monthsBack, parseCalendar } from "./yahoo";

// The same samples as tests/test_data_units.py on the PC.
describe("Yahoo's units and dates", () => {
  afterEach(() => setHttp(async () => ({ status: 404, data: null })));
  it("a dividend is divided only when the yield says it is in pence", () => {
    expect(dividendUnits(0.25, 0.066678, 4.74, 566.4, 100)).toEqual([0.25, 0.066678]);        // BP.L: pounds already
    expect(dividendUnits(3.26, 0.814233, 4.46, 7410, 100)).toEqual([3.26, 0.814233]);         // LUMI.TA: shekels already
    expect(dividendUnits(120, 30, 3.12, 3846, 100)).toEqual([1.2, 0.3]);
    expect(dividendUnits(undefined, 0.2, undefined, 500, 100)).toEqual([undefined, 0.2]);
  });
  it("a dividend stopped years ago is not shown", () => {
    const at = (d: string) => ({ raw: Date.parse(`${d}T00:00:00Z`) / 1000 }), today = new Date(2026, 11, 23);
    const c = (ex: string) => parseCalendar("X.TA", { calendarEvents: { exDividendDate: at(ex) }, summaryDetail: { dividendYield: { raw: 0 } },
      defaultKeyStatistics: { lastDividendValue: { raw: 0.085 }, lastDividendDate: at("2017-11-28") }, price: { currency: "ILA" } }, today).dividends;
    expect(c("2017-11-28")).toBeNull();
    expect(c("2026-11-28")?.last?.amount).toBe(0.085);
  });
  it("a bar belongs to its exchange's own day, summer or winter", async () => {
    setHttp(async () => ({ status: 200, data: { chart: { error: null, result: [{ meta: { currency: "USD", gmtoffset: 0, exchangeTimezoneName: "Europe/London" },
      timestamp: ["2026-07-05T23:00:00Z", "2026-12-21T00:00:00Z"].map((d) => Date.parse(d) / 1000), indicators: { quote: [{ close: [1.35, 1.34] }] } }] } } }));
    expect([...(await history("GBPUSD=X", "2026-01-01")).keys()]).toEqual(["2026-07-06", "2026-12-21"]);
  });
  it("a month and a year are calendar time, not a number of bars", () => {
    const days = (from: string, to: string, week = 7) => {
      const out: string[] = [];
      for (let t = Date.parse(from); t <= Date.parse(to); t += 864e5) if (week === 7 || new Date(t).getUTCDay() % 6) out.push(new Date(t).toISOString().slice(0, 10));
      return out;
    };
    const at = (d: string[], m: number) => { const p = monthsBack(d, m); return p == null ? null : d[p]; };
    expect([1, 3, 12].map((m) => at(days("2025-12-01", "2026-12-22"), m))).toEqual(["2026-11-22", "2026-09-22", "2025-12-22"]);
    expect([1, 3, 12].map((m) => at(days("2025-12-01", "2026-12-22", 5), m))).toEqual(["2026-11-20", "2026-09-22", "2025-12-22"]);
    expect([3, 12].map((m) => at(days("2026-10-01", "2026-12-22", 5), m))).toEqual([null, null]);
    expect(at(days("2025-12-01", "2026-05-31"), 3)).toBe("2026-02-28");
    expect(at(days("2025-12-23", "2026-12-22"), 12)).toBe("2025-12-23");                      // Yahoo's "1 year" starts a day late
  });
});
