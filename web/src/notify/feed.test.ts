import { describe, expect, it } from "vitest";
import { categoryOf, feedOf, lineOf, search, summaryOf } from "./feed";
import type { MAlert } from "./market";
import type { Alert } from "./watch";

// "today" in these tests is a fixed UTC day; the phone uses its own zone (dayOf), so the run must not depend on
// the machine's (at 15:00 UTC it is already tomorrow in Tokyo). Node reads TZ again when it is set.
process.env.TZ = "UTC";

const T = Date.UTC(2026, 10, 23, 15);
const mine: Alert[] = [
  { id: "n:1", at: T, ticker: "NVDA", kind: "news", title: "NVDA: Nvidia reinstates Jensen Huang as CEO", body: "Reuters · leadership", url: "https://n/1", topic: "leadership" },
  { id: "n:2", at: T - 3600000, ticker: "AAPL", kind: "news", title: "AAPL: Apple hit with class action", body: "Bloomberg · lawsuit", url: "https://n/2" },   // an older alert: no topic field
  { id: "i:1", at: T - 7200000, ticker: "NVDA", kind: "insider", title: "NVDA: CFO Jane Roe sold 1,000 shares", body: "$150K · 2026-11-20 · Form 4" },
  { id: "o:1", at: T - 86400000, ticker: "MSFT", kind: "official", title: "MSFT: Rep. Jane Doe bought", body: "$15,001 - $50,000" },
];
const market: MAlert[] = [
  { id: "mv:NVDA", at: T + 60000, ticker: "NVDA", name: "NVIDIA Corporation", src: "news", topic: "move", tier: "urgent", title: "NVDA +28.4% today: Nvidia reinstates Jensen Huang as CEO", body: "a big move", url: "https://q/NVDA" },
  { id: "k:1", at: T - 600000, ticker: "TGT", src: "event", topic: "solvency", tier: "urgent", title: "TGT: bankruptcy or receivership", body: "8-K", url: "https://sec/1" },
  { id: "y:1", at: T - 900000, ticker: "TGT", src: "news", topic: "solvency", tier: "notable", title: "TGT: again", body: "x", silent: true },
];

describe("the Alerts page's feed", () => {
  it("one list, newest first, each in a plain category, the stock shown on its own", () => {
    const f = feedOf(mine, market);
    expect(f.map((x) => [x.ticker, x.cat, x.mine])).toEqual([["NVDA", "moves", false], ["NVDA", "leadership", true], ["TGT", "trouble", false],
      ["TGT", "trouble", false], ["AAPL", "lawsuits", true], ["NVDA", "insiders", true], ["MSFT", "officials", true]]);
    expect(f[0].title).toBe("+28.4% today: Nvidia reinstates Jensen Huang as CEO");
    expect(f[1].url).toBe("https://n/1");
    expect(f.find((x) => x.id === "y:1")).toMatchObject({ urgent: false, detail: "Again this week · x" });   // a repeat: listed, marked
    expect(lineOf("NVDA: x", "NVDA")).toBe("x");
    expect(categoryOf("regulator")).toBe("investigations");
  });
  it("search: an exact ticker shows that stock only; words, the company, a category, how people say it", () => {
    const f = feedOf(mine, market);
    expect(search(f, "nvda").length).toBe(3);
    expect(search(f, "t").length).toBe(0);                                     // a short word is not every "Target" and "bankruptcy"
    expect(search(f, "TGT").map((x) => x.id)).toEqual(["k:1", "y:1"]);
    expect(search(f, "lawsuit").map((x) => x.ticker)).toEqual(["AAPL"]);
    expect(search(f, "leadership change").map((x) => x.id)).toEqual(["n:1"]);
    expect(search(f, "nvidia corporation").map((x) => x.id)).toEqual(["mv:NVDA"]);
    expect(search(f, "  ").length).toBe(f.length);
  });
  it("today's summary: how many, how many urgent, the urgent and your own first", () => {
    const s = summaryOf(feedOf(mine, market), T + 120000);
    expect(s.n).toBe(6);
    expect(s.urgent).toBe(2);
    expect(s.top.map((x) => x.id)).toEqual(["mv:NVDA", "k:1", "n:2"]);          // one per stock: NVDA's second alert leaves room for AAPL
  });
  it("a busy stock's headlines of one kind on one day are one row, led by the one told; filings keep their rows", () => {
    const h = (id: string, min: number, title: string, silent = false): MAlert => ({ id, at: T + min * 60000, pub: T + min * 60000, ticker: "NVDA", src: "news",
      topic: "investigation", tier: "notable", title: `NVDA: ${title}`, body: "x", silent });
    const xs: MAlert[] = [h("y:1", 0, "China opens probe into Nvidia"), ...Array.from({ length: 12 }, (_, i) => h(`y:${i + 2}`, i + 1, `Nvidia probe story ${i}`, true)),
      { id: "k:9", at: T + 5 * 60000, ticker: "NVDA", src: "event", topic: "investigation", tier: "notable", title: "NVDA: subpoena (8-K)", body: "8-K" }];
    const f = feedOf([], xs);
    expect(f.map((x) => [x.id, x.more?.length ?? 0])).toEqual([["y:1", 12], ["k:9", 0]]);
    expect(f[0].at).toBe(T + 12 * 60000);                                           // at the newest headline's time
    expect(search(f, "story 7").map((x) => x.id)).toEqual(["y:1"]);                  // a folded headline is still found
    expect(summaryOf(f, T + 13 * 60000).n).toBe(2);
  });
  it("detail lines say where it comes from, not the category again", () => {
    const f = feedOf(mine, market);
    expect(f.find((x) => x.id === "n:1")?.detail).toBe("Reuters");
    expect(f.find((x) => x.id === "mv:NVDA")?.detail).toBe("NVIDIA Corporation");
  });
});
