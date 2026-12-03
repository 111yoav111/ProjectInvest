import { describe, expect, it } from "vitest";
import type { ReportBody } from "../api";
import { compareAreas, leader } from "./compare";

const A: ReportBody = { summary: "", tickers: ["NVDA"], sections: [
  { id: "street", title: "Street", signal: "bullish", points: [{ text: "up", signal: "bull" }, { text: "down", signal: "bear" }, "flat"] },
  { id: "health", title: "2 · Health", signal: "bearish", points: ["debt"] },
] };
const B: ReportBody = { summary: "", tickers: ["AMD"], sections: [
  { id: "health", title: "Health", signal: "neutral", points: [] },
  { id: "news", title: "News", signal: "bullish", points: [{ text: "deal", signal: "bull" }] },
] };

describe("compareAreas", () => {
  it("lines the areas up by id, the first report's order first", () => {
    const rows = compareAreas(A, B);
    expect(rows.map((r) => r.id)).toEqual(["street", "health", "news"]);
    expect(rows[0]).toMatchObject({ title: "Street", a: { signal: "bull", bull: 2, bear: 1, facts: 3 }, b: null });   // a plain point takes its area's signal
    expect(rows[1]).toMatchObject({ title: "Health", a: { signal: "bear", bear: 1 }, b: { signal: "neutral", facts: 0 } });
    expect(rows[2].a).toBeNull();
  });
  it("leader: the stronger signal, none when equal or missing", () => {
    const rows = compareAreas(A, B);
    expect(rows.map(leader)).toEqual([null, "b", null]);
  });
});
