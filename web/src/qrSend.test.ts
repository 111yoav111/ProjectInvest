import { afterEach, describe, expect, it } from "vitest";
import { setHttpPost } from "./local/http";
import { newKey, unseal } from "./qrCrypt";
import { pcAddress, sendToPc } from "./qrSend";

const T = "AbCdEfGhIjKlMnOpQrStUvWxYz012345";
const K = "k".repeat(43);
const ip = (...n: number[]) => n.join(".");          // built from numbers: no network address written out in the repo
const pir = (host: string, rest = `:51234/r/${T}#${K}`, scheme = "http") => `PIR1:${scheme}://${host}${rest}`;

describe("pcAddress", () => {
  it("reads the PC's home-network address and the key", () => {
    const h = ip(192, 168, 1, 20);
    expect(pcAddress(pir(h))).toEqual({ url: `http://${h}:51234/r/${T}`, host: h, key: K });
    expect(pcAddress(pir(ip(10, 0, 0, 5)))?.host).toBe(ip(10, 0, 0, 5));
    expect(pcAddress(pir(ip(172, 20, 3, 4)))?.host).toBe(ip(172, 20, 3, 4));
  });
  it("refuses anything that is not a home-network one-time address with a key", () => {
    const h = ip(192, 168, 1, 2);
    for (const t of [
      pir(ip(8, 8, 8, 8)), pir(ip(172, 32, 0, 1)), pir(ip(127, 0, 0, 1)), pir(ip(100, 100, 1, 1)), pir(h, undefined, "https"),
      pir("example.com"), pir(h, `:80/x/${T}#${K}`), pir(h, `:80/r/short#${K}`), pir(ip(192, 168, 300, 2)),
      pir(h, `:99999/r/${T}#${K}`), pir(h, `:80/r/${T}?x=1#${K}`), pir(`user@${h}`), pir(h, `:80/r/${T}`),
      pir(h, `:80/r/${T}#short`), "PIT1:abc", "hello",
    ]) expect(pcAddress(t)).toBeNull();
  });
});

describe("sendToPc", () => {
  afterEach(() => setHttpPost(async () => ({ status: 200, data: {} })));
  const pc = () => ({ url: `http://${ip(192, 168, 1, 2)}:8766/r/${T}`, host: ip(192, 168, 1, 2), key: newKey() });

  it("sends only the encrypted code, which the PC's key opens", async () => {
    const p = pc();
    let sent: unknown;
    setHttpPost(async (url, body) => { expect(url).toBe(p.url); sent = body; return { status: 200, data: { ok: true } }; });
    await sendToPc(p, "PIT1:secret-portfolio");
    const code = (sent as { code: string }).code;
    expect(code.startsWith("PIE1:")).toBe(true);
    expect(JSON.stringify(sent)).not.toContain("secret-portfolio");
    expect(await unseal(code, p.key)).toBe("PIT1:secret-portfolio");
  });
  it("says what to do when the code is used up or the PC can't be reached", async () => {
    setHttpPost(async () => ({ status: 404, data: {} }));
    await expect(sendToPc(pc(), "PIT1:x")).rejects.toThrow(/already used, closed or expired/);
    setHttpPost(async () => { throw new Error("timeout"); });
    await expect(sendToPc(pc(), "PIT1:x")).rejects.toThrow(/same Wi-Fi.*firewall/);
  });
});
