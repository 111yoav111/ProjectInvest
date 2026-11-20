import { describe, expect, it } from "vitest";
import { axisDate, normalizeRange, spanDays } from "./format";

describe("chart ranges and date labels", () => {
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
