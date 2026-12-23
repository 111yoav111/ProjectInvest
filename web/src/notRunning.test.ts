import { afterEach, expect, it, vi } from "vitest";
import { ServerBackend } from "./api";
import { reopenAfter } from "./reopen";

afterEach(() => vi.unstubAllGlobals());

it("a stopped server is said in words, not as the browser's own error", async () => {
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  await expect(new ServerBackend().portfolio()).rejects.toThrow(/not running on this computer\. Start it again/);
});

it("a page that failed opens again when the server is back, never over something being typed", () => {
  const page = { wasDown: true, tab: "portfolio", failed: true, windowOpen: false };
  expect(reopenAfter(page)).toBe(true);
  for (const change of [{ wasDown: false }, { failed: false }, { windowOpen: true }, { tab: "settings" }, { tab: "advisor" }]) expect(reopenAfter({ ...page, ...change })).toBe(false);
});
