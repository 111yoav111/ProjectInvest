import { describe, expect, it } from "vitest";
import { DEFAULT_PREFS, parseDrawings, parsePrefs } from "./layout";
import { averageColors, DEFS, clampParam, defaults } from "./registry";
import { autoInterval } from "../pages/ChartPage";
import { barsFromColumns } from "../api";

describe("chart page settings", () => {
  it("falls back to defaults for missing or broken settings", () => {
    expect(parsePrefs(null)).toEqual(DEFAULT_PREFS);
    expect(parsePrefs("{not json")).toEqual(DEFAULT_PREFS);
    const p = parsePrefs(JSON.stringify({ type: "nope", scale: "log", volume: false, indicators: [{ uid: "a", id: "rsi", params: { n: 9 } }, { id: "x" }] }));
    expect(p.type).toBe("candles");
    expect(p.scale).toBe("log");
    expect(p.volume).toBe(false);
    expect(p.indicators).toEqual([{ uid: "a", id: "rsi", params: { n: 9 } }]);
  });
  it("keeps only well-formed drawings", () => {
    const ok = { id: "1", kind: "trend", a: { t: 1, p: 2 }, b: { t: 3, p: 4 } };
    const list = parseDrawings(JSON.stringify([ok, { id: "2", kind: "trend", a: { t: 1, p: 2 } }, { id: "3", kind: "hline", a: { t: 1, p: 5 } }, { id: "4", kind: "circle", a: { t: 1, p: 1 } }]));
    expect(list.map((d) => d.id)).toEqual(["1", "3"]);
    expect(parseDrawings("oops")).toEqual([]);
  });
  it("picks a bar size that Yahoo serves for the range", () => {
    expect(autoInterval("1D")).toBe("5m");
    expect(autoInterval("1Y")).toBe("1d");
    expect(autoInterval("MAX")).toBe("1mo");
    expect(autoInterval("45D")).toBe("1h");
    expect(autoInterval("3Y")).toBe("1d");
    expect(autoInterval("4Y")).toBe("1wk");
  });
});

describe("indicator registry", () => {
  const bars = Array.from({ length: 300 }, (_, i) => {
    const c = 100 + 10 * Math.sin(i / 9) + i * 0.1;
    return { t: 1_600_000_000 + i * 86400, o: c - 0.5, h: c + 1, l: c - 1, c, v: 1000 + (i % 7) * 100 };
  });
  it("every indicator gives lines as long as the bars (or longer, for ones drawn ahead)", () => {
    for (const d of DEFS) {
      const outs = d.calc(bars, defaults(d));
      if (d.id !== "sr") expect(outs.length, d.id).toBeGreaterThan(0);   // S/R: a steady climb never comes back to a level, so no zone
      else expect(d.calc(bars.map((b, i) => ({ ...b, c: b.c - i * 0.1, h: b.h - i * 0.1, l: b.l - i * 0.1 })), defaults(d)).length).toBeGreaterThan(0);   // ranging: zones
      for (const o of outs) {
        expect(o.data.length, `${d.id} ${o.name}`).toBeGreaterThanOrEqual(bars.length);
        expect(o.data.some((v) => v != null && Number.isFinite(v)), `${d.id} ${o.name}`).toBe(true);
      }
    }
  });
  it("clamps typed parameters", () => {
    const p = { key: "n", label: "Length", def: 14, min: 1, max: 500, step: 1 };
    expect(clampParam(p, 0)).toBe(1);
    expect(clampParam(p, 9.6)).toBe(10);
    expect(clampParam(p, NaN)).toBe(14);
    expect(clampParam({ ...p, step: 0.1, min: 0.5, max: 5 }, 2.25)).toBe(2.25);
  });
});

describe("bars from the server's columns", () => {
  it("rebuilds one bar per time", () => {
    expect(barsFromColumns({ t: [1, 2], o: [1, 2], h: [3, 4], l: [0, 1], c: [2, 3], v: [10, 20] }))
      .toEqual([{ t: 1, o: 1, h: 3, l: 0, c: 2, v: 10 }, { t: 2, o: 2, h: 4, l: 1, c: 3, v: 20 }]);
  });
});

describe("moving average colours", () => {
  it("the two averages the chart opens with look different, and so does every one of six", () => {
    const first = averageColors(DEFAULT_PREFS.indicators);
    expect(first.d1).not.toBe(first.d2);
    const six = averageColors(["ema", "sma", "sma", "sma", "ema", "vwap"].map((id, i) => ({ uid: `u${i}`, id, params: {} })));
    expect(new Set(Object.values(six)).size).toBe(6);
  });
  it("one of a kind keeps its usual colour, and other indicators are left alone", () => {
    const c = averageColors([{ uid: "a", id: "rsi", params: {} }, { uid: "b", id: "sma", params: { n: 200 } }]);
    expect(c).toEqual({ b: DEFS.find((d) => d.id === "sma")!.calc([], { n: 200 })[0].color });
  });
});
