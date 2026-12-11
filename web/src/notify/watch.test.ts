import { describe, expect, it } from "vitest";
import { MIN_GAP_MS, YRSS, channelFor, flushNotes, inQuiet, toYTx, queueNotes, quietNews, sameStory, DATASET, DATASET_VERSION, KEEP_SEEN, LEASE_MS, MAIN_EVERY, about, check, datasetAt, ingestInsiders, insidersFailed, loadState, majorWhy, nameWords, noteId,
  normTicker, officialItems, saveConfig, sideOf, stockLike, thousands, type Alert, type Config, type Env, type Note, type State } from "./watch";

const T0 = Date.UTC(2026, 2, 10, 15);                   // a fixed day: nothing here reads the clock
const DAY = 86400000, MIN = 60000, HOUR = 3600000;
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const SHA1 = "1".repeat(40), SHA2 = "2".repeat(40);

type Route = (url: string) => { status: number; text?: string } | undefined;
function fakeEnv(route: Route, start = T0) {
  const kv = new Map<string, string>(), notes: Note[] = [], calls: string[] = [], savedAtNotify: (State | null)[] = [];
  let now = start;
  const env: Env = {
    async get(url) {
      calls.push(url);
      const r = route(url);
      if (!r) throw new Error(`no route for ${url}`);
      return { status: r.status, text: r.text ?? "" };
    },
    kv: { get: (k) => kv.get(k) ?? null, set: (k, v) => void kv.set(k, v) },
    notify: (n) => { savedAtNotify.push(JSON.parse(kv.get("state") ?? "null")); notes.push(...n); },
    now: () => now,
  };
  return { env, kv, notes, calls, savedAtNotify, advance: (ms: number) => { now += ms; } };
}
const cfg = (over: Partial<Config> = {}): Config => ({ enabled: true, tickers: ["NVDA"], names: { NVDA: "NVIDIA Corporation" }, officials: true, insiders: false, news: false, ...over });
const row = (id: string, filed: string, over: Record<string, unknown> = {}) => ({ id, source_id: "house_clerk", transaction_date: filed, filing_date: filed, ticker: "NVDA",
  asset_type: "ST", asset_name: "NVIDIA Corp", transaction_type: "Purchase", amount_range_label: "$1,001 - $15,000", filer_name: "Jane Doe", owner: "SP",
  doc_url: `https://x/${id}.pdf`, ...over });
/** GitHub: the commits API names the version; the file is served by commit (and from main). */
function github(g: { sha: string; rows: unknown[]; api?: boolean; file?: boolean }) {
  return (url: string) => {
    if (url === DATASET_VERSION) return g.api === false ? { status: -1 } : { status: 200, text: JSON.stringify([{ sha: g.sha }]) };
    if (url === datasetAt(g.sha) || url === DATASET) return g.file === false ? { status: -1 } : { status: 200, text: JSON.stringify(g.rows) };
    return undefined;
  };
}

describe("officials (one dataset, read only when it changed)", () => {
  it("first look silent; unchanged costs one small request; a new report alerts once, by commit", async () => {
    const g = { sha: SHA1, rows: [row("old", day(T0 - 5 * DAY)), row("other", day(T0), { ticker: "AAPL" })] as unknown[] };
    const f = fakeEnv(github(g));
    saveConfig(f.env, cfg());
    await check(f.env);
    expect(f.notes).toEqual([]);
    expect(f.calls).toEqual([DATASET_VERSION, datasetAt(SHA1)]);
    f.calls.length = 0;
    f.advance(DAY);
    await check(f.env);
    expect(f.calls).toEqual([DATASET_VERSION]);                               // unchanged: nothing downloaded
    g.rows = [...g.rows, row("new", day(T0 + DAY)), row("ancient", "2025-01-02")];
    g.sha = SHA2;
    f.advance(DAY);
    const r = await check(f.env);
    expect(r.alerts).toBe(1);
    expect(f.notes.map((n) => n.title)).toEqual(["NVDA: Rep. Jane Doe bought"]);
    expect(f.notes[0].body).toContain("spouse's account");
    expect(loadState(f.env).seen["o:ancient"]).toBeUndefined();               // outside its window: never stored
    await check(f.env);
    expect(f.notes.length).toBe(1);                                          // never twice
  });
  it("keeps the version only after a good read; a failed download is retried", async () => {
    const g = { sha: SHA1, rows: [] as unknown[], file: false };
    const f = fakeEnv(github(g));
    saveConfig(f.env, cfg());
    const r1 = await check(f.env);
    expect(r1.err.officials).toMatch(/refused/);
    expect(r1.ok.officials).toBeUndefined();
    expect(loadState(f.env).sha).toBeUndefined();
    g.file = true;
    f.advance(30 * MIN);
    const r2 = await check(f.env);
    expect(r2.err.officials).toBeUndefined();
    expect(r2.ok.officials).toBe(T0 + 30 * MIN);
    expect(loadState(f.env).sha).toBe(SHA1);
  });
  it("when GitHub's API fails, downloads from main at most every 12 hours", async () => {
    const g = { sha: SHA1, rows: [row("a", day(T0))] as unknown[], api: false };
    const f = fakeEnv(github(g));
    saveConfig(f.env, cfg());
    expect((await check(f.env)).ok.officials).toBe(T0);
    expect(f.calls.filter((u) => u === DATASET).length).toBe(1);
    f.advance(30 * MIN);
    const r = await check(f.env);
    expect(f.calls.filter((u) => u === DATASET).length).toBe(1);             // not again within 12 h
    expect(r.err.officials).toMatch(/12 hours/);
    f.advance(MAIN_EVERY);
    await check(f.env);
    expect(f.calls.filter((u) => u === DATASET).length).toBe(2);
  });
  it("a stock added later: reports dated after the day it joined alert even at its first look", async () => {
    const g = { sha: SHA1, rows: [row("n1", day(T0))] as unknown[] };
    const f = fakeEnv(github(g));
    saveConfig(f.env, cfg());
    await check(f.env);
    saveConfig(f.env, cfg({ tickers: ["NVDA", "AMD"] }));                   // AMD joins today
    g.rows = [...g.rows, row("amd-before", day(T0 - 2 * DAY), { ticker: "AMD" }), row("amd-after", day(T0 + 2 * DAY), { ticker: "AMD" })];
    g.sha = SHA2;
    f.advance(3 * DAY);
    await check(f.env);
    expect(f.notes.map((n) => n.title)).toEqual(["AMD: Rep. Jane Doe bought"]);
    expect(f.notes[0].body).toContain(day(T0 + 2 * DAY));
  });
  it("after the first look, a report listed late alerts (4 days' grace); older ones do not", async () => {
    const g = { sha: SHA1, rows: [] as unknown[] };
    const f = fakeEnv(github(g));
    saveConfig(f.env, cfg());
    await check(f.env);
    g.rows = [row("late", day(T0 - 3 * DAY)), row("too-old", day(T0 - 6 * DAY))];
    g.sha = SHA2;
    f.advance(DAY);
    await check(f.env);
    expect(f.notes.length).toBe(1);
    expect(f.notes[0].body).toContain(`reported ${day(T0 - 3 * DAY)}`);
  });
  it("reads the dataset as it is: untyped rows, share classes, whose account, the office", () => {
    expect(stockLike({ asset_type: null, asset_name: "NVIDIA Corporation - Common Stock" })).toBe(true);
    expect(stockLike({ asset_type: null, asset_name: "Goldman Sachs note linked to S&P 500" })).toBe(false);
    expect(stockLike({ asset_type: "", asset_name: "US Treasury Bill" })).toBe(false);
    expect(stockLike({ asset_type: "CS", asset_name: "Corporate bond" })).toBe(false);
    expect(normTicker("brk.b")).toBe("BRK-B");
    const m = officialItems([
      row("1", day(T0), { ticker: "BRK.B", asset_type: null, owner: "JT" }),
      row("2", day(T0), { ticker: "BRK/B", source_id: "oge_executive", office: "President", filer_name: "John Q Public", owner: "DC", transaction_type: "Sale (Partial)" }),
      row("3", day(T0), { ticker: "BRK-B", source_id: "senate_efd", owner: "Self", asset_name: "Perpetual hybrid notes", asset_type: null }),
    ], ["BRK-B"], T0).get("BRK-B")!;
    expect(m.map((x) => x.item.title)).toEqual(["BRK-B: Rep. Jane Doe bought", "BRK-B: John Q Public (President) sold (part)"]);
    expect(m[0].item.body).toContain("$1,001 - $15,000");                   // a range, as reported
    expect(m[0].item.body).toContain("joint account");
    expect(m[1].item.body).toContain("dependent child's account");
  });
});

const yTx = (name: string, text: string, date: string, rel = "Chief Executive Officer") =>
  ({ filerName: name, filerRelation: rel, transactionText: text, startDate: { fmt: date }, shares: { raw: 1000 }, value: { raw: 150000 } });

describe("company insiders (read by the app, handed over)", () => {
  it("a time none could be read shows as an error until one is read again", () => {
    const f = fakeEnv(() => undefined);
    saveConfig(f.env, cfg({ officials: false, insiders: true }));
    expect(insidersFailed(f.env, "HTTP 429")).toBe(true);
    expect(loadState(f.env).status.err.insiders).toBe("HTTP 429");
    ingestInsiders(f.env, "NVDA", toYTx([]));
    expect(loadState(f.env).status.err.insiders).toBeUndefined();
  });
  it("the app's own insider rows (local/insiders) alert: each keeps its date, shares and value", async () => {
    const f = fakeEnv(() => undefined);
    saveConfig(f.env, cfg({ officials: false, insiders: true }));
    expect(ingestInsiders(f.env, "NVDA", toYTx([]))).toBe(0);                 // first look
    f.advance(3 * HOUR);
    const rows = toYTx([{ kind: "buy", name: "JANE ROE", role: "Director", date: day(T0), shares: 2000, value: 300000 },
      { kind: "award", name: "JOHN DOE", date: day(T0) }]);
    expect(rows).toEqual([{ filerName: "JANE ROE", filerRelation: "Director", transactionText: "Purchase", startDate: { fmt: day(T0) },
      shares: { raw: 2000 }, value: { raw: 300000 } }]);
    expect(ingestInsiders(f.env, "NVDA", rows)).toBe(1);
    // read by the app in quiet hours, and only insiders are on: the next background check tells it once they end
    saveConfig(f.env, cfg({ officials: false, news: false, insiders: true, quiet: [22, 7], tz: 0 }));
    f.advance(Date.UTC(2026, 2, 10, 23) - f.env.now());
    expect(ingestInsiders(f.env, "NVDA", toYTx([{ kind: "sell", name: "JIM POE", date: day(T0), shares: 10, value: 1500 }]))).toBe(1);
    expect(flushNotes(f.env)).toBeNull();
    f.advance(8 * HOUR + 30 * MIN);                                          // 07:30
    await check(f.env);
    expect(f.notes.length).toBe(1);
  });
  it("what was queued just before quiet hours began is told when they end, not dropped as old", () => {
    const f = fakeEnv(() => undefined, Date.UTC(2026, 2, 10, 21, 59));
    saveConfig(f.env, cfg({ quiet: [22, 7], tz: 0 }));
    queueNotes(f.env, [{ id: 1, title: "NVDA: Jane Doe bought", body: "" }]);
    f.advance(2 * MIN);                                                      // the check ends at 22:01
    expect(flushNotes(f.env)).toBeNull();
    f.advance(9 * HOUR);                                                     // 07:01, 9 hours later
    expect(flushNotes(f.env)?.title).toBe("NVDA: Jane Doe bought");
  });
  it("first look silent, then new open-market buys and sells alert once", () => {
    const f = fakeEnv(() => undefined);
    saveConfig(f.env, cfg({ officials: false, insiders: true }));
    const first = [yTx("JANE ROE", "Sale at price 120.00 per share.", day(T0 - 2 * DAY))];
    expect(ingestInsiders(f.env, "nvda", first as never[])).toBe(0);
    f.advance(3 * 3600000);
    const next = [...first, yTx("JANE ROE", "Sale at price 125.00 per share.", day(T0)), yTx("JOHN DOE", "Stock Award(Grant) at price 0.00 per share.", day(T0)),
      yTx("BIG FUND LP", "Purchase at price 3.00 per share.", day(T0), "Beneficial Owner (10% or more)"), yTx("OLD SELLER", "Sale", day(T0 - 60 * DAY))];
    expect(ingestInsiders(f.env, "NVDA", next as never[])).toBe(2);
    expect(f.notes).toEqual([]);                                             // queued: the app asks for one notification after all its stocks
    flushNotes(f.env);
    // one notification, not two: the first and "+1 more"
    expect(f.notes.map((n) => n.title)).toEqual(["NVDA: Chief Executive Officer Jane Roe sold 1,000 shares · +1 more"]);
    expect(f.notes[0].body).toContain("NVDA: 10% owner Big Fund Lp bought 1,000 shares");
    expect(loadState(f.env).alerts.find((a) => a.title.includes("Jane Roe"))?.body).toContain("$150K");
    expect(ingestInsiders(f.env, "NVDA", next as never[])).toBe(0);
    const seen = Object.keys(loadState(f.env).seen);
    expect(seen.some((k) => k.includes("JOHN DOE") || k.includes("OLD SELLER"))).toBe(false);   // can never alert: not stored
    expect(ingestInsiders(f.env, "AAPL", [yTx("C", "Sale", day(T0))] as never[])).toBe(0);    // not watched
    expect(loadState(f.env).status.ok.insiders).toBe(T0 + 3 * 3600000);
  });
  it("reads buy and sell words", () => {
    expect(sideOf("Sale at price 120.00 per share.")).toBe("sold");
    expect(sideOf("Purchase at price 3.10 per share.")).toBe("bought");
    expect(sideOf("Stock Award(Grant) at price 0.00 per share.")).toBeNull();
    expect(sideOf("Conversion of Exercise of derivative security")).toBeNull();
    expect(thousands(1234567)).toBe("1,234,567");
  });
});

describe("two writers, one memory", () => {
  it("an ingest during a check: neither loses the other's work", async () => {
    let f!: ReturnType<typeof fakeEnv>;
    let news: unknown[] = [];
    f = fakeEnv((url) => {
      if (!url.includes("/v1/finance/search")) return undefined;
      // the app hands over insiders while the background check waits for this answer
      ingestInsiders(f.env, "NVDA", [yTx("JANE ROE", "Sale", day(T0)), ...(news.length ? [yTx("NEW ONE", "Purchase", day(T0))] : [])] as never[]);
      return { status: 200, text: JSON.stringify({ news }) };
    });
    saveConfig(f.env, cfg({ officials: false, insiders: true, news: true }));
    await check(f.env);
    f.advance(DAY);
    news = [{ uuid: "1", title: "DOJ opens investigation into Nvidia", link: "https://n/1", providerPublishTime: (T0 + DAY) / 1000 }];
    await check(f.env);
    const s = loadState(f.env);
    expect(s.seen["n:1"]).toBeDefined();
    expect(s.seen[`i:NVDA|NEW ONE|${day(T0)}|1000|Purchase`]).toBeDefined();
    expect(s.alerts.map((a) => a.kind).sort()).toEqual(["insider", "news"]);
    expect(s.status.ok.insiders).toBe(T0 + DAY);
    expect(f.notes.length).toBe(1);                                          // the check's one notification has both
  });
  it("an item another writer took in meanwhile is not notified again", async () => {
    const g = { sha: SHA1, rows: [] as unknown[] };
    let f!: ReturnType<typeof fakeEnv>;
    f = fakeEnv((url) => {
      const r = github(g)(url);
      if (url === datasetAt(SHA2)) {                                         // someone saves the same report while this check reads
        const s = JSON.parse(f.kv.get("state")!) as State;
        s.seen["o:x"] = T0;
        f.kv.set("state", JSON.stringify(s));
      }
      return r;
    });
    saveConfig(f.env, cfg());
    await check(f.env);
    g.rows = [row("x", day(T0 + DAY))];
    g.sha = SHA2;
    f.advance(DAY);
    await check(f.env);
    expect(f.notes).toEqual([]);
  });
  it("one check at a time: a fresh lease skips, a stale one does not", async () => {
    const f = fakeEnv(github({ sha: SHA1, rows: [] }));
    saveConfig(f.env, cfg());
    f.kv.set("lease", String(T0 - MIN));
    expect((await check(f.env)).busy).toBe(true);
    expect(f.calls).toEqual([]);
    f.kv.set("lease", String(T0 - LEASE_MS - 1));
    expect((await check(f.env)).busy).toBeUndefined();
    expect(f.calls.length).toBe(2);
    expect(f.kv.get("lease")).toBe("0");                                     // cleared at the end
  });
  it("the memory is saved before a notification is shown", async () => {
    const g = { sha: SHA1, rows: [] as unknown[] };
    const f = fakeEnv(github(g));
    saveConfig(f.env, cfg());
    await check(f.env);
    g.rows = [row("y", day(T0 + DAY))];
    g.sha = SHA2;
    f.advance(DAY);
    await check(f.env);
    expect(f.notes.length).toBe(1);
    expect(f.savedAtNotify[0]?.seen["o:y"]).toBe(T0 + DAY);
    expect(f.savedAtNotify[0]?.alerts.map((a) => a.id)).toEqual(["o:y"]);
  });
});

describe("major news", () => {
  it("tells what a holder must know from ordinary chatter", () => {
    expect(majorWhy("DOJ opens antitrust investigation into Nvidia")).toBe("investigation");
    expect(majorWhy("SEC charges former executives with fraud")).toBe("investigation");
    expect(majorWhy("Nvidia agrees to buy Run:ai for $700 million")).toBe("deal");
    expect(majorWhy("Acme signs merger agreement with Widget Co")).toBe("deal");
    expect(majorWhy("Acme CEO steps down after board review")).toBe("leadership");
    expect(majorWhy("Acme names new CEO")).toBe("leadership");
    for (const t of ["Nvidia reinstates Jensen Huang as CEO, stock rockets", "Nvidia board reinstates Jensen Huang as CEO in a unanimous vote",
      "Jensen Huang Is Back as Nvidia CEO", "Nvidia Reinstates Jensen Huang As CEO: ‘I Can’t Wait To Get Back To Work’", "Acme appoints Jane Roe as chief executive",
      "Acme CFO to leave at year end", "Acme ousts CEO", "Acme taps former Google executive as CFO", "Acme CEO exits abruptly", "Acme chair resigns"])
      expect(majorWhy(t)).toBe("leadership");
    for (const t of ["Micron's CEO says customers will keep their deals", "Nvidia CEO Jensen Huang returns to China for a visit", "Ex-CEO's new startup raises $50 million"])
      expect(majorWhy(t)).toBeNull();
    expect(majorWhy("Acme's auditor resigns")).toBe("accounting");
    expect(majorWhy("Acme cuts full-year guidance on weak demand")).toBe("outlook");
    expect(majorWhy("Acme warns of revenue decline next quarter")).toBe("outlook");
    expect(majorWhy("US widens export curbs on AI chips to China")).toBe("trade rules");
    expect(majorWhy("Acme files for Chapter 11 bankruptcy protection")).toBe("solvency");
    expect(majorWhy("EU fines Acme over app store rules")).toBe("legal");
    expect(majorWhy("Acme loses patent case against rival")).toBe("legal");
    expect(majorWhy("Acme hit with class action over data use")).toBe("lawsuit");
    expect(majorWhy("Acme to pay $1.2 billion to settle claims")).toBe("lawsuit");
    expect(majorWhy("Nvidia stock rises 2% ahead of earnings")).toBeNull();
    expect(majorWhy("Should you buy Nvidia stock before earnings?")).toBeNull();
    expect(majorWhy("Analysts raise price targets on Nvidia")).toBeNull();
    expect(majorWhy("Nvidia upgrades: 3 ratings changes")).toBeNull();
    expect(majorWhy("Acme sued by former employee")).toBeNull();               // an ordinary suit is not major
    expect(majorWhy("Merger Monday: what's moving")).toBeNull();
  });
  it("only headlines about this stock", () => {
    expect(about({ title: "Nvidia faces probe", relatedTickers: [] }, "NVDA", "NVIDIA Corporation")).toBe(true);
    expect(about({ title: "Chip stocks probe lows", relatedTickers: ["NVDA", "AMD", "INTC", "TSM"] }, "NVDA", "NVIDIA Corporation")).toBe(false);
    expect(about({ title: "Regulators probe chipmakers", relatedTickers: ["NVDA"] }, "NVDA", "NVIDIA Corporation")).toBe(true);
    expect(nameWords("General Motors Company")).toBe("general motors");
    expect(about({ title: "General Electric fined", relatedTickers: [] }, "GM", "General Motors Company")).toBe(false);
    expect(about({ title: "General Motors fined", relatedTickers: [] }, "GM", "General Motors Company")).toBe(true);
    expect(about({ title: "AT&T fined by FCC", relatedTickers: [] }, "T", "AT&T Inc.")).toBe(true);
    expect(about({ title: "Probe now widens", relatedTickers: [] }, "NOW", "ServiceNow, Inc.")).toBe(false);   // "now" is not NOW
    expect(about({ title: "NOW faces probe", relatedTickers: [] }, "NOW", "ServiceNow, Inc.")).toBe(true);
  });
  it("alerts once for a new major headline, never for old or ordinary ones", async () => {
    let news = [{ uuid: "1", title: "Nvidia shares climb", link: "https://n/1", providerPublishTime: (T0 - DAY) / 1000, relatedTickers: ["NVDA"] }];
    const f = fakeEnv((url) => url.includes("/v1/finance/search") ? { status: 200, text: JSON.stringify({ news }) } : undefined);
    saveConfig(f.env, cfg({ officials: false, news: true }));
    await check(f.env);
    news = [...news,
      { uuid: "2", title: "DOJ opens investigation into Nvidia", link: "https://n/2", providerPublishTime: T0 / 1000, relatedTickers: ["NVDA"] },
      { uuid: "3", title: "Nvidia stock: should you buy?", link: "https://n/3", providerPublishTime: T0 / 1000, relatedTickers: ["NVDA"] },
      { uuid: "4", title: "Nvidia hit with class action in old case", link: "https://n/4", providerPublishTime: (T0 - 10 * DAY) / 1000, relatedTickers: ["NVDA"] }];
    f.advance(3600000);
    await check(f.env);
    expect(f.notes.map((n) => n.title)).toEqual(["NVDA: DOJ opens investigation into Nvidia"]);
    expect(f.notes[0].body).toContain("investigation");
    expect(Object.keys(loadState(f.env).seen).filter((k) => k.startsWith("n:"))).toEqual(["n:2"]);   // ordinary and old headlines are not stored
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
  it("every run reads every stock's latest headlines (10 to a request) and 4 stocks' fuller news, in turn", async () => {
    const tickers = "ABCDEFGHIJKL".split("");
    const f = fakeEnv((url) => url.includes("/v1/finance/search") ? { status: 200, text: JSON.stringify({ news: [] }) }
      : url.startsWith(YRSS) ? { status: 200, text: "<rss></rss>" } : undefined);
    saveConfig(f.env, cfg({ tickers, names: {}, officials: false, news: true }));
    const asked: string[] = [], feeds: string[] = [];
    for (let k = 0; k < 2; k++) {
      f.calls.length = 0;
      await check(f.env);
      f.advance(MIN_GAP_MS);
      asked.push(...f.calls.filter((u) => u.includes("search")).map((u) => new URL(u).searchParams.get("q")!));
      feeds.push(...f.calls.filter((u) => u.startsWith(YRSS)).map((u) => new URL(u).searchParams.get("s")!));
    }
    expect(feeds).toEqual(["A,B,C,D,E,F,G,H,I,J", "K,L", "A,B,C,D,E,F,G,H,I,J", "K,L"]);   // all of them, every run
    expect(asked).toEqual([..."ABCD", ..."EFGH"]);
  });
  it("the CEO coming back is news (the 2026-11-23 Nvidia headlines)", async () => {
    const at = T0 + 3600000, rss = (title: string, g: string) => `<item><title>${title}</title><link>https://n/${g}</link><guid>${g}</guid><pubDate>${new Date(at).toUTCString()}</pubDate></item>`;
    let feed = "<rss></rss>";
    const f = fakeEnv((url) => url.includes("/v1/finance/search") ? { status: 200, text: JSON.stringify({ news: [] }) }
      : url.startsWith(YRSS) ? { status: 200, text: feed } : undefined);
    saveConfig(f.env, cfg({ officials: false, news: true }));
    await check(f.env);                                                        // the first look
    feed = `<rss>${rss("Nvidia reinstates Jensen Huang as CEO, stock rockets", "a")}${rss("Jensen Huang Is Back as Nvidia CEO", "b")}</rss>`;
    f.advance(3600000);
    await check(f.env);
    // one story, two headlines: told once; the second is listed as more on the same story
    expect(f.notes.map((n) => n.title)).toEqual(["NVDA: Nvidia reinstates Jensen Huang as CEO, stock rockets"]);
    expect(loadState(f.env).alerts.map((a) => [a.topic, a.note ?? ""])).toEqual([["leadership", ""], ["leadership", "More on this story"]]);
  });
  it("a second check within 8 minutes does nothing; insiders read on opening the app are one notification; old leftovers never show", async () => {
    const f = fakeEnv((url) => url.includes("/v1/finance/search") ? { status: 200, text: JSON.stringify({ news: [] }) }
      : url.startsWith(YRSS) ? { status: 200, text: "<rss></rss>" } : undefined);
    saveConfig(f.env, cfg({ tickers: ["NVDA", "AAPL", "MSFT"], names: {}, officials: false, insiders: true, news: true }));
    await check(f.env);
    f.calls.length = 0; f.advance(2 * MIN);
    await check(f.env);
    expect(f.calls).toEqual([]);                                             // the alarm's check and the backup: one check
    await check(f.env, { market: false });                                   // "Check now" always runs
    expect(f.calls.length).toBeGreaterThan(0);
    // the app reads three stocks' insiders when it opens: one notification for all, when it asks (the "flush" event)
    for (const t of ["NVDA", "AAPL", "MSFT"]) ingestInsiders(f.env, t, [] as never[]);
    f.advance(HOUR);
    for (const t of ["NVDA", "AAPL", "MSFT"]) ingestInsiders(f.env, t, [yTx("JANE ROE", "Sale", day(T0))] as never[]);
    expect(f.notes).toEqual([]);
    flushNotes(f.env);
    expect(f.notes.length).toBe(1);
    expect(f.notes[0].title).toMatch(/\+2 more$/);
    // a leftover from a run that died is shown by the next check, but never hours later
    queueNotes(f.env, [{ id: 7, title: "old", body: "" }]);
    f.advance(7 * HOUR);
    expect(flushNotes(f.env)).toBeNull();
    queueNotes(f.env, [{ id: 8, title: "x", body: "" }]);
    saveConfig(f.env, cfg({ enabled: false }));
    expect(flushNotes(f.env)).toBeNull();                                    // turned off: nothing queued shows up later
  });
  it("quiet hours hold every notification until they end, then tell it as one, even after a long night", () => {
    const f = fakeEnv(() => undefined, Date.UTC(2026, 2, 10, 23));          // 23:00 at UTC+0
    saveConfig(f.env, cfg({ quiet: [22, 7], tz: 0 }));
    expect(inQuiet(f.env.now(), cfg({ quiet: [22, 7], tz: 0 }))).toBe(true);
    queueNotes(f.env, [{ id: 1, title: "NVDA: Jane Doe bought", body: "" }]);
    f.advance(HOUR);
    queueNotes(f.env, [{ id: 2, title: "NVDA: 8-K", body: "" }]);
    expect(flushNotes(f.env)).toBeNull();                                    // 00:00: quiet, nothing shown, nothing lost
    expect(f.notes).toEqual([]);
    f.advance(6 * HOUR + 30 * MIN);                                          // 06:30: still quiet
    expect(flushNotes(f.env)).toBeNull();
    f.advance(HOUR);                                                         // 07:30: over, 8.5 hours after the first item
    expect(flushNotes(f.env)?.title).toBe("NVDA: Jane Doe bought · +1 more");
    expect(f.notes.length).toBe(1);
    // off: told at once, at night too; the phone's own time zone counts (23:00 at UTC+3 is 20:00 UTC)
    saveConfig(f.env, cfg({ quiet: null, tz: 0 }));
    f.advance(15 * HOUR);
    queueNotes(f.env, [{ id: 3, title: "late", body: "" }]);
    expect(flushNotes(f.env)?.title).toBe("late");
    expect(inQuiet(Date.UTC(2026, 2, 10, 20), { quiet: [22, 7], tz: 180 })).toBe(true);
    expect(inQuiet(Date.UTC(2026, 2, 10, 20), { quiet: [22, 7], tz: 0, tzNext: { at: Date.UTC(2026, 2, 10), tz: 180 } })).toBe(true);
    expect(inQuiet(Date.UTC(2026, 2, 10, 20), { quiet: [22, 22], tz: 180 })).toBe(false);
  });
  it("old news is listed, not pushed; a story is pushed once; a new development of the same kind is pushed", async () => {
    const item = (t: string, g: string, pub: number) => `<item><title>${t}</title><link>https://n/${g}</link><guid>${g}</guid><pubDate>${new Date(pub).toUTCString()}</pubDate></item>`;
    let feed = "<rss></rss>";
    const f = fakeEnv((url) => url.includes("/v1/finance/search") ? { status: 200, text: JSON.stringify({ news: [] }) }
      : url.startsWith(YRSS) ? { status: 200, text: feed } : undefined);
    saveConfig(f.env, cfg({ officials: false, news: true }));
    await check(f.env);
    f.advance(10 * HOUR);
    const now = T0 + 10 * HOUR;
    // published 8 hours ago (premarket), found only now: listed, not pushed
    feed = `<rss>${item("Nvidia reinstates Jensen Huang as CEO", "a", now - 8 * HOUR)}</rss>`;
    await check(f.env);
    expect(f.notes).toEqual([]);
    expect(loadState(f.env).alerts[0]).toMatchObject({ note: "Found late", silent: true });
    // a fresh one on a new story: pushed; more headlines on it later: listed only
    f.advance(MIN_GAP_MS);
    feed = `<rss>${item("Nvidia CFO Colette Kress resigns", "b", f.env.now() - 10 * MIN)}</rss>`;
    await check(f.env);
    expect(f.notes.map((n) => n.title)).toEqual(["NVDA: Nvidia CFO Colette Kress resigns"]);
    f.advance(MIN_GAP_MS);
    feed = `<rss>${item("Nvidia's CFO Kress resigns after 13 years", "c", f.env.now() - 5 * MIN)}${item("Nvidia names Jane Roe as new CFO", "d", f.env.now() - 5 * MIN)}</rss>`;
    await check(f.env);
    expect(f.notes.map((n) => n.title).slice(1)).toEqual(["NVDA: Nvidia names Jane Roe as new CFO"]);   // the new development only
    expect(loadState(f.env).alerts.find((a) => a.id === "n:c")?.note).toBe("More on this story");
    expect(sameStory("NVDA: Nvidia reinstates Jensen Huang as CEO, stock rockets", "NVDA: Jensen Huang Is Back as Nvidia CEO", "NVDA", "NVIDIA Corporation")).toBe(true);
    expect(sameStory("NVDA: Nvidia CFO resigns", "NVDA: Nvidia reinstates Jensen Huang as CEO", "NVDA", "NVIDIA Corporation")).toBe(false);
  });
  it("a whole check (officials, news, the whole market) shows one notification, not a burst; one item shows on its own", async () => {
    const at = T0 + DAY, item = (t: string, g: string, when = at) => `<item><title>${t}</title><link>https://n/${g}</link><guid>${g}</guid><pubDate>${new Date(when).toUTCString()}</pubDate></item>`;
    let feed = "<rss></rss>";
    const g = { sha: SHA1, rows: [] as unknown[] };
    const f = fakeEnv((url) => url.includes("/v1/finance/search") ? { status: 200, text: JSON.stringify({ news: [] }) }
      : url.startsWith(YRSS) ? { status: 200, text: feed } : github(g)(url));
    saveConfig(f.env, cfg({ officials: true, news: true }));
    await check(f.env);
    g.sha = SHA2; g.rows = [row("x", day(T0 + DAY))];
    feed = `<rss>${item("Nvidia hit with DOJ probe", "1")}${item("Nvidia CFO resigns", "2")}</rss>`;
    f.advance(DAY);
    await check(f.env);
    expect(f.notes.length).toBe(1);
    expect(f.notes[0].title).toMatch(/· \+2 more$/);
    feed = `<rss>${item("Nvidia hit with DOJ probe", "1")}${item("Nvidia CFO resigns", "2")}${item("Nvidia to acquire Acme", "3")}</rss>`;
    f.advance(30 * MIN);
    await check(f.env);
    expect(f.notes.length).toBe(1);                                              // a third NVDA headline in a day: listed, not pushed
    expect(loadState(f.env).alerts.find((a) => a.id === "n:3")).toMatchObject({ silent: true, note: "Many headlines today" });
    feed = `<rss>${item("Nvidia hit with DOJ probe", "1")}${item("Nvidia CFO resigns", "2")}${item("Nvidia to acquire Acme", "3")}${item("Nvidia recalls RTX cards", "4", at + DAY + 30 * MIN)}</rss>`;
    f.advance(DAY);
    await check(f.env);
    expect(f.notes.map((n) => n.title).slice(1)).toEqual(["NVDA: Nvidia recalls RTX cards"]);         // a day later: one item, itself (a tap opens its story)
    expect(f.notes[1].id).toBe(noteId("n:4"));
  });
  it("a busy stock: at most 2 headline notifications a day, the same story once, the rest listed", () => {
    const n = (id: string, title: string, topic: string, min: number): Alert => ({ id, at: T0 + min * MIN, pub: T0 + min * MIN, ticker: "NVDA", kind: "news", title: `NVDA: ${title}`, body: "x", topic });
    const found = [n("1", "China opens antitrust probe into Nvidia", "investigation", 0), n("2", "China antitrust probe into Nvidia widens", "regulator", 1),
      n("3", "Nvidia CFO resigns", "leadership", 2), n("4", "Nvidia to acquire Acme", "deal", 3), n("5", "Nvidia recalls RTX cards", "incident", 4)];
    quietNews(found, [], { NVDA: "NVIDIA Corporation" }, T0 + 10 * MIN);
    expect(found.map((a) => a.note ?? "told")).toEqual(["told", "More on this story", "told", "Many headlines today", "Many headlines today"]);
  });
  it("stops starting new stocks when its time is up, and the next run continues there", async () => {
    const f = fakeEnv((url) => { f.advance(15000); return url.includes("search") ? { status: 200, text: "{}" } : url.startsWith(YRSS) ? { status: 200, text: "<rss></rss>" } : undefined; });
    saveConfig(f.env, cfg({ tickers: ["A", "B", "C"], names: {}, officials: false, news: true }));
    await check(f.env, { budgetMs: 20000 });
    expect(f.calls.length).toBe(2);                                              // the headline feed, then one stock: time is up
    expect(loadState(f.env).newsCursor).toBe(1);
  });
  it("a source is ok only when it read something this run", async () => {
    const f = fakeEnv((url) => url.includes("search") ? { status: -1 } : github({ sha: SHA1, rows: [], api: false })(url));
    saveConfig(f.env, cfg({ news: true }));
    f.env.kv.set("state", JSON.stringify({ ...loadState(f.env), dlAt: T0 - MIN }));  // downloaded a minute ago
    const r = await check(f.env);
    expect(r.ok).toEqual({});
    expect(r.err.officials).toMatch(/12 hours/);
    expect(r.err.news).toMatch(/refused/);
    const g = fakeEnv((url) => url.includes("search") ? { status: 200, text: "{}" } : undefined);
    saveConfig(g.env, cfg({ tickers: ["A"], officials: false, news: true }));
    expect((await check(g.env, { budgetMs: -1 })).ok.news).toBeUndefined();   // no time: nothing read, not ok
  });
  it("one failing source does not stop the other", async () => {
    const f = fakeEnv((url) => url.includes("search") ? { status: 200, text: JSON.stringify({ news: [] }) } : github({ sha: SHA1, rows: [], file: false })(url));
    saveConfig(f.env, cfg({ news: true }));
    const r = await check(f.env);
    expect(r.err.officials).toMatch(/refused/);
    expect(r.ok.news).toBe(T0);
  });
  it("forgets seen items after 60 days (they are out of every window by then)", async () => {
    const g = { sha: SHA1, rows: [row("x", day(T0))] as unknown[] };
    const f = fakeEnv(github(g));
    saveConfig(f.env, cfg());
    await check(f.env);
    expect(Object.keys(loadState(f.env).seen)).toEqual(["o:x"]);
    f.advance(KEEP_SEEN + DAY);
    await check(f.env);
    expect(loadState(f.env).seen).toEqual({});
  });
  it("unwatched stocks are forgotten; turned off and on again is a fresh silent first look", async () => {
    const g = { sha: SHA1, rows: [row("a", day(T0))] as unknown[] };
    const f = fakeEnv(github(g));
    saveConfig(f.env, cfg({ tickers: ["NVDA", "AMD"] }));
    await check(f.env);
    expect(Object.keys(loadState(f.env).base).sort()).toEqual(["official:AMD", "official:NVDA"]);
    saveConfig(f.env, cfg());
    expect(Object.keys(loadState(f.env).base)).toEqual(["official:NVDA"]);
    expect(Object.keys(loadState(f.env).joined)).toEqual(["NVDA"]);
    saveConfig(f.env, cfg({ enabled: false }));
    expect(loadState(f.env).base).toEqual({});
    g.rows = [...g.rows, row("while-off", day(T0 + DAY))];
    g.sha = SHA2;
    f.advance(2 * DAY);
    saveConfig(f.env, cfg());
    await check(f.env);
    expect(f.notes).toEqual([]);                                             // came in while off: taken in silently
  });
  it("names' keys are stored in capitals", () => {
    const f = fakeEnv(() => undefined);
    saveConfig(f.env, cfg({ tickers: ["nvda"], names: { nvda: "NVIDIA" } }));
    expect(JSON.parse(f.kv.get("config")!)).toMatchObject({ tickers: ["NVDA"], names: { NVDA: "NVIDIA" } });
  });
  it("a notification's id is stable and fits Android's int", () => {
    expect(noteId("a")).toBe(noteId("a"));
    expect(noteId("a")).toBeGreaterThan(0);
    expect(noteId("a")).toBeLessThan(2 ** 31);
  });
});

describe("lock screen", () => {
  it("alerts go to the private channel (text hidden until unlocked) unless the user turned that off", () => {
    expect(channelFor(null)).toBe("pi-alerts-private");
    expect(channelFor(cfg({}))).toBe("pi-alerts-private");
    expect(channelFor(cfg({ hide: true }))).toBe("pi-alerts-private");
    expect(channelFor(cfg({ hide: false }))).toBe("pi-alerts");
  });
});
