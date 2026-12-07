import { describe, expect, it } from "vitest";
import type { InsiderTrade } from "../../api";
import { recentFrom } from "./sec";

// the same sample as the PC's tests/test_sec_filings.py
const RECENT = {
  form: ["8-K", "4", "4", "10-Q", "8-K", "4"],
  accessionNumber: ["0001-25-000006", "0001-25-000005", "0001-25-000004", "0001-25-000003", "0001-25-000002", "0001-25-000001"],
  primaryDocument: ["a8k.htm", "x/f4.xml", "x/f4.xml", "q.htm", "b8k.htm", "x/f4.xml"],
  filingDate: ["2025-03-20", "2025-03-12", "2025-03-11", "2025-03-05", "2025-02-10", "2025-02-01"],
  items: ["5.02,9.01", "", "", "", "4.02", ""],
};
const row = (o: Partial<InsiderTrade>): InsiderTrade => ({ date: "2025-03-10", name: "Jane Roe", role: null, kind: "buy", shares: 1, value: 250_000,
  text: null, direct: true, ...o });
const ROWS: Record<string, InsiderTrade[]> = { "0001-25-000005": [row({})], "0001-25-000004": [row({ name: "Max Poe", kind: "sell", date: "2025-03-09" })] };

describe("recent filings", () => {
  it("lists 8-Ks and buys since the start only", async () => {
    const asked: string[] = [];
    const d = await recentFrom("ABC", 42, RECENT, "2025-03-01", async (a) => { asked.push(a); return ROWS[a] ?? []; });
    expect(d.filings).toEqual([{ form: "8-K", date: "2025-03-20", items: ["5.02", "9.01"], url: "https://www.sec.gov/Archives/edgar/data/42/000125000006/a8k.htm" }]);
    expect(d.buys.map((b) => b.name)).toEqual(["Jane Roe"]);
    expect(asked.sort()).toEqual(["0001-25-000004", "0001-25-000005"]);
  });
  it("a Form 4 that cannot be read gives no rows, not an error", async () => {
    const d = await recentFrom("ABC", 42, RECENT, "2025-03-01", async (a) => (a === "0001-25-000005" ? null : ROWS[a] ?? []));
    expect(d.buys).toEqual([]);
  });
  it("reads at most a few Form 4s", async () => {
    const asked: string[] = [];
    await recentFrom("ABC", 42, RECENT, "2025-01-01", async (a) => { asked.push(a); return []; }, 1);
    expect(asked).toEqual(["0001-25-000005"]);
  });
});
