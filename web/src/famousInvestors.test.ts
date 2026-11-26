import { describe, expect, it } from "vitest";
import { FAMOUS_INVESTORS, famousByCik, filerMatches, findInvestors } from "./famousInvestors";

const names = (q: string) => findInvestors(q).map((f) => f.person);

describe("famous investors", () => {
  it("finds a person by name, part of a name, a typo'd ending or the fund", () => {
    expect(names("Warren Buffett")).toEqual(["Warren Buffett"]);
    expect(names("buffet")).toEqual(["Warren Buffett"]);
    expect(names("burry")).toEqual(["Michael Burry"]);
    expect(names("big short")).toEqual(["Michael Burry"]);
    expect(names("pershing")).toEqual(["Bill Ackman"]);
    expect(names("Greenlight")).toEqual(["David Einhorn"]);
    expect(names("Druckenmiller")).toEqual(["Stanley Druckenmiller"]);
    expect(names("bill").sort()).toEqual(["Bill Ackman", "Bill Gates", "Bill Miller"]);
    expect(names("nobody here")).toEqual([]);
    expect(names("a")).toEqual([]);
  });

  it("shows a fund only when the SEC's own name for the CIK is the expected filer", () => {
    const by = (cik: number) => famousByCik(cik)!;
    expect(filerMatches(by(1067983), "Berkshire Hathaway Inc")).toBe(true);
    expect(filerMatches(by(1061768), "Baupost Group Llc/ma")).toBe(true);
    expect(filerMatches(by(1603466), "Point72 Asset Management, L.P.")).toBe(true);
    expect(filerMatches(by(860643), "Gardner Russo & Quinn LLC")).toBe(true);
    expect(filerMatches(by(1067983), "Coatue Management LLC")).toBe(false);          // a wrong number shows an error, not someone else's holdings
    expect(filerMatches(by(1336528), "Not Pershing Squared LP")).toBe(false);
  });

  it("has one entry per filer, each with a name to check", () => {
    const ciks = FAMOUS_INVESTORS.map((f) => f.cik);
    expect(new Set(ciks).size).toBe(ciks.length);
    for (const f of FAMOUS_INVESTORS) expect(f.match.length).toBeGreaterThan(3);
  });
});
