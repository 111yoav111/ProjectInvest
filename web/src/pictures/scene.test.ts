import { describe, expect, it } from "vitest";
import { asScene, dollars, placeLabels, signed, slope, splitAnswer, steps, streams, tilt } from "./scene";

describe("the advisor's pictures", () => {
  it("splits an answer at its picture marks", () => {
    expect(splitAnswer("NVDA.\n\n[[picture 12]]\nWhy: growth.")).toEqual(["NVDA.", 12, "Why: growth."]);
    expect(splitAnswer("`[[picture 3]]`")).toEqual([3]);
    expect(splitAnswer("no [[picture x]] here")).toEqual(["no [[picture x]] here"]);
  });
  it("draws only pictures it knows, complete ones", () => {
    const ok = { kind: "hill", title: "T", answer: "a", marks: [], notes: ["n", 5], price: 1 };
    expect(asScene(ok)).toMatchObject({ kind: "hill", notes: ["n"], sources: [], tickers: [] });
    for (const bad of [null, "x", {}, { ...ok, kind: "toString" }, { ...ok, marks: undefined }, { ...ok, marks: [null] },
      { kind: "race", title: "T", stocks: [], rounds: [{}] }]) expect(asScene(bad)).toBeNull();
  });
  it("keeps labels apart and inside the picture", () => {
    const p = placeLabels([10, 20, 300, 398], [80, 80, 80, 80], 400);
    expect(p[0]).toEqual({ row: 0, x: 40 });
    expect(p[1].row).toBe(1);
    expect(p[2].row).toBe(0);
    expect(p[3]).toEqual({ row: 1, x: 360 });
  });
  it("adds a move up step by step", () => expect(steps([{ v: -1 }, { v: -0.5 }, { v: 2 }])).toEqual([{ from: 0, to: -1 }, { from: -1, to: -1.5 }, { from: -1.5, to: 0.5 }]));
  it("balances what comes in and what goes out, for profits, losses and other income", () => {
    const part = (k: string, v: number) => ({ k, label: k, v, say: "" });
    const sum = (l: { v: number }[]) => l.reduce((a, x) => a + x.v, 0);
    for (const s of [{ parts: [part("make", 25), part("run", 9), part("tax", 4)], net: 62 }, { parts: [part("make", 80), part("run", 120), part("tax", -10)], net: -90 }]) {
      const r = streams(s);
      expect(sum(r.ins)).toBeCloseTo(sum(r.outs));
      expect(r.total).toBeCloseTo(sum(r.ins));
    }
  });
  it("says money and signs plainly, a loss never as a gain", () => {
    expect([dollars(62), dollars(8.8), signed(-131.6), signed(0.5, "per100"), signed(0)]).toEqual(["$62", "$8.80", "−131.60%", "+$0.50", "0.00%"]);
    expect([tilt(0, 0), tilt(5, 0), tilt(1, 3)]).toEqual([0, 1, -0.5]);
    expect(slope(-1)).toBeCloseTo(0.08); expect(slope(2)).toBeCloseTo(0.94);
  });
});
