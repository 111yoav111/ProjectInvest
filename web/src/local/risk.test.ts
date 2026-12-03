import { describe, expect, it } from "vitest";
import type { History, Snapshot } from "../api";
import { correlation, maxDrop, movePairs, riskOf } from "./risk";

const days = (n: number) => Array.from({ length: n }, (_, i) => `d${String(i).padStart(3, "0")}`);

describe("risk card math", () => {
  it("correlation", () => {
    expect(correlation([1, 2, 3, 4], [2, 4, 6, 8])).toBeCloseTo(1);
    expect(correlation([1, 2, 3, 4], [4, 3, 2, 1])).toBeCloseTo(-1);
    expect(correlation([1, 1, 1], [1, 2, 3])).toBeNull();
  });
  it("maxDrop finds the largest fall from a high", () => {
    const pts = [100, 120, 90, 110, 130, 104, 125].map((value, i) => ({ date: `d${i}`, value }));
    expect(maxDrop(pts)).toEqual({ pct: expect.closeTo(-0.25, 6), from: "d1", to: "d2" });
    expect(maxDrop([1, 2, 3].map((value, i) => ({ date: `d${i}`, value })))).toBeNull();
  });
  it("movePairs names holdings that move together, not the others", () => {
    const n = 80;
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
    const base = Array.from({ length: n }, rnd), other = Array.from({ length: n }, rnd);
    const run = (xs: number[]) => xs.reduce<number[]>((acc, x) => [...acc, (acc[acc.length - 1] ?? 0) + x], []);
    const h: History = { base_currency: "USD", mode: "current", points: [],
      parts: { tickers: ["A", "B", "C"], gain: [run(base), run(base.map((x, i) => 2 * x + 0.1 * other[i])), run(other)], flow: [] } };
    const pairs = movePairs(h, new Set(["A", "B", "C"]));
    expect(pairs.map((p) => `${p.a}-${p.b}`)).toEqual(["A-B"]);
    expect(movePairs(h, new Set(["A", "C"]))).toEqual([]);                   // B no longer held
    const short = { ...h, parts: { ...h.parts!, gain: h.parts!.gain.map((g) => g.slice(0, 30)) } };
    expect(movePairs(short, new Set(["A", "B", "C"]))).toEqual([]);          // too few days to call it
  });
  it("riskOf: concentration from the snapshot", () => {
    const hold = (ticker: string, value: number, country: string | null) => ({ ticker, value, country }) as Snapshot["holdings"][number];
    const snap = { total_value: 1000, invested_value: 900, holdings: [hold("A", 400, "US"), hold("B", 300, "US"), hold("C", 100, "Israel"), hold("D", 100, null)],
      by_sector: [{ name: "Technology", value: 700, weight: 0.7 }, { name: "Cash", value: 100, weight: 0.1 }] } as unknown as Snapshot;
    const r = riskOf(snap, { base_currency: "USD", mode: "current", points: days(70).map((date, i) => ({ date, value: i === 40 ? 80 : 100 })) });
    expect(r.top).toEqual({ ticker: "A", weight: 0.4 });
    expect(r.top3).toBeCloseTo(0.8);
    expect(r.sector).toEqual({ name: "Technology", weight: 0.7 });
    expect(r.country).toEqual({ name: "US", weight: 0.7 });
    expect(r.drop?.pct).toBeCloseTo(-0.2);
  });
});
