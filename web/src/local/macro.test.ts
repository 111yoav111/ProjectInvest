// The phone's rates reader (macro.ts) against the PC's samples and answer (macro.fixture.json = tests/macro_fixture.json).
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { setHttp, setHttpPost, setHttpRaw } from "./http";
import { BLS, FOMC, NYFED, SERIES, TREASURY, addDays, cpiYoy, fedEvents, macro, parseBls, parseBlsAll, parseEffr, parseFomc, parseYields, resetMacro, summary, yieldsSummary } from "./macro";

const fx = JSON.parse(readFileSync(new URL("./macro.fixture.json", import.meta.url), "utf8")) as {
  today: string; treasury_xml: string; effr: unknown; fomc_html: string; bls: Record<keyof typeof SERIES, unknown>; expected: unknown;
};
const parsed = () => [parseYields(fx.treasury_xml), parseEffr(fx.effr), parseFomc(fx.fomc_html),
  { cpi: parseBls(fx.bls.cpi), jobs: parseBls(fx.bls.jobs), unemployment: parseBls(fx.bls.unemployment) }] as const;

describe("macro (same answers as the PC's macro.py)", () => {
  it("gives the pinned answer on the shared samples", () => {
    const [y, e, m, b] = parsed();
    expect(summary(y, e, m, b, fx.today)).toEqual(fx.expected);
  });

  it("skips a yield day without a 2-year and names the curve", () => {
    const rows = parseYields(fx.treasury_xml);
    expect(rows[rows.length - 1].y2).toBeNull();
    expect(yieldsSummary(rows)?.date).toBe(rows[rows.length - 2].date);
    expect(yieldsSummary([{ date: "2023-07-03", m3: 5.4, y2: 4.94, y10: 3.86, y30: 3.89 }])).toMatchObject({ curve: "inverted", spread: -1.08 });
  });

  it("dates two-month meetings and skips notation votes", () => {
    const m = parseFomc(fx.fomc_html);
    expect(m).toContainEqual({ start: "2024-04-30", end: "2024-05-01" });
    expect(m.map((x) => x.end)).not.toContain("2025-08-22");
    expect(parseFomc("<html>no calendar</html>")).toEqual([]);
  });

  it("confirms a decision only from the target range, and shows a change between meetings on its day", () => {
    const ev = fedEvents([{ start: "2025-10-28", end: "2025-10-29" }, { start: "2026-03-17", end: "2026-03-18" }],
      [{ date: "2025-10-29", effr: 4.11, low: 4, high: 4.25 }, { date: "2025-10-30", effr: 3.87, low: 3.75, high: 4 }], "2026-04-01");
    expect(ev).toEqual([
      { date: "2025-10-29", kind: "fed", label: "Fed −0.25", detail: "Fed cut 0.25 → 3.75–4.00%", past: true, bp: -25 },
      { date: "2026-03-18", kind: "fed", label: "Fed decision", detail: "Result not confirmed", past: true, bp: null }]);
    expect(fedEvents([], [{ date: "2020-03-13", effr: 1.1, low: 1, high: 1.25 }, { date: "2020-03-16", effr: 0.25, low: 0, high: 0.25 }], "2020-04-01"))
      .toEqual([{ date: "2020-03-16", kind: "fed_change", label: "Fed −1.00", detail: "Target range 0.00–0.25% from this day", past: true, bp: -100 }]);
  });

  it("leaves out months BLS marks unavailable and refuses a limit answer", () => {
    const cpi = parseBls(fx.bls.cpi);
    expect(cpi.every((r) => Number.isFinite(r.value))).toBe(true);
    expect(cpiYoy(cpi)).toEqual((fx.expected as { data: { cpi: unknown } }).data.cpi);
    expect(() => parseBls({ status: "REQUEST_NOT_PROCESSED", message: ["the daily threshold has been reached"] })).toThrow(/daily threshold/);
  });

  it("adds days across month, year and leap-day ends", () => {
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-08", -7)).toBe("2026-03-01");
  });
});

/** The three one-series samples as BLS's answer to one request for all of them. */
const blsAll = () => ({ status: "REQUEST_SUCCEEDED", message: [],
  Results: { series: (Object.keys(SERIES) as (keyof typeof SERIES)[]).map((k) => (fx.bls[k] as { Results: { series: unknown[] } }).Results.series[0]) } });

describe("one BLS request for all series", () => {
  it("reads the same as one request per series, matched by series id", () => {
    const each = { cpi: parseBls(fx.bls.cpi), jobs: parseBls(fx.bls.jobs), unemployment: parseBls(fx.bls.unemployment) };
    expect(parseBlsAll(blsAll(), SERIES)).toEqual(each);
    const rev = blsAll(); rev.Results.series.reverse();
    expect(parseBlsAll(rev, SERIES)).toEqual(each);
  });
  it("fails whole when a series is missing or BLS refuses", () => {
    const part = blsAll(); part.Results.series.pop();
    expect(() => parseBlsAll(part, SERIES)).toThrow(/no unemployment/);
    expect(() => parseBlsAll({ status: "REQUEST_NOT_PROCESSED", message: ["daily threshold reached"] }, SERIES)).toThrow(/daily threshold/);
  });
});

describe("macro live read (offline fakes)", () => {
  afterEach(() => resetMacro());
  const serve = (down: Set<string>, calls: string[]) => {
    const body = (url: string): unknown => {
      calls.push(url);
      if (url.startsWith(TREASURY)) { if (down.has("treasury")) throw new Error("treasury unreachable"); return fx.treasury_xml; }
      if (url.startsWith(NYFED)) return fx.effr;
      if (url.startsWith(FOMC)) return fx.fomc_html;
      throw new Error(`unexpected ${url}`);
    };
    setHttp(async (url) => ({ status: 200, data: body(url) }));
    setHttpPost(async (url, sent) => {
      calls.push(url);
      expect(url).toBe(BLS);
      expect(sent).toEqual({ seriesid: Object.values(SERIES) });
      if (down.has("bls")) throw new Error("bls unreachable");
      return { status: 200, data: blsAll() };
    });
    setHttpRaw(async (url) => ({ status: 200, data: body(url), headers: {} }));
  };

  it("matches the samples and reads each source once per cache time", async () => {
    const calls: string[] = [];
    serve(new Set(), calls);
    const r = await macro(fx.today);
    const { sources, as_of, ...rest } = r;
    expect(rest).toEqual(fx.expected);
    expect(Object.values(sources).every((s) => s.ok && s.error === null)).toBe(true);
    expect(as_of).toBeGreaterThan(0);
    expect(calls.length).toBe(4);                // treasury, nyfed, fomc, one BLS request
    await macro(fx.today);
    expect(calls.length).toBe(4);
  });

  it("leaves a failed source out instead of guessing, and does not retry it at once", async () => {
    const calls: string[] = [];
    serve(new Set(["treasury", "bls"]), calls);
    const r = await macro(fx.today);
    expect(r.yields).toBeNull();
    expect(r.data).toEqual({ cpi: null, jobs: null, unemployment: null });
    expect(r.sources.treasury.ok).toBe(false);
    expect(r.sources.treasury.error).toMatch(/unreachable/);
    expect(r.fed).toEqual((fx.expected as { fed: unknown }).fed);
    const n = calls.length;
    await macro(fx.today);
    expect(calls.length).toBe(n);
  });
});
