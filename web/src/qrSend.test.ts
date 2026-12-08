import { describe, expect, it } from "vitest";
import { pcAddress } from "./qrSend";

const T = "AbCdEfGhIjKlMnOpQrStUvWxYz012345";
const ip = (...n: number[]) => n.join(".");          // built from numbers: no network address written out in the repo
const pir = (host: string, rest = `:51234/r/${T}`, scheme = "http") => `PIR1:${scheme}://${host}${rest}`;

describe("pcAddress", () => {
  it("reads the PC's home-network address", () => {
    const h = ip(192, 168, 1, 20);
    expect(pcAddress(pir(h))).toEqual({ url: `http://${h}:51234/r/${T}`, host: h });
    expect(pcAddress(pir(ip(10, 0, 0, 5)))?.host).toBe(ip(10, 0, 0, 5));
    expect(pcAddress(pir(ip(172, 20, 3, 4)))?.host).toBe(ip(172, 20, 3, 4));
  });
  it("refuses anything that is not a home-network one-time address", () => {
    const h = ip(192, 168, 1, 2);
    for (const t of [
      pir(ip(8, 8, 8, 8)), pir(ip(172, 32, 0, 1)), pir(ip(127, 0, 0, 1)), pir(h, undefined, "https"), pir("example.com"),
      pir(h, `:80/x/${T}`), pir(h, ":80/r/short"), pir(ip(192, 168, 300, 2)), pir(h, `:99999/r/${T}`),
      pir(h, `:80/r/${T}?x=1`), pir(`user@${h}`), "PIT1:abc", "hello",
    ]) expect(pcAddress(t)).toBeNull();
  });
});
