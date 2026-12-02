import { describe, expect, it } from "vitest";
import { dropBadPrints } from "./yahoo";

// The same samples as the PC's tests/test_bad_prints.py: both apps must clean Yahoo's units mistakes alike.
describe("Yahoo's units mistakes", () => {
  it("puts a day priced 100x off back in the right units", () => {
    expect(dropBadPrints([18200, 18500, 1938000, 18950, 19100])).toEqual([18200, 18500, 19380, 18950, 19100]);
    expect(dropBadPrints([50, 51, 0.5, 52, 53])).toEqual([50, 51, 50, 52, 53]);
  });
  it("drops a day far off but not by 100x", () => {
    expect(dropBadPrints([50, 51, 520, 52, 53])).toEqual([50, 51, null, 52, 53]);
    expect(dropBadPrints([50, 51, 5, 52, 53])).toEqual([50, 51, null, 52, 53]);
  });
  it("keeps real moves, the ends and gaps", () => {
    for (const xs of [[10, 10, 2, 2.1, 2], [1, 1.1, 20, 21, 20.5], [5, 5, 10, 5.2, 5.1], [3, 3, 3, 3, 3]]) expect(dropBadPrints(xs)).toEqual(xs);
    expect(dropBadPrints([100, 1, 1, null, 1])).toEqual([100, 1, 1, null, 1]);
  });
  it("scales back a run priced 100x off, but not a real reverse split", () => {
    expect(dropBadPrints([185, 186, 18700, 18800, 18650, 18900, 190, 191])).toEqual([185, 186, 187, 188, 186.5, 189, 190, 191]);
    const split = [1, 1.1, 105, 104, 106, 103, 104, 105];
    expect(dropBadPrints(split)).toEqual(split);
  });
});
