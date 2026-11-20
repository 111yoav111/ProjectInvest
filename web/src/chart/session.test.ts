import { describe, expect, it } from "vitest";
import { applyAnswer, chartContext, chartTime, emptyLayer, parseAnswer, parseCommand, questionOf, summary, swings, visibleDraws, type ChartState } from "./session";

const D = (s: string) => Date.parse(`${s}T00:00:00Z`) / 1000;

describe("the advisor's drawing commands", () => {
  it("reads each command", () => {
    expect(parseCommand('hline 280.5 "support"')).toEqual({ k: "hline", p: 280.5, label: "support" });
    expect(parseCommand('line 2026-01-20 243.4 2026-08-01 300 "uptrend"')).toEqual(
      { k: "line", a: { t: D("2026-01-20"), p: 243.4 }, b: { t: D("2026-08-01"), p: 300 }, label: "uptrend" });
    expect(parseCommand('zone 2026-09-01 2026-08-01 "range" 290 310')).toEqual(
      { k: "zone", from: D("2026-08-01"), to: D("2026-09-01"), label: "range", lo: 290, hi: 310 });
    expect(parseCommand("zone 2026-08-01 2026-09-01")).toEqual({ k: "zone", from: D("2026-08-01"), to: D("2026-09-01"), label: "" });
    expect(parseCommand('mark 2026-11-20 10:30 below "low of the day"')).toEqual(
      { k: "mark", t: Date.parse("2026-11-20T10:30:00Z") / 1000, pos: "below", label: "low of the day" });
    expect(parseCommand("ind rsi 14")).toEqual({ k: "ind", id: "rsi", params: [14] });
    expect(parseCommand("noind macd")).toEqual({ k: "noind", id: "macd" });
    expect(parseCommand("view 2y 1d")).toEqual({ k: "view", range: "2Y", interval: "1d" });
    expect(parseCommand("view 18M")).toEqual({ k: "view", range: "18M" });
    expect(parseCommand("focus 2025-03-01 2025-06-01")).toEqual({ k: "focus", from: D("2025-03-01"), to: D("2025-06-01") });
    expect(parseCommand("compare spy")).toEqual({ k: "compare", ticker: "SPY" });
    expect(parseCommand('step "What a breakout looks like"')).toEqual({ k: "step", title: "What a breakout looks like" });
    expect(parseCommand("clear")).toEqual({ k: "clear" });
  });
  it("drops anything malformed or unknown", () => {
    for (const bad of ["hline abc", "line 2026-01-01 1 2026-01-01 2", "line 2026-02-30 1 2026-03-01 2", "mark 2026-01-01 left",
      "view forever", "ind <script>", "compare $$$", "rm -rf /", "zone 2026-01-01", "focus yesterday today", ""])
      expect(parseCommand(bad)).toBeNull();
    expect(parseCommand(`hline 1 "${"x".repeat(200)}"`)).toEqual({ k: "hline", p: 1, label: "x".repeat(60) });
  });
  it("takes the block out of the answer text", () => {
    const a = parseAnswer('Support held twice.\n\n```chart\nhline 280 "support"\n# a comment\nnonsense here\nmark 2026-04-08 below "1st test"\n```\nWatch 280.');
    expect(a.text).toBe("Support held twice.\n\nWatch 280.");
    expect(a.cmds.map((c) => c.k)).toEqual(["hline", "mark"]);
    expect(parseAnswer("no drawing").cmds).toEqual([]);
    expect(parseAnswer("```chart\nhline 1 \"cut off").cmds.length).toBe(1);        // an answer cut off mid-block still draws
  });
  it("shows the question without the chart state", () => {
    expect(questionOf("<chart>\nAAPL\n</chart>\nwhy did it drop?")).toBe("why did it drop?");
    expect(questionOf("plain")).toBe("plain");
  });
  it("rejects impossible dates", () => {
    expect(chartTime("2026-02-29")).toBeNull();
    expect(chartTime("2028-02-29")).toBe(D("2028-02-29"));
  });
});

describe("the advisor's layer", () => {
  it("numbers drawings, groups them into steps, and clears", () => {
    const one = parseAnswer('```chart\nhline 1 "a"\nstep "first"\nhline 2 "b"\nind rsi 14\nstep "second"\nmark 2026-01-02 above "c"\n```').cmds;
    const r = applyAnswer(emptyLayer(), one);
    expect(r.layer.steps).toEqual(["first", "second"]);
    expect(r.layer.draws.map((d) => [d.n, d.step])).toEqual([[1, 0], [2, 1], [3, 2]]);
    expect(r.layer.step).toBe(1);                                           // opens at its first step
    expect(visibleDraws(r.layer).map((d) => d.n)).toEqual([1, 2]);
    expect(r.actions).toEqual([{ c: { k: "ind", id: "rsi", params: [14] }, step: 1 }]);
    const next = applyAnswer(r.layer, parseAnswer('```chart\nhline 5 "d"\n```').cmds);   // the user was still on step 1
    expect(next.layer.draws.map((d) => d.n)).toEqual([1, 2, 3, 4]);         // numbering continues
    expect(next.layer.step).toBe(2);                                         // earlier steps all shown with the new drawing
    expect(visibleDraws(next.layer).map((d) => d.n)).toEqual([1, 2, 3, 4]);
    const cleared = applyAnswer(next.layer, parseAnswer('```chart\nclear\nhline 9 "e"\n```').cmds);
    expect(cleared.layer.draws.map((d) => [d.n, d.d.k])).toEqual([[1, "hline"]]);
    expect(cleared.layer.steps).toEqual([]) ; expect(cleared.cleared).toBe(true);           // old steps go with the drawings
    const again = applyAnswer(next.layer, one.slice());                               // the same lesson after a clear
    const fresh = applyAnswer(applyAnswer(again.layer, [{ k: "clear" }]).layer, one);
    expect(fresh.layer.steps).toEqual(["first", "second"]);
    expect(fresh.layer.step).toBe(1);
    expect(applyAnswer(emptyLayer(), one, true).layer.step).toBe(2);         // a replayed session shows everything
  });
});

describe("what the advisor is told", () => {
  const bars = Array.from({ length: 120 }, (_, i) => {
    const c = 100 + 20 * Math.sin(i / 10);
    return { t: D("2026-01-01") + i * 86400, o: c - 0.5, h: c + 1, l: c - 1, c, v: 1000 };
  });
  const state: ChartState = { ticker: "AAPL", interval: "1d", range: "6M", currency: "USD", tz: "America/New_York", bars,
    indicators: [{ label: "RSI 14", values: [46.4] }], layers: ["news on the bars"], userDraws: ["level 110.00"],
    pointer: { t: D("2026-02-01"), p: 101 }, aiDraws: [], position: null };
  it("sends the price summary once, then only says it is unchanged", () => {
    const a = chartContext(state, null);
    expect(a.text).toMatch(/^<chart>\nAAPL · 1d bars · range 6M · USD/);
    expect(a.text).toContain("price summary (each row 2 bars) date,o,h,l,c:");
    expect(a.text).toContain("swings:");
    expect(a.text).toContain("user's drawings: level 110.00");
    expect(a.text).toContain("user points at 2026-02-01 price 101.00 (bar O");
    const b = chartContext(state, a.seriesKey);
    expect(b.text).toContain("price summary: unchanged since your last message");
    expect(b.text.length).toBeLessThan(a.text.length / 3);                    // follow-ups are small
    expect(a.text.length).toBeLessThan(3500);                                // ~900 tokens with the full summary
  });
  it("finds swing highs and lows", () => {
    const sw = swings(bars, 0.05);
    expect(sw.length).toBeGreaterThan(2);
    for (let i = 1; i < sw.length; i++) expect(sw[i].kind).not.toBe(sw[i - 1].kind);   // they alternate
  });
  it("merges bars into rows", () => {
    const s = summary(bars.slice(0, 4), 2, false);
    expect(s.per).toBe(2);
    expect(s.rows.split("\n")[0].split(",")).toEqual(["2026-01-01", bars[0].o.toFixed(2), Math.max(bars[0].h, bars[1].h).toFixed(2),
      Math.min(bars[0].l, bars[1].l).toFixed(2), bars[1].c.toFixed(2)]);
  });
});
