// The phone port must read the same samples into the same figures as the PC (tests/test_fundamentals.py).
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { merge, parseCompanyFacts, parseYahoo, stockFinancials } from "./fundamentals";
import { setHttp } from "./http";

const fx = JSON.parse(readFileSync(new URL("./fundamentals.fixture.json", import.meta.url), "utf8"));

describe("fundamentals port", () => {
  afterEach(() => setHttp(async () => ({ status: 500, data: null })));
  for (const name of Object.keys(fx.companyfacts)) {
    it(`company facts: ${name}`, () => expect(parseCompanyFacts(fx.companyfacts[name])).toEqual(fx.expected.companyfacts[name]));
  }
  it("Yahoo and merge", () => {
    expect(parseYahoo(fx.yahoo.tsmc)).toEqual(fx.expected.yahoo.tsmc);
    expect(merge(parseCompanyFacts(fx.companyfacts.tsmc), parseYahoo(fx.yahoo.tsmc))).toEqual(fx.expected.merge.tsmc);
    expect(merge(parseCompanyFacts(fx.companyfacts.apple), null)).toEqual(fx.expected.merge.apple_no_yahoo);
  });
  it("latest filing wins (restatement, split)", () => {
    expect(parseCompanyFacts(fx.companyfacts.berkshire).figures.revenue!.points[0].value).toBe(302020000000);
    expect(parseCompanyFacts(fx.companyfacts.nvidia).figures.eps!.points[0].value).toBe(1.19);
  });
  it("without a contact: Yahoo only, never the SEC", async () => {
    const urls: string[] = [];
    setHttp(async (url) => { urls.push(url); return { status: 200, data: fx.yahoo.tsmc }; });
    const r = await stockFinancials("TSM", "");
    expect(r.source).toBe("Yahoo");
    expect(r.notes[0]).toMatch(/SEC contact/);
    expect(urls.every((u) => u.includes("finance.yahoo.com"))).toBe(true);
  });
});
