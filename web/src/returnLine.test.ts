import { describe, expect, it } from "vitest";
import type { History } from "./api";
import { benchLine, returnLine, spanSince } from "./returnLine";

const h = (mode: string, pts: [string, number, number?][]): History =>
  ({ base_currency: "USD", mode, points: pts.map(([date, value, ret]) => (ret == null ? { date, value } : { date, value, ret })) });

describe("returnLine", () => {
  const cur = h("current", [["2025-01-01", 100], ["2025-02-01", 110], ["2025-03-01", 120], ["2025-04-01", 132]]);

  it("fills the days before your first record with today's holdings valued back, then chains your real return", () => {
    const act = h("actual", [["2025-03-01", 50, 0], ["2025-04-01", 60, 0.1]]);
    const { points, recordsFrom } = returnLine(act, cur);
    expect(recordsFrom).toBe("2025-03-01");
    expect(points.map((p) => [p.date, !!p.est])).toEqual([["2025-01-01", true], ["2025-02-01", true], ["2025-03-01", false], ["2025-04-01", false]]);
    expect(points[1].ret).toBeCloseTo(0.1);
    expect(points[2].ret).toBeCloseTo(0.2);                 // 120 / 100
    expect(points[3].ret).toBeCloseTo(1.2 * 1.1 - 1);       // your own 10% on top
    expect(points[3].value).toBe(60);                       // the value is still what you held
  });

  it("leaves the line alone when the records cover the range (a week or less short is not filled)", () => {
    const act = h("actual", [["2025-01-05", 50, 0], ["2025-04-01", 60, 0.2]]);
    expect(returnLine(act, cur)).toEqual({ points: act.points, recordsFrom: null });
  });

  it("is all estimate when nothing was recorded before today", () => {
    const { points } = returnLine(h("actual", []), cur);
    expect(points.every((p) => p.est)).toBe(true);
    expect(points[3].ret).toBeCloseTo(0.32);
  });

  it("copes with missing histories", () => {
    expect(returnLine(null, null)).toEqual({ points: [], recordsFrom: null });
    expect(returnLine(h("actual", [["2025-03-01", 50, 0]]), null).points).toHaveLength(1);
  });
});

describe("benchmark line", () => {
  const bar = (d: string, p: number) => ({ t: Date.parse(`${d}T14:30:00Z`) / 1000, p });
  it("each day takes the last close on or before it, as a change since the first day", () => {
    const out = benchLine(["2024-01-02", "2024-01-03", "2024-01-06", "2024-01-08"],
      [bar("2024-01-02", 100), bar("2024-01-03", 110), bar("2024-01-05", 120), bar("2024-01-08", 90)]);
    expect(out.map((x) => (x == null ? null : +x.toFixed(4)))).toEqual([0, 0.1, 0.2, -0.1]);
  });
  it("a first day before the benchmark's first close starts at its first close", () => {
    const out = benchLine(["2024-01-01", "2024-01-03"], [bar("2024-01-02", 50), bar("2024-01-03", 55)]);
    expect(out.map((x) => (x == null ? null : +x.toFixed(4)))).toEqual([0, 0.1]);
  });
  it("a bar is read on its exchange's day: Tel Aviv's local midnight is 22:00 UTC the day before", () => {
    const ta = (d: string, p: number) => ({ t: Date.parse(`${d}T00:00:00+02:00`) / 1000, p });
    const out = benchLine(["2024-01-02", "2024-01-03"], [ta("2024-01-02", 100), ta("2024-01-03", 110)], 7200);
    expect(out.map((x) => (x == null ? null : +x.toFixed(4)))).toEqual([0, 0.1]);
    // a summer bar read with a winter offset (one hour off) stays on its day
    const sum = { t: Date.parse("2024-07-02T00:00:00+03:00") / 1000, p: 5 };
    expect(benchLine(["2024-07-01", "2024-07-02"], [{ t: sum.t - 86400, p: 4 }, sum], 7200).map((x) => +x!.toFixed(2))).toEqual([0, 0.25]);
  });
  it("weekly bars count from the end of their week, never a later close mid-week", () => {
    const wk = (d: string, p: number) => ({ t: Date.parse(`${d}T05:00:00Z`) / 1000, p });
    const bars = [wk("2024-01-01", 100), wk("2024-01-08", 110), wk("2024-01-15", 120)];
    const out = benchLine(["2024-01-03", "2024-01-07", "2024-01-10", "2024-01-14"], bars);
    expect(out.map((x) => +x!.toFixed(4))).toEqual([0, 0, 0, 0.1]);
  });
  it("no bars, no line; bad prices are left out", () => {
    expect(benchLine(["2024-01-02"], [])).toEqual([null]);
    expect(benchLine(["2024-01-02", "2024-01-03"], [bar("2024-01-02", 10), bar("2024-01-03", NaN)])).toEqual([0, 0]);
  });
  it("the range asked for covers the first day, in a form the API reads", () => {
    const now = new Date("2026-12-11T12:00:00Z");
    expect(spanSince("2026-11-11", now)).toBe("34D");
    expect(spanSince("2023-12-11", now)).toBe("158W");
    expect(spanSince("2000-01-01", now)).toBe("27Y");
  });
});
