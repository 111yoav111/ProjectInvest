import { describe, expect, it } from "vitest";
import { lean, type Member, reasons, together } from "./data";
import { dayMoves, edge, frame, heat, inPoly, R, relax, sectorIndex, sectorLayout, splitLayout, todayMove } from "./layout";

const SECS = ["Technology", "Healthcare", "Energy", "Financial Services", "Industrials"];
function market(n: number): Member[] {
  return Array.from({ length: n }, (_, i) => ({
    t: `T${i}`, n: `Co ${i}`, s: SECS[i % SECS.length], mk: ["sp500"], cap: i % 17 === 0 ? null : 1e9 * (1 + ((i * 7919) % 300) ** 1.6),
    cur: "USD", chg: ((i % 9) - 4) / 2, score: i % 11 === 0 ? null : (((i * 37) % 21) - 10) / 10, parts: [], earn: null,
  }));
}
const overlaps = (ds: { x: number; y: number; r: number }[], gap = 0.5) => {
  let n = 0;
  for (let i = 0; i < ds.length; i++) for (let j = i + 1; j < ds.length; j++)
    if (Math.hypot(ds[i].x - ds[j].x, ds[i].y - ds[j].y) < ds[i].r + ds[j].r - gap) n++;
  return n;
};

describe("sectors layout", () => {
  const ms = market(500);
  const p = sectorLayout(ms);

  it("places every stock once, inside its sector and inside the planet", () => {
    expect(p.dots).toHaveLength(500);
    const cl = new Map(p.clusters.map((c) => [c.s, c]));
    for (const d of p.dots) {
      const c = cl.get(d.s)!;
      expect(Math.hypot(d.x - c.x, d.y - c.y) + d.r).toBeLessThanOrEqual(c.r + 1);
      expect(Math.hypot(d.x, d.y) + d.r).toBeLessThanOrEqual(R + 1);
    }
  });

  it("keeps sectors and stocks apart, and the biggest stocks biggest", () => {
    expect(overlaps(p.clusters)).toBe(0);
    expect(overlaps(p.dots, 1)).toBeLessThanOrEqual(2);
    const r = new Map(p.dots.map((d) => [d.t, d.r]));
    const big = [...ms].filter((m) => m.cap).sort((a, b) => b.cap! - a.cap!);
    expect(r.get(big[0].t)!).toBeGreaterThan(r.get(big[big.length - 1].t)!);
  });

  it("is the same picture every time", () => {
    expect(sectorLayout(ms).dots.slice(0, 5)).toEqual(p.dots.slice(0, 5));
  });
});

describe("a small planet", () => {
  it("keeps sizes in proportion (a holding 10x bigger is a dot ~3x wider)", () => {
    const ms = market(14).map((m, i) => ({ ...m, cap: i === 0 ? 3000 : i === 1 ? 300 : 100 + i }));
    const r = new Map(sectorLayout(ms).dots.map((d) => [d.t, d.r]));
    expect(r.get("T0")! / r.get("T1")!).toBeCloseTo(Math.sqrt(10), 1);
  });
});

describe("bearish · bullish layout", () => {
  const ms = market(300);
  const p = splitLayout(ms);

  it("puts each scored stock at its score, inside the planet; the rest are left off", () => {
    expect(p.off).toEqual(ms.filter((m) => m.score == null).map((m) => m.t));
    const by = new Map(ms.map((m) => [m.t, m]));
    for (const d of p.dots) {
      expect(d.x).toBeCloseTo(by.get(d.t)!.score! * R * 0.86, 0);
      expect(Math.hypot(d.x, d.y) + d.r).toBeLessThanOrEqual(R + 1);
    }
    expect(overlaps(p.dots, 1)).toBeLessThanOrEqual(3);
  });
});

describe("helpers", () => {
  it("finds points inside a lasso", () => {
    const sq: [number, number][] = [[0, 0], [10, 0], [10, 10], [0, 10]];
    expect(inPoly(5, 5, sq)).toBe(true);
    expect(inPoly(11, 5, sq)).toBe(false);
  });

  it("colours moves red to green, grey when unknown", () => {
    expect(heat(null)).toBe("#4a4a52");
    expect(heat(0)).toBe("rgb(74,74,82)");
    expect(heat(9)).toBe("rgb(12,163,12)");
    expect(heat(-3)).toBe("rgb(230,103,103)");
  });

  it("time-lapse frames and a sector against the benchmark", () => {
    const s = { dates: ["d1", "d2", "d3"], c: { A: [100, 110, 121], B: [null, 50, 25], SPY: [10, 10, 11] } };
    const f = frame(s, 1);
    expect(f.get("A")!.pct).toBeCloseTo(10);
    expect(f.get("A")!.scale).toBeCloseTo(Math.sqrt(110 / 121));
    expect(f.get("B")!.pct).toBe(0);
    const ms = [{ t: "A", cap: 3e9 }, { t: "B", cap: 1e9 }] as Member[];
    expect(sectorIndex(s, ms).map((p) => [p.sector, p.bench])).toEqual([[0, 0], [7.5, 0], [3.25, 10]]);
  });

  it("says how closely two stocks move together", () => {
    expect([0.95, 0.8, 0.7, 0.5].map(together)).toEqual(["almost in step", "almost in step", "closely", "often"]);
  });

  it("names the lean and the strongest reasons", () => {
    expect([lean(null), lean(0.05), lean(0.3), lean(-0.7)]).toEqual(["not enough data", "neutral", "leans bullish", "bearish"]);
    const m = { score: 0.4, parts: [{ k: "analysts", w: 1, s: 0.2, text: "a" }, { k: "trend", w: 1, s: -0.5, text: "t" },
      { k: "scan", w: 2, s: 0.6, text: "s" }] } as Member;
    expect(reasons(m).map((p) => p.k)).toEqual(["scan", "analysts"]);
  });
});

describe("relax with x locked", () => {
  // the plain loop over every pair, as relax ran before it listed each dot's neighbours: the picture must not change
  function plain(cs: { x: number; y: number; r: number }[], bound: number, gap: number, rounds: number, pull: number) {
    for (let it = 0; it < rounds; it++) {
      const pl = it < rounds * 0.65 ? pull : 0;
      for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) {
        const a = cs[i], b = cs[j];
        const dx = b.x - a.x, min = a.r + b.r + gap;
        let dy = b.y - a.y;
        if (Math.abs(dx) > min || Math.abs(dy) > min) continue;
        let d = Math.hypot(dx, dy);
        if (d >= min) continue;
        if (d < 1e-6) { dy = Math.sin(i + j); d = 1; }
        const s = Math.sign(dy) || (i % 2 ? 1 : -1);
        a.y -= s * (min - d) / 2; b.y += s * (min - d) / 2;
      }
      for (const c of cs) {
        if (pl) c.y += (0 - c.y) * pl;            // (the centre is 0, 0)
        const cx = 0, cy = 0, dx = c.x - cx, dy = c.y - cy, d = Math.hypot(dx, dy), lim = bound - c.r;
        if (d > lim) { c.y = cy + Math.sign(dy || 1) * Math.sqrt(Math.max(0, lim * lim - dx * dx)); if (Math.abs(dx) > lim) c.x = cx + Math.sign(dx) * lim; }
      }
    }
    return cs;
  }
  it("gives exactly the picture of the loop over every pair, x clamped at the edge included", () => {
    const dots = Array.from({ length: 400 }, (_, i) => ({ x: (((i * 37) % 200) / 100 - 1) * 520, y: ((i * 13) % 11 - 5) * 3, r: 2.5 + ((i * 7) % 9) }));
    const fast = dots.map((d) => ({ ...d }));
    relax(fast, R - 4, { gap: 1, rounds: 60, pull: 0.012, lockX: true });
    expect(fast).toEqual(plain(dots.map((d) => ({ ...d })), R - 4, 1, 60, 0.012));
  });
});

describe("the planet's own move", () => {
  it("today: total value now over total value at the previous close", () => {
    // 300 now after +50% (200 before) and 100 now after 0%: 400 / 300 - 1 = +33.3%, not the plain average of +25%
    const m = todayMove([{ cap: 300, chg: 50 }, { cap: 100, chg: 0 }]);
    expect(m.pct).toBeCloseTo(100 / 3, 9);
    expect(m).toMatchObject({ n: 2, of: 2 });
    expect(todayMove([{ cap: 100, chg: -10 }]).pct).toBeCloseTo(-10, 9);
  });
  it("leaves out stocks with no value or no move, and gives none when they hold half the value", () => {
    expect(todayMove([{ cap: 60, chg: 1 }, { cap: 40, chg: null }, { cap: null, chg: 9 }])).toMatchObject({ n: 1, of: 2 });
    expect(todayMove([{ cap: 60, chg: 1 }, { cap: 40, chg: null }]).pct).toBeCloseTo(1, 9);
    expect(todayMove([{ cap: 50, chg: 1 }, { cap: 50, chg: null }]).pct).toBeNull();
    expect(todayMove([]).pct).toBeNull();
    expect(todayMove([{ cap: 10, chg: -100 }]).pct).toBeNull();
  });
  it("each replay day against the day before, value-weighted with a constant share count", () => {
    const series = { dates: ["a", "b", "c", "d"], c: { A: [10, 11, 11, 12], B: [20, 20, null, 18], SPY: [1, 2, 3, 4] } };
    // A: 2 shares (cap 24 / last close 12), B: 1 share (18 / 18)
    const ms = [{ t: "A", cap: 24 }, { t: "B", cap: 18 }];
    const d = dayMoves(series, ms);
    expect(d[0]).toMatchObject({ pct: null, n: 0 });
    expect(d[1].pct).toBeCloseTo(((2 * 11 + 20) / (2 * 10 + 20) - 1) * 100, 9);
    expect(d[2]).toMatchObject({ n: 1 });                          // B has no close that day: A alone (24 of 42 > half)
    expect(d[2].pct).toBeCloseTo(0, 9);
    expect(d[3]).toMatchObject({ n: 1 });                          // B has no close the day before
    expect(d[3].pct).toBeCloseTo((12 / 11 - 1) * 100, 9);
    // the last day matches today's move worked out from the same two closes
    expect(todayMove([{ cap: 24, chg: (12 / 11 - 1) * 100 }]).pct).toBeCloseTo(d[3].pct!, 9);
  });
  it("gives none on a day when stocks without closes hold half the value", () => {
    const d = dayMoves({ dates: ["a", "b"], c: { A: [10, 11], B: [null, 5] } }, [{ t: "A", cap: 10 }, { t: "B", cap: 10 }]);
    expect(d[1].pct).toBeNull();
  });
  it("outline: green up, red down, none when flat or unknown", () => {
    expect(edge(null)).toBeNull();
    expect(edge(0.001)).toBeNull();
    expect(edge(0.3)).toBe(heat(1.5));                             // a small move still shows at half strength
    expect(edge(-5)).toBe(heat(-3));
    expect(edge(1)).not.toBe(edge(-1));
  });
});
