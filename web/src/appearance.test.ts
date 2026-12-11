import { describe, expect, it } from "vitest";
import { cleanLook } from "./appearance";

describe("appearance", () => {
  it("drops what it does not know", () => {
    const l = cleanLook({ preset: "nope", accent: "red", radius: 99, text: 3, cards: "fancy" });
    expect(l).toMatchObject({ preset: "default", accent: null, radius: 28, text: 12, cards: "glass" });
  });
});
