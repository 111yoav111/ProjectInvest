// The phone's port of the PC's lobbying code (backend/invest/disclosures/lobbying.py), on the PC's own fixture
// (tests/lobbying_fixture.json there, copied here as lobbying.fixture.json): same inputs, same outputs.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { billsIn, lobbying, norm, overlap, parseMembers, PERIODS, quarters, resetLobbying, summarize, type Filing, type Get, type Lobbying } from "./lobbying";

type Fx = { lda: { name: string; today: string; by_quarter: Record<string, Filing[]> }; lda_out: Lobbying; members_xml: string;
  people: { name: string; district: string | null; buys: number; sells: number }[]; overlap_out: unknown;
  quarters: Record<string, [number, number][]>; bills: { text: string; out: string[] } };
const fx = JSON.parse(readFileSync(new URL("./lobbying.fixture.json", import.meta.url), "utf8")) as Fx;

describe("lobbying (port of lobbying.py)", () => {
  it("adds up the same quarters, issues and bills as the PC", () => {
    expect(summarize(fx.lda.name, fx.lda.by_quarter, fx.lda.today)).toEqual(fx.lda_out);
    expect(summarize("Acme Defense", fx.lda.by_quarter, fx.lda.today)).toBeNull();
    expect(norm("Apple, Inc.")).toBe(norm("APPLE INC"));
  });
  it("finds the same bills and quarters", () => {
    expect(billsIn(fx.bills.text)).toEqual(fx.bills.out);
    for (const [day, qs] of Object.entries(fx.quarters)) expect(quarters(day)).toEqual(qs);
  });
  it("puts the same members side by side", () => {
    const h = parseMembers(fx.members_xml);
    expect(h.committees.AS00).toBe("Armed Services");
    expect(overlap(fx.people, fx.lda_out.issues, h)).toEqual(fx.overlap_out);
  });
  it("reads page by page and keeps the answer in memory", async () => {
    resetLobbying();
    const calls: string[] = [];
    const get: Get = async (_p, params) => {
      const q = Object.values(PERIODS).indexOf(String(params.filing_period)) + 1;
      calls.push(`${params.filing_year}-${q}-${params.page}`);
      const rows = fx.lda.by_quarter[`${params.filing_year}-${q}`] ?? [];
      return { results: params.page === 1 ? rows.slice(0, 2) : rows.slice(2), next: params.page === 1 && rows.length > 2 ? "more" : null };
    };
    expect(await lobbying(fx.lda.name, fx.lda.today, get)).toEqual(fx.lda_out);
    expect(calls).toContain("2026-3-2");
    expect(calls.length).toBe(5);
    await lobbying(fx.lda.name, fx.lda.today, get);
    expect(calls.length).toBe(5);
  });
});
