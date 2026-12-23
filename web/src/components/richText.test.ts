import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { asList } from "./asList";
import { parseBlocks, parseLink, RichText } from "./richText";
import { nearBottom } from "./stickToBottom";

const html = (text: string) => renderToStaticMarkup(createElement(RichText, { text }));

describe("parseBlocks", () => {
  it("reads headings, lists and a table, in order", () => {
    const b = parseBlocks("## Verdict\nA is cheaper.\nSee below.\n\n| Stock | Price | Note |\n|:---|---:|:-:|\n| A | $10 | x \\| y |\n| B | $20 |\n\n- one\n  goes on\n\n- two\n3. third\n4) fourth\n---\nEnd");
    expect(b).toEqual([
      { k: "h", text: "Verdict" }, { k: "p", text: "A is cheaper.\nSee below." },
      { k: "table", head: ["Stock", "Price", "Note"], align: ["left", "right", "center"], rows: [["A", "$10", "x | y"], ["B", "$20", ""]] },
      { k: "ul", items: ["one goes on", "two"] }, { k: "ol", items: ["third", "fourth"], start: 3 }, { k: "hr" }, { k: "p", text: "End" }]);
  });
  it("leaves what is not clearly formatting as it was", () => {
    for (const t of ["| Stock | Price |", "| Stock | Price |\n| A | $10 |", "| a | b |\n|---|", "-5% today", "#3 is the level", "2026. A good year", "up | down"])
      expect(parseBlocks(t)).toEqual([{ k: "p", text: t }]);
  });
});

describe("links", () => {
  it("opens web links only, and says where they go", () => {
    expect(html("See [the filing](https://www.sec.gov/a_(b)), or https://example.org/x.")).toBe(
      '<div class="rt">See <a href="https://www.sec.gov/a_(b)" target="_blank" rel="noopener noreferrer" title="https://www.sec.gov/a_(b)">the filing <small>(sec.gov)</small> ↗</a>, or '
      + '<a href="https://example.org/x" target="_blank" rel="noopener noreferrer" title="https://example.org/x">example.org ↗</a>.</div>');
    expect(parseLink("https://example.org/x).")).toEqual({ label: "", url: "https://example.org/x)", after: "." });
  });
  it("keeps unsafe links and HTML as text", () => {
    for (const t of ["[x](javascript:alert(1))", "[x](data:text/html,y)", "[x](https://user:pw@evil.example/)", "<img src=x onerror=y>"]) expect(html(t)).not.toMatch(/<a|<img/);
    expect(html("**bold [a](https://a.example/)** and `[b](https://b.example/)`")).toContain("<code>[b](https://b.example/)</code>");
  });
});

it("a log follows its end only when the reader is there", () => {
  expect(nearBottom(560, 1100, 540)).toBe(true);
  expect(nearBottom(520, 1100, 540)).toBe(true);
  expect(nearBottom(0, 1100, 540)).toBe(false);
  expect(nearBottom(0, 300, 540)).toBe(true);        // shorter than its box
});

it("a report field saved as one text is still a list", () => {
  expect(asList("Not found")).toEqual(["Not found"]);
  expect(asList(["a", "b"])).toEqual(["a", "b"]);
  for (const v of [undefined, null, "", " ", {}, 3]) expect(asList(v)).toEqual([]);
});
