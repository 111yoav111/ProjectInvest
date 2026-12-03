// Double checks on Yahoo's numbers: the PC's tests/test_double_check.py, same samples.
import { describe, expect, it } from "vitest";
import { confirmQuote, confirmYield, unitFix } from "./yahoo";

describe("double checks", () => {
  it("unitFix brings 100x-off values back and leaves the rest", () => {
    expect(unitFix(1950, 19.5)).toBeCloseTo(19.5);
    expect(unitFix(0.195, 19.5)).toBeCloseTo(19.5);
    expect(unitFix(39, 19.5)).toBe(39);
    expect(unitFix(null, 19.5)).toBeNull();
    expect(unitFix(5, null)).toBe(5);
  });
  it("confirmQuote settles a units mix-up with the third reading", () => {
    expect(confirmQuote(19.5, 19.1, 19.4)).toEqual([19.5, 19.1]);
    const [p1, v1] = confirmQuote(19.5, 1910, 19.4);
    expect(p1).toBe(19.5); expect(v1).toBeCloseTo(19.1);
    const [p2, v2] = confirmQuote(1950, 19.1, 19.4);
    expect(p2).toBeCloseTo(19.5); expect(v2).toBe(19.1);
    expect(confirmQuote(19.5, 1910, null)).toEqual([19.5, null]);
  });
  it("confirmYield", () => {
    expect(confirmYield(2, 4, 200)).toBe(2);
    expect(confirmYield(0.02, 4, 200)).toBeCloseTo(2);
    expect(confirmYield(200, 4, 200)).toBeCloseTo(2);
    expect(confirmYield(2, 4, 20000)).toBe(2);
    expect(confirmYield(9, 4, 200)).toBeNull();
    expect(confirmYield(null, 4, 200)).toBeCloseTo(2);
    expect(confirmYield(1.5, null, 200)).toBe(1.5);
  });
});
