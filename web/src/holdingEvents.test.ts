import { describe, expect, it } from "vitest";
import type { Holding, StockCalendar } from "./api";
import { holdingDates, weekAhead } from "./holdingEvents";

const h = (ticker: string, shares = 10, currency = "USD") => ({ ticker, shares, currency, kind: "stock" }) as Holding;
const cal = (ticker: string, next: string | null, ex: string | null = null, pay: string | null = null, amount = 0.5): StockCalendar =>
  ({ ticker, earnings: { next, in_days: null, last: null },
     dividends: ex || pay ? { yield_pct: 1, rate: 2, ex_date: ex, pay_date: pay, last: { date: "2026-09-01", amount } } : null });

describe("the calendar's dates for your holdings", () => {
  it("has the dividend pay day beside earnings and the ex-dividend day", () => {
    const out = holdingDates({ KO: cal("KO", "2027-02-10", "2026-12-01", "2026-12-23"), NONE: cal("NONE", null) }, "2026-12-22");
    expect(out.map((e) => [e.date, e.ticker, e.kind, e.detail, e.past])).toEqual([
      ["2027-02-10", "KO", "earnings", "Earnings due", false], ["2026-12-01", "KO", "exdiv", "Ex-dividend day", true],
      ["2026-12-23", "KO", "pay", "Dividend is paid", false]]);
  });
});

describe("this week's dates for your holdings", () => {
  it("earnings, ex-dividend and pay days from today through six days on, by date", () => {
    const cals = { AAPL: cal("AAPL", "2026-12-16", "2026-12-14", "2026-12-20"), MSFT: cal("MSFT", "2026-12-11"), OLD: cal("OLD", "2026-12-10"),
                   FAR: cal("FAR", "2026-12-18") };
    const out = weekAhead(cals, [h("AAPL"), h("MSFT"), h("OLD"), h("FAR")], "2026-12-11");
    expect(out.map((e) => [e.date, e.ticker, e.kind])).toEqual([
      ["2026-12-11", "MSFT", "earnings"], ["2026-12-14", "AAPL", "exdiv"], ["2026-12-16", "AAPL", "earnings"]]);
  });
  it("a dividend day carries the last payment per share and your share count; earnings have no amount", () => {
    const out = weekAhead({ KO: cal("KO", "2026-12-12", "2026-12-12", "2026-12-13", 0.51) }, [h("KO", 40)], "2026-12-11");
    expect(out.map((e) => [e.kind, e.amount, e.shares])).toEqual([["earnings", null, 40], ["exdiv", 0.51, 40], ["pay", 0.51, 40]]);
  });
  it("a holding with no calendar read is left out, and the week crosses a year end", () => {
    const out = weekAhead({ A: cal("A", "2027-01-02") }, [h("A"), h("B")], "2026-12-29");
    expect(out.map((e) => e.ticker)).toEqual(["A"]);
  });
});
