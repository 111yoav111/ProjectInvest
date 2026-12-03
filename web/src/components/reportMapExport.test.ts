import { describe, expect, it } from "vitest";
import type { Report } from "../api";
import { deriveGraph, layout } from "./reportGraph";
import { buildHtml, exportData, scriptJson } from "./reportMapExport";

const report: Report = { id: 7, created_at: "2026-11-20 10:00:00", title: "X </script><script>alert(1)</script>", kind: "scan", tickers: ["X"], source: "web", summary: "",
  body: { summary: "Sum </script>", tickers: ["X"], sections: [{ id: "a", title: "A", signal: "bullish", points: ["p <b>1</b>"], sources: [{ url: "https://example.org" }] }],
          ai_opinion: { stance: "Hold", text: "t" } } };

describe("offline map file", () => {
  it("embeds the report so no text can close the script", () => {
    expect(scriptJson({ a: "</script><!--" })).not.toMatch(/<\/script|<!--/);
    const g = deriveGraph(report.body);
    layout(g);
    const data = exportData(g, report);
    expect(data.nodes.map((n) => n.id)).toEqual(["verdict", "a", "a.1", "a~s1"]);
    expect(data.paths["a.1"]).toEqual(["a.1", "a>a.1", "a", "verdict>a", "verdict"]);
    const html = buildHtml({ title: report.title, css: "", svgMarkup: "<svg></svg>", headMarkup: "", toolsMarkup: "", data });
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("<title>X &lt;/script&gt;");
    expect(html.match(/<\/script>/g)).toHaveLength(2);           // only the two real script ends
    // the page asks for nothing over the network
    expect(html).not.toMatch(/\b(fetch|XMLHttpRequest|import\(|<link|src=)/);
  });
});
