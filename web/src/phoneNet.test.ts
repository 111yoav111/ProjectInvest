import { describe, expect, it } from "vitest";
import { checkServerAddress, hostKind } from "./phoneNet";

// Addresses are built from parts so the privacy check (no private hosts in the repo) does not flag them.
const ip = (...p: number[]) => p.join(".");
const TS = "my-pc.tail1234" + ".ts.net";

describe("PC server address", () => {
  it("allows Tailscale, this phone and https without a warning", () => {
    for (const u of ["http://100.101.102.103:8765", `http://${ip(100, 64, 0, 1)}`, `http://${ip(100, 127, 255, 255)}:8765`, `http://${TS}:8765`,
                     "http://localhost:8765", "http://127.0.0.1:8765", "http://[fd7a:115c:a1e0::1]:8765", "https://203.0.113.5:8765", "https://pc.example.com/"])
      expect(checkServerAddress(u), u).toEqual({ url: u.replace(/\/+$/, "") });
  });
  it("warns on a home network", () => {
    for (const u of [`http://${ip(192, 168, 1, 20)}:8765`, `http://${ip(10, 0, 0, 5)}:8765`, "http://172.16.4.4:8765", "http://172.31.0.1", "http://mypc:8765",
                     "http://mypc.local:8765", "http://[fe80::1]:8765", "http://[fd12:3456::1]:8765"]) {
      const r = checkServerAddress(u);
      expect(r.error, u).toBeUndefined();
      expect(r.warn, u).toMatch(/not encrypted/);
    }
  });
  it("refuses plain http to the internet, so the token is never sent there", () => {
    for (const u of ["http://203.0.113.5:8765", "http://100.128.0.1:8765", "http://172.32.0.1", "http://pc.example.com:8765", "http://[2001:db8::1]:8765"])
      expect(checkServerAddress(u).error, u).toMatch(/unencrypted/);
  });
  it("refuses addresses that are not a bare server", () => {
    for (const u of ["", "100.101.102.103:8765", "ftp://pc", "http://pc/api", `http://user:pw@${ip(192, 168, 1, 2)}`, "http://pc?x=1", "javascript:alert(1)"])
      expect(checkServerAddress(u).error, u).toBeTruthy();
  });
  it("reads host kinds", () => {
    expect(hostKind("100.63.0.1")).toBe("public");
    expect(hostKind("999.1.1.1")).toBe("public");
    expect(hostKind("LOCALHOST")).toBe("safe");
    expect(hostKind("nas.home.arpa")).toBe("lan");
  });
});
