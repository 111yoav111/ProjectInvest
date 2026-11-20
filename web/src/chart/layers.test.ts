import { describe, expect, it } from "vitest";
import { coneLines, horizonText, inWindow, lowWindow, minutesOf, newsOnBars, nextWeekdays, timingView } from "./layers";
import type { Timing } from "../api";

const FRI = Date.UTC(2024, 0, 5, 14, 30) / 1000;          // a Friday, 14:30 on the chart's clock

describe("look-alike cone", () => {
  it("skips weekends when drawing ahead", () => {
    const d = nextWeekdays(FRI, 3).map((t) => new Date(t * 1000).getUTCDay());
    expect(d).toEqual([1, 2, 3]);
  });
  it("starts at the last close and scales the % paths", () => {
    const cone = { p10: [-10, -20], p25: [-5, -5], p50: [0, 10], p75: [5, 20], p90: [10, null] };
    const lines = coneLines({ cone, cone_days: 4 }, FRI, 100);
    const p50 = lines.find((l) => l.key === "p50")!;
    expect(p50.points[0]).toEqual({ time: FRI, value: 100 });
    expect(p50.points.map((p) => Math.round(p.value * 1e6) / 1e6)).toEqual([100, 100, 110]);
    expect(p50.points[1].time).toBe(nextWeekdays(FRI, 2)[1]);        // step 2: point 0 is trading day 2
    expect(lines.find((l) => l.key === "p90")!.points.length).toBe(2);  // a missing value is skipped
    expect(coneLines({ cone: undefined, cone_days: 4 }, FRI, 100)).toEqual([]);
  });
  it("always puts the baseline next to the share of up periods", () => {
    const h = { horizon_days: 63, verdict: "no_clear_edge" as const, independent_periods: 40, matches: 80, median_return: "+2.1%",
      range_p10_p90: [], share_up: 0.6, baseline_median: null, baseline_share_up: 0.55 };
    expect(horizonText(h)).toBe("After 3 months: up in 60% of 40 past periods vs 55% of all periods, median +2.1%.");
    expect(horizonText({ ...h, verdict: "insufficient_data" })).toMatch(/too few/);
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
