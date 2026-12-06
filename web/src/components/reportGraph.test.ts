import { describe, expect, it } from "vitest";
import type { ReportBody } from "../api";
import { balance, bounds, deriveGraph, layout, linksOf, overlaps, pathToVerdict, prune, sectionIds, shortLabel } from "./reportGraph";

const AREAS = ["patterns", "company", "ratings", "insiders", "government", "financials", "news", "competitors"];
const LONG = ["Data-center revenue up sharply year on year", "Gross margin held near record", "Buybacks continued in the quarter",
              "Analysts mostly rate it a Buy", "Export rule limits China sales"];

function big(): ReportBody {
  return {
    summary: "Hold.", tickers: ["NVDA"], ai_opinion: { stance: "Hold · add on dips", text: "x", confidence: "medium" },
    sections: AREAS.map((id, i) => ({
      id, title: `${i + 1} · ${id[0].toUpperCase()}${id.slice(1)}`, signal: (["bullish", "bearish", "neutral", "mixed"] as const)[i % 4],
      points: LONG.map((t, j) => (j === 2 ? { text: t, url: "https://www.sec.gov/x", date: "2026-02-26", signal: "bull" as const, weight: 3 } : t)),
      sources: [{ title: "SEC filing", url: "https://www.sec.gov/y" }, { url: "https://example.org/z" }],
    })),
    links: [{ from: "financials.3", to: "competitors.2", why: "cash flow offsets the P/E concern" }, { from: "company", to: "nope.1" }],
  };
}

describe("deriveGraph", () => {
  it("builds verdict, areas, facts and sources from an old report (no map fields)", () => {
    const g = deriveGraph({ summary: "s", tickers: ["AAPL"], sections: [
      { title: "1 · Pattern history", signal: "neutral", points: ["a", "b"], sources: [{ url: "https://example.org" }] },
      { id: "company", title: "2 · Company", signal: "bearish", points: ["c"] },
      { title: "3 · Ratings", signal: "n/a" }] });
    expect(g.nodes.filter((n) => n.kind === "area").map((n) => n.id)).toEqual(["sec1", "company", "sec3"]);
    expect(g.byId.get("company.1")!.signal).toBe("bear");          // a point takes its section's signal
    expect(g.byId.get("sec1.2")!.signal).toBe("neutral");
    expect(g.byId.get("sec3")!.signal).toBe("none");
    expect(g.byId.get("sec1~s1")!.kind).toBe("source");
    expect(g.byId.get("verdict")!.label).toBe("AAPL");
    expect(g.byId.get("company.1")!.status).toBe("unchecked");
    expect(g.edges.every((e) => e.kind === "tree")).toBe(true);
  });

  it("keeps ids stable around points the fact check removed, and shows them as removed", () => {
    const g = deriveGraph({ summary: "", sections: [{ id: "fin", title: "Fin", signal: "bullish", points: ["a", "c"] }],
      checked: { at: "x", facts: { status: "checked", verified: 1, total: 2 } } as never,
      fact_ids: { verified: ["fin.3"], removed: [{ id: "fin.2", section: "fin", text: "b $9B", signal: "bear" }] } });
    const f = g.nodes.filter((n) => n.kind === "fact");
    expect(f.map((n) => [n.id, n.text, n.status])).toEqual([["fin.1", "a", "kept"], ["fin.2", "b $9B", "removed"], ["fin.3", "c", "verified"]]);
    expect(g.byId.get("fin.2")!.signal).toBe("bear");
  });

  it("uses point signals and weights, drops links to unknown ids, never trusts unsafe urls", () => {
    const b = big();
    (b.sections![0].points as unknown[])[0] = { text: "x", url: "javascript:alert(1)", signal: "evil" };
    const g = deriveGraph(b);
    expect(g.byId.get("financials.3")!.signal).toBe("bull");
    expect(g.byId.get("financials.3")!.weight).toBe(3);
    expect(g.byId.get("patterns.1")!.url).toBeUndefined();
    expect(g.byId.get("patterns.1")!.signal).toBe("bull");            // invalid signal → the section's (bullish)
    const links = g.edges.filter((e) => e.kind === "link");
    expect(links.map((e) => e.id)).toEqual(["financials.3~competitors.2"]);
    expect(linksOf(g, "competitors.2")[0].why).toMatch(/offsets/);
  });

  it("adds chat nodes under an area or the verdict, marked as added", () => {
    const g = deriveGraph(big(), [{ parent: "company", text: "TSMC supply tight", signal: "bear" }, { parent: "verdict", text: "Supply chain" }, { parent: "missing", text: "x" }]);
    const added = g.nodes.filter((n) => n.status === "added");
    expect(added.map((n) => [n.kind, n.parent])).toEqual([["fact", "company"], ["area", "verdict"]]);
  });

  it("prunes a node with everything under it", () => {
    const g = prune(deriveGraph(big()), new Set(["financials"]));
    expect(g.nodes.some((n) => n.section === "financials")).toBe(false);
    expect(g.edges.some((e) => e.id.includes("financials"))).toBe(false);
    expect(prune(g, new Set(["verdict"])).byId.has("verdict")).toBe(true);
  });

  it("section ids match the server's rule", () => {
    expect(sectionIds([{ id: "a" }, { id: "a" }, { id: "bad id!" }, null])).toEqual(["a", "sec2", "sec3", "sec4"]);
  });
});

describe("balance and paths", () => {
  it("weights facts by their own and their area's weight", () => {
    const g = deriveGraph({ summary: "", sections: [
      { id: "a", title: "A", signal: "bullish", weight: 3, points: ["x", { text: "y", weight: 2 }] },
      { id: "b", title: "B", signal: "bearish", weight: 1, points: ["z"] },
      { id: "c", title: "C", signal: "neutral", points: ["n"] }] });
    expect(balance(g)).toEqual({ bull: 90, bear: 10 });               // (3+6) vs 1
    expect(balance(deriveGraph({ summary: "", sections: [{ title: "N", signal: "neutral", points: ["x"] }] }))).toBeNull();
  });

  it("lights the chain from a fact to the verdict", () => {
    const g = deriveGraph(big());
    expect([...pathToVerdict(g, "financials.3~src")]).toEqual(["financials.3~src", "financials.3>financials.3~src", "financials.3",
      "financials>financials.3", "financials", "verdict>financials", "verdict"]);
  });
});

describe("layout", () => {
  it("places 8 areas × 5 facts with no label or dot overlaps, deterministically", () => {
    const g = deriveGraph(big());
    layout(g);
    expect(overlaps(g)).toEqual([]);
    const again = deriveGraph(big());
    layout(again);
    expect(again.nodes.map((n) => [Math.round(n.x), Math.round(n.y)])).toEqual(g.nodes.map((n) => [Math.round(n.x), Math.round(n.y)]));
    const b = bounds(g);
    expect(b.x1 - b.x0).toBeLessThan(1600);
  });

  it("stays clean with uneven areas (2-4 facts each, as a real scan)", () => {
    const b = big();
    const n = [2, 3, 3, 2, 2, 4, 3, 3];
    b.sections = b.sections!.map((s, i) => ({ ...s, points: LONG.concat(LONG).slice(i, i + n[i]).map((t, j) => ({ text: `${t} ${j}`, weight: (j % 3) + 1 })) }));
    const g = deriveGraph(b);
    layout(g);
    expect(overlaps(g)).toEqual([]);
  });

  it.each([1, 3, 5, 12])("stays clean with %i areas and long labels", (n) => {
    const b = big();
    b.sections = Array.from({ length: n }, (_, i) => ({ id: `s${i}`, title: `Area number ${i}`, signal: "bullish" as const,
      points: Array.from({ length: n === 12 ? 4 : 6 }, (_, j) => `Point ${j} with quite a long description of the fact`) }));
    const g = deriveGraph(b);
    layout(g);
    expect(overlaps(g)).toEqual([]);
  });

  it("short labels cut at a word", () => {
    expect(shortLabel("Free cash flow of sixty-one billion in the year")).toBe("Free cash flow of…");
    const g = deriveGraph({ summary: "", sections: [{ id: "a", title: "A", signal: "bullish", points: [{ text: "A long sentence about cash flow", label: "FCF $61B" }] }] });
    expect(g.byId.get("a.1")!.label).toBe("FCF $61B");
    expect(shortLabel("short")).toBe("short");
  });
});

describe("a report on several stocks", () => {
  const two = (): ReportBody => ({
    summary: "Both.", tickers: ["NVDA", "AMD"], ai_opinion: { text: "x", stances: { NVDA: "Hold", AMD: "Wait" } },
    votes: { NVDA: { tally: { bull: 3, bear: 1 } }, AMD: { tally: { bull: 1, bear: 2 } } },
    sections: [
      ...["NVDA", "AMD"].flatMap((t) => ["company", "street", "insiders"].map((id, i) => ({
        id: `${id}-${t.toLowerCase()}`, title: `${i + 1} · ${id === "street" ? "Analysts" : id}`, signal: (i ? "mixed" : "bullish") as "mixed" | "bullish",
        points: LONG.slice(0, 3), sources: [{ title: "src", url: "https://example.org/a" }] }))),
      { id: "versus", title: "Side by side", signal: "neutral", points: ["NVDA grows faster"], sources: [{ url: "https://example.org/b" }] },
    ],
  });

  it("gives each stock its own cluster, with its lean and stance, and keeps shared areas in the middle", () => {
    const g = deriveGraph(two());
    const hubs = g.nodes.filter((n) => n.kind === "stock");
    expect(hubs.map((h) => [h.label, h.signal, h.sub])).toEqual([["NVDA", "bull", "Hold"], ["AMD", "bear", "Wait"]]);
    expect(g.byId.get("verdict")!.label).toBe("NVDA · AMD");
    expect(g.byId.get("street-amd")!.parent).toBe(hubs[1].id);
    expect(g.byId.get("street-amd.1")!.stock).toBe("AMD");
    expect(g.byId.get("versus")!.parent).toBe("verdict");
    expect(pathToVerdict(g, "street-amd.1")).toContain(hubs[1].id);
  });

  it("links the same area across stocks", () => {
    const g = deriveGraph(two());
    const l = linksOf(g, "street-nvda");
    expect(l.map((e) => e.why)).toEqual(["Analysts: NVDA mixed · AMD mixed"]);
  });

  it("lays the clusters apart, with no overlaps", () => {
    const g = deriveGraph(two());
    layout(g);
    const [a, b] = g.nodes.filter((n) => n.kind === "stock");
    expect(a.x).toBeLessThan(0);
    expect(b.x).toBeGreaterThan(0);
    expect(g.hubs).toHaveLength(2);
    expect(overlaps(g)).toEqual([]);
  });

  it("reads the stock from the section's own ticker field", () => {
    const g = deriveGraph({ summary: "", tickers: ["AAPL", "MSFT"], sections: [{ title: "Company", ticker: "msft", points: ["x"] }] });
    expect(g.byId.get("sec1")!.stock).toBe("MSFT");
    expect(g.nodes.filter((n) => n.kind === "stock").map((n) => n.label)).toEqual(["MSFT"]);
  });

  it("an old report on several stocks keeps one centre, named for all of them", () => {
    const g = deriveGraph({ summary: "", tickers: ["AAPL", "MSFT", "GOOG"], sections: [{ id: "company", title: "1 · Street view", points: ["x"] }] });
    expect(g.nodes.some((n) => n.kind === "stock")).toBe(false);
    expect(g.byId.get("verdict")!.label).toBe("3 stocks");
    expect(g.byId.get("company")!.text).toBe("Analysts");
  });
});
