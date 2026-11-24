import { describe, expect, it } from "vitest";
import type { History } from "../api";
import { cleanPrefs, defaultPrefs, due, lastDue, mood, nextDue, seriesPct, summarize, weekMove, weekOf } from "./model";

// Local-time dates built from parts, so the tests do not depend on the machine's time zone or today's date.
const at = (y: number, m: number, d: number, h = 0, mi = 0) => new Date(y, m - 1, d, h, mi).getTime();

describe("weekly recap: when", () => {
  it("finds the last chosen weekday and hour", () => {
    const fri = at(2026, 11, 20, 17);                            // a Friday, 17:00
    expect(new Date(fri).getDay()).toBe(5);
    expect(lastDue(at(2026, 11, 20, 17, 30), 5, 17)).toBe(fri);
    expect(lastDue(at(2026, 11, 20, 16, 59), 5, 17)).toBe(at(2026, 11, 13, 17));
    expect(lastDue(at(2026, 11, 23, 9), 5, 17)).toBe(fri);      // Monday after
    expect(nextDue(at(2026, 11, 23, 9), 5, 17)).toBe(at(2026, 11, 27, 17));
  });
  it("is due once, only after it was turned on", () => {
    const p = { ...defaultPrefs(), on: true, day: 5, hour: 17, since: at(2026, 11, 18) };
    expect(due({ ...p, seen: at(2026, 11, 20, 12) }, at(2026, 11, 20, 18))).toBeNull();     // the day or hour changed: not twice a week
    expect(due(p, at(2026, 11, 20, 18))).toBe(at(2026, 11, 20, 17));
    expect(due({ ...p, seen: at(2026, 11, 20, 17) }, at(2026, 11, 21, 10))).toBeNull();
    expect(due({ ...p, since: at(2026, 11, 20, 18) }, at(2026, 11, 21, 10))).toBeNull();   // turned on after Friday's
    expect(due({ ...p, on: false }, at(2026, 11, 20, 18))).toBeNull();
  });
});

describe("weekly recap: the summary", () => {
  const h: History = { base_currency: "USD", mode: "current", points: [
    { date: "2026-11-12", value: 990 }, { date: "2026-11-13", value: 1000 }, { date: "2026-11-16", value: 1010 }, { date: "2026-11-17", value: 1005 },
    { date: "2026-11-18", value: 1005 }, { date: "2026-11-19", value: 1030 }, { date: "2026-11-20", value: 1050 }, { date: "2026-11-23", value: 1100 },
  ] };
  const w = weekOf(at(2026, 11, 20, 17));
  const r = summarize(h, w, { AAA: 8.234, BBB: -4.1, CCC: 1 }, 1.5,
    [{ t: "AAA", date: "2026-11-24" }, { t: "OLD", date: "2026-11-19" }, { t: "FAR", date: "2027-01-28" }], { n: 3, top: "x" });
  it("starts at the close before the week and ends on its last day", () => {
    expect(w).toEqual({ from: "2026-11-14", to: "2026-11-20" });
    expect(weekOf(at(2026, 11, 20, 9))).toEqual({ from: "2026-11-13", to: "2026-11-19" });   // a morning moment: up to the day before
    expect(r.points.map((p) => p.value)).toEqual([1000, 1010, 1005, 1005, 1030, 1050]);
    expect(r).toMatchObject({ start: 1000, end: 1050, change: 50, pct: 5 });
    expect(r.days).toEqual([1, -1, 0, 1, 1]);
  });
  it("ranks the holdings and keeps only earnings still ahead", () => {
    expect(r.best).toEqual({ t: "AAA", pct: 8.23 });
    expect(r.worst).toEqual({ t: "BBB", pct: -4.1 });
    expect(r.ahead).toEqual([{ t: "AAA", date: "2026-11-24" }]);
    expect(r.market).toBe(1.5);
  });
  it("has nothing to say without data", () => {
    const e = summarize({ base_currency: "EUR", mode: "current", points: [] }, w, {}, null, [], { n: 0, top: null });
    expect(e).toMatchObject({ start: null, end: null, pct: null, best: null, worst: null, points: [], days: [] });
  });
  it("measures a stock's week from the close before it", () => {
    const pt = (d: string, p: number, ext = false) => ({ t: Date.parse(`${d}T15:00:00`) / 1000, p, ext });
    expect(weekMove([pt("2026-11-12", 90), pt("2026-11-13", 100), pt("2026-11-16", 104), pt("2026-11-20", 110), pt("2026-11-20", 999, true), pt("2026-11-23", 120)], w)).toBeCloseTo(10, 9);
    expect(weekMove([pt("2026-11-16", 104)], w)).toBeNull();
  });
  it("moods and series", () => {
    expect([mood(5), mood(1), mood(0), mood(-1), mood(-5), mood(null)]).toEqual(["🚀", "📈", "😐", "📉", "🧊", "🗓"]);
    expect(seriesPct([{ p: 100 }, { p: 90, ext: true }, { p: 110 }])).toBeCloseTo(10, 9);
    expect(seriesPct([{ p: 100 }])).toBeNull();
  });
});

describe("weekly recap: prefs", () => {
  it("keeps the user's order and adds sections it did not know", () => {
    const p = cleanPrefs({ on: true, day: 9, hour: 8, sections: [{ k: "best", on: true }, { k: "bogus", on: true }, { k: "headline", on: false }], look: { bg: "#ABCDEF", chart: "bars" } });
    expect(p.day).toBe(5); expect(p.hour).toBe(8);
    expect(p.sections.slice(0, 2)).toEqual([{ k: "best", on: true }, { k: "headline", on: false }]);
    expect(p.sections.length).toBe(7);
    expect(p.look).toMatchObject({ bg: "#abcdef", chart: "bars", ink: "light" });
  });
});
