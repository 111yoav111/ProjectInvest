// The optional night-session prices from Alpaca: the same cases as tests/test_alpaca.py. Offline, fixed times.
import { afterEach, describe, expect, it } from "vitest";
import { check, fetchNight, keysOf, night, nightStart, parse, resetPause } from "./alpaca";
import { setHttp } from "./http";
import { extVia } from "./portfolio";

const at = (iso: string) => Date.parse(iso) / 1000;
const NOW = at("2026-12-08T08:00:00Z");                    // a Tuesday, 03:00 New York: the night session
const SNAPS = {
  AAPL: { latestTrade: { t: "2026-12-08T07:45:12.123456789Z", p: 201.5 }, latestQuote: { t: "2026-12-08T07:59:00Z", ap: 201.7, bp: 201.3 } },
  "BRK.B": { latestTrade: { t: "2026-12-07T20:59:00Z", p: 480 }, latestQuote: { t: "2026-12-08T07:58:00Z", ap: 481, bp: 479 } },
  WIDE: { latestQuote: { t: "2026-12-08T07:58:00Z", ap: 12, bp: 10 } },
  OLD: { latestTrade: { t: "2026-12-07T23:59:00Z", p: 5 } },
};
const KEYS = { id: "KEYID1234", secret: "SECRET5678" };
afterEach(() => resetPause());

describe("night prices from Alpaca (optional)", () => {
  it("the night starts at 20:00 New York, summer and winter", () => {
    expect(nightStart(NOW)).toBe(at("2026-12-08T01:00:00Z"));             // Dec 7, 20:00 EST
    expect(nightStart(at("2026-12-09T03:00:00Z"))).toBe(at("2026-12-09T01:00:00Z"));   // 22:00 EST: tonight's
    expect(nightStart(at("2026-07-07T05:00:00Z"))).toBe(at("2026-07-07T00:00:00Z"));   // 01:00 EDT: Jul 6, 20:00
  });

  it("takes tonight's trade, else the bid/ask middle marked as an estimate", () => {
    const got = parse(SNAPS, NOW);
    expect(got.AAPL).toEqual({ price: 201.5, time: Math.floor(at("2026-12-08T07:45:12Z")), estimate: false });
    expect(got["BRK.B"]).toMatchObject({ price: 480, estimate: true });
    expect(got.WIDE).toBeUndefined();
    expect(got.OLD).toBeUndefined();
  });

  it("sends the user's key and maps symbols back", async () => {
    let seen: { url: string; headers?: Record<string, string> } | null = null;
    setHttp(async (url, headers) => { seen = { url, headers }; return { status: 200, data: SNAPS }; });
    const got = await fetchNight(["AAPL", "BRK-B"], KEYS, NOW);
    expect(Object.keys(got).sort()).toEqual(["AAPL", "BRK-B"]);
    expect(seen!.url).toContain("symbols=AAPL%2CBRK.B&feed=overnight");
    expect(seen!.headers).toMatchObject({ "APCA-API-KEY-ID": "KEYID1234", "APCA-API-SECRET-KEY": "SECRET5678" });
  });

  it("no key, no request; a refused key pauses", async () => {
    let calls = 0;
    setHttp(async () => { calls++; return { status: 403, data: {} }; });
    expect(keysOf({})).toBeNull();
    expect(await night(["AAPL"], keysOf({}), NOW)).toEqual({});
    expect(calls).toBe(0);
    expect(await night(["AAPL"], KEYS, NOW)).toEqual({});
    expect(await night(["AAPL"], KEYS, NOW)).toEqual({});
    expect(calls).toBe(1);
    expect((await check(null)).ok).toBe(false);
    expect((await check(KEYS)).message).toContain("refused");
  });

  it("labels where the price came from", () => {
    expect(extVia({ source: "Alpaca", estimate: true })).toBe("Alpaca, estimate");
    expect(extVia({ source: "Alpaca" })).toBe("Alpaca");
    expect(extVia(null)).toBeNull();
  });
});
