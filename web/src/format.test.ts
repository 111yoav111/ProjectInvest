import { describe, expect, it } from "vitest";
import { axisDate, dayYear, normalizeRange, spanDays, usdShort } from "./format";

describe("chart ranges and date labels", () => {
  it("a tile date says its year only when it is another year", () => {
    expect([dayYear("2017-11-28", "2026-12-23"), dayYear("2027-01-28", "2026-12-23"), dayYear("2026-11-28", "2026-12-23")]).toEqual(["Nov 28, 2017", "Jan 28, 2027", "Nov 28"]);
  });
  it("reads typed spans the way people write them", () => {
    expect(["18m", "18 M", "18 months", "2y", "2 years", "90d", "90 days", "6w", "3 weeks", "1 year", "YTD", "max"].map(normalizeRange))
      .toEqual(["18M", "18M", "18M", "2Y", "2Y", "90D", "90D", "6W", "3W", "1Y", "YTD", "MAX"]);
    expect(["", "abc", "0d", "18", "m18", "60y"].map(normalizeRange)).toEqual([null, null, null, null, null, null]);
    expect([spanDays("18M"), spanDays("2Y"), spanDays("6W"), spanDays("90D")]).toEqual([548, 731, 42, 90]);
  });
  it("labels say the year in full, never a two-digit year that reads like a day", () => {
    expect(axisDate("2021-11-15", 1800)).toBe("Nov 2021");
    expect(axisDate("2026-11-05", 90)).toBe("Nov 5");
    expect(axisDate(Date.UTC(2026, 10, 18, 15, 30), 1)).toMatch(/\d{1,2}:\d{2}/);
  });
});

import { seriesChange } from "./format";
describe("seriesChange", () => {
  it("measures the range from its first price, or 1D from the previous close", () => {
    expect(seriesChange({ range: "1Y", prev_close: 50, points: [{ p: 100 }, { p: 90 }, { p: 125 }, { p: 130, ext: true }] })).toBeCloseTo(0.25, 12);
    expect(seriesChange({ range: "1D", prev_close: 100, points: [{ p: 99, ext: true }, { p: 102 }] })).toBeCloseTo(0.02, 12);
    expect(seriesChange({ range: "1M", prev_close: null, points: [{ p: 100 }] })).toBeNull();
    expect(seriesChange(null)).toBeNull();
  });
});

import { ago, localDay, pct, shortDay, sqlDay, sqlTime } from "./format";
describe("dates and stored times", () => {
  it("reads SQLite's UTC 'YYYY-MM-DD HH:MM:SS' as a valid instant (s + 'Z' alone is Invalid Date in Safari)", () => {
    expect(sqlTime("2026-01-02 03:04:05")?.getTime()).toBe(Date.UTC(2026, 0, 2, 3, 4, 5));
    expect(sqlTime("2026-01-02T03:04:05Z")?.getTime()).toBe(Date.UTC(2026, 0, 2, 3, 4, 5));
    expect([sqlTime(""), sqlTime(null), sqlTime("yesterday"), sqlTime("2026-13-45 99:99:99")]).toEqual([null, null, null, null]);
  });
  it("names the user's own calendar day, not the UTC one", () => {
    const late = new Date(2026, 2, 31, 23, 30);          // 23:30 local on Mar 31: the UTC day can already be Apr 1
    expect(localDay(late)).toBe("2026-03-31");
    expect(localDay(new Date(2028, 1, 29, 0, 5))).toBe("2028-02-29");
  });
  it("shows a date-only string as that day in any time zone", () => {
    expect(shortDay("2026-01-01")).toBe("Jan 1");
    expect(shortDay("2026-01-01", true)).toBe("Jan 1, 2026");
    expect(shortDay("")).toBe("");
  });
  it("relative times pick the unit after rounding", () => {
    const now = Date.UTC(2026, 5, 1);
    const at = (secsAgo: number) => ago(now / 1000 - secsAgo, now);
    expect([at(23), at(5 * 60), at(3599), at(3 * 3600), at(47.4 * 3600), at(2 * 86400), at(-10)])
      .toEqual(["23s ago", "5m ago", "1h ago", "3h ago", "47h ago", "2d ago", "0s ago"]);
  });
});

import { signedPrice } from "./format";
describe("signedPrice", () => {
  it("shows changes of 10 cents or more in cents", () => {
    expect(signedPrice(0.7494)).toBe("+$0.75");
    expect(signedPrice(-0.1)).toBe("−$0.10");
    expect(signedPrice(6.0412)).toBe("+$6.04");
    expect(signedPrice(-12.5)).toBe("−$12.50");
  });
  it("keeps more digits below 10 cents, so a small change never rounds to nothing", () => {
    expect(signedPrice(0.0123)).toBe("+$0.0123");
    expect(signedPrice(-0.004)).toBe("−$0.004");
    expect(signedPrice(0)).toBe("$0.00");
    expect(signedPrice(null)).toBe("—");
  });
});

describe("sqlDay", () => {
  it("gives the user's own day of a stored UTC time, whatever the time zone", () => {
    const s = "2026-03-04 23:30:00";
    expect(sqlDay(s)).toBe(localDay(new Date(Date.UTC(2026, 2, 4, 23, 30))));
    expect(sqlDay("2026-03-04")).toBe("2026-03-04");
    expect(sqlDay(null)).toBe("");
  });
});

describe("pct", () => {
  it("signs a move, but not one that rounds to zero", () => {
    expect(pct(0.0123)).toBe("+1.23%");
    expect(pct(-0.0123)).toBe("−1.23%");
    expect(pct(-0.00001)).toBe("0.00%");
    expect(pct(0)).toBe("0.00%");
  });
  it("never drops the minus of a negative share, even unsigned (a loss-making company's margins)", () => {
    expect(pct(-1.316, false, 1)).toBe("−131.6%");
    expect(pct(-1.938, false, 1)).toBe("−193.8%");
    expect(pct(0.212, false, 1)).toBe("21.2%");
    expect(pct(-0.0004, false, 1)).toBe("0.0%");
  });
});

describe("usdShort", () => {
  it("puts the minus before the dollar sign", () => {
    expect(usdShort(1_234_000_000)).toBe("$1.2B");
    expect(usdShort(-3_400_000)).toBe("−$3.4M");
    expect(usdShort(-450_000)).toBe("−$450K");
    expect(usdShort(-12)).toBe("−$12");
  });
});

import { money, paidPrice, setHideAmounts, signedMoney } from "./format";
describe("your money reads in cents, a price keeps its digits", () => {
  it("small amounts", () => {
    expect(signedMoney(-0.3333)).toBe("−$0.33");
    expect(signedMoney(0.001)).toBe("$0.00");
    expect(money(0.5)).toBe("$0.50");
    expect(money(-0.001)).toBe("$0.00");
    expect(money(1234.5)).toBe("$1,234.50");
    expect(paidPrice(0.0123)).toBe("$0.0123");
  });
  it("both are hidden with the amounts", () => {
    setHideAmounts(true);
    try { expect([money(5), signedMoney(5), paidPrice(5), paidPrice(null)]).toEqual(["••••", "••••", "••••", "—"]); } finally { setHideAmounts(false); }
  });
});

import { withPrice } from "./format";
it("a newer price brings its own day's change", () => {
  const q = { price: 100, change_pct: 0, prev_close: 100, session: "open" };
  expect(withPrice(q, 110)).toEqual({ ...q, price: 110, change_pct: expect.closeTo(0.1, 10) });
  expect(withPrice({ ...q, prev_close: null }, 110).change_pct).toBeNull();
  expect(withPrice(q, undefined)).toBe(q);
});
