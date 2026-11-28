import { describe, expect, it } from "vitest";
import type { History } from "./api";
import { signedShort } from "./format";
import { periodMoves } from "./moves";

const h: History = {
  base_currency: "USD", mode: "actual",
  points: [{ date: "d0", value: 94 }, { date: "d1", value: 103 }, { date: "d2", value: 146.4 }, { date: "d3", value: 88 }],
  parts: { tickers: ["AAA", "BBB"], gain: [[0, 5, 10.5, 2.5], [0, 4, 6.4, 0.5]], flow: [0, 0, 35.5, -9] },
};

describe("what moved a stretch of the history line", () => {
  it("gives each holding's gain between two points, biggest first", () => {
    expect(periodMoves(h, 0, 1)).toEqual([{ ticker: "AAA", gain: 5 }, { ticker: "BBB", gain: 4 }]);
    const m = periodMoves(h, 1, 3)!;
    expect(m.map((x) => x.ticker)).toEqual(["BBB", "AAA"]);
    expect(m[0].gain).toBeCloseTo(-3.5, 9); expect(m[1].gain).toBeCloseTo(-2.5, 9);
  });
  it("shows nothing when the parts do not add up, or for an empty stretch", () => {
    expect(periodMoves({ ...h, points: h.points.map((p, i) => (i === 3 ? { ...p, value: 90 } : p)) }, 0, 3)).toBeNull();
    expect(periodMoves(h, 2, 2)).toBeNull();
    expect(periodMoves({ ...h, parts: null }, 0, 3)).toBeNull();
  });
  it("short signed amounts for chips", () => {
    expect([signedShort(1234, "USD"), signedShort(-300, "USD"), signedShort(-4.5, "USD"), signedShort(2_500_000, "USD")])
      .toEqual(["+$1.2K", "−$300", "−$4.50", "+$2.5M"]);
  });
});
