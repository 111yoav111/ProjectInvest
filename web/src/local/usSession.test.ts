// US sessions with the night session (21:00-04:00 New York, Nasdaq and NYSE Arca since 2026-12-06): the PC's
// tests/test_sessions.py, same times. Fixed timestamps, never today's date.
import { describe, expect, it } from "vitest";
import { parseQuote, usSession } from "./yahoo";

const ny = (s: string, offsetH = -5) => Date.parse(`${s}:00Z`) / 1000 - offsetH * 3600;

describe("US sessions", () => {
  it.each([
    ["2026-12-06T20:59", "closed"], ["2026-12-06T21:00", "night"], ["2026-12-07T03:59", "night"], ["2026-12-07T04:00", "pre"],
    ["2026-12-07T09:30", "open"], ["2026-12-07T16:00", "post"], ["2026-12-07T20:30", "closed"], ["2026-12-10T22:00", "night"],
    ["2026-12-11T21:30", "closed"], ["2026-12-12T12:00", "closed"],
  ])("%s New York is %s", (t, want) => expect(usSession(ny(t))).toBe(want));
  it("keeps summer time", () => {
    expect(usSession(ny("2027-07-14T02:00", -4))).toBe("night");
    expect(usSession(ny("2027-07-14T10:00", -4))).toBe("open");
  });

  it("labels a night trade night, measured from Friday's close", () => {
    const reg = { start: ny("2026-12-04T09:30"), end: ny("2026-12-04T16:00") };
    const res = { meta: { symbol: "AAPL", currency: "USD", regularMarketPrice: 100, regularMarketTime: reg.end, previousClose: 98, chartPreviousClose: 98,
      gmtoffset: -18000, exchangeTimezoneName: "America/New_York", instrumentType: "EQUITY", exchangeName: "NMS", dataGranularity: "5m",
      currentTradingPeriod: { pre: { start: reg.start - 19800, end: reg.start }, regular: reg, post: { start: reg.end, end: reg.end + 14400 } },
      tradingPeriods: { regular: [[reg]] } },
      timestamp: [reg.start, reg.end - 300, ny("2026-12-04T19:55"), ny("2026-12-06T22:10")],
      indicators: { quote: [{ close: [98, 100, 100.5, 102] }] } };
    const { quote } = parseQuote("AAPL", res as never, ny("2026-12-06T22:15"));
    expect(quote.market_state).toBe("night");
    expect(quote.ext?.session).toBe("night");
    expect(quote.ext?.change_pct).toBeCloseTo(0.02);
    expect(parseQuote("AAPL", res as never, ny("2026-12-06T20:15")).quote.market_state).toBe("closed");
  });
});
