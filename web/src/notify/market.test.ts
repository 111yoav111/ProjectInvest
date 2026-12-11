import { describe, expect, it } from "vitest";
import { DEFAULT_MARKET, DOJ, MOVERS, bigMoves, leadershipIn, marketsOf, newsAlerts, EFTS, F4_PER_RUN, YNEWS, amountLow, checkMarket, deliver, eventItems, groupReports, inQuiet, indexUrl, lastFullDay, lawAd, loadMarket,
  marketOfficials, named, namers, parseForm4, parseRss, rfcDate, saveMarketConfig, saveUniverse, scopeOf, subject, summaryAt, type Listed, type MAlert, type MarketConfig, type MState } from "./market";
import { EXCHANGES, exchangeById, exchangeList, exchangeOf, floatQuarters, usList, yahooSymbol } from "./universe";
import { setCookieOf } from "../local/insiders/company";
import { DATASET_VERSION, check, datasetAt, saveConfig, type Env, type Note } from "./watch";

const DAY = 86400000, HOUR = 3600000, MIN = 60000;
const T0 = Date.UTC(2026, 2, 10, 15);                    // Tue 2026-03-10 15:00 UTC: a fixed day, nothing here reads the clock
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const SHA1 = "1".repeat(40), SHA2 = "2".repeat(40);
const UNI: Listed[] = [["NVDA", "NVIDIA Corporation", "nasdaq", 4e12, 1045810], ["TGT", "Target Corporation", "nyse", 60e9, 27419],
  ["SMOL", "Small Co Inc", "nasdaq", 3e8, 999], ["BIGX", "Bigex Holdings", "nyse", 20e9, 555], ["BARC.L", "Barclays PLC", "lse", 25e9]];

type Route = (url: string, headers?: Record<string, string>) => { status: number; text?: string } | undefined;
function fakeEnv(route: Route, start = T0) {
  const kv = new Map<string, string>(), notes: Note[] = [], calls: string[] = [], heads: Record<string, string>[] = [], savedAtNotify: (MState | null)[] = [];
  let now = start;
  const env: Env = {
    async get(url, headers) {
      calls.push(url); heads.push(headers ?? {});
      const r = route(url, headers);
      if (!r) throw new Error(`no route for ${url}`);
      return { status: r.status, text: r.text ?? "" };
    },
    kv: { get: (k) => kv.get(k) ?? null, set: (k, v) => void kv.set(k, v) },
    notify: (n) => { savedAtNotify.push(JSON.parse(kv.get("market") ?? "null")); notes.push(...n); },
    now: () => now,
  };
  return { env, kv, notes, calls, heads, savedAtNotify, advance: (ms: number) => { now += ms; }, set: (ms: number) => { now = ms; } };
}
const mcfg = (over: Partial<MarketConfig> = {}): MarketConfig => ({ ...DEFAULT_MARKET, topics: DEFAULT_MARKET.topics.filter((t) => t !== "move"), on: true, markets: ["nasdaq", "nyse", "lse"], tz: 0,
  sec: "Test Person test@example.org", since: T0 - 2 * DAY, skip: [], quiet: null, summaryHour: -1, now: "all", cap: 99, headlines: false, ...over });
const setup = (f: ReturnType<typeof fakeEnv>, c: MarketConfig, list = UNI) => {
  saveMarketConfig(f.env, c);
  saveUniverse(f.env, "us", list.filter((x) => x[2] !== "lse"));
  saveUniverse(f.env, "lse", list.filter((x) => x[2] === "lse"));
};
const row = (id: string, filed: string, over: Record<string, unknown> = {}) => ({ id, source_id: "house_clerk", transaction_date: filed, filing_date: filed, ticker: "NVDA",
  asset_type: "ST", asset_name: "NVIDIA Corp", transaction_type: "Purchase", amount_range_label: "$50,001 - $100,000", filer_name: "Jane Doe", owner: "SP",
  doc_url: `https://x/${id}.pdf`, ...over });

// the SEC's filings index: one page per 100 documents
type Doc = { adsh: string; form: string; ciks: number[]; items?: string[]; file?: string; type?: string };
function efts(byDay: Record<string, Doc[]>) {
  return (url: string) => {
    if (!url.startsWith(EFTS)) return undefined;
    const u = new URL(url), d = u.searchParams.get("startdt")!, form = u.searchParams.get("forms")!, from = Number(u.searchParams.get("from") ?? 0);
    const docs = (byDay[d] ?? []).filter((x) => x.form.replace("/A", "") === form);
    const hits = docs.slice(from, from + 100).map((x) => ({ _id: `${x.adsh}:${x.file ?? "form4.xml"}`, _source: { adsh: x.adsh, form: x.form, root_forms: [x.form.replace("/A", "")],
      ciks: x.ciks.map((c) => String(c).padStart(10, "0")), display_names: [], file_date: d, items: x.items ?? [], file_type: x.type ?? x.form } }));
    return { status: 200, text: JSON.stringify({ hits: { total: { value: docs.length, relation: "eq" }, hits } }) };
  };
}
const form4 = (o: { name?: string; officer?: string; director?: boolean; plan?: boolean; issuer?: number; trades: [string, string, number, number][] }) => `<?xml version="1.0"?>
<ownershipDocument>${o.issuer ? `<issuer><issuerCik>${String(o.issuer).padStart(10, "0")}</issuerCik></issuer>` : ""}
<reportingOwner><reportingOwnerId><rptOwnerCik>1</rptOwnerCik><rptOwnerName>${o.name ?? "HUANG JEN HSUN"}</rptOwnerName></reportingOwnerId>
<reportingOwnerRelationship><isDirector>${o.director ? 1 : 0}</isDirector><isOfficer>${o.officer ? 1 : 0}</isOfficer><officerTitle>${o.officer ?? ""}</officerTitle></reportingOwnerRelationship></reportingOwner>
${o.plan == null ? "" : `<aff10b5One>${o.plan ? 1 : 0}</aff10b5One>`}
<nonDerivativeTable>${o.trades.map(([code, d, sh, px]) => `<nonDerivativeTransaction><securityTitle><value>Common Stock</value></securityTitle><transactionDate><value>${d}</value></transactionDate>
<transactionCoding><transactionFormType>4</transactionFormType><transactionCode>${code}</transactionCode></transactionCoding>
<transactionAmounts><transactionShares><value>${sh}</value></transactionShares><transactionPricePerShare><value>${px}</value></transactionPricePerShare>
<transactionAcquiredDisposedCode><value>${code === "S" ? "D" : "A"}</value></transactionAcquiredDisposedCode></transactionAmounts></nonDerivativeTransaction>`).join("")}</nonDerivativeTable></ownershipDocument>`;
const archive = (docs: Record<string, string | number>) => (url: string) => {
  const m = url.match(/Archives\/edgar\/data\/\d+\/(\d+)\//);
  if (!m) return undefined;
  const d = docs[m[1]];
  return d == null ? undefined : typeof d === "number" ? { status: d } : { status: 200, text: d };
};
const any = (...rs: Route[]): Route => (u, h) => { for (const r of rs) { const x = r(u, h); if (x) return x; } return undefined; };
const none: Route = (u) => (u.startsWith(EFTS) ? { status: 200, text: JSON.stringify({ hits: { total: { value: 0 }, hits: [] } }) } : u === DOJ ? { status: 200, text: "<rss></rss>" } : undefined);

describe("officials across the market (the same dataset, no extra download)", () => {
  it("filters by amount, side, names, the market list and size; your own stocks are left to their own alerts", () => {
    const c = mcfg({ skip: ["TGT"] }), sc = scopeOf(c, { at: { us: 1 }, list: UNI });
    const d = day(T0);
    const rows = [row("a", d), row("small", d, { amount_range_label: "$1,001 - $15,000" }), row("mine", d, { ticker: "TGT" }), row("tiny", d, { ticker: "SMOL" }),
      row("otc", d, { ticker: "ZZZZ" }), row("sell", d, { transaction_type: "Sale (Full)" }), row("old", day(T0 - 3 * DAY)), row("bond", d, { asset_type: "", asset_name: "US Treasury note" })];
    expect(marketOfficials(rows, c, sc, T0).map((a) => a.id)).toEqual(["o:a", "o:sell"]);
    expect(marketOfficials(rows, { ...c, officialSells: false }, sc, T0).map((a) => a.id)).toEqual(["o:a"]);
    expect(marketOfficials(rows, { ...c, officialNames: ["smith"] }, sc, T0)).toEqual([]);
    expect(marketOfficials(rows, { ...c, officialNames: ["doe"] }, sc, T0).length).toBe(2);
    // without the SEC list (no contact), every US stock counts
    expect(marketOfficials(rows, c, scopeOf(c, { at: {}, list: [] }), T0).map((a) => a.id)).toEqual(["o:a", "o:tiny", "o:otc", "o:sell"]);
    expect(amountLow("$1,000,001 - $5,000,000")).toBe(1000001);
  });
  it("reads the rows 'my stocks' downloaded; downloads itself only when that part did not; never twice", async () => {
    const g = { sha: SHA1, rows: [row("a", day(T0))] };
    const f = fakeEnv(any((u) => (u === DATASET_VERSION ? { status: 200, text: JSON.stringify([{ sha: g.sha }]) } : u === datasetAt(g.sha) ? { status: 200, text: JSON.stringify(g.rows) } : undefined), none));
    setup(f, mcfg({ sec: "" }));
    await check(f.env);                                                     // "my stocks" is off: the market part asks for the version itself
    expect(f.calls).toEqual([DATASET_VERSION, datasetAt(SHA1), DOJ]);
    expect(f.notes.map((n) => n.title)).toEqual(["NVDA: Rep. Jane Doe bought"]);
    f.calls.length = 0; f.advance(HOUR);
    await check(f.env);
    expect(f.calls).toEqual([]);                                            // GitHub is asked at most every 2 hours
    expect(f.notes.length).toBe(1);
    // with "my stocks" on, one download serves both
    saveConfig(f.env, { enabled: true, tickers: ["AAPL"], names: {}, officials: true, insiders: false, news: false });
    g.sha = SHA2; g.rows = [...g.rows, row("b", day(T0 + HOUR), { filer_name: "John Roe" }), row("c", day(T0 + HOUR), { transaction_type: "Sale" })];
    f.calls.length = 0; f.advance(HOUR);
    await check(f.env);
    expect(f.calls.filter((u) => u === datasetAt(SHA2)).length).toBe(1);
    expect(f.notes.map((n) => n.title).slice(1)).toEqual(["NVDA: Rep. John Roe bought"]);       // Jane Doe again within 7 days: listed silently
    expect(loadMarket(f.env).alerts.map((a) => [a.id, !!a.silent])).toEqual([["o:b", false], ["o:c", true], ["o:a", false]]);
  });
  it("only reports from after the settings were saved alert", () => {
    const c = mcfg({ since: T0 }), sc = scopeOf(c, { at: { us: 1 }, list: UNI });
    expect(marketOfficials([row("today", day(T0)), row("tomorrow", day(T0 + DAY))], c, sc, T0 + DAY).map((a) => a.id)).toEqual(["o:tomorrow"]);
  });
});

describe("company insiders across the market (SEC Form 4, read by day)", () => {
  const D1 = day(T0 - DAY);                                              // yesterday: its index is complete
  it("reads a finished day's index in full, then each listed company's Form 4; buys over the amount alert, planned sales never", async () => {
    const docs: Doc[] = [{ adsh: "0001-26-000001", form: "4", ciks: [7, 1045810] }, { adsh: "0001-26-000002", form: "4", ciks: [8, 1045810] },
      { adsh: "0001-26-000003", form: "4", ciks: [9, 999] }, { adsh: "0001-26-000004", form: "4/A", ciks: [9, 1045810] }, { adsh: "0001-26-000005", form: "4", ciks: [10, 27419] }];
    const f = fakeEnv(any(efts({ [D1]: docs }), archive({
      "000126000001": form4({ officer: "Chief Executive Officer", plan: false, trades: [["P", D1, 10000, 100]] }),
      "000126000002": form4({ name: "DOE JOHN", director: true, plan: true, trades: [["S", D1, 500000, 100]] }),
      "000126000005": form4({ name: "ROE RITA", officer: "CFO", trades: [["S", D1, 200000, 100]] }) }), none));
    setup(f, mcfg({ insiderSellMin: 10e6 }));
    await checkMarket(f.env, { sha: null, rows: null });
    expect(f.calls.filter((u) => u.includes("Archives")).length).toBe(3);   // the small company and the amendment are never read
    const titles = loadMarket(f.env).alerts.map((a) => a.title);
    expect(titles).toEqual(["NVDA: CEO Huang Jen Hsun bought $1.0M", "TGT: CFO Roe Rita sold $20.0M"]);
    expect(f.heads[f.calls.findIndex((u) => u.startsWith(EFTS))]["User-Agent"]).toContain("test@example.org");
    // sells are off by default
    const g = fakeEnv(any(efts({ [D1]: docs }), archive({ "000126000001": form4({ trades: [["S", D1, 10, 1]] }), "000126000002": form4({ trades: [] }),
      "000126000005": form4({ name: "ROE RITA", trades: [["S", D1, 200000, 100]] }) }), none));
    setup(g, mcfg());
    await checkMarket(g.env, { sha: null, rows: null });
    expect(loadMarket(g.env).alerts).toEqual([]);
  });
  it("three insiders buying within 14 days: one cluster alert", async () => {
    const days = [day(T0 - 3 * DAY), day(T0 - 2 * DAY), day(T0 - DAY)];
    const byDay = Object.fromEntries(days.map((d, i) => [d, [{ adsh: `0002-26-00000${i}`, form: "4", ciks: [20 + i, 27419] }]]));
    const f = fakeEnv(any(efts(byDay), archive(Object.fromEntries(days.map((d, i) => [`00022600000${i}`, form4({ name: `PERSON ${"ABC"[i]}`, director: true, trades: [["P", d, 1000, 50]] })]))), none));
    setup(f, mcfg({ since: T0 - 5 * DAY, insiderBuyMin: 1e6 }));
    await checkMarket(f.env, { sha: null, rows: null });
    expect(loadMarket(f.env).alerts.map((a) => a.title)).toEqual(["TGT: 3 insiders bought within 14 days"]);
  });
  it("a Form 4 that fails stays queued and is read later; nothing found before it is lost", async () => {
    const docs: Doc[] = [{ adsh: "0003-26-000001", form: "4", ciks: [1, 1045810] }, { adsh: "0003-26-000002", form: "4", ciks: [2, 27419] }];
    const store: Record<string, string | number> = { "000326000001": form4({ trades: [["P", D1, 10000, 100]] }), "000326000002": -1 };
    const f = fakeEnv(any(efts({ [D1]: docs }), archive(store), none));
    setup(f, mcfg());
    await checkMarket(f.env, { sha: null, rows: null });                  // listing in run 1, reading after it
    let m = loadMarket(f.env);
    expect(m.alerts.map((a) => a.ticker)).toEqual(["NVDA"]);
    expect(m.queue.map((q) => [q.a, q.n])).toEqual([["0003-26-000002", 1]]);
    expect(m.status.err.insiders).toBeUndefined();                          // one was read: the other is only retried, not an outage
    store["000326000002"] = form4({ name: "X Y", trades: [["P", D1, 100000, 100]] });
    f.advance(30 * MIN);
    await checkMarket(f.env, { sha: null, rows: null });
    m = loadMarket(f.env);
    expect(m.alerts.map((a) => a.ticker)).toEqual(["TGT", "NVDA"]);
    expect(m.queue).toEqual([]);
    expect(m.status.err.insiders).toBeUndefined();
  });
  it("a long day's index is read page by page; a run out of time goes on from the page it reached", async () => {
    const docs: Doc[] = Array.from({ length: 250 }, (_, i) => ({ adsh: `0004-26-${String(i).padStart(6, "0")}`, form: "4", ciks: [100 + i, i % 50 ? 999 : 1045810] }));
    const f = fakeEnv(any(efts({ [D1]: docs }), archive(Object.fromEntries(docs.map((d) => [d.adsh.replace(/-/g, ""), form4({ trades: [] })]))), none));
    setup(f, mcfg({ since: T0 - DAY }));
    let pages = 0;
    const slow: Env = { ...f.env, get: async (u, h) => { if (u.startsWith(EFTS) && u.includes("forms=4")) { pages++; f.advance(3000); } return f.env.get(u, h); } };
    await checkMarket(slow, { sha: null, rows: null });
    expect(pages).toBe(2);                                                  // the index's slice of the run: about 4 seconds
    expect(loadMarket(f.env).page["4"]).toEqual({ day: D1, from: 200, total: 250 });
    f.advance(30 * MIN);
    await checkMarket(slow, { sha: null, rows: null });
    const m = loadMarket(f.env);
    expect(pages).toBe(3);
    expect(m.f4Day).toBe(D1);
    expect(m.page["4"]).toBeUndefined();
    expect(Object.keys(m.seen).filter((k) => k.startsWith("f4:")).length + m.queue.length).toBe(5);   // every listed company's filing: read or waiting
  });
  it("reads days from the settings' day on, at most 30 days back, and never the unfinished day", async () => {
    const f = fakeEnv(none);
    setup(f, mcfg({ since: T0 - 30 * DAY, topics: [] }));
    await checkMarket(f.env, { sha: null, rows: null });
    const days = f.calls.filter((u) => u.includes("forms=4")).map((u) => new URL(u).searchParams.get("startdt"));
    expect(days[0]).toBe(day(T0 - 30 * DAY));
    expect(days[days.length - 1]).toBe(lastFullDay(T0));
    expect(days).not.toContain(day(T0));
    expect(lastFullDay(Date.UTC(2026, 2, 11, 10))).toBe("2026-03-09");     // early on the 11th, the 10th's index may still be filling
    expect(lastFullDay(Date.UTC(2026, 2, 11, 12))).toBe("2026-03-10");
  });
  it("the company is the last filer of a Form 4: a listed fund that reports a trade in another company is not that fund's insider", async () => {
    const D = day(T0 - DAY);
    const docs: Doc[] = [{ adsh: "0009-26-000001", form: "4", ciks: [1045810, 27419] }, { adsh: "0009-26-000002", form: "4", ciks: [27419, 42] }];
    const f = fakeEnv(any(efts({ [D]: docs }), archive({ "000926000001": form4({ issuer: 27419, director: true, trades: [["P", D, 10000, 100]] }) }), none));
    setup(f, mcfg());
    await checkMarket(f.env, { sha: null, rows: null });
    expect(loadMarket(f.env).alerts.map((a) => a.ticker)).toEqual(["TGT"]);
    expect(f.calls.filter((u) => u.includes("Archives")).length).toBe(1);   // the second is about an unlisted company: never read
    const g = fakeEnv(any(efts({ [D]: [docs[0]] }), archive({ "000926000001": form4({ issuer: 999999, trades: [["P", D, 10000, 100]] }) }), none));
    setup(g, mcfg());
    await checkMarket(g.env, { sha: null, rows: null });
    expect(loadMarket(g.env).alerts).toEqual([]);                           // the report names another company: skipped
  });
  it("a day that grew while it was read is read again from its start; an incomplete answer never closes a day", async () => {
    const D = day(T0 - DAY), docs: Doc[] = Array.from({ length: 150 }, (_, i) => ({ adsh: `0010-26-${String(i).padStart(6, "0")}`, form: "8-K", ciks: [27419], items: ["8.01"] }));
    const byDay = { [D]: docs }, base = efts(byDay);
    let partial = true;
    const f = fakeEnv(any((u) => (u.startsWith(EFTS) && u.includes("forms=8-K") && partial && u.includes("from=100")
      ? { status: 200, text: JSON.stringify({ timed_out: true, hits: { total: { value: 150, relation: "eq" }, hits: [] } }) } : base(u)), none));
    setup(f, mcfg({ insiders: false, cluster: false }));
    await checkMarket(f.env, { sha: null, rows: null });
    let m = loadMarket(f.env);
    expect(m.k8Day).toBe(day(T0 - 2 * DAY));                                // the day before was read; this one is not closed
    expect(m.page["8-K"]).toEqual({ day: D, from: 100, total: 150 });
    expect(m.status.err.events).toMatch(/incomplete/);
    partial = false;
    docs.push({ adsh: "0010-26-999999", form: "8-K", ciks: [27419], items: ["1.03"] });
    f.advance(30 * MIN);
    await checkMarket(f.env, { sha: null, rows: null });
    m = loadMarket(f.env);
    expect(m.k8Day).toBe(D);
    expect(m.alerts.map((a) => a.id)).toEqual(["k:0010-26-999999"]);
  });
  it("leader's cases: an exhibit never claims a filing; a read that throws never blocks the queue; a settings change skips no day", async () => {
    const D = day(T0 - DAY);
    // the exhibit first: only the .xml report is queued
    const docs: Doc[] = [{ adsh: "0011-26-000001", form: "4", ciks: [1, 1045810], file: "ex24.htm", type: "EX-24" }, { adsh: "0011-26-000001", form: "4", ciks: [1, 1045810], file: "form4.xml" }];
    const f = fakeEnv(any(efts({ [D]: docs }), archive({ "001126000001": form4({ officer: "CEO", trades: [["P", D, 10000, 100]] }) }), none));
    setup(f, mcfg({ since: T0 - DAY }));
    await checkMarket(f.env, { sha: null, rows: null });
    expect(loadMarket(f.env).alerts.map((a) => a.title)).toEqual(["NVDA: CEO Huang Jen Hsun bought $1.0M"]);
    // a read that throws (timeout, no network): the next one is read, the failed one waits
    const d2: Doc[] = [{ adsh: "0012-26-000001", form: "4", ciks: [1, 1045810] }, { adsh: "0012-26-000002", form: "4", ciks: [2, 27419] }];
    const g = fakeEnv(any(efts({ [D]: d2 }), (u) => { if (u.includes("001226000001")) throw new Error("no answer in 15 s"); return undefined; },
      archive({ "001226000002": form4({ name: "B", director: true, trades: [["P", D, 10000, 100]] }) }), none));
    setup(g, mcfg({ since: T0 - DAY }));
    await checkMarket(g.env, { sha: null, rows: null });
    const m = loadMarket(g.env);
    expect(m.alerts.map((a) => a.ticker)).toEqual(["TGT"]);
    expect(m.queue.map((q) => q.a)).toEqual(["0012-26-000001"]);
    // settings changed: the days not read yet are still read
    const h = fakeEnv(any(efts({ [D]: [{ adsh: "0013-26-000001", form: "8-K", ciks: [27419], items: ["4.02"] }] }), none));
    setup(h, mcfg({ since: T0 - 3 * DAY, insiders: false, cluster: false }));
    h.set(Date.UTC(2026, 2, 9, 9));                                         // the 8th is read, the 9th is not finished
    await checkMarket(h.env, { sha: null, rows: null });
    saveMarketConfig(h.env, mcfg({ since: Date.UTC(2026, 2, 9, 9, 30), insiders: false, cluster: false, cap: 1 }));
    h.set(T0);
    await checkMarket(h.env, { sha: null, rows: null });
    expect(loadMarket(h.env).alerts.map((a) => a.id)).toEqual(["k:0013-26-000001"]);
  });
  it("reads a Form 4's roles and plan box", () => {
    const x = parseForm4(form4({ name: "SMITH A &amp; B", officer: "EVP &amp; General Counsel", director: true, plan: true, trades: [["S", "2026-03-01", 5, 10]] }));
    expect(x).toEqual({ issuer: 0, name: "Smith A & B", role: "Director, EVP & General Counsel", plan: true, owners: [{ name: "Smith A & B", role: "Director, EVP & General Counsel" }],
      trades: [{ code: "S", day: "2026-03-01", shares: 5, price: 10, acquired: false, direct: true, security: expect.any(String) }] });
    expect(parseForm4("<ownershipDocument><aff10b5One/><footnote>Sold under a 10b5-1 plan</footnote></ownershipDocument>").plan).toBe(false);
  });
});

describe("company events (8-K items)", () => {
  it("maps items to topics and tiers; only the chosen topics; each filing once (the day's full read after today's look)", async () => {
    const today = day(T0), D1 = day(T0 - DAY);
    const byDay: Record<string, Doc[]> = {
      [D1]: [{ adsh: "0005-26-000001", form: "8-K", ciks: [1045810], items: ["5.02", "1.03"] }, { adsh: "0005-26-000001", form: "8-K", ciks: [1045810], items: ["5.02", "1.03"], type: "EX-99.1" },
        { adsh: "0005-26-000002", form: "8-K", ciks: [27419], items: ["8.01", "9.01"] }, { adsh: "0005-26-000003", form: "8-K/A", ciks: [27419], items: ["4.02"] }],
      [today]: [{ adsh: "0005-26-000004", form: "8-K", ciks: [27419], items: ["1.05"] }],
    };
    const f = fakeEnv(any(efts(byDay), none));
    setup(f, mcfg({ insiders: false, cluster: false }));
    await checkMarket(f.env, { sha: null, rows: null });
    const a = loadMarket(f.env).alerts;
    expect(a.map((x) => [x.title, x.tier])).toEqual([["NVDA: bankruptcy or receivership", "urgent"], ["TGT: material cybersecurity incident", "urgent"]]);
    expect(a[1].body).not.toContain("officer");                             // 5.02 (management) is not a chosen topic
    // the next day: today's filings come again in the full read; they are not told twice
    f.advance(DAY);
    await checkMarket(f.env, { sha: null, rows: null });
    expect(loadMarket(f.env).alerts.length).toBe(2);
    expect(f.notes.length).toBe(1);                                         // both in the first check's one notification
  });
});

describe("big news reaches you right away (the 2026-11-23 Nvidia CEO return)", () => {
  it("a big move of the day alerts at once, with the headline behind it; once a day", async () => {
    const quotes = (xs: [string, number][]) => JSON.stringify({ finance: { result: [{ quotes: xs.map(([symbol, regularMarketChangePercent]) => ({ symbol, regularMarketChangePercent })) }] } });
    const item = `<rss><item><title>Nvidia reinstates Jensen Huang as CEO, stock rockets</title><link>https://n/1</link><guid>1</guid><pubDate>${new Date(T0 - HOUR).toUTCString()}</pubDate></item></rss>`;
    const f = fakeEnv(any((u) => (u === MOVERS("day_gainers") ? { status: 200, text: quotes([["NVDA", 28.4], ["SMOL", 40], ["ZZZZ", 50], ["TGT", 3]]) }
      : u === MOVERS("day_losers") ? { status: 200, text: quotes([]) } : u.startsWith(YNEWS) ? { status: 200, text: item } : undefined), none));
    setup(f, mcfg({ topics: ["move"], now: "urgent", cap: 3, officials: false, sec: "" }));
    await checkMarket(f.env, { sha: null, rows: null });                    // Tue 11:00 in New York: market hours
    expect(f.notes.map((n) => n.title)).toEqual(["NVDA +28.4% today: Nvidia reinstates Jensen Huang as CEO, stock rockets"]);
    f.advance(30 * MIN);
    await checkMarket(f.env, { sha: null, rows: null });
    expect(f.notes.length).toBe(1);                                         // once a day per stock
    expect(bigMoves(quotes([["NVDA", -12]]), scopeOf(mcfg(), { at: { us: 1 }, list: UNI }))[0][1]).toBe(-12);
  });
  it("a headline found hours after it was published is listed, not pushed", () => {
    const sc = scopeOf(mcfg(), { at: { us: 1 }, list: UNI });
    const a = newsAlerts([{ title: "Nvidia reinstates Jensen Huang as CEO", link: "l", guid: "g", pub: T0 - 8 * HOUR }], [...sc.byTicker.values()], mcfg({ since: 0 }), T0);
    expect(a[0]).toMatchObject({ silent: true, note: "Found late", pub: T0 - 8 * HOUR });
    const m = loadMarket(fakeEnv(none).env);
    expect(deliver(m, a, mcfg({ now: "all", since: 0 }), T0)).toEqual([]);
    expect(m.alerts.length).toBe(1);                                         // listed in the Alerts tab
  });
  it("a CEO headline about the company itself is urgent", () => {
    const sc = scopeOf(mcfg(), { at: { us: 1 }, list: UNI });
    const a = newsAlerts([{ title: "Nvidia reinstates Jensen Huang as CEO", link: "l", guid: "g", pub: T0 }], [...sc.byTicker.values()], mcfg(), T0);
    expect(a.map((x) => [x.ticker, x.topic, x.tier])).toEqual([["NVDA", "leadership", "urgent"]]);
  });
  it("an 8-K with item 5.02 is read: a new or returning CEO is urgent leadership news; a director change is not", async () => {
    const D = day(T0 - DAY);
    const docs: Doc[] = [{ adsh: "0020-26-000001", form: "8-K", ciks: [1045810], items: ["5.02", "9.01"], file: "nvda-8k.htm" },
      { adsh: "0020-26-000002", form: "8-K", ciks: [27419], items: ["5.02"], file: "tgt-8k.htm" }];
    const html = (p: string) => `<html><body><p>Item 5.02 Departure of Directors or Certain Officers.</p><p>${p}</p></body></html>`;
    const f = fakeEnv(any(efts({ [D]: docs }), archive({
      "002026000001": html("On November 23, 2026, the Board of Directors reinstated Jensen Huang as President and Chief Executive Officer of the Company, effective immediately."),
      "002026000002": html("On November 20, 2026, Jane Roe was elected to the Board of Directors. The Board approved an equity grant for the Chief Executive Officer.") }), none));
    setup(f, mcfg({ insiders: false, cluster: false, since: T0 - DAY }));
    await checkMarket(f.env, { sha: null, rows: null });
    const a = loadMarket(f.env).alerts;
    expect(a.map((x) => [x.title, x.tier])).toEqual([["NVDA: CEO change (8-K)", "urgent"]]);
    expect(a[0].body).toContain("reinstated Jensen Huang as President and Chief Executive Officer");
    expect(leadershipIn(html("Mr. Doe, our Chief Financial Officer, will retire on March 1."))).toMatchObject({ role: "CFO", tier: "notable" });
  });
});

describe("whose news a headline is (names as the SEC writes them)", () => {
  const SEC: Listed[] = [["AAPL", "Apple Inc.", "nasdaq", 3e12, 320193], ["TGT", "TARGET CORP", "nyse", 6e10, 27419], ["BAC", "BANK OF AMERICA CORP /DE/", "nyse", 3e11, 70858],
    ["JNJ", "JOHNSON & JOHNSON", "nyse", 4e11, 200406], ["AMZN", "AMAZON COM INC", "nasdaq", 2e12, 1018724], ["COF", "CAPITAL ONE FINANCIAL CORP", "nyse", 7e10, 927628],
    ["HD", "HOME DEPOT, INC.", "nyse", 3e11, 354950], ["GOOGL", "Alphabet Inc.", "nasdaq", 2e12, 1652044, ["GOOG"]], ["MMM", "3M CO", "nyse", 6e10, 66740],
    ["TSLA", "Tesla, Inc.", "nasdaq", 9e11, 1318605], ["HSBC", "HSBC Holdings plc", "nyse", 2e10, 1089113], ["HSBA.L", "HSBC Holdings plc", "lse", 2e10]];
  const ns = namers(SEC), nm = (t: string) => named(t, ns).map((x) => x.t);
  it("matches the company, not ordinary words", () => {
    expect(nm("Justice Department Sues Apple for Monopolizing Smartphone Markets")).toEqual(["AAPL"]);
    expect(nm("Target Corp. sued by FTC")).toEqual(["TGT"]);
    expect(nm("Retailers target holiday shoppers")).toEqual([]);
    expect(nm("Bank of America fined over overdraft fees")).toEqual(["BAC"]);
    expect(nm("Bank robber sentenced across America")).toEqual([]);
    expect(nm("Johnson County man indicted")).toEqual([]);
    expect(nm("Johnson & Johnson settles talc claims")).toEqual(["JNJ"]);
    expect(nm("Booking.com hit by data breach")).toEqual([]);
    expect(nm("Capital One to buy Discover")).toEqual(["COF"]);
    expect(nm("Home Depot recalls ladders")).toEqual(["HD"]);
    expect(nm("Google faces EU antitrust fine")).toEqual(["GOOGL"]);
    expect(nm("3M to pay $6 billion over earplugs")).toEqual(["MMM"]);
    expect(nm("HSBC settles money laundering claims")).toEqual(["HSBC"]);           // listed twice: once, the US listing
    expect(nm("Meta, Alphabet and Amazon fined by EU").sort()).toEqual(["AMZN", "GOOGL"]);
  });
  it("the Justice Department: only a company that is the subject", () => {
    const t = (title: string) => named(title, ns).filter((n) => subject(title, n)).map((n) => n.t);
    expect(t("Tesla Agrees to Pay $5 Million to Resolve Claims")).toEqual(["TSLA"]);
    expect(t("Former Tesla employee pleads guilty to stealing trade secrets")).toEqual([]);
    expect(t("Man charged with defrauding Apple of $10 million")).toEqual([]);
  });
});

describe("whose news a headline is", () => {
  const ns = namers(UNI);
  const nm = (t: string, n = ns) => named(t, n).map((x) => x.t);
  it("finds companies by their distinctive name (any case) or ticker; ordinary words need Inc./Corp.", () => {
    expect(nm("Nvidia faces DOJ antitrust probe")).toEqual(["NVDA"]);
    expect(nm("Retailers target holiday shoppers")).toEqual([]);
    expect(nm("Target Corp. sued by FTC")).toEqual(["TGT"]);
    expect(nm("Barclays (LSE:BARC) restates results")).toEqual(["BARC.L"]);
    expect(nm("Barclays CEO steps down")).toEqual(["BARC.L"]);
    expect(nm("Nvidia, Target Corp, Bigex and Barclays fall as market slides")).toEqual([]);   // four companies: market news
  });
  it("drops law firms' investor-alert ads", () => {
    for (const t of ["SHAREHOLDER ALERT: Rosen Law Firm investigates Nvidia", "NVDA INVESTOR NOTICE: class action filed; lead plaintiff deadline April 3",
      "Pomerantz Law Firm Announces the Filing of a Class Action Against Target", "NVDA Investors Have Opportunity to Lead Securities Fraud Lawsuit",
      "Lost Money on Nvidia? Join Class Action", "Kuehn Law Encourages Investors of Nvidia to Contact the Firm"]) expect(lawAd(t)).toBe(true);
    for (const t of ["Nvidia sued by FTC over chip deal", "Boeing misses FAA deadline to fix quality", "Judge sets deadline for Boeing plea"]) expect(lawAd(t)).toBe(false);
  });
  it("one story from many sites is taken once; a probe, a fine and a lawsuit are one kind; filings stay when the list is full", () => {
    const m = loadMarket(fakeEnv(() => undefined).env);
    const h = (id: string, title: string, topic: string): MAlert => ({ id, at: T0, pub: T0, ticker: "NVDA", src: "news", topic, tier: "notable", title: `NVDA: ${title}`, body: "x" });
    deliver(m, [h("y:1:NVDA", "China opens antitrust probe into Nvidia", "investigation")], mcfg({ now: "all", since: 0 }), T0);
    deliver(m, [h("y:2:NVDA", "China opens antitrust probe into Nvidia", "investigation"),            // the same title, another link: dropped
      h("y:3:NVDA", "EU regulators fine Nvidia over chip bundling", "regulator")], mcfg({ now: "all", since: 0 }), T0 + 60000);
    expect(m.alerts.map((a) => [a.id, !!a.silent])).toEqual([["y:3:NVDA", true], ["y:1:NVDA", false]]);   // a fine after a probe: the same kind, listed only
    const filing: MAlert = { id: "k:1", at: T0, ticker: "NVDA", src: "event", topic: "incident", tier: "notable", title: "NVDA: cyber incident (8-K)", body: "8-K" };
    deliver(m, [filing], mcfg({ now: "all", since: 0 }), T0 + 120000);
    deliver(m, Array.from({ length: 400 }, (_, i) => ({ ...h(`y:x${i}:ABC`, `Abc story number ${i}`, "deal"), ticker: "ABC" })), mcfg({ now: "all", since: 0 }), T0 + 180000);
    expect(m.alerts.length).toBe(300);
    expect(m.alerts.some((a) => a.id === "k:1")).toBe(true);                                       // a busy news day never pushes a filing out
  });
    it("headlines alert by topic; the same company and topic within 7 days is listed silently", async () => {
    const item = (t: string, g: string, at: number) => `<item><title><![CDATA[${t}]]></title><link>https://n/${g}</link><guid>${g}</guid><pubDate>${new Date(at).toUTCString()}</pubDate></item>`;
    let feed = `<rss><channel>${item("Nvidia faces DOJ criminal probe", "g1", T0 - HOUR)}${item("Is Nvidia a buy? Analysts say yes", "g2", T0 - HOUR)}${item("SHAREHOLDER ALERT: Rosen Law Firm investigates Nvidia", "g3", T0)}</channel></rss>`;
    const f = fakeEnv(any((u) => (u.startsWith(YNEWS) ? { status: 200, text: feed } : undefined), none));
    setup(f, mcfg({ headlines: true, sec: "", markets: ["nasdaq"] }));
    await checkMarket(f.env, { sha: null, rows: null });
    expect(loadMarket(f.env).alerts.map((a) => a.title)).toEqual(["NVDA: Nvidia faces DOJ criminal probe"]);
    expect(f.notes.map((n) => n.title)).toEqual(["NVDA: Nvidia faces DOJ criminal probe"]);
    feed = `<rss>${item("Nvidia probe widens to Europe", "g4", T0)}</rss>`;
    f.advance(HOUR);
    await checkMarket(f.env, { sha: null, rows: null });
    const m = loadMarket(f.env);
    expect(m.alerts[0]).toMatchObject({ title: "NVDA: Nvidia probe widens to Europe", silent: true });
    expect(f.notes.length).toBe(1);
  });
  it("reads RSS dates itself, named zones too", () => {
    expect(rfcDate("Tue, 10 Mar 2026 15:00:00 +0000")).toBe(T0);
    expect(rfcDate("Tue, 10 Mar 2026 10:00:00 -0500")).toBe(T0);
    expect(rfcDate("Tue, 10 Mar 2026 11:00:00 EDT")).toBe(T0);
    expect(rfcDate("Tue, 10 Mar 2026 15:00 GMT")).toBe(T0);
    expect(rfcDate("nonsense")).toBe(0);
  });
  it("reads RSS without an XML parser", () => {
    expect(parseRss(`<rss><item><title>A &amp; B&#39;s</title><link>https://x</link><pubDate>Tue, 10 Mar 2026 15:00:00 +0000</pubDate></item><item><title></title></item></rss>`))
      .toEqual([{ title: "A & B's", link: "https://x", guid: "https://x", pub: T0 }]);
  });
});

describe("telling the user calmly", () => {
  const a = (id: string, tier: MAlert["tier"], ticker = id.toUpperCase(), topic = "x"): MAlert => ({ id, at: T0, ticker, src: "event", topic, tier, title: `${ticker}: ${id}`, body: "b" });
  const blank = (): MState => ({ ...loadMarket(fakeEnv(none).env) });
  it("urgent right away, the rest in the day's summary", () => {
    const c = mcfg({ now: "urgent", summaryHour: 18, cap: 3 }), m = blank();
    expect(deliver(m, [a("u", "urgent"), a("n", "notable"), a("i", "info")], c, Date.UTC(2026, 2, 10, 9)).map((n) => n.title)).toEqual(["U: u"]);
    expect(m.pending.map((x) => x.id)).toEqual(["n"]);                       // info is listed only
    expect(deliver(m, [], c, Date.UTC(2026, 2, 10, 17))).toEqual([]);
    const sum = deliver(m, [], c, Date.UTC(2026, 2, 10, 18, 5));
    expect(sum.map((n) => n.title)).toEqual(["Market: 1 alert since the last summary"]);
    expect(deliver(m, [], c, Date.UTC(2026, 2, 10, 19))).toEqual([]);          // once a day
    expect(m.alerts.length).toBe(3);                                         // everything is listed
  });
  it("at most `cap` a day right away; quiet hours wait for the morning", () => {
    const c = mcfg({ now: "all", cap: 2, summaryHour: 20, quiet: [22, 7] }), m = blank();
    expect(deliver(m, [a("a", "urgent"), a("b", "urgent"), a("c", "urgent")], c, Date.UTC(2026, 2, 10, 9)).length).toBe(2);
    expect(m.pending.map((x) => x.id)).toEqual(["c"]);
    const night = Date.UTC(2026, 2, 10, 23);
    expect(inQuiet(night, c)).toBe(true);
    expect(deliver(m, [a("d", "urgent")], c, night)).toEqual([]);
    expect(m.held.map((x) => x.id)).toEqual(["d"]);
    const morning = deliver(m, [], c, Date.UTC(2026, 2, 11, 7, 10));
    expect(morning.map((n) => n.title)).toEqual(["1 market alert overnight"]);
    expect(m.held).toEqual([]);
    expect(inQuiet(Date.UTC(2026, 2, 10, 20), { ...c, tz: 180 })).toBe(true);   // 23:00 at UTC+3
  });
  it("a summary hour inside quiet hours moves to the morning; a louder item is never silenced by a quieter one", () => {
    const c = mcfg({ now: "urgent", summaryHour: 23, quiet: [22, 7], cap: 3 }), m = blank();
    expect(summaryAt(c)).toBe(7);
    expect(deliver(m, [a("n", "notable", "X", "probe")], c, Date.UTC(2026, 2, 10, 6)).map((n) => n.title)).toEqual([]);   // quiet: waits
    expect(deliver(m, [], c, Date.UTC(2026, 2, 10, 7, 30)).map((n) => n.title)).toEqual(["Market: 1 alert since the last summary"]);
    expect(deliver(m, [a("u", "urgent", "X", "probe")], c, Date.UTC(2026, 2, 10, 13)).map((n) => n.title)).toEqual(["X: u"]);   // louder: told
    expect(deliver(m, [a("n2", "notable", "X", "probe")], c, Date.UTC(2026, 2, 10, 14))).toEqual([]);
    expect(m.alerts[0]).toMatchObject({ id: "n2", silent: true });
  });
  it("one official's report with many trades is one alert", () => {
    const c = mcfg(), sc = scopeOf(c, { at: {}, list: [] }), d = day(T0);
    const rows = ["AAA", "BBB", "CCC", "DDD", "EEE"].map((t, i) => row(`r${i}`, d, { ticker: t, doc_url: "https://x/report.pdf", amount_range_label: i === 2 ? "$1,000,001 - $5,000,000" : "$50,001 - $100,000" }));
    const g = groupReports(marketOfficials(rows, c, sc, T0));
    expect(g.length).toBe(1);
    expect(g[0]).toMatchObject({ id: "og:https://x/report.pdf", title: "Rep. Jane Doe: 5 trades in one report", ticker: "CCC" });
    expect(g[0].ids?.length).toBe(5);
  });
  it("a merger closing is a deal, not a delisting", () => {
    const sc = scopeOf(mcfg(), { at: { us: 1 }, list: UNI });
    const idx = { total: 1, hits: [{ _id: "a:x.htm", _source: { adsh: "a", form: "8-K", ciks: ["27419"], items: ["2.01", "3.01", "5.01"] } }] };
    expect(eventItems(idx, mcfg(), sc, T0).map((x) => [x.topic, x.tier])).toEqual([["deal", "notable"]]);
  });
  it("is saved before anything is shown", async () => {
    const f = fakeEnv(any(efts({ [day(T0 - DAY)]: [{ adsh: "0006-26-000001", form: "8-K", ciks: [27419], items: ["1.03"] }] }), none));
    setup(f, mcfg({ insiders: false, cluster: false }));
    await checkMarket(f.env, { sha: null, rows: null });
    expect(f.notes.length).toBe(1);
    expect(f.savedAtNotify[0]?.alerts.map((x) => x.id)).toEqual(["k:0006-26-000001"]);
  });
  it("new settings start from their day; the list stays", async () => {
    const f = fakeEnv(any(efts({ [day(T0 - DAY)]: [{ adsh: "0007-26-000001", form: "8-K", ciks: [27419], items: ["1.03"] }] }), none));
    setup(f, mcfg({ insiders: false, cluster: false }));
    await checkMarket(f.env, { sha: null, rows: null });
    saveMarketConfig(f.env, mcfg({ insiders: false, cluster: false, since: T0 }));
    f.calls.length = 0; f.advance(HOUR);
    await checkMarket(f.env, { sha: null, rows: null });
    expect(f.calls.filter((u) => u.startsWith(EFTS) && !u.includes(day(T0)))).toEqual([]);   // nothing before the new settings' day is read again
    expect(loadMarket(f.env).alerts.length).toBe(1);
  });
});

describe("a run with the market part", () => {
  it("costs little when nothing is due: no SEC index twice a day, today's events every 2 hours, the DOJ every 6", async () => {
    const f = fakeEnv(none);
    setup(f, mcfg({ officials: false }));
    await checkMarket(f.env, { sha: null, rows: null });
    const first = f.calls.length;
    f.calls.length = 0; f.advance(30 * MIN);
    await checkMarket(f.env, { sha: null, rows: null });
    expect(f.calls).toEqual([]);                                            // nothing new is due 30 minutes later
    expect(first).toBeLessThanOrEqual(3 + 7 * 2);
    f.advance(2 * HOUR);
    await checkMarket(f.env, { sha: null, rows: null });
    expect(f.calls).toEqual([indexUrl("8-K", day(T0 + 2.5 * HOUR - 5 * HOUR), 0)]);
    f.advance(4 * HOUR);
    f.calls.length = 0;
    await checkMarket(f.env, { sha: null, rows: null });
    expect(f.calls).toContain(DOJ);
  });
  it("counts failed runs in a row per source (one is a blip, shown calmly) and forgets them after a good run", async () => {
    let down = true;
    const f = fakeEnv(any((u) => (u === DOJ ? (down ? { status: -1 } : { status: 200, text: "<rss></rss>" }) : undefined), none));
    setup(f, mcfg({ officials: false, sec: "" }));
    await checkMarket(f.env, { sha: null, rows: null });
    expect(loadMarket(f.env).status.fails?.justice).toBe(1);
    f.advance(7 * HOUR);
    await checkMarket(f.env, { sha: null, rows: null });
    expect(loadMarket(f.env).status.fails?.justice).toBe(2);
    down = false; f.advance(7 * HOUR);
    await checkMarket(f.env, { sha: null, rows: null });
    const st = loadMarket(f.env).status;
    expect(st.fails?.justice).toBeUndefined();
    expect(st.err.justice).toBeUndefined();
  });
  it("writes its memory only when it changed", async () => {
    const f = fakeEnv(none);
    setup(f, mcfg({ officials: false }));
    await checkMarket(f.env, { sha: null, rows: null });
    let writes = 0;
    const set = f.env.kv.set;
    f.env.kv.set = (k, v) => { if (k === "market") writes++; set(k, v); };
    f.advance(30 * MIN);
    await checkMarket(f.env, { sha: null, rows: null });
    expect(writes).toBe(1);                                                 // the run's time, once
  });
  it("'Check now' reads the officials from its own download, so the next run does not download again", async () => {
    const rows = [row("a", day(T0))];
    const f = fakeEnv(any((u) => (u === DATASET_VERSION ? { status: 200, text: JSON.stringify([{ sha: SHA1 }]) } : u === datasetAt(SHA1) ? { status: 200, text: JSON.stringify(rows) } : undefined), none));
    setup(f, mcfg({ sec: "" }));
    saveConfig(f.env, { enabled: true, tickers: ["AAPL"], names: {}, officials: true, insiders: false, news: false });
    await check(f.env, { market: false });
    expect(loadMarket(f.env).alerts.map((a) => a.id)).toEqual(["o:a"]);
    f.calls.length = 0; f.advance(30 * MIN);
    await check(f.env);
    expect(f.calls.filter((u) => u === datasetAt(SHA1))).toEqual([]);
  });
  it("reads at most 20 Form 4s a run", async () => {
    const D1 = day(T0 - DAY), docs: Doc[] = Array.from({ length: 45 }, (_, i) => ({ adsh: `0008-26-${String(i).padStart(6, "0")}`, form: "4", ciks: [i + 10, 1045810] }));
    const f = fakeEnv(any(efts({ [D1]: docs }), archive(Object.fromEntries(docs.map((d) => [d.adsh.replace(/-/g, ""), form4({ trades: [] })]))), none));
    setup(f, mcfg({ topics: [] }));
    await checkMarket(f.env, { sha: null, rows: null });
    f.calls.length = 0;
    await checkMarket(f.env, { sha: null, rows: null });
    expect(f.calls.filter((u) => u.includes("Archives")).length).toBe(F4_PER_RUN);
  });
  it("'Check now' makes no market request; off means no request at all", async () => {
    const f = fakeEnv(none);
    setup(f, mcfg());
    await check(f.env, { market: false });
    expect(f.calls).toEqual([]);
    saveMarketConfig(f.env, mcfg({ on: false }));
    await check(f.env);
    expect(f.calls).toEqual([]);
  });
});

describe("the markets' lists", () => {
  it("SEC list: Nasdaq / NYSE (NYSE American with it), the first ticker per company, the latest public float", () => {
    expect(["Nasdaq", "NYSE", "NYSE American", "NYSE MKT", "OTC", "CBOE"].map(exchangeOf)).toEqual(["nasdaq", "nyse", "nyse", "nyse", null, null]);
    expect(marketsOf(["amex", "nyse", "tase", "lse", "no way"])).toEqual(["nyse", "lse"]);   // old saved choices: NYSE American is NYSE, the old Tel Aviv one is gone
    const list = { fields: ["cik", "name", "ticker", "exchange"], data: [[1, "Alpha Inc", "ALPH", "Nasdaq"], [1, "Alpha Inc", "ALPHW", "Nasdaq"], [2, "Beta Corp", "BETA", "NYSE"],
      [3, "Gamma plc", "GAMA", "NYSE"], [4, "Otc Co", "OTCC", "OTC"]] };
    const frames = [{ data: [{ cik: 1, val: 5e9, end: "2025-06-30" }, { cik: 2, val: 1e9, end: "2025-03-31" }] }, { data: [{ cik: 1, val: 7e9, end: "2025-12-31" }] }];
    expect(usList(list, frames, ["nasdaq", "nyse"])).toEqual([["ALPH", "Alpha Inc", "nasdaq", 7e9, 1, ["ALPHW"]], ["BETA", "Beta Corp", "nyse", 1e9, 2], ["GAMA", "Gamma plc", "nyse", 0, 3]]);
    expect(usList(list, frames, ["nyse"]).map((x) => x[0])).toEqual(["BETA", "GAMA"]);
    expect(floatQuarters(Date.UTC(2026, 10, 22))).toEqual(["CY2026Q3", "CY2026Q2", "CY2026Q1", "CY2025Q4", "CY2025Q3", "CY2025Q2", "CY2025Q1", "CY2024Q4"]);
    expect(floatQuarters(Date.UTC(2027, 0, 15))).toContain("CY2025Q2");       // in January, last June's float is not filed yet: the one before counts
  });
  it("an added market's list (Wikidata): Yahoo's symbols, the latest value per stock, in dollars", () => {
    const v = (x: string) => ({ value: x }), lse = exchangeById("lse")!, hk = exchangeById("hkex")!;
    const rows = [{ t: v("BARC"), name: v("Barclays"), cap: v("20000000000"), unit: v("http://www.wikidata.org/entity/Q25224"), date: v("2022-11-15T00:00:00Z") },
      { t: v("BARC"), name: v("Barclays"), cap: v("40000000000"), unit: v("http://www.wikidata.org/entity/Q25224"), date: v("2025-01-01T00:00:00Z") },
      { t: v("BT.A"), name: v("BT Group"), cap: v("10000000000"), unit: v("http://www.wikidata.org/entity/Q4917"), date: v("2024-01-01T00:00:00Z") },
      { t: v("XYZ"), name: v("No Value plc") }, { t: v("bad ticker!") }];
    expect(exchangeList(rows, lse, { GBP: 1.25 })).toEqual([["BARC.L", "Barclays", "lse", 5e10], ["BT-A.L", "BT Group", "lse", 1e10], ["XYZ.L", "No Value plc", "lse", 0]]);
    expect(yahooSymbol("700", hk)).toBe("0700.HK");
    // a company also listed in New York counts once, with its US listing
    const sc = scopeOf(mcfg(), { at: { us: 1, lse: 1 }, list: [["TSLA", "Tesla, Inc.", "nasdaq", 9e11, 1318605], ["0R0X.L", "Tesla", "lse", 0], ["BARC.L", "Barclays PLC", "lse", 0]] });
    expect([...sc.byTicker.keys()]).toEqual(["TSLA", "BARC-L"]);
    expect(EXCHANGES.every((x) => /^[a-z]{2,8}$/.test(x.id) && x.id !== "tase")).toBe(true);
  });
  it("Yahoo's visitor cookie, whatever the header's case or shape", () => {
    expect(setCookieOf({ "set-cookie": "A3=d=AQAB; Expires=Sat, 22 Nov 2027 10:00:00 GMT; Path=/; Domain=.yahoo.com, B=x; Path=/" })).toBe("A3=d=AQAB; B=x");
    expect(setCookieOf({ "Set-Cookie": ["A1=1; Path=/", "A3=3; Secure"] } as unknown as Record<string, string>)).toBe("A1=1; A3=3");
    expect(setCookieOf({ "content-type": "text/html" })).toBe("");
  });
});

describe("the stored stock lists", () => {
  it("are kept as plain lines: the same rows back, much smaller in Android's store, and an older JSON list still reads", async () => {
    const { decodeUniverse, encodeUniverse, loadUniverse, saveUniverse } = await import("./market");
    const list: Listed[] = Array.from({ length: 6000 }, (_, i) => [`T${i}`, `Company ${i} Holdings Inc.`, "nasdaq", 1e9 + i * 1234567,
      ...(i % 3 ? [320193 + i] : i % 50 === 0 ? [undefined] : []), ...(i % 50 === 0 ? [[`T${i}.B`, `T${i}.C`]] : [])] as Listed);
    list.push(["ODD", "Tab\there\nnewline", "nyse", 0]);
    const u = { at: { us: 5 }, list };
    const back = decodeUniverse(encodeUniverse(u));
    expect(back.list.slice(0, -1)).toEqual(list.slice(0, -1).map((x) => [x[0], x[1], x[2], Math.round(x[3]), ...x.slice(4)]));
    expect(back.list.at(-1)).toEqual(["ODD", "Tab here newline", "nyse", 0]);
    expect(back.at).toEqual({ us: 5 });
    // Android stores a string in XML: a quote takes 6 characters there
    const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").length;
    expect(xml(encodeUniverse(u))).toBeLessThan(xml(JSON.stringify(u)) * 0.65);         // about 40% smaller
    // a list saved as JSON by the build before reads the same, and the next save writes lines
    const kv = new Map<string, string>([["universe", JSON.stringify({ at: { us: 1 }, list: list.slice(0, 2) })]]);
    const env = { kv: { get: (k: string) => kv.get(k) ?? null, set: (k: string, v: string) => void kv.set(k, v) }, now: () => 9 } as unknown as Env;
    expect(loadUniverse(env).list).toEqual(JSON.parse(JSON.stringify(list.slice(0, 2))));
    saveUniverse(env, "lse", [["VOD.L", "Vodafone", "lse", 2e10]]);
    expect(kv.get("universe")!.startsWith("U2\n")).toBe(true);
    expect(loadUniverse(env).list.map((x) => x[0])).toEqual(["T0", "T1", "VOD.L"]);
  });
});
