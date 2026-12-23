import { expect, it } from "vitest";
import { labelSize, sectorSize } from "./labels";

it("a label is readable on screen (8 px or more) or not drawn", () => {
  for (const px of [0.3, 0.45, 0.7, 1.2, 3]) for (const r of [4, 8, 14, 22, 40, 90]) for (const n of [1, 4, 6]) {
    const s = labelSize(r, n, px);
    if (s) { expect(s * px).toBeGreaterThanOrEqual(8 - 1e-9); expect(n * s * 0.6).toBeLessThanOrEqual(r * 2.4); }
  }
  expect(labelSize(40, 4, 0.3)).toBeGreaterThan(0);       // a big holding keeps its name on a phone
  expect(labelSize(10, 4, 0.3)).toBe(0);
  expect(sectorSize(60, 1, 0.3) * 0.3).toBeGreaterThanOrEqual(9);
});
