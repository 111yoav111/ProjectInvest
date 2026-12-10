// The phone port must give the same numbers as the Python package.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { analyzeTiming, overnightGap, toDays, type TimingInput } from "./timing";

const fx = JSON.parse(readFileSync(new URL("../../../packages/intraday_timing/tests/fixture.json", import.meta.url), "utf8")) as {
  input: TimingInput; expected: Record<string, unknown>;
  overnight_input: { open: number[]; close: number[]; dates: string[] }; overnight_expected: Record<string, unknown> };
// Fields that depend on the random no-pattern simulations (each language has its own generator).
const SIMULATED = new Set(["chance", "excess", "z", "p", "p_single", "low_chance", "high_chance", "high_chance", "p_search_corrected", "holdout_p"]);

function compare(a: unknown, b: unknown, path: string, key = "") {
  if (typeof b === "number" && typeof a === "number") {
    const tol = SIMULATED.has(key) ? (key === "z" ? 0.35 : 0.03) : 2e-3;
    expect(Math.abs(a - b), `${path}: ${a} vs ${b}`).toBeLessThanOrEqual(tol);
  } else if (Array.isArray(b)) {
    expect(Array.isArray(a) && (a as unknown[]).length, path).toBe(b.length);
    b.forEach((x, i) => compare((a as unknown[])[i], x, `${path}[${i}]`, key));
  } else if (b && typeof b === "object") {
    for (const k of Object.keys(b)) compare((a as Record<string, unknown>)?.[k], (b as Record<string, unknown>)[k], `${path}.${k}`, k);
  } else {
    expect(a, path).toEqual(b);
  }
}

describe("time-of-day statistics (port of packages/intraday_timing)", () => {
  it("matches the Python package on the shared fixture", () => {
    const res = analyzeTiming(fx.input);
    compare(res, fx.expected, "timing");
    expect(res.verdict.level).toBe((fx.expected.verdict as { level: string }).level);
    expect(res.headline.start).toBe((fx.expected.headline as { start: string }).start);
  });
  it("close vs next open matches the Python package", () => {
    const n = fx.overnight_input;
    compare(overnightGap(n.open, n.close, n.dates), fx.overnight_expected, "overnight");
    expect(overnightGap(n.open.slice(0, 40), n.close.slice(0, 40), n.dates.slice(0, 40)).level).toBe("insufficient");
  });
  it("handles 2 years of hourly bars", { timeout: 60_000 }, () => {
    const D = 500, S = 7;
    let x = 1;
    const rnd = () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648 - 0.5; };
    const o: number[][] = [], h: number[][] = [], l: number[][] = [], c: number[][] = [];
    for (let d = 0; d < D; d++) {
      let p = 100;
      o.push([]); h.push([]); l.push([]); c.push([]);
      for (let s = 0; s < S; s++) { const q = p * (1 + rnd() * 0.01); o[d].push(p); c[d].push(q); h[d].push(Math.max(p, q) * 1.001); l[d].push(Math.min(p, q) * 0.999); p = q; }
    }
    // no stopwatch: a busy or slower CI machine would fail it by chance (speed was measured once: ~0.35 s)
    const r = analyzeTiming({ open: o, high: h, low: l, close: c, dates: o.map((_, i) => `d${String(i).padStart(3, "0")}`), slot_starts: [570, 630, 690, 750, 810, 870, 930], close_min: 960 });
    expect(r.days).toBe(500);
    expect(r.verdict.level).not.toBe("tendency");
  });
  it("too little history is said plainly", () => {
    const i = fx.input;
    const r = analyzeTiming({ ...i, open: i.open.slice(0, 5), high: i.high.slice(0, 5), low: i.low.slice(0, 5), close: i.close.slice(0, 5), dates: i.dates.slice(0, 5) });
    expect(r.verdict.level).toBe("insufficient");
  });
  it("groups bars into full days, drops half days, keeps the running day as today", () => {
    const mk = (date: string, t0: number, n: number) => Array.from({ length: n }, (_, i) => ({ date, t: t0 + i * 1800, minute: 570 + 30 * i }));
    const rows = [...mk("2026-11-06", 1000000, 13), ...mk("2026-11-09", 1259200, 7), ...mk("2026-11-10", 1345600, 13), ...mk("2026-11-11", 1432000, 4)];
    const b = { t: rows.map((r) => r.t), minute: rows.map((r) => r.minute), date: rows.map((r) => r.date),
                o: rows.map(() => 10), h: rows.map(() => 11), l: rows.map(() => 9), c: rows.map(() => 10), close_min: 960 };
    const d = toDays(b, 30, 1432000 + 3 * 1800 + 60);
    expect(d.dates).toEqual(["2026-11-06", "2026-11-10"]);
    expect(d.today?.date).toBe("2026-11-11");
    expect(d.today?.open.length).toBe(4);
    expect(d.dropped_days).toBe(1);
    expect(d.slot_starts.length).toBe(13);
  });
});
