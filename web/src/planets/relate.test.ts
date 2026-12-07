import { describe, expect, it } from "vitest";
import type { Member, Series } from "./data";
import { bridges, meaning, relation, sectorGroup, sectorReason, stockReason } from "./relate";

const mk = (t: string, n: string, s: string, cap = 1e9) => ({ t, n, s, cap, mk: [], cur: "USD", chg: 0, score: null, parts: [], earn: null }) as Member;
// A and B jump together on d3 and fall together (harder) on d5; C and D go the other way; the planet's average is flat
const S: Series = { dates: ["d1", "d2", "d3", "d4", "d5"], c: {
  A: [100, 100, 110, 110, 90], B: [50, 50, 55, 55, 45], C: [100, 100, 90, 90, 99], D: [20, 20, 18, 18, 19.8] } };
const one = (t: string) => ({ name: t, members: [{ t, w: 1 }] });

describe("what a link means", () => {
  it("counts the days two stocks moved the same way beyond the planet, and their strongest days", () => {
    const r = relation(S, one("A"), one("B"), ["A", "B", "C", "D"]);
    expect([r.days, r.same, r.share]).toEqual([2, 2, 1]);
    expect(r.top.map((x) => x.d)).toEqual(["d5", "d3"]);
    expect(r.top[1].a).toBeGreaterThan(0);
    expect(r.ret).toEqual({ a: -10, b: -10 });
    expect(relation(S, one("A"), one("C"), ["A", "B", "C", "D"]).same).toBe(0);
  });

  it("keeps a move made over a day one exchange was shut", () => {
    // B's exchange is shut on d3: its move from d2 to d4 counts on d4 instead of being lost
    const G: Series = { dates: ["d1", "d2", "d3", "d4"], c: {
      A: [100, 100, 100, 110], B: [50, 50, null, 55], C: [100, 100, 100, 90], D: [20, 20, 20, 18] } };
    const r = relation(G, one("A"), one("B"), ["A", "B", "C", "D"]);
    expect(r.same).toBe(1);
    expect(r.top[0].d).toBe("d4");
  });

  it("weights a sector by market cap", () => {
    const ms = [mk("A", "A Co", "Tech", 3e9), mk("B", "B Co", "Tech", 1e9), mk("C", "C Co", "Energy")];
    expect(sectorGroup("Tech", ms).members).toEqual([{ t: "A", w: 3e9 }, { t: "B", w: 1e9 }]);
    const links: [string, string, number][] = [["A", "C", 0.5], ["A", "B", 0.9], ["B", "C", 0.7]];
    expect(bridges(links, new Map(ms.map((m) => [m.t, m])), "Energy", "Tech")).toEqual([["B", "C", 0.7], ["A", "C", 0.5]]);
  });

  it("names the likely reason and what it means", () => {
    expect(stockReason(mk("GOOG", "Alphabet Inc. (Class C)", "Tech"), mk("GOOGL", "Alphabet Inc. (Class A)", "Tech"))).toContain("share classes");
    expect(stockReason(mk("KO", "Coca-Cola", "Consumer Defensive"), mk("PEP", "PepsiCo", "Consumer Defensive"))).toContain("input costs");
    expect(stockReason(mk("KO", "Coca-Cola", "Consumer Defensive"), mk("MCD", "McDonald's", "Consumer Cyclical"))).toContain("Different sectors");
    expect(sectorReason()).toContain("one bet");
    expect(meaning(0.7, true, true, "KO", "PEP")).toContain("one bigger bet");
    expect(meaning(0.5, true, false, "KO", "PEP")).toMatch(/^You own KO: PEP/);
  });
});
