import { describe, it, expect } from "vitest";
import { type Bar, sma } from "./indicators";
import { type Fact, crossEvents, monthNote, readChart, seasonality } from "./reading";

const T0 = 1_000_000_000 - (1_000_000_000 % 86400); // a fixed UTC midnight, never "today"
const bar = (i: number, c: number, spread = 1, v = 1000): Bar => ({ t: T0 + i * 86400, o: c, h: c + spread, l: c - spread, c, v });
const barsOf = (cs: number[], spread = 1) => cs.map((c, i) => bar(i, c, spread));
const rising = (n: number) => barsOf(Array.from({ length: n }, (_, i) => 100 + i * 0.5));
const falling = (n: number) => barsOf(Array.from({ length: n }, (_, i) => 300 - i * 0.5));
const byId = (fs: Fact[], id: string) => fs.find((f) => f.id === id);
const day = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);
const FORBIDDEN = /\b(buy|sell|bullish|bearish|will|should|expect|predict)\b/i;

describe("readChart", () => {
  it("rising series: above both averages, at the 52-week high, overbought zone, up streak", () => {
    const bars = rising(300);
    const fs = readChart(bars, { daily: true });
    expect(fs.length).toBeGreaterThan(0);
    expect(fs.length).toBeLessThanOrEqual(8);
    const s200 = byId(fs, "sma200")!, s50 = byId(fs, "sma50")!;
    expect(s200.tone).toBe("up");
    expect(s200.text).toMatch(/above its 200-day average/);
    const close = bars[299].c, avg200 = (sma(bars.map((b) => b.c), 200)[299] as number);
    expect(s200.text).toContain(`${((close / avg200 - 1) * 100).toFixed(1)}%`);
    expect(s50.tone).toBe("up");
    const range = byId(fs, "range")!;
    expect(range.text).toMatch(/52-week high/);
    expect(range.tone).toBe("up");
    const rsi = byId(fs, "rsi")!;
    expect(rsi.text).toMatch(/often called overbought/);
    const streak = byId(fs, "streak")!;
    expect(streak.text).toMatch(/closed higher \d+ days in a row/);
    expect(byId(fs, "macd")).toBeDefined();
  });

  it("falling series: below averages, oversold zone, down streak, drawdown when the peak is older than 252 bars", () => {
    const bars = falling(300);
    const fs = readChart(bars, { daily: true });
    expect(byId(fs, "sma200")!.tone).toBe("down");
    expect(byId(fs, "sma200")!.text).toMatch(/below its 200-day average/);
    expect(byId(fs, "rsi")!.text).toMatch(/often called oversold/);
    expect(byId(fs, "range")!.tone).toBe("down");
    // drawdown competes for the 8 daily slots; the intraday reading has room for it
    const dd = readChart(bars, { daily: false }).find((f) => f.id === "drawdown");
    expect(dd?.text).toContain(day(bars[0].t));
    expect(dd?.tone).toBe("down");
  });

  it("never uses advice or forecast words", () => {
    for (const bars of [rising(300), falling(300), rising(40), falling(20)]) {
      for (const daily of [true, false]) {
        for (const f of readChart(bars, { daily })) {
          expect(f.text).not.toMatch(FORBIDDEN);
          if (f.detail) expect(f.detail).not.toMatch(FORBIDDEN);
        }
      }
    }
    for (const e of crossEvents(golden())) expect(e.text).not.toMatch(FORBIDDEN);
  });

  it("short inputs do not crash and give fewer facts", () => {
    expect(readChart([], { daily: true })).toEqual([]);
    expect(readChart([bar(0, 10)], { daily: true })).toEqual([]);
    const two = readChart(barsOf([10, 11]), { daily: true });
    expect(two.map((f) => f.id)).toEqual(["range"]);
    expect(two[0].text).toMatch(/period shown, 2 days/);
    const short = readChart(rising(30), { daily: true });
    expect(byId(short, "sma50")).toBeUndefined();
    expect(byId(short, "sma200")).toBeUndefined();
    expect(byId(short, "macd")).toBeUndefined(); // needs 34 bars
    expect(byId(short, "rsi")).toBeDefined();
    expect(short.length).toBeLessThan(readChart(rising(300), { daily: true }).length + 1);
  });

  it("intraday: no moving-average facts, wording uses bars", () => {
    const fs = readChart(rising(300), { daily: false });
    expect(byId(fs, "sma50")).toBeUndefined();
    expect(byId(fs, "sma200")).toBeUndefined();
    expect(byId(fs, "cross")).toBeUndefined();
    expect(byId(fs, "range")!.text).toMatch(/252-bar high/);
    expect(byId(fs, "streak")!.text).toMatch(/bars in a row/);
  });

  it("volume spike and wide last bar are reported with their multiples", () => {
    const bars = barsOf(Array.from({ length: 40 }, (_, i) => 50 + (i % 2)));
    bars[39] = { ...bars[39], v: 3000, h: bars[39].c + 6, l: bars[39].c - 6 };
    const fs = readChart(bars, { daily: true });
    expect(byId(fs, "volume")!.text).toMatch(/3\.0x its 20-day average \(3\.0K vs 1\.0K\)/);
    const atrF = byId(fs, "atr")!;
    expect(atrF.text).toMatch(/last day's range was \d+\.\dx its usual range/);
    expect(Number(/(\d+\.\d)x/.exec(atrF.text)![1])).toBeGreaterThan(3);
  });

  it("no streak fact below 3 closes in a row", () => {
    const fs = readChart(barsOf([10, 11, 10, 11, 12]), { daily: true });
    expect(byId(fs, "streak")).toBeUndefined();
    const fs3 = readChart(barsOf([10, 11, 10, 11, 12, 13]), { daily: true });
    expect(byId(fs3, "streak")!.text).toMatch(/3 days in a row \(\+30\.0% over that run\)/);
  });

  it("names the latest golden cross with its date", () => {
    const bars = golden();
    const ev = crossEvents(bars).filter((e) => e.kind === "golden" || e.kind === "death");
    const fs = readChart(bars, { daily: true });
    const cross = byId(fs, "cross")!;
    const lastX = ev[ev.length - 1];
    expect(lastX.kind).toBe("golden");
    expect(cross.tone).toBe("up");
    expect(cross.text).toBe(`The 50-day average crossed above the 200-day average on ${day(bars[lastX.i].t)} (often called a golden cross).`);
  });
});

/** 200 falling closes then 150 rising ones: SMA50 ends above SMA200 after having been below. */
function golden(): Bar[] {
  const cs = [...Array.from({ length: 200 }, (_, i) => 300 - i), ...Array.from({ length: 150 }, (_, i) => 100 + 2 * i)];
  return barsOf(cs);
}

describe("crossEvents", () => {
  it("finds a constructed golden cross at the exact bar", () => {
    const bars = golden();
    const c = bars.map((b) => b.c);
    const s50 = sma(c, 50), s200 = sma(c, 200);
    const g = crossEvents(bars).filter((e) => e.kind === "golden");
    expect(g.length).toBe(1);
    const i = g[0].i;
    expect(s50[i]!).toBeGreaterThan(s200[i]!);
    expect(s50[i - 1]!).toBeLessThanOrEqual(s200[i - 1]!);
    expect(crossEvents(bars).some((e) => e.kind === "death")).toBe(false);
    expect(g[0].text).toContain(day(bars[i].t));
  });

  it("finds a death cross on the mirrored series", () => {
    const bars = golden().map((b) => ({ ...b, c: 1000 - b.c, o: 1000 - b.c, h: 1001 - b.c, l: 999 - b.c }));
    const ev = crossEvents(bars);
    expect(ev.filter((e) => e.kind === "death").length).toBe(1);
    expect(ev.some((e) => e.kind === "golden")).toBe(false);
  });

  it("MACD crosses alternate and the list is ascending", () => {
    const bars = barsOf(Array.from({ length: 200 }, (_, i) => 100 + 10 * Math.sin(i / 8)));
    const ev = crossEvents(bars).filter((e) => e.kind.startsWith("macd"));
    expect(ev.length).toBeGreaterThan(2);
    for (let k = 1; k < ev.length; k++) {
      expect(ev[k].i).toBeGreaterThan(ev[k - 1].i);
      expect(ev[k].kind).not.toBe(ev[k - 1].kind);
    }
    const all = crossEvents(bars);
    for (let k = 1; k < all.length; k++) expect(all[k].i).toBeGreaterThanOrEqual(all[k - 1].i);
  });

  it("short and monotonic inputs give no events", () => {
    expect(crossEvents([])).toEqual([]);
    expect(crossEvents(rising(20))).toEqual([]);
    expect(crossEvents(rising(300)).filter((e) => e.kind === "golden" || e.kind === "death")).toEqual([]);
  });
});

/** Monthly bars Dec 2019 .. Dec 2022 with known returns: Jan +10%, odd months +2%, other even months -1%. */
const monthRet = (m: number) => (m === 0 ? 0.1 : m % 2 ? 0.02 : -0.01);
function monthly(): Bar[] {
  const out: Bar[] = [];
  let c = 100;
  out.push({ t: Date.UTC(2019, 11, 1) / 1000, o: c, h: c, l: c, c, v: 1 });
  for (let y = 2020; y <= 2022; y++) {
    for (let m = 0; m < 12; m++) {
      c *= 1 + monthRet(m);
      out.push({ t: Date.UTC(y, m, 1) / 1000, o: c, h: c, l: c, c, v: 1 });
    }
  }
  return out;
}

describe("seasonality", () => {
  it("per-month returns, up share and the all-months baseline", () => {
    const s = seasonality(monthly());
    expect(s.years).toBe(3);
    expect(s.complete).toBe(true);
    expect(s.months).toHaveLength(12);
    for (const ms of s.months) {
      expect(ms.n).toBe(3);
      expect(ms.avg!).toBeCloseTo(monthRet(ms.month) * 100, 9);
      expect(ms.upShare).toBe(monthRet(ms.month) > 0 ? 1 : 0);
    }
    expect(s.baselineUp!).toBeCloseTo(7 / 12, 12);
  });

  it("drops the last bar only when now is given and in its UTC month", () => {
    const now = Date.UTC(2022, 11, 15) / 1000;
    const s = seasonality(monthly(), now);
    expect(s.complete).toBe(false);
    expect(s.months[11].n).toBe(2);
    expect(s.months[10].n).toBe(3);
    const later = seasonality(monthly(), Date.UTC(2023, 0, 2) / 1000);
    expect(later.complete).toBe(true);
    expect(later.months[11].n).toBe(3);
  });

  it("skips returns across a gap and handles unsorted, empty and single inputs", () => {
    const bars = monthly();
    bars.splice(5, 1); // drop May 2020: the June 2020 return spans two months and is skipped
    const s = seasonality([...bars].reverse());
    expect(s.months[4].n).toBe(2);
    expect(s.months[5].n).toBe(2);
    expect(seasonality([])).toEqual({ months: expect.any(Array), baselineUp: null, years: 0, complete: true });
    const one = seasonality([monthly()[0]]);
    expect(one.months.every((m) => m.n === 0 && m.avg === null && m.upShare === null)).toBe(true);
  });
});

describe("monthNote", () => {
  it("states the count, share and baseline", () => {
    expect(monthNote({ month: 0, n: 14, avg: 1.2, upShare: 9 / 14 }, 0.58)).toBe("Up in 9 of 14 years (64%) vs 58% of all months");
  });
  it("flags few years and handles missing data", () => {
    expect(monthNote({ month: 0, n: 3, avg: 10, upShare: 1 }, 7 / 12)).toBe("Up in 3 of 3 years (100%) vs 58% of all months (few years: weak evidence)");
    expect(monthNote({ month: 0, n: 1, avg: 2, upShare: 0 }, null)).toBe("Up in 0 of 1 year (0%) (few years: weak evidence)");
    expect(monthNote({ month: 0, n: 0, avg: null, upShare: null }, 0.5)).toMatch(/No completed years/);
    expect(monthNote({ month: 0, n: 12, avg: 1, upShare: 0.5 }, 0.5)).not.toMatch(/pattern/i);
  });
});
