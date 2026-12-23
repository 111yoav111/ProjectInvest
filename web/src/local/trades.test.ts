import { beforeEach, describe, expect, it } from "vitest";
import { LocalBackend } from "./backend";
import { setHttp } from "./http";
import type { Tx } from "./portfolio";
import { memoryKV, setKV, store } from "./storage";

/** Yahoo with one stock, X at $40, split 10 for 1 on 2024-06-10; `down`: only the split list does not answer. */
let down = false, asked = 0;
const at = (d: string) => Date.parse(`${d}T14:30:00Z`) / 1000;
beforeEach(() => {
  setKV(memoryKV()); down = false; asked = 0;
  setHttp(async (url) => {
    const u = new URL(url);
    if (!u.pathname.includes("/chart/X")) return { status: 404, data: null };
    const splits = /split/.test(u.search);
    if (splits) { asked++; if (down) throw new Error("timeout"); }
    return { status: 200, data: { chart: { error: null, result: [{
      meta: { symbol: "X", currency: "USD", regularMarketPrice: 40, regularMarketTime: at("2026-11-06"), previousClose: 40, chartPreviousClose: 40, gmtoffset: 0, instrumentType: "EQUITY", longName: "X" },
      timestamp: [at("2024-06-10"), at("2026-11-06")], indicators: { quote: [{ close: [40, 40] }] },
      events: splits ? { splits: { a: { date: at("2024-06-10"), numerator: 10, denominator: 1, splitRatio: "10:1" } } } : undefined }] } } };
  });
});
const tx = (o: Partial<Tx>): Tx => ({ id: 1, ticker: "X", side: "buy", shares: 10, price: 400, fee: 0, date: "2023-03-01", cost_known: 1, source: "trade", note: null, ...o });
const held = async (b: LocalBackend) => (await b.portfolio()).holdings.map((h) => [h.ticker, h.shares, h.cost]);

describe("all trades of one stock replaced in one step", () => {
  it("counts the same shares as on the device they came from", async () => {
    const b = new LocalBackend();
    await b.replaceTrades("X", [tx({}), tx({ id: 2, side: "sell", shares: 50, price: 60, date: "2024-09-01" })]);        // sold after the split
    expect(await held(b)).toEqual([["X", 50, 2000]]);
    await b.replaceTrades("X", [tx({ source: "shares", shares: 100, price: 40, created_at: "2025-01-01" })]);              // typed after it: already today's shares
    expect(await held(b)).toEqual([["X", 100, 4000]]);
    await b.replaceTrades("X", [tx({ source: "shares", created_at: "2023-03-01 10:00:00" })]);                             // typed before it
    expect(await held(b)).toEqual([["X", 100, 4000]]);
    const sent = (await b.exportData()).txs[0];
    expect([sent.shares, sent.split_factor, sent.created_at]).toEqual([10, 10, "2023-03-01"]);                             // as entered, with the split for the preview
  });
  it("a refused import leaves what was there", async () => {
    const b = new LocalBackend();
    await b.replaceTrades("X", [tx({})]);
    await expect(b.replaceTrades("X", [tx({}), tx({ id: 2, side: "sell", shares: 5000, date: "2024-09-01" })])).rejects.toThrow(/only 100 held/);
    await expect(b.replaceTrades("X", [tx({ date: "2062-01-01" })])).rejects.toThrow(/check the year/);
    expect(await held(b)).toEqual([["X", 100, 4000]]);
  });
});

describe("splits Yahoo has not told", () => {
  it("say so, explain a sale that looks too big, and are read at once on Refresh", async () => {
    const b = new LocalBackend();
    await b.replaceTrades("X", [tx({})]);
    const c = new LocalBackend();
    down = true;
    expect((await c.portfolio()).splits_unread).toEqual(["X"]);
    await expect(c.addTrade({ ticker: "X", side: "sell", shares: 50, price: 60, date: "2024-09-01" })).rejects.toThrow(/not answering about X's stock splits/);
    down = false;
    const n = asked;
    expect((await c.portfolio()).splits_unread).toEqual(["X"]);               // not asked again within a minute
    const s = await c.portfolio(true);
    expect(s.splits_unread).toBeUndefined();
    expect(s.holdings[0].shares).toBe(100);
    expect(asked).toBe(n + 1);
  });
});

describe("restoring a backup", () => {
  it("with a damaged trade changes nothing", async () => {
    const b = new LocalBackend();
    await b.replaceTrades("X", [tx({})]);
    const before = await store.get("pi.data.v1");
    for (const bad of [null, tx({ ticker: "" }), tx({ shares: NaN }), { ...tx({}), price: undefined }, tx({ date: "soon" })])
      await expect(b.importData({ ...(await b.exportData()), txs: [tx({}), bad as Tx] })).rejects.toThrow(/trade 2.*damaged\. Nothing was changed/);
    expect(await store.get("pi.data.v1")).toBe(before);
  });
});
