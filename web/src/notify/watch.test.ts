import { describe, expect, it } from "vitest";
import { DATASET, DATASET_VERSION, KEEP_SEEN, about, check, ingestInsiders, loadState, majorWhy, noteId, notesFor, saveConfig, sideOf, thousands,
  type Alert, type Config, type Env, type Note } from "./watch";

const T0 = Date.UTC(2026, 2, 10, 15);                   // a fixed day: nothing here reads the clock
const DAY = 86400000;
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

type Route = (url: string, headers: Record<string, string>) => { status: number; text?: string; headers?: Record<string, string> } | undefined;
function fakeEnv(route: Route, start = T0) {
  const kv = new Map<string, string>(), notes: Note[] = [], calls: string[] = [];
  let now = start;
  const env: Env = {
    async get(url, headers = {}) {
      calls.push(url);
      const r = route(url, headers);
      if (!r) throw new Error(`no route for ${url}`);
      return { status: r.status, text: r.text ?? "", header: (n) => r.headers?.[n.toLowerCase()] ?? null };
    },
    kv: { get: (k) => kv.get(k) ?? null, set: (k, v) => void kv.set(k, v) },
    notify: (n) => void notes.push(...n),
    now: () => now,
  };
  return { env, kv, notes, calls, advance: (ms: number) => { now += ms; } };
}
const cfg = (over: Partial<Config> = {}): Config => ({ enabled: true, tickers: ["NVDA"], names: { NVDA: "NVIDIA Corporation" }, officials: true, insiders: false, news: false, ...over });
const row = (id: string, filed: string, ticker = "NVDA", tx = "Purchase") => ({ id, source_id: "house_clerk", transaction_date: filed, filing_date: filed, ticker,
  asset_type: "ST", transaction_type: tx, amount_range_label: "$1,001 - $15,000", filer_name: "Jane Doe", owner: "SP", doc_url: `https://x/${id}.pdf` });

describe("officials (one dataset, cheap when unchanged)", () => {
  it("alerts only on reports filed after the stock joined the watch, once each", async () => {
    let rows = [row("old", day(T0 - 5 * DAY)), row("other", day(T0), "AAPL")];
    let etag = "v1";
    const f = fakeEnv((url, h) => url === DATASET ? (h["If-None-Match"] === etag ? { status: 304 } : { status: 200, text: JSON.stringify(rows), headers: { etag } }) : undefined);
    saveConfig(f.env, cfg());
    await check(f.env);
    expect(f.notes).toEqual([]);                                             // existing reports are taken in silently
    f.advance(DAY);
    await check(f.env);                                                      // unchanged: a 304, nothing parsed
    expect(f.calls.length).toBe(2);
    rows = [...rows, row("new", day(T0 + DAY)), row("ancient", "2025-01-02")];
    etag = "v2";
    f.advance(DAY);
    const r = await check(f.env);
    expect(r.alerts).toBe(1);
    expect(f.notes.map((n) => n.title)).toEqual(["NVDA: Rep. Jane Doe bought"]);
    expect(f.notes[0].body).toContain("spouse's account");
    await check(f.env);
    expect(f.notes.length).toBe(1);                                          // never twice
  });
  it("without ETag headers it asks GitHub for the file's version instead of downloading it", async () => {
    const rows = [row("a", day(T0))];
    let sha = "s1";
    const f = fakeEnv((url) => url === DATASET ? { status: 200, text: JSON.stringify(rows) } : url === DATASET_VERSION ? { status: 200, text: JSON.stringify([{ sha }]) } : undefined);
    saveConfig(f.env, cfg());
    await check(f.env);
    f.calls.length = 0;
    await check(f.env);
    expect(f.calls).toEqual([DATASET_VERSION]);                             // a few KB, not the dataset
    sha = "s2";
    await check(f.env);
    expect(f.calls.filter((u) => u === DATASET).length).toBe(1);
  });
  it("a failed download is retried and nothing is marked as seen", async () => {
    let up = false;
    const f = fakeEnv((url) => url === DATASET ? (up ? { status: 200, text: JSON.stringify([row("n", day(T0 + DAY))]), headers: { etag: "e" } } : { status: 503 }) : undefined);
    saveConfig(f.env, cfg());
    const r1 = await check(f.env);
    expect(r1.err.officials).toMatch(/503/);
    up = true;
    f.advance(DAY);
    const r2 = await check(f.env);
    expect(r2.err.officials).toBeUndefined();
    expect(f.notes.length).toBe(1);                                          // filed after the watch began: it alerts
  });
});

const yTx = (name: string, text: string, date: string, shares = 1000, value = 150000) =>
  ({ filerName: name, filerRelation: "Chief Executive Officer", transactionText: text, startDate: { fmt: date }, shares: { raw: shares }, value: { raw: value } });

describe("company insiders", () => {
  function yahoo(txs: () => unknown[], cookie: string | null = "A3=x; Path=/") {
    return fakeEnv((url) => {
      if (url === "https://fc.yahoo.com/") return { status: 404, headers: (cookie ? { "set-cookie": cookie } : {}) as Record<string, string> };
      if (url.includes("getcrumb")) return { status: 200, text: "crumb1" };
      if (url.includes("quoteSummary")) return { status: 200, text: JSON.stringify({ quoteSummary: { result: [{ insiderTransactions: { transactions: txs() } }] } }) };
      return undefined;
    });
  }
  it("alerts on new open-market buys and sells only, after the first look", async () => {
    let txs: unknown[] = [yTx("JANE ROE", "Sale at price 120.00 per share.", day(T0 - 2 * DAY))];
    const f = yahoo(() => txs);
    saveConfig(f.env, cfg({ officials: false, insiders: true }));
    await check(f.env);
    expect(f.notes).toEqual([]);
    txs = [...txs, yTx("JANE ROE", "Sale at price 125.00 per share.", day(T0)), yTx("JOHN DOE", "Stock Award(Grant) at price 0.00 per share.", day(T0)),
      yTx("OLD SELLER", "Sale at price 90.00 per share.", day(T0 - 60 * DAY))];
    f.advance(3600000);
    await check(f.env);
    expect(f.notes.map((n) => n.title)).toEqual(["NVDA: Chief Executive Officer Jane Roe sold 1,000 shares"]);
    expect(f.notes[0].body).toContain("$150K");
  });
  it("when this engine shows no cookies, the app reads insiders and hands them over", async () => {
    const f = yahoo(() => [], null);
    saveConfig(f.env, cfg({ officials: false, insiders: true }));
    const r = await check(f.env);
    expect(r.insidersInApp).toBe(true);
    f.calls.length = 0;
    await check(f.env);
    expect(f.calls).toEqual([]);                                             // no knocking every run (it tries again a day later)
    expect(ingestInsiders(f.env, "NVDA", [yTx("A", "Purchase at price 1.00 per share.", day(T0))] as never[])).toBe(0);   // first look: silent
    expect(ingestInsiders(f.env, "NVDA", [yTx("A", "Purchase at price 1.00 per share.", day(T0)), yTx("B", "Purchase at price 2.00 per share.", day(T0))] as never[])).toBe(1);
    expect(f.notes[0].title).toContain("bought");
    expect(ingestInsiders(f.env, "AAPL", [yTx("C", "Sale", day(T0))] as never[])).toBe(0);         // not watched
  });
  it("reads buy and sell words", () => {
    expect(sideOf("Sale at price 120.00 per share.")).toBe("sold");
    expect(sideOf("Purchase at price 3.10 per share.")).toBe("bought");
    expect(sideOf("Stock Award(Grant) at price 0.00 per share.")).toBeNull();
    expect(sideOf("Conversion of Exercise of derivative security")).toBeNull();
    expect(thousands(1234567)).toBe("1,234,567");
  });
});

describe("major news", () => {
  it("tells what a holder must know from ordinary chatter", () => {
    expect(majorWhy("DOJ opens antitrust investigation into Nvidia")).toBe("investigation");
    expect(majorWhy("SEC charges former executives with fraud")).toBe("investigation");
    expect(majorWhy("Nvidia agrees to buy Run:ai for $700 million")).toBe("deal");
    expect(majorWhy("Acme CEO steps down after board review")).toBe("leadership");
    expect(majorWhy("Acme cuts full-year guidance on weak demand")).toBe("outlook");
    expect(majorWhy("US widens export curbs on AI chips to China")).toBe("trade rules");
    expect(majorWhy("Acme files for Chapter 11 bankruptcy protection")).toBe("solvency");
    expect(majorWhy("Nvidia stock rises 2% ahead of earnings")).toBeNull();
    expect(majorWhy("Should you buy Nvidia stock before earnings?")).toBeNull();
    expect(majorWhy("Analyst raises price target on Nvidia")).toBeNull();
  });
  it("only headlines about this stock", () => {
    expect(about({ title: "Nvidia faces probe", relatedTickers: [] }, "NVDA", "NVIDIA Corporation")).toBe(true);
    expect(about({ title: "Chip stocks probe lows", relatedTickers: ["NVDA", "AMD", "INTC", "TSM"] }, "NVDA", "NVIDIA Corporation")).toBe(false);
    expect(about({ title: "Regulators probe chipmakers", relatedTickers: ["NVDA"] }, "NVDA", "NVIDIA Corporation")).toBe(true);
  });
  it("alerts once for a new major headline, never for old or ordinary ones", async () => {
    let news = [{ uuid: "1", title: "Nvidia shares climb", link: "https://n/1", providerPublishTime: (T0 - DAY) / 1000, relatedTickers: ["NVDA"] }];
    const f = fakeEnv((url) => url.includes("/v1/finance/search") ? { status: 200, text: JSON.stringify({ news }) } : undefined);
    saveConfig(f.env, cfg({ officials: false, news: true }));
    await check(f.env);
    news = [...news,
      { uuid: "2", title: "DOJ opens investigation into Nvidia", link: "https://n/2", providerPublishTime: T0 / 1000, relatedTickers: ["NVDA"] },
      { uuid: "3", title: "Nvidia stock: should you buy?", link: "https://n/3", providerPublishTime: T0 / 1000, relatedTickers: ["NVDA"] },
      { uuid: "4", title: "Nvidia sued in old case", link: "https://n/4", providerPublishTime: (T0 - 10 * DAY) / 1000, relatedTickers: ["NVDA"] }];
    f.advance(3600000);
    await check(f.env);
    expect(f.notes.map((n) => n.title)).toEqual(["NVDA: DOJ opens investigation into Nvidia"]);
    expect(f.notes[0].body).toContain("investigation");
    await check(f.env);
    expect(f.notes.length).toBe(1);
  });
});

describe("a run", () => {
  it("does nothing at all when notifications are off", async () => {
    const f = fakeEnv(() => undefined);
    saveConfig(f.env, cfg({ enabled: false }));
    expect((await check(f.env)).alerts).toBe(0);
    expect(f.calls).toEqual([]);
  });
  it("reads a few stocks per run, in turn, and every stock comes up", async () => {
    const tickers = ["A", "B", "C", "D", "E"];
    const f = fakeEnv((url) => url.includes("/v1/finance/search") ? { status: 200, text: JSON.stringify({ news: [] }) } : undefined);
    saveConfig(f.env, cfg({ tickers, names: {}, officials: false, news: true }));
    const asked: string[] = [];
    for (let k = 0; k < 3; k++) {
      f.calls.length = 0;
      await check(f.env, { perRun: 2 });
      asked.push(...f.calls.map((u) => new URL(u).searchParams.get("q")!));
    }
    expect(asked).toEqual(["A", "B", "C", "D", "E", "A"]);
  });
  it("stops starting new stocks when its time is up, and the next run continues there", async () => {
    const f = fakeEnv((url) => { f.advance(15000); return url.includes("search") ? { status: 200, text: "{}" } : undefined; });
    saveConfig(f.env, cfg({ tickers: ["A", "B", "C"], names: {}, officials: false, news: true }));
    await check(f.env, { budgetMs: 20000 });
    expect(f.calls.length).toBe(2);
    expect(loadState(f.env).cursor).toBe(2);
  });
  it("one failing source does not stop the others", async () => {
    const f = fakeEnv((url) => url === DATASET ? { status: 500 } : url.includes("search") ? { status: 200, text: JSON.stringify({ news: [] }) } : undefined);
    saveConfig(f.env, cfg({ news: true }));
    const r = await check(f.env);
    expect(r.err.officials).toMatch(/500/);
    expect(r.ok.news).toBe(T0);
  });
  it("forgets seen items after 60 days (older reports never alert anyway)", async () => {
    const f = fakeEnv((url) => url === DATASET ? { status: 200, text: JSON.stringify([row("x", day(T0))]), headers: { etag: "e" } } : undefined);
    saveConfig(f.env, cfg());
    await check(f.env);
    expect(Object.keys(loadState(f.env).seen)).toEqual(["o:x"]);
    f.advance(KEEP_SEEN + DAY);
    await check(f.env);
    expect(loadState(f.env).seen).toEqual({});
  });
  it("many alerts at once become one summary notification; each is still listed", () => {
    const a = (i: number, t = "NVDA"): Alert => ({ id: `x${i}`, at: T0, ticker: t, kind: "news", title: `t${i}`, body: "" });
    expect(notesFor([a(1), a(2)]).length).toBe(2);
    const n = notesFor([a(1), a(2), a(3, "AAPL"), a(4)]);
    expect(n.length).toBe(1);
    expect(n[0].title).toBe("4 new alerts for your stocks");
    expect(n[0].body).toContain("NVDA 3, AAPL 1");
    expect(noteId("a")).toBe(noteId("a"));
    expect(noteId("a")).toBeGreaterThan(0);
    expect(noteId("a")).toBeLessThan(2 ** 31);
  });
});
