import { describe, expect, it } from "vitest";
import { offsetIn, coneLines, horizonText, inWindow, lookalikesEdge, lowWindow, mergeMarks, minutesOf, newsOnBars, nextWeekdays, positionAt, timingView } from "./layers";
import type { Timing } from "../api";

const FRI = Date.UTC(2024, 0, 5, 14, 30) / 1000;          // a Friday, 14:30 on the chart's clock

describe("look-alike cone", () => {
  it("skips weekends when drawing ahead", () => {
    const d = nextWeekdays(FRI, 3).map((t) => new Date(t * 1000).getUTCDay());
    expect(d).toEqual([1, 2, 3]);
  });
  it("starts at the last close and scales the % paths", () => {
    const cone = { p10: [0, -10, -20], p25: [0, -5, -5], p50: [0, 5, 10], p75: [0, 5, 20], p90: [0, 10, null] };
    const lines = coneLines({ cone, cone_days: 6 }, FRI, 100);
    const p50 = lines.find((l) => l.key === "p50")!;
    expect(p50.points[0]).toEqual({ time: FRI, value: 100 });                // day 0 is the last close
    expect(p50.points.map((p) => Math.round(p.value * 1e6) / 1e6)).toEqual([100, 105, 110]);
    expect(p50.points[1].time).toBe(nextWeekdays(FRI, 4)[1]);              // step 2: point 1 is trading day 2
    expect(p50.points[2].time).toBe(nextWeekdays(FRI, 4)[3]);              // point 2 is trading day 4
    expect(lines.find((l) => l.key === "p90")!.points.length).toBe(2);       // a missing value is skipped
    expect(coneLines({ cone: undefined, cone_days: 4 }, FRI, 100)).toEqual([]);
  });
  it("always puts the baseline next to the share of up periods", () => {
    const h = { horizon_days: 63, verdict: "no_clear_edge" as const, independent_periods: 40, matches: 80, median_return: "+2.1%",
      range_p10_p90: [], share_up: 0.6, baseline_median: null, baseline_share_up: 0.55 };
    expect(horizonText(h)).toBe("After 3 months: up in 60% of 40 past periods vs 55% of all periods, median +2.1%.");
    expect(horizonText({ ...h, verdict: "insufficient_data" })).toMatch(/too few/);
    expect(horizonText({ ...h, baseline_share_up: null })).toMatch(/too few/);          // never a share without its baseline
    expect(lookalikesEdge({ outcomes_by_horizon: [h] })).toBe(false);
    expect(lookalikesEdge({ outcomes_by_horizon: [h, { ...h, verdict: "above_baseline" }] })).toBe(true);
  });
});

describe("usual low window", () => {
  it("reads times and checks bars against the window", () => {
    expect(minutesOf("09:30")).toBe(570);
    expect(minutesOf("x")).toBeNull();
    const at = (h: number, m: number) => Date.UTC(2024, 0, 5, h, m) / 1000;
    expect(inWindow(at(9, 30), "09:30", "11:30")).toBe(true);
    expect(inWindow(at(11, 30), "09:30", "11:30")).toBe(false);
    expect(inWindow(at(23, 0), "22:00", "01:00")).toBe(true);
  });
  it("shades only a tendency or a weak hint", () => {
    const t = (level: string) => ({ verdict: { level }, headline: { start: "09:30", end: "10:30" } }) as unknown as Timing;
    expect(lowWindow(t("tendency"))).toEqual({ start: "09:30", end: "10:30", weak: false });
    expect(lowWindow(t("weak"))?.weak).toBe(true);
    expect(lowWindow(t("none"))).toBeNull();
    expect(lowWindow(null)).toBeNull();
    expect(timingView("5m")).toBe("15m");
    expect(timingView("1h")).toBe("1h");
  });
});

describe("news on bars", () => {
  const day = (d: number, h = 0) => Date.UTC(2024, 0, d, h) / 1000;
  it("puts a headline on its day's bar and drops ones outside the bars", () => {
    const times = [day(2, 9), day(3, 9), day(4, 9)];
    const news = [
      { title: "a", publisher: null, url: "u", time: day(3, 20) },       // later that day, still the day's bar
      { title: "b", publisher: null, url: "u", time: day(1, 12) },       // before the bars
      { title: "c", publisher: null, url: "u", time: null },
    ];
    const m = newsOnBars(news, times, 0, true);
    expect([...m.keys()]).toEqual([1]);
    expect(m.get(1)!.map((n) => n.title)).toEqual(["a"]);
  });
  it("uses the exchange offset on intraday bars", () => {
    const times = [day(3, 9), day(3, 10), day(3, 11)];         // exchange clock
    const m = newsOnBars([{ title: "x", publisher: null, url: "u", time: day(3, 15) + 30 * 60 }], times, -5 * 3600, false);
    expect([...m.keys()]).toEqual([1]);                         // 15:30 UTC = 10:30 at UTC-5
  });
});

describe("your position on a date", () => {
  const trades = [
    { side: "buy" as const, shares: 10, price: 100, date: "2024-01-10" },
    { side: "buy" as const, shares: 10, price: 200, date: "2024-02-10", fee: 10 },
    { side: "sell" as const, shares: 5, price: 300, date: "2024-03-10" },
  ];
  it("follows the trades with the average-cost method", () => {
    expect(positionAt(trades, "2024-01-09")).toBeNull();
    expect(positionAt(trades, "2024-01-10")).toEqual({ shares: 10, avg: 100 });
    expect(positionAt(trades, "2024-02-15")).toEqual({ shares: 20, avg: 150.5 });
    expect(positionAt(trades, "2024-03-10")).toEqual({ shares: 15, avg: 150.5 });
  });
  it("counts shares after a later split", () => {
    const p = positionAt([{ side: "buy", shares: 10, price: 400, date: "2024-01-10", split_factor: 4 }], "2024-06-01");
    expect(p).toEqual({ shares: 40, avg: 100 });
  });
});

describe("marks", () => {
  it("merges marks on the same bar and side", () => {
    const m = mergeMarks([
      { time: 2, position: "aboveBar", shape: "square", color: "a", text: "N" },
      { time: 1, position: "belowBar", shape: "arrowUp", color: "b", text: "B 10" },
      { time: 2, position: "aboveBar", shape: "circle", color: "c", text: "D" },
    ]);
    expect(m.map((x) => x.text)).toEqual(["B 10", "N · D"]);
  });
});

describe("exchange offsets", () => {
  it("follows daylight saving inside one range", () => {
    const off = offsetIn("America/New_York", 0);
    expect(off(Date.UTC(2024, 0, 15, 15) / 1000)).toBe(-5 * 3600);       // winter
    expect(off(Date.UTC(2024, 6, 15, 15) / 1000)).toBe(-4 * 3600);       // summer
    expect(offsetIn(null, 3600)(0)).toBe(3600);
    expect(offsetIn("Not/AZone", 7)(0)).toBe(7);
  });
  it("switches at the exact hour of the change", () => {
    const off = offsetIn("America/New_York", 0);
    // 2024-03-10: clocks went forward at 02:00 local = 07:00 UTC
    expect(off(Date.UTC(2024, 2, 10, 6, 59) / 1000)).toBe(-5 * 3600);
    expect(off(Date.UTC(2024, 2, 10, 7, 0) / 1000)).toBe(-4 * 3600);
    // 2024-11-03: back at 02:00 local (EDT) = 06:00 UTC
    expect(off(Date.UTC(2024, 10, 3, 5, 59) / 1000)).toBe(-4 * 3600);
    expect(off(Date.UTC(2024, 10, 3, 6, 0) / 1000)).toBe(-5 * 3600);
    const lon = offsetIn("Europe/London", 0);
    expect(lon(Date.UTC(2024, 6, 1) / 1000)).toBe(3600);
    expect(lon(Date.UTC(2024, 0, 1) / 1000)).toBe(0);
  });
});
