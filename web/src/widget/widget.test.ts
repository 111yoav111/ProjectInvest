import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cleanConfig, compute, defaultConfig, extraSymbols, layout, money, pct, priceText, SIZES, thin, type WChart, type WidgetConfig, type WidgetSpec } from "./model";

// Fixed data (no clock, no network): two holdings in two currencies, one with no chart (keeps the app's price).
const spec: WidgetSpec = {
  base: "USD", cash: 1000,
  holdings: [
    { t: "AAA", sh: 10, fx: 1, cost: 900, p: 100, pc: 98 },
    { t: "BBB.L", sh: 100, fx: 1.25, cost: null, p: 4.2, pc: 4.1 },
    { t: "CCC", sh: 5, fx: 1, cost: 400, p: 90, pc: 92, adj: -6 },     // 2 of the 5 bought today at 89
  ],
  extra: ["^GSPC", "^IXIC"],
  xq: { "^IXIC": { p: 18000, pc: 18180 } },          // no chart from Android: the app's own price
};
const T0 = 1_700_000_000 - (1_700_000_000 % 900);
const charts: Record<string, WChart> = {
  AAA: { p: 103, pc: 100, t: [T0, T0 + 300, T0 + 900, T0 + 1800], c: [101, null, 102, 103] },
  "BBB.L": { p: 4.0, pc: 4.1, t: [T0 + 900, T0 + 1800], c: [4.05, 4.0] },
  "^GSPC": { p: 5100, pc: 5000, t: [T0], c: [5050] },
};

// the next session, the app not opened since: CCC's previous close is a new one, all 5 shares count from it (no adj)
const nextDay: Record<string, WChart> = { ...charts, CCC: { p: 93, pc: 90, t: [T0], c: [91] } };
// the same session read by Android: the 2 bought today still count from 89
const sameDay: Record<string, WChart> = { ...charts, CCC: { p: 93, pc: 92, t: [T0], c: [91] } };

describe("widget numbers", () => {
  it("shares bought yesterday count from the new close once the next session's prices are read", () => {
    const rest = 1000 + 10 * 100 + 100 * 4.1 * 1.25;
    const a = compute(spec, nextDay, 42), b = compute(spec, sameDay, 42);
    expect(a.day).toBeCloseTo(a.value - (rest + 5 * 90), 2);
    expect(b.day).toBeCloseTo(b.value - (rest + 3 * 92 + 2 * 89), 2);
  });
  const d = compute(spec, charts, 42);
  it("values the holdings at the new prices, CCC at the app's", () => {
    expect(d.value).toBe(1000 + 10 * 103 + 100 * 4.0 * 1.25 + 5 * 90);
    const prev = 1000 + 10 * 100 + 100 * 4.1 * 1.25 + 3 * 92 + 2 * 89;
    expect(d.day).toBeCloseTo(d.value - prev, 2);
    expect(d.dayPct).toBeCloseTo(((d.value - prev) / prev) * 100, 2);
    expect(d.gain).toBe(10 * 103 - 900 + 5 * 90 - 400);               // BBB.L has no cost: left out
    expect(d.gainPct).toBeCloseTo(((10 * 103 - 900 + 5 * 90 - 400) / 1300) * 100, 2);
  });
  it("draws the day in 15-minute steps from yesterday's close", () => {
    const at = (a: number, b: number) => 1000 + 10 * a + 100 * b * 1.25 + 5 * 92;
    expect(d.line).toEqual([1000 + 10 * 100 + 100 * 4.1 * 1.25 + 3 * 92 + 2 * 89, at(101, 4.1), at(102, 4.05), at(103, 4.0), d.value]);
  });
  it("quotes holdings and the extra symbols; weights largest first", () => {
    expect(d.quotes["^GSPC"]).toEqual({ p: 5100, pct: 2, line: [5000, 5050, 5100] });
    expect(d.quotes.CCC).toEqual({ p: 90, pct: -2.17, line: [92, 90] });
    expect(d.quotes["^IXIC"]).toEqual({ p: 18000, pct: -0.99, line: [18180, 18000] });
    expect(d.weights.map((w) => w.t)).toEqual(["AAA", "BBB.L", "CCC"]);
    expect(d.weights.reduce((a, w) => a + w.w, 0)).toBeCloseTo(100, 1);
  });
  it("thins long lines and keeps the last point", () => {
    const xs = Array.from({ length: 250 }, (_, i) => i);
    const t = thin(xs, 120);
    expect(t.length).toBeLessThanOrEqual(121);
    expect(t[0]).toBe(0); expect(t[t.length - 1]).toBe(249);
  });
});

describe("widget text", () => {
  it("formats money short and long", () => {
    expect(money(124532.4, "USD")).toBe("$124,532");
    expect(money(124532.4, "USD", true)).toBe("$124.5K");
    expect(money(-1250000, "EUR", true)).toBe("-€1.25M");
    expect(money(12.5, "ILS", false, true)).toBe("+₪12.50");
    expect(money(300, "SEK")).toBe("SEK 300");
    expect(pct(1.234)).toBe("+1.23%"); expect(pct(-0.5)).toBe("-0.50%"); expect(pct(0)).toBe("0.00%"); expect(pct(null)).toBe("—");
  });
});

describe("widget layout", () => {
  const cfg = (kinds: [string, boolean?][]): WidgetConfig =>
    ({ ...defaultConfig(), blocks: kinds.map(([kind, half], i) => ({ id: `b${i}`, kind: kind as never, ...(half ? { half: true } : {}), ...(kind === "movers" ? { n: 3 } : {}) })) });
  it("stacks blocks in order and centers them", () => {
    const L = layout(cfg([["value"], ["day"]]), 170, 170, 1);
    expect(L.items.map((i) => i.i)).toEqual([0, 1]);
    expect(L.hidden).toBe(0);
    expect(L.items[1].y).toBeGreaterThan(L.items[0].y + L.items[0].h);
  });
  it("puts two half blocks side by side", () => {
    const L = layout(cfg([["day", true], ["gain", true]]), 170, 170, 1);
    expect(L.items[0].y).toBe(L.items[1].y);
    expect(L.items[1].x).toBeGreaterThan(L.items[0].x + L.items[0].w);
  });
  it("uses two columns when wide, and leaves out what does not fit", () => {
    const many = cfg([["value"], ["day"], ["line"], ["movers"], ["pie"], ["markets"], ["stock"]]);
    const small = layout(many, 170, 170, 1), wide = layout(many, 350, 170, 1);
    expect(small.hidden).toBeGreaterThan(0);
    expect(wide.cols).toBe(2);
    expect(wide.hidden).toBeLessThan(small.hidden);
    for (const it of [...small.items, ...wide.items]) expect(it.y + it.h).toBeLessThanOrEqual(170 - 14 + 0.5);
  });
});

describe("widget config", () => {
  it("drops unknown blocks and bad values", () => {
    const c = cleanConfig({ blocks: [{ id: "x", kind: "nope" }, { id: "y", kind: "movers", n: 9 }, { id: "z", kind: "stock", ticker: "msft" }],
      theme: { bg: "red", alpha: 7, radius: -3, ink: "dark" } });
    expect(c.blocks).toEqual([{ id: "y", kind: "movers", n: 4 }, { id: "z", kind: "stock", ticker: "MSFT" }]);
    expect(c.theme).toMatchObject({ bg: "#0a0a0c", alpha: 1, radius: 0, ink: "dark" });
    expect(extraSymbols(c)).toEqual(["MSFT"]);
    expect(cleanConfig(null).blocks.map((b) => b.kind)).toEqual(["value", "day", "line", "movers", "time"]);
    expect(cleanConfig(null, "blue", true).hide).toBe(true);
  });
});

// The fixture WidgetModelTest.java reads: Android must give the same numbers and the same layout.
const FIXTURE = new URL("./widget.fixture.json", import.meta.url);
function fixture() {
  const configs = [
    defaultConfig(),
    { ...defaultConfig(), blocks: [{ id: "a", kind: "label", text: "Hi" }, { id: "b", kind: "day", half: true }, { id: "c", kind: "gain", half: true },
      { id: "d", kind: "pie" }, { id: "e", kind: "markets", symbols: ["^GSPC", "^IXIC"] }, { id: "f", kind: "stock", ticker: "AAA" }, { id: "g", kind: "time" }] },
  ] as WidgetConfig[];
  const layouts = configs.flatMap((config) => Object.values(SIZES).flatMap(({ w, h }) => [1, 2.75].map((s) => ({ config, w: w * s, h: h * s, s, layout: layout(config, w * s, h * s, s) }))));
  const money_ = ([[124532.4, "USD", false, false], [124532.4, "USD", true, false], [-1250000, "EUR", true, false], [12.5, "ILS", false, true],
    [300, "SEK", false, false], [0.5, "GBP", false, true], [99999, "JPY", true, true], [2.5e9, "USD", true, false],
    [12350, "USD", true, false], [1.005, "USD", false, false], [10.125, "EUR", false, true], [1250000, "USD", true, false]] as [number, string, boolean, boolean][])
    .map(([n, c, s, g]) => ({ n, cur: c, short: s, sign: g, out: money(n, c, s, g) }));
  return { cases: [{ spec, charts, now: 42, data: compute(spec, charts, 42) }, { spec, charts: nextDay, now: 42, data: compute(spec, nextDay, 42) }, { spec: { ...spec, holdings: [] }, charts: {}, now: 7, data: compute({ ...spec, holdings: [] }, {}, 7) }],
    layouts, money: money_, pct: [1.234, -0.5, 0, null, 12.345, 0.125, 2.675].map((n) => ({ n, out: pct(n) })),
    price: [1.005, 2.675, 999.995, 1000.5, 12345.5, 0.125].map((n) => ({ n, out: priceText(n) })) };
}
describe("widget fixture", () => {
  it("is up to date (npm run widget:fixture rewrites it)", () => {
    const now = JSON.stringify(fixture(), null, 1);
    if (process.env.WRITE_WIDGET_FIXTURE) writeFileSync(FIXTURE, now + "\n", "utf-8");
    expect(readFileSync(FIXTURE, "utf-8").trim()).toBe(now);
  });
});
