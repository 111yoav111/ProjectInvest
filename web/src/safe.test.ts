import { describe, expect, it } from "vitest";
import { parseImport } from "./importer";
import { mergeSettings } from "./settingsDefaults";
import { extLink, hostOf, parseJsonSafe, safeUrl, stripUnsafeKeys } from "./safe";
import { CODE_PREFIX, decodeTransfer, encodeTransfer, inflateLimited } from "./transfer";
import type { Data } from "./local/backend";

describe("safeUrl", () => {
  it("keeps plain web links", () => {
    expect(safeUrl("https://www.sec.gov/a?b=1")).toBe("https://www.sec.gov/a?b=1");
    expect(safeUrl("  http://example.com ")).toBe("http://example.com/");
    expect(safeUrl("HTTPS://Example.com/x")).toBe("https://example.com/x");
  });
  it("blocks script, data, file and odd links", () => {
    for (const u of ["javascript:alert(1)", " JaVaScRiPt:alert(1)", "java\tscript:alert(1)", "data:text/html,<script>x</script>",
                     "vbscript:msgbox(1)", "file:///etc/passwd", "blob:https://x/1", "//evil.example/x", "/relative", "#/stock/A",
                     "http://", "https://user:pw@evil.example/", "https://bank.example@evil.example/", "", null, undefined, 42, {}])
      expect(safeUrl(u), String(u)).toBeUndefined();
    expect(safeUrl("https://x.example/" + "a".repeat(5000))).toBeUndefined();
  });
  it("gives external-link props and never throws on hosts", () => {
    expect(extLink("https://a.example/")).toEqual({ href: "https://a.example/", target: "_blank", rel: "noopener noreferrer" });
    expect(extLink("javascript:alert(1)").href).toBeUndefined();
    expect(hostOf("https://www.sec.gov/x")).toBe("www.sec.gov");
    expect(hostOf("http://")).toBe("");          // new URL() would throw here and blank the whole report
    expect(hostOf("data:x")).toBe("");
  });
});

describe("prototype keys", () => {
  it("parseJsonSafe drops __proto__ / constructor / prototype at any depth", () => {
    const d = parseJsonSafe<Record<string, any>>('{"a":1,"__proto__":{"polluted":1},"b":{"constructor":{"prototype":{"x":1}},"c":2}}');
    expect(Object.keys(d)).toEqual(["a", "b"]);
    expect(d.b).toEqual({ c: 2 });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(d)).toBe(Object.prototype);
  });
  it("parseJsonSafe refuses huge text", () => {
    expect(() => parseJsonSafe("[" + "1,".repeat(20) + "1]", 10)).toThrow(/too large/);
  });
  it("stripUnsafeKeys cleans an already parsed object", () => {
    const d = JSON.parse('{"x":[{"__proto__":{"p":1},"k":1}],"__proto__":{"q":1}}');
    stripUnsafeKeys(d);
    expect(Object.keys(d)).toEqual(["x"]);
    expect(Object.keys(d.x[0])).toEqual(["k"]);
    const target: Record<string, unknown> = {};
    Object.assign(target, d);
    expect(Object.getPrototypeOf(target)).toBe(Object.prototype);
  });
  it("mergeSettings ignores __proto__ in stored settings", () => {
    const out = mergeSettings({ a: { b: 1 } } as Record<string, unknown>, JSON.parse('{"__proto__":{"evil":1},"a":{"__proto__":{"evil":2},"b":3}}'));
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect((out as Record<string, unknown>).evil).toBeUndefined();
    expect(out).toEqual({ a: { b: 3 } });
  });
});

describe("backup import is checked", () => {
  const tx = (o: Record<string, unknown>) => ({ id: 1, ticker: "AAA", side: "buy", shares: 2, price: 10, fee: 0, date: "2024-01-02",
                                                cost_known: 1, source: "trade", note: null, ...o });
  it("skips trades with a missing or odd field, keeps the good ones", () => {
    const text = JSON.stringify({ v: 1, txs: [tx({}), null, tx({ id: 2, ticker: "BBB", shares: "1e9" }), tx({ id: 3, ticker: "CCC", side: "steal" }),
      tx({ id: 4, ticker: "DDD", price: -5 }), tx({ id: 5, ticker: "EEE", date: { x: 1 } })],
      cash: { USD: 100, EUR: "lots", __proto__x: 1 }, watchlist: [{ ticker: "ZZZ" }, { ticker: { a: 1 } }, null] });
    const p = parseImport(text);
    expect(p.format).toBe("backup");
    expect(p.rows.filter((r) => r.kind === "holding").map((r) => r.ticker)).toEqual(["AAA"]);
    expect(p.rows.filter((r) => r.kind === "cash").map((r) => [r.currency, r.amount])).toEqual([["USD", 100]]);
    expect(p.rows.filter((r) => r.kind === "watch").map((r) => r.ticker)).toEqual(["ZZZ"]);
    expect(p.skipped).toHaveLength(5);
  });
});

describe("transfer codes", () => {
  const data = { v: 1, next_id: 2, txs: [{ id: 1, ticker: "AAA", side: "buy", shares: 1, price: 1, fee: 0, date: "2024-01-02", cost_known: 1, source: "trade", note: null }],
                 cash: {}, assets: {}, watchlist: [], settings: {} } as unknown as Data;
  it("round-trips and drops prototype keys", async () => {
    const evil = JSON.parse(JSON.stringify(data)); evil.settings = JSON.parse('{"__proto__":{"x":1},"ok":1}');
    const json = await decodeTransfer("here: " + (await encodeTransfer(evil)) + " thanks");
    expect(json).not.toBeNull();
    expect(json!).not.toContain("__proto__");
    expect(JSON.parse(json!).settings).toEqual({ ok: 1 });
  });
  it("stops a code that unpacks to too much (zip bomb)", async () => {
    const big = new Uint8Array(await new Response(new Blob([new Uint8Array(3_000_000)]).stream()
      .pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());
    await expect(inflateLimited(big, 1_000_000)).rejects.toThrow(RangeError);
    expect((await inflateLimited(big, 4_000_000)).length).toBe(3_000_000);
    expect(CODE_PREFIX).toBe("PIT1:");
  });
});
