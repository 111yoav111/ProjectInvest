import { describe, expect, it } from "vitest";
import { newKey, seal, unseal } from "./qrCrypt";

describe("qrCrypt", () => {
  it("round-trips, with a new nonce every time", async () => {
    const k = newKey();
    const code = "PIT1:" + "abc_-".repeat(40);
    const a = await seal(code, k), b = await seal(code, k);
    expect(a.startsWith("PIE1:")).toBe(true);
    expect(a).not.toBe(b);
    expect(a).not.toContain("abc_-");
    expect(await unseal(a, k)).toBe(code);
  });
  it("refuses another key, a changed byte, or plain text", async () => {
    const k = newKey();
    const s = await seal("PIT1:hello", k);
    await expect(unseal(s, newKey())).rejects.toThrow(/could not be decrypted/);
    const flipped = s.slice(0, -2) + (s.at(-2) === "A" ? "B" : "A") + s.at(-1);
    await expect(unseal(flipped, k)).rejects.toThrow(/could not be decrypted/);
    await expect(unseal("PIT1:hello", k)).rejects.toThrow(/not a ProjectInvest code/);
    await expect(seal("x", "short")).rejects.toThrow(/damaged/);
  });
});
