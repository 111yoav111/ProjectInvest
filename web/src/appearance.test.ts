import { describe, expect, it } from "vitest";
import { ACCENTS, buttonColor, cleanLook, DEFAULT_LOOK, PRESETS, varsOf, whiteOn } from "./appearance";

describe("appearance", () => {
  it("white text on a button is readable with every accent, and a dark one stays as chosen", () => {
    for (const c of [...ACCENTS, ...PRESETS.flatMap((p) => p.accent ?? []), "#2a6fc9", "#ffff00"]) expect(whiteOn(buttonColor(c))).toBeGreaterThanOrEqual(4.5);
    expect(buttonColor("#123456")).toBe("#123456");
    expect(varsOf({ ...DEFAULT_LOOK, accent: "#ff7a59" })).toMatchObject({ "--accent": "#ff7a59", "--accent-btn": buttonColor("#ff7a59") });
  });
  it("drops what it does not know", () => {
    const l = cleanLook({ preset: "nope", accent: "red", radius: 99, text: 3, cards: "fancy" });
    expect(l).toMatchObject({ preset: "default", accent: null, radius: 28, text: 12, cards: "glass" });
  });
});
