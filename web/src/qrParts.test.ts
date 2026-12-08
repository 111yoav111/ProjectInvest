import { describe, expect, it } from "vitest";
import { codeId, PART_SIZE, QrCollector, qrParts } from "./qrParts";

const code = (n: number) => "PIT1:" + Array.from({ length: n }, (_, i) => "Ab9_-"[i % 5]).join("");

describe("portfolio by QR code", () => {
  it("shows a small code as itself", () => {
    const c = code(100);
    expect(qrParts(c)).toEqual([c]);
    const k = new QrCollector();
    expect(k.add(c)).toEqual({ have: 1, total: 1, code: c });
  });

  it("cuts a large code into numbered parts that join back in any order", () => {
    const c = code(PART_SIZE * 3 + 17);
    const parts = qrParts(c);
    expect(parts).toHaveLength(4);
    expect(parts.every((p) => p.startsWith(`PIQ1:${codeId(c)}:`))).toBe(true);
    const k = new QrCollector();
    expect(k.add(parts[2])).toEqual({ have: 1, total: 4, code: null });
    expect(k.add(parts[2])).toEqual({ have: 1, total: 4, code: null });      // the same part twice counts once
    k.add(parts[0]);
    k.add(parts[3]);
    expect(k.add(parts[1])?.code).toBe(c);
  });

  it("ignores other QR codes and starts over for a new code", () => {
    const k = new QrCollector();
    expect(k.add("https://example.com")).toBeNull();
    const a = qrParts(code(PART_SIZE * 2 + 1)), b = qrParts(code(PART_SIZE * 2 + 2));
    k.add(a[0]);
    k.add(b[1]);                                                     // a newer export: the old part is dropped
    expect(k.state()).toEqual({ have: 1, total: 3, code: null });
    k.add(b[0]);
    expect(k.add(b[2])?.code).toBe(code(PART_SIZE * 2 + 2));
  });

  it("does not join parts that do not add up to their code", () => {
    const c = code(PART_SIZE + 5), parts = qrParts(c);
    const k = new QrCollector();
    k.add(parts[0].replace(/.$/, "Z"));                              // a misread character
    expect(k.add(parts[1])).toEqual({ have: 0, total: 2, code: null });
    k.add(parts[0]);
    expect(k.add(parts[1])?.code).toBe(c);
  });

  it("refuses nonsense part numbers", () => {
    const k = new QrCollector();
    expect(k.add("PIQ1:abc:0/2:xx")).toBeNull();
    expect(k.add("PIQ1:abc:3/2:xx")).toBeNull();
    expect(k.add("PIQ1:abc:1/2:<script>")).toBeNull();
  });
});
