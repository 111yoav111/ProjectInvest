import { describe, expect, it } from "vitest";
import { settingNumber } from "./settingNumber";

describe("numbers typed in Settings", () => {
  it("reads a decimal point and a decimal comma as typed", () => {
    expect(["2.5", "7,5", " 30 "].map((t) => settingNumber(t, "Alert"))).toEqual([2.5, 7.5, 30]);
  });
  it("an optional field may be empty; other text is an error that names the field", () => {
    expect(settingNumber("", "Max position", true)).toBeNull();
    expect(() => settingNumber("", "Refresh")).toThrow("Refresh: enter a number.");
    for (const bad of ["abc", "2.5.", "0", "-3"]) expect(() => settingNumber(bad, "Alert", true)).toThrow(/^Alert: ".*" is not a number above 0\.$/);
  });
});
