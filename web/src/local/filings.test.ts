import { describe, expect, it } from "vitest";
import type { FamousHolder, InsiderTrade, OfficialTrade } from "../api";
import { buyNotes, daysBefore, eightKNotes, fundNotes, newestFirst, officialNotes } from "./filings";

const since = "2025-03-01";
const t = (o: Partial<InsiderTrade>): InsiderTrade => ({ date: "2025-03-10", name: "Jane Roe", role: "CEO", kind: "buy", shares: 1000,
  value: 60_000, text: null, direct: true, source: "https://www.sec.gov/x-index.htm", ...o });
const h = (o: Partial<FamousHolder>): FamousHolder => ({ cik: 1, name: "SOME FUND LP", period: "2024-12-31", filed: "2025-03-05",
  url: "https://www.sec.gov/f", value: 1, shares: 1, weight: null, change: "new", change_pct: null, split: null, ...o });

describe("filing notes", () => {
  it("counts back days across a month and a leap day", () => {
    expect(daysBefore("2028-03-01", 1)).toBe("2028-02-29");
    expect(daysBefore("2025-03-31", 30)).toBe("2025-03-01");
  });

  it("keeps only listed 8-K items filed since the start", () => {
    const n = eightKNotes("ABC", [
      { form: "8-K", date: "2025-03-02", items: ["2.02", "9.01"], url: "u1" },
      { form: "8-K", date: "2025-03-03", items: ["5.02", "9.01"], url: "u2" },
      { form: "8-K/A", date: "2025-03-04", items: ["4.02"], url: "u3" },
      { form: "8-K", date: "2025-02-27", items: ["1.03"], url: "u4" },
      { form: "10-Q", date: "2025-03-05", items: ["4.02"], url: "u5" },
    ], since);
    expect(n.map((x) => x.url)).toEqual(["u2", "u3"]);
    expect(n[0].what).toBe("8-K: Officers or directors: departure, appointment or pay");
  });

  it("adds a person's buys of one day and drops sells, small buys and old ones", () => {
    const n = buyNotes("ABC", [t({}), t({}), t({ kind: "sell", value: 9e6 }), t({ name: "Small", value: 99_000 }),
      t({ name: "Old", date: "2025-02-01", value: 5e6 }), t({ name: "Big", role: null, value: 12_300_000 })], since);
    expect(n.map((x) => x.what)).toEqual(["Insider buy: Jane Roe (CEO), $120K", "Insider buy: Big, $12M"]);
  });

  it("names funds that opened or closed a position in this filing season only", () => {
    const n = fundNotes("ABC", [h({}), h({ cik: 2, change: "sold out" }), h({ cik: 3, change: "added" }), h({ cik: 4, filed: "2025-02-01" })],
      since, (c) => (c === 1 ? "Some Fund" : undefined));
    expect(n.map((x) => x.what)).toEqual(["Some Fund opened a position (13F, Q4 2024)", "SOME FUND LP sold its whole position (13F, Q4 2024)"]);
  });

  it("sorts newest first and caps the list", () => {
    const n = newestFirst([{ ticker: "B", date: "2025-03-02", kind: "buy", what: "", url: "" },
      { ticker: "A", date: "2025-03-09", kind: "8-K", what: "", url: "" }, { ticker: "C", date: "2025-03-05", kind: "fund", what: "", url: "" }], 2);
    expect(n.map((x) => x.ticker)).toEqual(["A", "C"]);
  });
});

describe("officials' trades on a holding", () => {
  const ot = (o: Partial<OfficialTrade>): OfficialTrade => ({ name: "Jane Doe", district: "CA12", asset: "Nvidia", ticker: "NVDA", type: "stock", tx: "buy",
    date: "2026-03-02", notified: "2026-03-20", owner: "self", amount: "$1,001 - $15,000", amount_min: 1001, amount_max: 15000,
    source: "https://example.org/r.pdf", late_days: null, ...o });
  it("one line per person, side and report, as ranges, saying whose account", () => {
    const n = officialNotes("NVDA", [
      ot({}), ot({ date: "2026-03-05", amount_min: 15001, amount_max: 50000 }),                       // same report: one line, ranges added
      ot({ tx: "sell (full)", owner: "spouse", amount_min: 1000001, amount_max: null }),             // open-ended top range
      ot({ notified: "2026-01-02" }),                                                                 // reported before the window
      ot({ type: "bond" }), ot({ date_suspect: true }), ot({ tx: "exchange" }),                       // not a stock trade
    ], "2026-03-01");
    expect(n.map((x) => x.what)).toEqual([
      "Jane Doe (CA12) reported 2 buys, $16K–$65K, traded 2026-03-02 to 2026-03-05",
      "Jane Doe (CA12) reported a sale, over $1.0M, spouse's account, traded 2026-03-02",
    ]);
    expect(n.every((x) => x.kind === "official" && x.date === "2026-03-20" && x.url === "https://example.org/r.pdf")).toBe(true);
  });
});
