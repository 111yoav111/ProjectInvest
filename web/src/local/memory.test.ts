// How often the phone asks Yahoo: every refresh the user chose, and never twice for the same chart.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LocalBackend } from "./backend";
import { setHttp } from "./http";
import { memoryKV, setKV } from "./storage";

const START = Date.UTC(2026, 2, 10, 15);
let quotes = 0, daily = 0, down = false;
beforeEach(() => {
  vi.useFakeTimers({ now: START, toFake: ["Date"] });
  setKV(memoryKV()); quotes = daily = 0; down = false;
  setHttp(async (url) => {
    const u = new URL(url);
    if (!u.pathname.includes("/chart/X")) return { status: 404, data: null };
    const long = /period1/.test(u.search) && !/split/.test(u.search);
    if (long) { daily++; if (down) throw new Error("timeout"); } else if (!/split/.test(u.search)) quotes++;
    vi.setSystemTime(Date.now() + 400);                                  // Yahoo takes 0.4 s
    const now = Math.floor(Date.now() / 1000), t = Array.from({ length: 30 }, (_, i) => Math.floor(START / 1000) - (29 - i) * 86400);
    return { status: 200, data: { chart: { error: null, result: [{
      meta: { symbol: "X", currency: "USD", regularMarketPrice: 40, regularMarketTime: now, previousClose: 39, chartPreviousClose: 39, gmtoffset: 0, instrumentType: "EQUITY", longName: "X",
        currentTradingPeriod: { regular: { start: now - 3600, end: now + 3600 }, pre: { start: now - 7200, end: now - 3600 }, post: { start: now + 3600, end: now + 7200 } } },
      timestamp: t, indicators: { quote: [{ close: t.map(() => 40) }] } }] } } };
  });
});
afterEach(() => { vi.useRealTimers(); });
async function backend() {
  const b = new LocalBackend();
  await b.addTrade({ ticker: "X", side: "buy", shares: 10, price: 30, date: "2026-02-12" });
  return b;
}

it("a price is new at every refresh, and shared by what asks in between", async () => {
  const b = await backend();
  await b.portfolio();
  const t0 = Date.now() - 400, n = quotes;
  for (const s of [60, 120, 180]) { vi.setSystemTime(t0 + s * 1000); await b.portfolio(); }
  expect(quotes - n).toBe(3);
  vi.setSystemTime(t0 + 210_000);
  await b.portfolio();
  expect(quotes - n).toBe(3);
});
it("daily closes are read once for both charts and a shorter range; a failed read is asked again", async () => {
  const b = await backend();
  down = true;
  await b.history("1M", "actual").catch(() => undefined);
  down = false;
  const n = daily;
  await Promise.all([b.history("1M", "actual"), b.history("1M", "current")]);
  await b.history("1M", "actual");
  expect(n).toBeGreaterThan(0);
  expect(daily - n).toBe(1);
});
