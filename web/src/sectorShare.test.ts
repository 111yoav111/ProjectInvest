import { describe, expect, it } from "vitest";
import type { Holding } from "./api";
import { sectorShare, shareNote } from "./sectorShare";

const h = (ticker: string, value: number, sector: string | null) => ({ ticker, value, sector }) as Holding;

describe("your share of a sector", () => {
  it("names the holdings with no sector and does not say there is room to add", () => {
    const s = sectorShare([h("AAA", 100, "Technology"), h("BBB", 200, null), h("CCC", 700, "Energy")], "Technology", 1000);
    expect([s.mine.map((x) => x.ticker), s.value, s.share, s.unknown]).toEqual([["AAA"], 100, 0.1, ["BBB"]]);
    expect(shareNote(s.share, s.unknown)).not.toMatch(/room/i);
    expect(shareNote(0.1, [])).toMatch(/room to add/i);
    expect(shareNote(0.31, ["BBB"])).toMatch(/large share/i);
  });
  it("the Unknown group itself does not warn, and an empty portfolio has no share", () => {
    expect(sectorShare([h("BBB", 200, null)], "Unknown", 200)).toMatchObject({ share: 1, unknown: [] });
    expect(sectorShare([], "Energy", 0).share).toBe(0);
  });
});
