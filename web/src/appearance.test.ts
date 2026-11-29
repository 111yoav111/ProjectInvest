import { describe, expect, it } from "vitest";
import { cleanLook, DEFAULT_LOOK, isDefault, varsOf } from "./appearance";

describe("appearance", () => {
  it("the default look sets nothing: the app stays exactly as designed", () => {
    expect(varsOf(DEFAULT_LOOK)).toEqual({});
    expect(isDefault(cleanLook(null))).toBe(true);
  });
  it("a preset and the user's choices become CSS variables", () => {
    const v = varsOf(cleanLook({ preset: "paper", accent: "#FF0000", radius: 9, safeColors: true, glow: 0 }));
    expect(v["--accent"]).toBe("#ff0000");
    expect(v["--accent-rgb"]).toBe("255, 0, 0");
    expect(v["--page"]).toBe("#f3f1ec");
    expect(v["--text"]).toBe("#1c1c1a");
    expect(v["--card-radius"]).toBe("9px");
    expect(v["--up"]).toBe("#1f6fc9");   // colour-blind safe, darker on the light look
    expect(v["--down"]).toBe("#a35300");
    expect(v["--glow"]).toBe("0");
  });
  it("colour-blind safe colours stay bright on the dark looks", () => {
    const v = varsOf(cleanLook({ safeColors: true }));
    expect([v["--up"], v["--down"]]).toEqual(["#3b8fe8", "#f08a24"]);
  });
  it("drops what it does not know", () => {
    const l = cleanLook({ preset: "nope", accent: "red", radius: 99, text: 3, cards: "fancy" });
    expect(l).toMatchObject({ preset: "default", accent: null, radius: 28, text: 12, cards: "glass" });
  });
});
