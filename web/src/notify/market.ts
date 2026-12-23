// Whole-market alerts (Settings > Notifications > Whole market): the stocks of the markets the user picks, not only
// their own. Plain TypeScript with no app imports, like watch.ts: unit-tested here and bundled into the background runner.
//
// Calm, not spam. Everything that passes the user's filters is kept in the app's market list; how loudly it is told
// is a second, separate choice. Each alert has a tier (urgent: bankruptcy, delisting, restatement, a cyber incident;
// notable: insider and cluster buys, deals, probes, charges, leadership; info: the rest). By default only urgent ones
// notify right away, at most `cap` a day, and never in quiet hours (they wait for the morning); the rest come in one
// summary a day. The same company with the same kind of news (or the same person trading it) within 7 days is listed
// but not told again, and law
// firms' "investor alert" ads are dropped.
//
// Nothing slips. Official sources are read by day and in full: the SEC's filings index for each finished day (Form 4
// for insiders, 8-K for company events, page by page, the page reached saved after each one), the officials' dataset
// by version. Form 4s to read wait in a saved queue and are read a few per run; a filing that fails is retried, and
// none is marked done unless it was read. Only items dated after the settings were saved alert (`since`), so turning
// this on or changing a filter never floods. Headlines (Yahoo, best effort) and the Justice Department's press
// releases are read as they come.
//
// Battery. Per run: the officials' dataset costs nothing extra (the same download as "my stocks"); a finished day's
// filings index is a few small pages once (gzip: about 10 KB each); Form 4s are read only for listed companies of the
// chosen markets and size (at most 20 a run, most runs read a handful); company events are also looked at during the
// day every 2 hours; the Justice Department's feed every 6 hours; headlines 3 small requests a run. A run's market work
// stops at its time limit and the next run continues where it stopped.
import { DATASET, DAY, lawAd, sameStory, subjectIn, topicGroup, FRESH_MS, GENERIC, OWNER, clearOutbox, flushNotes, hereNow, inQuiet, loadConfig as loadConfigOf, queueNotes, datasetAt, dayStart, esc, iso, majorWhy, money, normTicker, noteId, stockLike, thousands, titleCase, who, type Env, type Note,
  type Raw } from "./watch";

// A market: the two US ones built in (full sources), or an exchange you add (universe.ts EXCHANGES: headlines). NYSE
// includes NYSE American: the SEC's list of listed companies files both under "NYSE", so they cannot be told apart.
export type Market = string;
export const MARKETS: Record<string, string> = { nasdaq: "Nasdaq", nyse: "NYSE (with NYSE American)" };
export const US: Market[] = ["nasdaq", "nyse"];
export const isUs = (m: Market) => US.includes(m);
/** Markets as saved by any version: the old separate "amex" choice is NYSE now; the old built-in Tel Aviv one is gone
 *  (Tel Aviv is a market you add now, "tlv"). */
export const marketsOf = (xs: string[] | undefined): Market[] =>
  [...new Set((xs ?? []).map((x) => (x === "amex" ? "nyse" : x)).filter((x) => !!x && x !== "tase" && /^[a-z]{2,8}$/.test(x)))];
export type Topic = "move" | "solvency" | "delisting" | "accounting" | "incident" | "investigation" | "regulator" | "legal" | "lawsuit" | "leadership"
  | "management" | "deal" | "outlook" | "trade rules";
export const TOPICS: Record<Topic, string> = {
  move: "Big price moves (10% or more in a day), with the headline behind them",
  solvency: "Bankruptcy, default, going concern", delisting: "Delisting notice", accounting: "Restatement, auditor change, accounting probe",
  incident: "Cyber attack, data breach, recall, outage", investigation: "Criminal or government investigation", regulator: "Regulator action (SEC, DOJ, FTC, FDA, EU)",
  legal: "Fines, verdicts, lost cases", lawsuit: "Class actions and big settlements (law firms' ads are left out)",
  leadership: "CEO, CFO or chair leaves or is replaced", management: "Any officer or director change (8-K 5.02, frequent)",
  deal: "Mergers, takeovers, acquisitions", outlook: "Cut forecast or dividend, profit warning, write-down", "trade rules": "Sanctions, tariffs, export bans",
};
export type Tier = "urgent" | "notable" | "info";
export type MarketConfig = {
  on: boolean;
  markets: Market[];
  minCap: number;                                  // USD; size is the SEC's public float (US) or the market value (added markets)
  officials: boolean; officialNames: string[];     // [] = every official
  officialMin: number; officialBuys: boolean; officialSells: boolean;
  insiders: boolean; insiderBuyMin: number; insiderSellMin: number;   // insiderSellMin 0 = sells never alert
  cluster: boolean;                                // 3+ insiders buying the same stock within 14 days
  topics: Topic[];
  headlines: boolean;                              // Yahoo headlines too (best effort), besides filings and the DOJ
  now: "urgent" | "notable" | "all" | "none";      // what notifies right away
  cap: number;                                     // right-away notifications a day at most (the rest wait for the summary)
  summaryHour: number;                             // local hour of the day's summary, -1 = none (the list only)
  quiet: [number, number] | null;                  // local hours: right-away alerts wait until it ends
  tz: number;                                      // the phone's minutes east of UTC when saved (the app re-sends it)
  tzNext?: { at: number; tz: number };             // the next daylight-saving change: from `at` on, `tz` is this
  sec: string;                                     // "name email" for the SEC's User-Agent rule ("" = no SEC sources)
  since: number;                                   // when these settings were saved: only items dated after alert
  skip: string[];                                  // the user's own stocks: "my stocks" alerts already cover them
};
export const DEFAULT_MARKET: Omit<MarketConfig, "tz" | "sec" | "since" | "skip"> = {
  on: false, markets: ["nasdaq", "nyse"], minCap: 10e9,
  officials: true, officialNames: [], officialMin: 50001, officialBuys: true, officialSells: true,
  insiders: true, insiderBuyMin: 250000, insiderSellMin: 0, cluster: true,
  topics: ["move", "solvency", "delisting", "accounting", "incident", "investigation", "regulator", "leadership", "deal"],
  headlines: true, now: "urgent", cap: 3, summaryHour: 18, quiet: [22, 7],
};
/** The listed stocks of the chosen markets, built by the app (notify/universe.ts): [ticker, name, market, size USD, SEC CIK, other share classes]. */
export type Listed = [string, string, Market, number, number?, string[]?];
export type Universe = { at: Record<string, number>; list: Listed[] };   // at: "us" or an added market's id -> when its list was built
export type MAlert = { id: string; at: number; ticker: string; src: "official" | "insider" | "event" | "doj" | "news"; topic: string; tier: Tier;
  title: string; body: string; url?: string; silent?: boolean; who?: string;   // who: the trader (a trade repeats only for the same person)
  doc?: string; ids?: string[]; name?: string;
  pub?: number; note?: string };                   // a headline's time; why it is listed only ("Found late")   // name: the company's (Follow keeps it for matching its headlines)                  // an official's report, and the trades a grouped alert stands for   // who: the trader (a trade repeats only for the same person)
type Brief = { id: string; ticker: string; title: string; tier: Tier };
export type MState = {
  v: 1;
  since: number;                                   // the settings this memory follows (a change: day cursors start again)
  seen: Record<string, number>;
  sha?: string; dlAt?: number; verAt?: number;     // the officials' dataset version this memory read; when GitHub was last asked
  f4Day?: string; k8Day?: string;                  // the last day whose Form 4 / 8-K index was read in full
  page: Partial<Record<"4" | "8-K", { day: string; from: number; total: number }>>;   // an index being read (continues next run)
  k8At?: number;                                   // the last look at today's company events
  verify: Partial<Record<"4" | "8-K", { day: string; total: number }>>;   // the last day read in full: asked once more a day later
  queue: { a: string; c: number; f: string; d: string; n: number }[];   // Form 4s to read: accession, issuer CIK, file, day, tries
  k502?: { a: string; c: number; f: string; d: string; n: number }[];   // 8-Ks with item 5.02 to read: is it the CEO, CFO or chair?
  buys: Record<string, [string, number][]>;        // TICKER -> [insider, trade day ms]: open-market buys of the last 14 days
  dojAt?: number;
  newsCursor: number;
  addedCursor?: number;                            // where the markets you added go on next (their headlines)
  repeat: Record<string, [number, Tier]>;          // "TICKER:topic(:person)" -> when last listed, and how loud it was
  clusters: Record<string, number>;                // TICKER -> the last cluster-buy alert (one a month)
  sentDay?: string; sent: number;                  // right-away notifications on that local day
  pending: Brief[];                                // waiting for the day's summary
  held: Brief[];                                   // waiting for quiet hours to end
  sumDay?: string;                                 // the local day of the last summary
  dropped: number;                                 // Form 4s given up after 5 failed reads (shown in Settings)
  alerts: MAlert[];                                // newest first
  status: { at: number; ok: Record<string, number>; err: Record<string, string>;
    fails?: Record<string, number> };              // failed runs in a row per source: one is a blip (shown calmly), 3+ a real problem
};

const HOUR = 3600000;
const KEEP_SEEN = 40 * DAY, KEEP_F4 = 10 * DAY, OFFICIAL_RECENT = 30 * DAY, INSIDER_RECENT = 21 * DAY, NEWS_RECENT = 3 * DAY, DOJ_RECENT = 7 * DAY, REPEAT = 7 * DAY;
export const MARKET_BUDGET_MS = 15000;
/** A source has a real problem (not a passing network blip) after this many failed runs in a row. */
export const FAILS_SHOWN = 3;
export const F4_PER_RUN = 20, NEWS_CHUNKS = 1, NEWS_CHUNK = 15, CATCH_UP_DAYS = 30, EVERY = 2 * HOUR, DOJ_EVERY = 6 * HOUR, QUEUE_DAYS = 21;
export const MAX_ALERTS = 300;
const CLUSTER = 3, CLUSTER_DAYS = 14;
export const EFTS = "https://efts.sec.gov/LATEST/search-index";
export const DOJ = "https://www.justice.gov/news/rss?type=press_release&m=1";
export const YNEWS = "https://feeds.finance.yahoo.com/rss/2.0/headline";
const APP_UA = "ProjectInvest-phone/1.0 (open-source portfolio app)";

// ---------------------------------------------------------------- memory
const emptyState = (since = 0): MState => ({ v: 1, since, seen: {}, page: {}, verify: {}, queue: [], buys: {}, newsCursor: 0, repeat: {}, clusters: {}, sent: 0, pending: [], held: [], dropped: 0,
  alerts: [], status: { at: 0, ok: {}, err: {} } });
export function loadMarket(env: Env): MState {
  try {
    const s = JSON.parse(env.kv.get("market") ?? "null") as MState | null;
    return s?.v === 1 ? { ...emptyState(), ...s } : emptyState();
  } catch { return emptyState(); }
}
export function loadMarketConfig(env: Env): MarketConfig | null {
  try { return hereNow(env, JSON.parse(env.kv.get("mconfig") ?? "null") as MarketConfig | null); } catch { return null; }
}
export function saveMarketConfig(env: Env, c: MarketConfig): void {
  if (!c.on && !(loadConfigOf(env)?.enabled)) clearOutbox(env);         // turned off: nothing queued shows up weeks later
  env.kv.set("mconfig", JSON.stringify({ ...c, skip: [...new Set((c.skip ?? []).map(normTicker))], officialNames: (c.officialNames ?? []).map((n) => n.trim()).filter(Boolean) }));
}
export function loadUniverse(env: Env): Universe {
  const raw = env.kv.get("universe") ?? "";
  try {
    if (raw.startsWith(UNI_V)) return decodeUniverse(raw);
    return (JSON.parse(raw || "null") as Universe | null) ?? { at: {}, list: [] };     // saved by an older build
  } catch { return { at: {}, list: [] }; }
}
// The stock lists are kept as plain lines, not JSON. Android keeps the background's memory in one file that it rewrites
// whole on every save (the alerts' state, several times a run): in JSON every field's quotes are stored as &quot;, which
// made the lists about twice their size. One stock a line: ticker, name, market, size, SEC CIK, other classes (a,b).
const UNI_V = "U2\n";
const clean = (v: string) => v.replace(/[\t\n\r]+/g, " ");
export function encodeUniverse(u: Universe): string {
  const rows = u.list.map((x) => [clean(x[0]), clean(x[1]), x[2], String(Math.round(x[3] || 0)), x[4] ? String(x[4]) : "",
    (x[5] ?? []).map(clean).join(",")].join("\t"));
  return UNI_V + JSON.stringify(u.at) + "\n" + rows.join("\n");
}
export function decodeUniverse(raw: string): Universe {
  const lines = raw.slice(UNI_V.length).split("\n");
  const at = JSON.parse(lines[0] || "{}") as Record<string, number>;
  const list: Listed[] = [];
  for (const line of lines.slice(1)) {
    if (!line) continue;
    const [t, name, mkt, cap, cik, more] = line.split("\t");
    const row: Listed = [t, name ?? "", mkt as Market, Number(cap) || 0];
    if (cik || more) row.push(cik ? Number(cik) : undefined);
    if (more) row.push(more.split(","));
    list.push(row);
  }
  return { at, list };
}
/** The app's list of one market (or the US markets) replaces that part of the stored one. */
export function saveUniverse(env: Env, part: string, list: Listed[]): void {
  const u = loadUniverse(env), mine = (m: Market) => (part === "us" ? isUs(m) : m === part);
  // (the old built-in Tel Aviv list, "tase", goes with the next save)
  env.kv.set("universe", encodeUniverse({ at: { ...u.at, [part]: env.now() }, list: [...u.list.filter((x) => !mine(x[2]) && x[2] !== "tase"), ...list] }));
}
function tidy(m: MState, cfg: MarketConfig, now: number): void {
  if (m.since !== cfg.since) { m.held = []; m.pending = []; m.dropped = 0; }   // turned off and on, or other filters: nothing old comes later
  m.since = cfg.since;                             // new settings apply from now on; the day cursors go on (no day is left unread)
  for (const k of Object.keys(m.seen)) if (m.seen[k] < now - (k.startsWith("f4:") ? KEEP_F4 : KEEP_SEEN)) delete m.seen[k];
  for (const k of Object.keys(m.repeat)) if (!Array.isArray(m.repeat[k]) || m.repeat[k][0] < now - REPEAT) delete m.repeat[k];
  for (const k of Object.keys(m.clusters)) if (m.clusters[k] < now - 31 * DAY) delete m.clusters[k];
  for (const t of Object.keys(m.buys)) {
    m.buys[t] = m.buys[t].filter(([, d]) => d >= now - CLUSTER_DAYS * DAY - 2 * DAY);
    if (!m.buys[t].length) delete m.buys[t];
  }
}

// ---------------------------------------------------------------- which stocks
export type Scope = { byTicker: Map<string, Listed>; byCik: Map<number, Listed>; alt: Map<string, Listed>; unsized: Map<string, Listed>; us: boolean; usList: boolean };
/** A company listed in New York and on another exchange ("ABC" and "ABC.L") is one company: your own stocks skip both. */
export const baseTicker = (t: string) => normTicker(t).replace(/-(L|TO|PA|DE|T|HK|AX|NS|TA)$/, "");
/** A company's name without its legal form: "Tesla, Inc." and "Tesla" are one company. */
export const coreName = (n: string) => n.toLowerCase().replace(/[^a-z0-9& ]+/g, " ").split(/\s+/)
  .filter((w) => w && !/^(the|inc|incorporated|corp|corporation|co|company|ltd|limited|plc|holdings?|group|sa|ag|se|nv|spa|kk|asa|ab)$/.test(w)).slice(0, 2).join(" ");
export function scopeOf(cfg: MarketConfig, u: Universe): Scope {
  const markets = marketsOf(cfg.markets), on = new Set(markets), skip = new Set(cfg.skip.map(baseTicker));
  const byTicker = new Map<string, Listed>(), byCik = new Map<number, Listed>(), alt = new Map<string, Listed>(), unsized = new Map<string, Listed>();
  const usNames = new Set(u.list.filter((x) => isUs(x[2]) && on.has(x[2])).map((x) => coreName(x[1])));
  for (const x of u.list) {
    if (!on.has(x[2]) || skip.has(baseTicker(x[0]))) continue;
    if (!isUs(x[2])) {                             // an added market: every stock (sizes are known for few of them),
      if (!usNames.has(coreName(x[1]))) byTicker.set(normTicker(x[0]), x);   // except a company the US list already has
      continue;
    }
    if (!x[3] && cfg.minCap) {                     // size unknown (foreign companies report no float): officials' trades still count
      for (const t of [x[0], ...(x[5] ?? [])]) unsized.set(normTicker(t), x);
      continue;
    }
    if (x[3] < cfg.minCap) continue;
    byTicker.set(normTicker(x[0]), x);
    for (const a of x[5] ?? []) if (!byTicker.has(normTicker(a))) alt.set(normTicker(a), x);
    if (x[4]) byCik.set(x[4], x);
  }
  return { byTicker, byCik, alt, unsized, us: markets.some(isUs), usList: !!u.at.us };
}

// ---------------------------------------------------------------- officials (the same dataset as "my stocks")
/** The lower end of "$15,001 - $50,000" (0 when not given). */
export const amountLow = (label?: string) => Number((label ?? "").replace(/,/g, "").match(/\$\s?(\d+)/)?.[1] ?? 0);
export function marketOfficials(rows: Raw[], cfg: MarketConfig, sc: Scope, now: number): MAlert[] {
  if (!cfg.officials || !sc.us) return [];
  const skip = new Set(cfg.skip.map(baseTicker)), names = cfg.officialNames.map((n) => n.toLowerCase());
  const after = dayStart(cfg.since) + DAY, out: MAlert[] = [];
  for (const r of rows) {
    const t = normTicker(r.ticker ?? "");
    if (!t || skip.has(baseTicker(t))) continue;
    const listed = sc.byTicker.get(t) ?? sc.alt.get(t) ?? sc.unsized.get(t);                     // GOOG and GOOGL, BRK-A and BRK-B: one company
    if (sc.usList ? !listed || !isUs(listed[2]) : false) continue;           // with the US list: listed in a chosen market, big enough
    const tx = (r.transaction_type ?? "").toLowerCase(), side = tx.startsWith("purchase") ? "bought" : tx.startsWith("sale") ? "sold" : null;
    const filed = Date.parse(`${(r.filing_date ?? "").slice(0, 10)}T00:00:00Z`);
    if (!side || !Number.isFinite(filed) || filed < now - OFFICIAL_RECENT || filed < after || !stockLike(r)) continue;
    if ((side === "bought" && !cfg.officialBuys) || (side === "sold" && !cfg.officialSells) || amountLow(r.amount_range_label) < cfg.officialMin) continue;
    const name = who(r);
    if (names.length && !names.some((n) => name.toLowerCase().includes(n))) continue;
    const id = `o:${r.id ?? `${r.doc_url}|${t}|${r.transaction_date}|${tx}|${r.amount_range_label}|${r.owner}`}`;
    const owner = OWNER[(r.owner ?? "").trim().toLowerCase()], shown = listed?.[0] ?? t;
    out.push({ id, at: now, ticker: shown, name: listed?.[1], src: "official", topic: "official", who: name, tier: amountLow(r.amount_range_label) >= 250001 ? "notable" : "info",
      title: `${shown}: ${name} ${side}${tx.includes("partial") ? " (part)" : ""}`,
      body: `${r.amount_range_label || "amount not given"} · traded ${(r.transaction_date ?? "").slice(0, 10)}, reported ${iso(filed)}${owner ? ` · ${owner}` : ""}`,
      url: r.doc_url, doc: r.doc_url });
  }
  return out;
}
/**
 * One report listing many trades (some officials file dozens at once) is one alert, not dozens: the report's trades
 * that passed the filters, the largest first. Its id is every trade's id, so a trade is never listed twice.
 */
export function groupReports(xs: MAlert[]): MAlert[] {
  const by = new Map<string, MAlert[]>();
  for (const a of xs) { const k = a.doc ?? a.id; (by.get(k) ?? by.set(k, []).get(k)!).push(a); }
  const out: MAlert[] = [];
  for (const [doc, g] of by) {
    if (g.length <= 3) { out.push(...g); continue; }
    g.sort((a, b) => (RANK[a.tier] - RANK[b.tier]) || (amountLow(b.body) - amountLow(a.body)));
    const tickers = [...new Set(g.map((a) => a.ticker))];
    out.push({ ...g[0], id: `og:${doc}`, ids: g.map((a) => a.id), title: `${g[0].who}: ${g.length} trades in one report`,
      body: `${tickers.slice(0, 6).join(", ")}${tickers.length > 6 ? ` and ${tickers.length - 6} more` : ""} · largest: ${g[0].title.split(": ").slice(1).join(": ")}, ${g[0].body.split(" · ")[0]}` });
  }
  return out;
}

// ---------------------------------------------------------------- the SEC's filings index (Form 4 and 8-K)
type Hit = { _id: string; _source: { ciks?: string[]; display_names?: string[]; file_date?: string; form?: string; root_forms?: string[]; items?: string[]; file_type?: string; adsh?: string } };
export type Index = { total: number; hits: Hit[] };
export const indexUrl = (form: "4" | "8-K", day: string, from: number) =>
  `${EFTS}?forms=${form}&dateRange=custom&startdt=${day}&enddt=${day}${from ? `&from=${from}` : ""}`;
export function parseIndex(text: string): Index {
  const j = JSON.parse(text) as { errorType?: string; timed_out?: boolean; _shards?: { failed?: number }; hits?: { total?: { value?: number; relation?: string }; hits?: Hit[] } };
  // a partial answer must never close a day as read: it is an error, and the same page is asked again next run
  if (j.errorType || j.timed_out || j._shards?.failed || !j.hits || !Array.isArray(j.hits.hits) || (j.hits.total?.relation ?? "eq") !== "eq")
    throw new Error("SEC index: incomplete answer");
  return { total: j.hits.total?.value ?? j.hits.hits.length, hits: j.hits.hits };
}
/** The listed company an 8-K is about: the first of its filers that is a listed stock in scope. */
const issuerOf = (h: Hit, sc: Scope) => (h._source.ciks ?? []).map((c) => sc.byCik.get(Number(c))).find(Boolean);
/** A Form 4 lists its reporting owners first and the company last (an owner may itself be a listed company: Blackstone). */
const form4Issuer = (h: Hit, sc: Scope) => { const c = h._source.ciks ?? []; return c.length ? sc.byCik.get(Number(c[c.length - 1])) : undefined; };
/** The last day whose SEC index is complete: filings are accepted until 10 pm New York time, and the search index
 *  needs a while after that; read a day from 7 am New York time the next morning. */
export const lastFullDay = (now: number) => iso(now - 12 * HOUR - DAY);
/** New York's offset from UTC in hours: -4 from the second Sunday of March to the first Sunday of November (2 am), else -5. */
export function nyOffset(now: number): number {
  const y = new Date(now).getUTCFullYear(), sunday = (m: number, n: number) => { const d = new Date(Date.UTC(y, m, 1)); return Date.UTC(y, m, 1 + ((7 - d.getUTCDay()) % 7) + 7 * (n - 1)); };
  return now >= sunday(2, 2) + 7 * HOUR && now < sunday(10, 1) + 6 * HOUR ? -4 : -5;
}
export const nyToday = (now: number) => iso(now + nyOffset(now) * HOUR);
const nextDay = (d: string) => iso(Date.parse(`${d}T00:00:00Z`) + DAY);

// 8-K items: what each tells a holder, and how loud it is
const ITEMS: Record<string, [Topic, Tier, string]> = {
  "1.03": ["solvency", "urgent", "bankruptcy or receivership"], "2.04": ["solvency", "urgent", "debt default or acceleration"],
  "3.01": ["delisting", "notable", "listing change or delisting notice (often a move to another exchange)"], "4.02": ["accounting", "urgent", "past financial statements can no longer be relied on"],
  "1.05": ["incident", "urgent", "material cybersecurity incident"], "4.01": ["accounting", "notable", "auditor change"],
  "5.01": ["deal", "notable", "change in control"], "2.01": ["deal", "notable", "acquisition or sale completed"],
  "2.06": ["outlook", "notable", "material write-down"], "5.02": ["management", "info", "officer or director change"],
};
const RANK: Record<Tier, number> = { urgent: 0, notable: 1, info: 2 };
/** `leaders`: called for each 8-K with item 5.02 (officers), whose text says whether it is the CEO, CFO or chair. */
export function eventItems(idx: Index, cfg: MarketConfig, sc: Scope, now: number,
  leaders?: (x: { a: string; c: number; f: string; d: string }) => void): MAlert[] {
  const out = new Map<string, MAlert>();
  for (const h of idx.hits) {
    const s = h._source, adsh = s.adsh ?? h._id.split(":")[0];
    if (s.form !== "8-K" || out.has(adsh)) continue;                           // amendments and exhibits are left out
    const co = issuerOf(h, sc);
    if (!co) continue;
    const items = s.items ?? [], merger = items.includes("2.01") || items.includes("5.01");
    if (leaders && items.includes("5.02") && co[4] && cfg.topics.includes("leadership"))
      leaders({ a: adsh, c: co[4], f: h._id.slice(h._id.indexOf(":") + 1), d: s.file_date ?? "" });
    const hits = items.filter((i) => !(i === "3.01" && merger))           // a merger closing delists the bought company: shown as the deal
      .map((i) => ITEMS[i]).filter((x): x is [Topic, Tier, string] => !!x && cfg.topics.includes(x[0])).sort((a, b) => RANK[a[1]] - RANK[b[1]]);
    if (!hits.length) continue;
    const [topic, tier] = hits[0], cik = co[4] ?? 0;
    out.set(adsh, { id: `k:${adsh}`, at: now, ticker: co[0], name: co[1], src: "event", topic, tier,
      title: `${co[0]}: ${hits[0][2]}`, body: `${co[1]} · 8-K filed ${s.file_date ?? ""}${hits.length > 1 ? ` · also: ${hits.slice(1).map((x) => x[2]).join(", ")}` : ""}`,
      url: `https://www.sec.gov/Archives/edgar/data/${cik}/${adsh.replace(/-/g, "")}/${adsh}-index.htm` });
  }
  return [...out.values()];
}

// Form 4 (the insider's own report), read without an XML parser (the background engine has none)
const block = (x: string, tag: string) => [...x.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "g"))].map((m) => m[1]);
const val = (x: string, tag: string) => x.match(new RegExp(`<${tag}>\\s*(?:<value>)?\\s*([^<]*)`))?.[1].trim() ?? "";
const yes = (v: string) => v === "1" || v.toLowerCase() === "true";
const unxml = (s: string) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&apos;/g, "'").replace(/&quot;/g, '"');
export type F4 = { issuer: number; name: string; role: string; plan: boolean; owners: { name: string; role: string }[];
  trades: { code: string; day: string; shares: number; price: number; acquired: boolean; direct: boolean; security: string }[] };
/** A reporting owner's roles in the PC's order (backend sec.form4_owners): Director, officer title, 10% owner, other. */
function rolesOf(owner: string): string {
  const roles: string[] = [];
  if (yes(val(owner, "isDirector"))) roles.push("Director");
  if (yes(val(owner, "isOfficer"))) roles.push(unxml(val(owner, "officerTitle")) || "Officer");
  if (yes(val(owner, "isTenPercentOwner"))) roles.push("10% owner");
  if (yes(val(owner, "isOther"))) roles.push(unxml(val(owner, "otherText")) || "Other");
  return roles.join(", ");
}
export function parseForm4(xml: string): F4 {
  const owners = block(xml, "reportingOwner").map((o) => ({ name: titleCase(unxml(val(o, "rptOwnerName")) || "?"), role: rolesOf(o) }));
  const foot = block(xml, "footnote").join(" ").toLowerCase();
  const hasBox = /<aff10b5One[\s/>]/.test(xml);                 // an empty box means "no", as on the PC
  const plan = hasBox ? yes(val(xml, "aff10b5One")) : foot.includes("10b5-1") && !/\bnot\b[^.]{0,60}10b5-1/.test(foot);
  const trades = block(xml, "nonDerivativeTransaction").map((t) => ({ code: val(t, "transactionCode"), day: val(t, "transactionDate").slice(0, 10),
    shares: Number(val(t, "transactionShares")) || 0, price: Number(val(t, "transactionPricePerShare")) || 0,
    acquired: val(t, "transactionAcquiredDisposedCode") === "A", direct: val(t, "directOrIndirectOwnership") !== "I",
    security: unxml(val(t, "securityTitle")) }));
  const first = owners[0] ?? { name: "?", role: "" };
  return { issuer: Number(val(xml, "issuerCik")) || 0, name: first.name, role: first.role, plan, owners, trades };
}
const shortRole = (r: string) => (/chief executive|\bceo\b/i.test(r) ? "CEO" : /chief financial|\bcfo\b/i.test(r) ? "CFO" : r.split(",")[0] || "Insider");
/** One Form 4 -> its alerts (open-market buys and sells over the user's amounts) and the buys it adds to the cluster count. */
/** `filed`: the filing's day (ms); trades more than 21 days before it were reported late and are old news. */
export function insiderAlerts(f: F4, co: Listed, acc: string, cfg: MarketConfig, now: number, filed = now): { alerts: MAlert[]; buy?: [string, number] } {
  const recent = f.trades.filter((t) => Date.parse(`${t.day}T00:00:00Z`) >= filed - INSIDER_RECENT);
  const sum = (code: string) => recent.filter((t) => t.code === code).reduce((a, t) => a + t.shares * t.price, 0);
  const sh = (code: string) => recent.filter((t) => t.code === code).reduce((a, t) => a + t.shares, 0);
  const last = (code: string) => recent.filter((t) => t.code === code).map((t) => t.day).sort().pop() ?? "";
  const url = `https://www.sec.gov/Archives/edgar/data/${co[4] ?? 0}/${acc.replace(/-/g, "")}/${acc}-index.htm`;
  const who = `${shortRole(f.role)} ${f.name}`, alerts: MAlert[] = [];
  const bought = sum("P"), sold = sum("S");
  if (cfg.insiders && bought > 0 && bought >= cfg.insiderBuyMin)
    alerts.push({ id: `f:${acc}:P`, at: now, ticker: co[0], name: co[1], src: "insider", topic: "insider buy", tier: "notable", who: f.name,
      title: `${co[0]}: ${who} bought ${money(bought)}`, body: `${thousands(sh("P"))} shares on the open market · traded ${last("P")} · Form 4${f.plan ? " · planned (10b5-1)" : ""}`, url });
  const ownerOnly = !/director|officer|chief|president|ceo|cfo|chair|vp|treasurer|secretary|counsel/i.test(f.role);   // a fund or 10% owner, not management
  if (cfg.insiders && cfg.insiderSellMin > 0 && sold >= cfg.insiderSellMin && !f.plan && !ownerOnly)   // planned sales were set months before: not news
    alerts.push({ id: `f:${acc}:S`, at: now, ticker: co[0], name: co[1], src: "insider", topic: "insider sell", tier: "info", who: f.name,
      title: `${co[0]}: ${who} sold ${money(sold)}`, body: `${thousands(sh("S"))} shares on the open market · traded ${last("S")} · Form 4, not a planned sale`, url });
  // a cluster counts the company's own people (one fund files from several entities); planned buys are not decisions
  return { alerts, buy: bought >= 10000 && !ownerOnly && !f.plan ? [f.name, Date.parse(`${last("P")}T00:00:00Z`)] : undefined };
}
/** 3+ different insiders bought the same stock within 14 days: one alert per stock and month. */
export function clusterAlert(m: MState, co: Listed, cfg: MarketConfig, now: number): MAlert | null {
  if (!cfg.cluster) return null;
  const t = co[0], buys = (m.buys[t] ?? []).filter(([, d]) => d >= now - CLUSTER_DAYS * DAY);
  const names = [...new Set(buys.map(([n]) => n))];
  if (names.length < CLUSTER || (m.clusters[t] ?? 0) > now - 30 * DAY) return null;
  m.clusters[t] = now;
  return { id: `c:${t}:${iso(now)}`, at: now, ticker: t, name: co[1], src: "insider", topic: "cluster buy", tier: "notable",
    title: `${t}: ${names.length} insiders bought within ${CLUSTER_DAYS} days`, body: `${names.slice(0, 4).join(", ")}${names.length > 4 ? "…" : ""} · open-market buys (Form 4)`,
    url: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${co[4] ?? t}&type=4&owner=include&count=40` };
}

// ---------------------------------------------------------------- a change at the top (8-K item 5.02)
const ROLE: [RegExp, "CEO" | "CFO" | "chair", Tier][] = [
  [/\b(chief executive officer|ceo)\b/i, "CEO", "urgent"], [/\b(chief financial officer|cfo)\b/i, "CFO", "notable"],
  [/\bchair(man|woman|person)? of the board\b|\bexecutive chair(man|woman|person)?\b/i, "chair", "notable"]];
const CHANGE = /\b(appoint\w*|named|name[sd]?|elect\w*|resign\w*|retire\w*|retirement|step(s|ped)? down|terminat\w*|depart\w*|separat\w*|succe(ed|ssor|ssion)\w*|reinstat\w*|return\w*|transition\w*|leave of absence|removed|passed away|death)\b/i;
/** An 8-K's main document -> the top job that changes in it (a sentence naming the role and a change), or null. */
export function leadershipIn(html: string): { role: "CEO" | "CFO" | "chair"; tier: Tier; line: string } | null {
  const text = unxml(html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/&nbsp;|&#160;/g, " ").replace(/\s+/g, " ");
  const at = text.search(/Item\s*5\.02/i), body = at >= 0 ? text.slice(at, at + 6000) : text.slice(0, 6000);
  const lines = body.split(/(?<=[.;])\s+(?=[A-Z])/);
  for (const [re, role, tier] of ROLE) {
    const line = lines.find((l) => re.test(l) && CHANGE.test(l) && !/\b(compensation|bonus|award|salary|incentive|equity grant)\b/i.test(l));
    if (line) return { role, tier, line: line.trim().slice(0, 160) };
  }
  return null;
}

// ---------------------------------------------------------------- the day's big movers (Yahoo's lists, no session)
export const MOVE_PCT = 10;
export const MOVERS = (id: "day_gainers" | "day_losers") => `https://query2.finance.yahoo.com/v1/finance/screener/predefined/saved?scrIds=${id}&count=50&formatted=false`;
type MoverQuote = { symbol?: string; regularMarketChangePercent?: number; shortName?: string };
/** Big movers of the day in scope: [listed stock, % change]. */
export function bigMoves(text: string, sc: Scope, pct = MOVE_PCT): [Listed, number][] {
  const q = (JSON.parse(text) as { finance?: { result?: { quotes?: MoverQuote[] }[] } }).finance?.result?.[0]?.quotes ?? [];
  const out: [Listed, number][] = [];
  for (const x of q) {
    const t = normTicker(x.symbol ?? ""), co = sc.byTicker.get(t) ?? sc.alt.get(t), ch = x.regularMarketChangePercent ?? 0;
    if (co && Math.abs(ch) >= pct) out.push([co, ch]);
  }
  return out;
}

// ---------------------------------------------------------------- headlines and the Justice Department
type RssItem = { title: string; link: string; guid: string; pub: number };
const ent = (s: string) => unxml(s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")).replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16))).trim();
const MON: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const ZONE: Record<string, number> = { gmt: 0, ut: 0, utc: 0, z: 0, est: -300, edt: -240, cst: -360, cdt: -300, mst: -420, mdt: -360, pst: -480, pdt: -420 };
/** "Tue, 10 Mar 2026 15:00:00 +0000" (RSS dates) -> ms, read here: the engine's Date.parse may not know named zones. 0 = unreadable. */
export function rfcDate(s: string): number {
  const m = s.match(/(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([A-Za-z]+|[+-]\d{4})?/);
  if (!m || MON[m[2].toLowerCase()] == null) return Date.parse(s) || 0;
  const z = m[7] ?? "GMT", off = /^[+-]/.test(z) ? (z[0] === "-" ? -1 : 1) * (Number(z.slice(1, 3)) * 60 + Number(z.slice(3, 5))) : ZONE[z.toLowerCase()] ?? 0;
  return Date.UTC(Number(m[3]), MON[m[2].toLowerCase()], Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0)) - off * 60000;
}
export { lawAd };
export function parseRss(xml: string): RssItem[] {
  return block(xml, "item").map((x) => {
    const g = (t: string) => ent(x.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`))?.[1] ?? "");
    return { title: g("title"), link: g("link"), guid: g("guid") || g("link"), pub: rfcDate(g("pubDate")) };
  }).filter((i) => i.title && i.link);
}
const TOPIC_OF: Record<string, Topic> = { investigation: "investigation", regulator: "regulator", legal: "legal", lawsuit: "lawsuit", solvency: "solvency",
  incident: "incident", accounting: "accounting", leadership: "leadership", deal: "deal", outlook: "outlook", "trade rules": "trade rules" };
// Company names in headlines. A name's first meaningful word is enough when it is distinctive ("Nvidia"); a brand that
// is also an ordinary word counts only capitalized ("Apple", "Target"); a weak first word needs the next one too
// ("Bank of America", "Home Depot", "Capital One"); a short or numeric word counts only as written ("CVS", "3M"); and
// some companies are called something else in headlines (ALIAS). A ticker counts only with its exchange: "(Nasdaq: NVDA)".
const SUFFIX = /\b(inc|incorporated|corp|corporation|co|company|ltd|limited|plc|holdings?|group|n\.?v|s\.?a|ag|se|lp|l\.?p|b\.?m|the|class [a-c]|common stock|ordinary shares|ads|adr)\b\.?|\/[a-z]{2,3}\/|[,()]/gi;
const BRAND = new Set(["apple", "amazon", "oracle", "intuit", "humana", "visa", "allstate", "corning", "paramount", "zillow", "chewy", "nucor", "leidos", "elevance", "target",
  "block", "ball", "match", "snap", "unity", "discover", "progressive", "southern", "shell", "monster", "carrier", "crown", "signet", "toast", "rocket", "lumen", "hess", "ross", "gap", "fox"]);
const WEAK = new Set(["america", "american", "states", "state", "one", "home", "check", "charter", "tower", "express", "electric", "electronic", "advanced", "services", "transfer",
  "mills", "dynamics", "airlines", "citizens", "fifth", "morgan", "johnson", "philip", "eli", "walt", "duke", "wells", "booking", "constellation", "motors", "parcel",
  "semiconductor", "israel", "partner", "phoenix", "big", "formula", "matrix", "nova", "marathon", "kinder", "cardinal", "travelers", "s&p", "first", "united", "general",
  "national", "bank", "capital", "financial", "energy", "health", "medical", "steel", "public", "news", "best", "dollar", "eagle", "sun", "pioneer", "republic", "dominion",
  "edison", "fortune", "chase", "international", "global", "royal", "western", "eastern", "northern", "pacific", "atlantic", "central", "texas", "new", "york", "insurance"]);
const ALIAS: Record<string, string[]> = { GOOGL: ["Google", "Alphabet"], GOOG: ["Google", "Alphabet"], META: ["Facebook", "Instagram"], DIS: ["Disney"], LLY: ["Lilly"], JNJ: ["J&J", "Johnson & Johnson"],
  MMM: ["3M"], BAC: ["BofA", "Bank of America"], JPM: ["JPMorgan", "J.P. Morgan"], PG: ["P&G", "Procter"], KO: ["Coca-Cola"], "BRK-B": ["Berkshire"], ON: ["onsemi"],
  WMT: ["Walmart"], HD: ["Home Depot"], GS: ["Goldman"], MS: ["Morgan Stanley"], WFC: ["Wells Fargo"], T: ["AT&T"], VZ: ["Verizon"], TSM: ["TSMC"], AMD: ["AMD"],
  UPS: ["UPS"], IBM: ["IBM"], GE: ["GE Aerospace"] };
const word = (w: string, cased = false) => /\d/.test(w) || w.length <= 3
  ? new RegExp(`(?<![A-Za-z0-9])${esc(w.toUpperCase())}(?![A-Za-z0-9])`)                         // as written: "CVS", "ICL", "3M"
  : new RegExp(`(?<![A-Za-z0-9])${esc(cased ? titleCase(w) : w)}(?:'s)?(?![A-Za-z0-9])`, cased ? "" : "i");
const phrase = (ws: string[]) => new RegExp(`(?<![A-Za-z0-9])${ws.map(esc).join("\\s+")}(?![A-Za-z0-9])`, "i");
export type Namer = { t: string; name: string; key: string; re: RegExp[] };
export function namers(list: Listed[]): Namer[] {
  const out: Namer[] = [];
  for (const x of list) {
    const core = x[1].replace(/\.com\b/gi, "").replace(SUFFIX, " ").replace(/[^A-Za-z0-9&' .-]+/g, " ").split(/\s+/).map((w) => w.replace(/^[.'-]+|[.'-]+$/g, "")).filter(Boolean);
    const ok = (w: string) => w.length >= 2 && !GENERIC.has(w.toLowerCase());
    const i = core.findIndex(ok), re: RegExp[] = [];
    if (i >= 0) {
      const w = core[i], lw = w.toLowerCase();
      if (BRAND.has(lw)) re.push(word(w, true));
      else if (WEAK.has(lw)) {
        const rest = core.slice(i + 1), j = rest.findIndex((y) => !["of", "&", "and"].includes(y.toLowerCase()));
        if (j >= 0) re.push(phrase([w, ...rest.slice(0, j + 1)]));         // "Bank of America", "Johnson & Johnson", "Capital One"
      } else re.push(word(w));
    }
    for (const a of ALIAS[x[0].toUpperCase()] ?? []) re.push(a.includes(" ") ? phrase(a.split(/\s+/)) : word(a, /^[A-Z][a-z]/.test(a) && BRAND.has(a.toLowerCase())));
    const tk = x[0].split(/[.\-=]/)[0];
    re.push(new RegExp(`\\((?:NASDAQ|Nasdaq|NYSE American|NYSE MKT|NYSEAMERICAN|NYSE|LSE|TSX|TSE|ASX|NSE)\\s?:\\s?${esc(tk)}\\)`));
    out.push({ t: x[0], name: x[1], key: core.slice(0, 2).join(" ").toLowerCase() || x[0], re });
  }
  return out;
}
/** The listed companies a headline names; one company listed twice (ABC, ABC.L) counts once, the US listing. More
 *  than 3 companies: the headline is about the market, not a company. */
export function named(title: string, ns: Namer[]): Namer[] {
  const by = new Map<string, Namer>();
  const abroad = (t: string) => /\.[A-Z]{1,2}$/.test(t);              // an exchange suffix: ".L", ".TO", ".HK"
  for (const n of ns) if (n.re.some((r) => r.test(title))) { const had = by.get(n.key); if (!had || (abroad(had.t) && !abroad(n.t))) by.set(n.key, n); }
  const hit = [...by.values()];
  return hit.length <= 3 ? hit : [];
}
const DOJ_LEGAL = /\b(charg\w*|indict\w*|plead\w*|guilty|sentenc\w*|convict\w*|settle\w*|agrees? to pay|resolv\w*|penalt\w*|fine[sd]?|fraud|brib\w*|sanction\w*|forfeit\w*|sues?|sued|lawsuit|complaint|violat\w*|deferred prosecution)\b/i;
// before the company's name, these words say it is not the subject: "Former Tesla employee", "scheme against Apple"
const NOT_SUBJECT = /\b(former|ex-|employees?|engineers?|executives?|workers?|managers?|contractors?|suppliers?|customers?|of|at|against|from|defraud\w*|victims?|county|school|man|woman)\s*$/i;
/** Is the company the subject of a Justice Department title: named early, before the legal verb, not as someone's employer. */
export function subject(title: string, n: Namer): boolean {
  const verb = title.search(DOJ_LEGAL);
  return n.re.some((r) => {
    const m = r.exec(title);
    return !!m && m.index < 40 && (verb < 0 || m.index < verb) && !NOT_SUBJECT.test(title.slice(0, m.index));
  });
}
export function dojAlerts(items: RssItem[], ns: Namer[], cfg: MarketConfig, m: MState, now: number): MAlert[] {
  const want = cfg.topics.includes("regulator") || cfg.topics.includes("investigation") || cfg.topics.includes("legal");
  if (!want) return [];
  const out: MAlert[] = [];
  for (const it of items) {
    if (iso(it.pub) < iso(cfg.since) || it.pub < now - DOJ_RECENT || !DOJ_LEGAL.test(it.title)) continue;   // its dates are days (noon UTC)
    const id = `d:${it.guid}`;
    if (m.seen[id] != null) continue;
    m.seen[id] = now;
    for (const n of named(it.title, ns).filter((x) => subject(it.title, x))) {
      const urgent = /\b(indicted|charged|pleads? guilty|convicted)\b/i.test(it.title);
      out.push({ id: `${id}:${n.t}`, at: now, ticker: n.t, name: n.name, src: "doj", topic: "regulator", tier: urgent ? "urgent" : "notable",
        title: `${n.t}: ${it.title.slice(0, 120)}`, body: "U.S. Justice Department press release", url: it.link });
    }
  }
  return out;
}
/** Is the company the subject of a headline (not its backer, partner, supplier, rival or ex-employer)? */
export function newsSubject(title: string, n: Namer): boolean {
  return n.re.some((r) => subjectIn(title, r));
}
export function newsAlerts(items: RssItem[], chunk: Listed[], cfg: MarketConfig, now: number): MAlert[] {
  const ns = namers(chunk), out: MAlert[] = [];
  for (const it of items) {
    if (it.pub < cfg.since || it.pub < now - NEWS_RECENT) continue;
    const id = `y:${it.guid}`;                  // the same story is in several groups' feeds: each company's alert is taken once (`take`)
    if (lawAd(it.title)) continue;
    const why = majorWhy(it.title), topic = why ? TOPIC_OF[why] : undefined;
    if (!topic || !cfg.topics.includes(topic)) continue;
    // urgent only for a change at the top of the company the headline is about (named as its subject); otherwise
    // notable: in other news the company named is often only a customer or creditor
    // a headline found more than 2 hours after it was published is listed, not pushed: it is not breaking any more
    const late = now - it.pub > FRESH_MS;
    for (const n of named(it.title, ns).filter((x) => newsSubject(it.title, x)))
      out.push({ id: `${id}:${n.t}`, at: now, ticker: n.t, name: n.name, src: "news", topic, pub: it.pub,
        ...(late ? { silent: true, note: "Found late" } : {}),
        tier: topic === "leadership" && subject(it.title, n) ? "urgent" : "notable",
        title: `${n.t}: ${it.title.slice(0, 120)}`, body: `Headline · ${TOPICS[topic].split(",")[0].toLowerCase()}`, url: it.link });
  }
  return out;
}

// ---------------------------------------------------------------- telling the user (calmly)
const zone = (now: number, cfg: Pick<MarketConfig, "tz" | "tzNext">) => (cfg.tzNext && now >= cfg.tzNext.at ? cfg.tzNext.tz : cfg.tz);
const local = (now: number, cfg: Pick<MarketConfig, "tz" | "tzNext">) => new Date(now + zone(now, cfg) * 60000);
const localDay = (now: number, cfg: Pick<MarketConfig, "tz" | "tzNext">) => local(now, cfg).toISOString().slice(0, 10);
export { inQuiet };                                // one rule for every notification (watch.ts)
const loud = (cfg: MarketConfig, t: Tier) => cfg.now === "all" || (cfg.now === "notable" && t !== "info") || (cfg.now === "urgent" && t === "urgent");
const brief = (a: MAlert): Brief => ({ id: a.id, ticker: a.ticker, title: a.title, tier: a.tier });
/** Many alerts in one notification: the most important one per company (three companies at most), then how many each
 *  company has ("NVDA 14, AAPL 2"), so one busy stock does not fill it. */
function group(title: string, xs: Brief[], id: string): Note {
  const by = new Map<string, number>(), seen = new Set<string>();
  for (const x of xs) by.set(x.ticker, (by.get(x.ticker) ?? 0) + 1);
  const top = xs.slice().sort((a, b) => RANK[a.tier] - RANK[b.tier]).filter((x) => !seen.has(x.ticker) && !!seen.add(x.ticker)).slice(0, 3).map((x) => x.title).join(" · ");
  const many = [...by].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([t, n]) => `${t} ${n}`).join(", ");
  const rest = xs.length - Math.min(3, by.size);
  return { id: noteId(id), title, body: `${top}${rest > 0 ? ` · and ${rest} more${many ? ` (${many})` : ""}` : ""}. Open ProjectInvest to see them.` };
}
const MAX_PENDING = 100;
/** The summary's hour, moved to the end of quiet hours when it falls inside them (or it would never come). */
export function summaryAt(cfg: MarketConfig): number {
  if (!cfg.quiet || cfg.summaryHour < 0) return cfg.summaryHour;
  const [a, b] = cfg.quiet, h = cfg.summaryHour;
  return (a < b ? h >= a && h < b : a !== b && (h >= a || h < b)) ? b : h;
}
/**
 * New alerts -> the list, and what to tell now: right away (by tier, at most `cap` a day, never in quiet hours), held
 * for the morning, or in the day's summary (info items are listed only, unless everything is to notify). The same
 * company and kind (or the same person trading it) within 7 days is listed silently, unless it is louder than before.
 */
/** A headline's words as a key (the same title from two feeds or links). */
const titleKey = (a: MAlert) => (a.src === "news" ? `nt:${normTicker(a.ticker)}:${a.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 90)}` : null);
export function deliver(m: MState, found: MAlert[], cfg: MarketConfig, now: number): Note[] {
  const day = localDay(now, cfg), quiet = inQuiet(now, cfg), notes: Note[] = [], right: Brief[] = [];
  if (m.sentDay !== day) { m.sentDay = day; m.sent = 0; }
  const have = new Set(m.alerts.flatMap((a) => [a.id, ...(a.ids ?? [])]));
  // a headline another site wrote again (the same words, another link) is the same story: taken once
  const told = (a: MAlert) => (a.src === "news" ? m.alerts.some((b) => b.src === "news" && b.ticker === a.ticker && (b.pub ?? b.at) > now - NEWS_RECENT
    && sameStory(a.title, b.title, a.ticker, a.name)) : false);
  const fresh: MAlert[] = [];
  for (const a of found.filter((x) => !have.has(x.id)).sort((x, y) => RANK[x.tier] - RANK[y.tier])) {
    const key = titleKey(a);
    if (key && m.seen[key] != null) continue;
    if (key) m.seen[key] = now;
    fresh.push(a);
  }
  for (const a of fresh) {
    if (a.silent) continue;                         // found late: listed only
    // the same company and kind of news (a probe, a fine and a lawsuit are one kind), or the same person trading it
    const key = `${normTicker(a.ticker)}:${a.who ? a.topic : topicGroup(a.topic)}${a.who ? `:${a.who}` : ""}`, r = m.repeat[key];
    if (r && r[0] > now - REPEAT && RANK[a.tier] >= RANK[r[1]]) a.silent = true;
    else if (a.src === "news" && told(a)) a.silent = true;
    else m.repeat[key] = [now, a.tier];
  }
  // when full: repeats and headlines go first, filings last (they are what can never be read again elsewhere)
  const all = [...fresh, ...m.alerts];
  const cost = (a: MAlert) => (a.silent ? 0 : a.src === "news" ? 1 : a.tier === "info" ? 2 : 3);
  if (all.length > MAX_ALERTS) {
    const drop = new Set(all.map((a, i) => [a, i] as const).sort((x, y) => cost(x[0]) - cost(y[0]) || y[1] - x[1]).slice(0, all.length - MAX_ALERTS).map(([a]) => a));
    m.alerts = all.filter((a) => !drop.has(a));
  } else m.alerts = all;
  const toSummary = (a: MAlert) => { if (cfg.summaryHour >= 0 && (a.tier !== "info" || cfg.now === "all")) m.pending.push(brief(a)); };
  for (const a of fresh.filter((x) => !x.silent)) {
    if (!loud(cfg, a.tier)) toSummary(a);
    else if (quiet) m.held.push(brief(a));
    else if (m.sent < cfg.cap) { right.push(brief(a)); m.sent++; }
    else toSummary(a);
  }
  m.pending = m.pending.slice(-MAX_PENDING);
  if (right.length > 3) notes.push(group(`${right.length} market alerts`, right, `mnow:${right.map((x) => x.id).join("|")}`));
  else notes.push(...right.map((b) => ({ id: noteId(b.id), title: b.title, body: m.alerts.find((a) => a.id === b.id)?.body ?? "" })));
  if (!quiet && m.held.length) {                   // the night is over: what waited, in one notification
    notes.push(group(`${m.held.length} market alert${m.held.length > 1 ? "s" : ""} overnight`, m.held, `mheld:${day}:${m.held.map((x) => x.id).join("|")}`));
    m.held = [];
  }
  const at = summaryAt(cfg);
  if (at >= 0 && local(now, cfg).getUTCHours() >= at && m.sumDay !== day && !quiet) {
    if (m.pending.length) notes.push(group(`Market: ${m.pending.length} alert${m.pending.length > 1 ? "s" : ""} since the last summary`, m.pending, `msum:${day}`));
    m.pending = []; m.sumDay = day;
  }
  return notes;
}

// ---------------------------------------------------------------- one run's market part
const httpErr = (what: string, status: number) => `${what}: ${status < 0 ? "the server refused (HTTP 4xx/5xx)" : `HTTP ${status}`}`;
const msg = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 120);
/** The officials' dataset of this run: its version (null: GitHub did not say) and its rows when "my stocks" downloaded them. */
export type Officials = { sha: string | null; rows: Raw[] | null };
/** A step adds what it found to `out` as it goes and calls `fail` instead of throwing, so what it read is never lost. */
type Step = (out: MAlert[], fail: (why: string) => void, late: () => boolean) => Promise<void>;
const weekday = (now: number) => { const d = new Date(now + nyOffset(now) * HOUR); return d.getUTCDay() >= 1 && d.getUTCDay() <= 5 && d.getUTCHours() >= 6 && d.getUTCHours() < 22; };

/**
 * The market part of one background check (see the top of this file). Returns how many alerts it listed.
 * `deadline`: the whole check's end (ms); `only: "officials"`: just the officials from rows already downloaded (no requests).
 */
export async function checkMarket(env: Env, officials: Officials,
  opts: { budgetMs?: number; deadline?: number; only?: "officials"; flush?: boolean } = {}): Promise<number> {
  const cfg = loadMarketConfig(env);
  if (!cfg?.on || !cfg.markets.length) return 0;
  const start = env.now(), end = Math.min(opts.deadline ?? Infinity, start + (opts.budgetMs ?? MARKET_BUDGET_MS));
  const m = loadMarket(env), u = loadUniverse(env), sc = scopeOf(cfg, u), okAt: Record<string, number> = {};
  tidy(m, cfg, start);
  let count = 0, saved = env.kv.get("market") ?? "", savedAt = start;
  /** Saves the memory (only when it changed), then shows what `deliver` says to: saved first, so shown at most once. */
  const commit = (found: MAlert[]) => {
    const notes = deliver(m, found, cfg, env.now()), json = JSON.stringify(m);
    if (json !== saved) { env.kv.set("market", json); saved = json; savedAt = env.now(); }
    queueNotes(env, notes);                         // shown when the check ends: one notification (watch.ts flushNotes)
    count += found.length;
  };
  const step = async (name: string, sliceMs: number, fn: Step) => {
    if (env.now() > end) return;
    const out: MAlert[] = [], stop = Math.min(end, env.now() + sliceMs);
    let failed: string | null = null;
    try { await fn(out, (why) => { failed = why; }, () => env.now() > stop); } catch (e) { failed = msg(e); }
    const fails = (m.status.fails ??= {});
    if (failed) { m.status.err[name] = failed; fails[name] = (fails[name] ?? 0) + 1; }
    else { okAt[name] = env.now(); delete m.status.err[name]; delete fails[name]; }
    commit(out);
  };
  const appGet = (url: string, accept = "application/json") => env.get(url, { "User-Agent": APP_UA, Accept: accept });
  const take = (xs: MAlert[]) => xs.filter((a) => m.seen[a.id] == null && (m.seen[a.id] = env.now()));

  // officials: whenever the dataset has a version this memory has not read (rows already downloaded cost nothing)
  if (cfg.officials && sc.us) await step("officials", 6000, async (out, fail) => {
    if (officials.sha && officials.sha === m.sha) return;
    let rows = officials.rows;
    if (!rows) {
      if (opts.only || (!officials.sha && m.dlAt && start - m.dlAt < 12 * HOUR)) return;
      const r = await appGet(officials.sha ? datasetAt(officials.sha) : DATASET);
      if (r.status !== 200) return fail(httpErr("dataset", r.status));
      rows = JSON.parse(r.text) as Raw[];
      if (!Array.isArray(rows)) return fail("dataset: not a list");
    }
    m.dlAt = start;
    if (officials.sha) m.sha = officials.sha;
    out.push(...groupReports(take(marketOfficials(rows, cfg, sc, start))));
  });
  if (opts.only) { commit([]); if (opts.flush !== false) flushNotes(env); return count; }

  // the Justice Department (US companies named as the subject of its press releases), every 6 hours
  if (sc.us && sc.usList && start - (m.dojAt ?? 0) >= DOJ_EVERY) await step("justice", 4000, async (out, fail) => {
    const r = await appGet(DOJ, "application/rss+xml,application/xml");
    if (r.status !== 200) return fail(httpErr("Justice Department", r.status));
    out.push(...take(dojAlerts(parseRss(r.text), namers([...sc.byTicker.values()].filter((x) => isUs(x[2]))), cfg, m, start)));
    m.dojAt = start;
  });

  // the day's big movers (US, market hours): one alert per stock and day, with the headline that explains it
  const nyHour = new Date(start + nyOffset(start) * HOUR).getUTCHours();
  if (cfg.topics.includes("move") && sc.us && sc.usList && weekday(start) && nyHour >= 9 && nyHour < 17) await step("big moves", 4000, async (out, fail, late) => {
    const moves: [Listed, number][] = [];
    for (const id of ["day_gainers", "day_losers"] as const) {
      const r = await appGet(MOVERS(id));
      if (r.status !== 200) return fail(httpErr("big moves: Yahoo", r.status));
      moves.push(...bigMoves(r.text, sc));
    }
    const day = nyToday(start);
    for (const [co, ch] of moves) {
      const id = `mv:${co[0]}:${day}`;
      if (m.seen[id] != null || late()) continue;
      let why = "";
      try {
        const r = await appGet(`${YNEWS}?s=${encodeURIComponent(co[0])}&region=US&lang=en-US`, "application/rss+xml,application/xml");
        const ns = namers([co]);
        if (r.status === 200) why = parseRss(r.text).filter((x) => x.pub >= start - DAY && named(x.title, ns).length).sort((a, b) => b.pub - a.pub)[0]?.title ?? "";
      } catch { /* the move alerts without its headline */ }
      out.push(...take([{ id, at: env.now(), ticker: co[0], name: co[1], src: "news", topic: "move", tier: "urgent",
        title: `${co[0]} ${ch > 0 ? "+" : ""}${ch.toFixed(1)}% today${why ? `: ${why.slice(0, 100)}` : ""}`, body: `${co[1]} · a big move in one day${why ? "" : " (no headline found yet)"}`,
        url: `https://finance.yahoo.com/quote/${encodeURIComponent(co[0])}` }]));
    }
  });

  // the SEC: today's company events (urgent ones early), each finished day's 8-K and Form 4 index in full, the Form 4s
  if (cfg.sec.trim() && sc.us && sc.usList) {
    const ua = { "User-Agent": `ProjectInvest-phone/1.0 ${cfg.sec.trim()}`, Accept: "application/json" };
    const firstDay = nyToday(cfg.since), floor = iso(start - CATCH_UP_DAYS * DAY);
    const from = (d?: string) => [d ? nextDay(d) : firstDay, floor].sort().pop()!;
    const insiders = cfg.insiders || cfg.cluster, events = cfg.topics.some((t) => Object.values(ITEMS).some(([x]) => x === t));
    const index = async (form: "4" | "8-K", day: string, at: number) => {
      const r = await env.get(indexUrl(form, day, at), ua);
      if (r.status !== 200) throw new Error(httpErr(`SEC index (${form === "4" ? "Form 4" : "8-K"})`, r.status));
      const idx = parseIndex(r.text);
      if (idx.total >= 10000) throw new Error("SEC index: a day too long to read");
      return idx;
    };
    /** An 8-K with item 5.02 waits to be read: is it the CEO, CFO or chair? */
    const lead = (x: { a: string; c: number; f: string; d: string }) => {
      const q = (m.k502 ??= []);
      if (m.seen[`kl:${x.a}`] == null && !q.some((y) => y.a === x.a) && /\.html?$/i.test(x.f)) q.push({ ...x, n: 0 });
    };
    const queueOf = (idx: Index, day: string) => {
      let n = 0;
      for (const h of idx.hits) {
        const s = h._source, adsh = s.adsh ?? h._id.split(":")[0], file = h._id.slice(h._id.indexOf(":") + 1), co = form4Issuer(h, sc);
        if (s.form !== "4" || !/\.xml$/i.test(file) || !co?.[4] || m.seen[`f4:${adsh}`] != null || m.queue.some((q) => q.a === adsh)) continue;   // the report itself, not an exhibit
        m.queue.push({ a: adsh, c: co[4], f: file, d: s.file_date ?? day, n: 0 }); n++;
      }
      return n;
    };
    if (events && weekday(start) && nyToday(start) >= firstDay && start - (m.k8At ?? 0) >= EVERY && !m.page["8-K"]) await step("events today", 4000, async (out, fail, late) => {
      const today = nyToday(start);
      for (let at = 0; !late();) {                                       // today's so far (the day's full read later catches the rest)
        let idx: Index;
        try { idx = await index("8-K", today, at); } catch (e) { return fail(msg(e)); }
        out.push(...take(eventItems(idx, cfg, sc, env.now(), lead)));
        at += idx.hits.length;
        if (!idx.hits.length || at >= idx.total) { m.k8At = start; return; }
      }
    });
    const listDays = (form: "4" | "8-K", cursor: "f4Day" | "k8Day"): Step => async (out, fail, late) => {
      // a day read in full is asked once more a day later: if it grew (late indexing), it is read again
      const v = m.verify[form];
      if (v && !m.page[form] && lastFullDay(env.now()) > v.day && !late()) {
        let idx: Index;
        try { idx = await index(form, v.day, 0); } catch (e) { return fail(msg(e)); }
        if (idx.total !== v.total) m.page[form] = { day: v.day, from: 0, total: idx.total };
        delete m.verify[form];
      }
      while (!late()) {
        const p = m.page[form], day = p?.day ?? from(m[cursor]), at = p?.from ?? 0;
        if (day > lastFullDay(env.now())) return;
        let idx: Index;
        try { idx = await index(form, day, at); } catch (e) { return fail(msg(e)); }
        if (p && idx.total !== p.total) { m.page[form] = { day, from: 0, total: idx.total }; continue; }   // the day grew meanwhile: again from its start
        const got = form === "4" ? queueOf(idx, day) : out.push(...take(eventItems(idx, cfg, sc, env.now(), lead)));
        const next = at + idx.hits.length;
        if (!idx.hits.length || next >= idx.total) {
          if (!m[cursor] || day > m[cursor]!) m[cursor] = day;
          delete m.page[form];
          m.verify[form] = { day, total: idx.total };
        } else m.page[form] = { day, from: next, total: idx.total };
        if (got || env.now() - savedAt > 5000) commit(out.splice(0));    // a page is read again if the run stops before this: harmless
      }
    };
    if (events) await step("events", 4000, listDays("8-K", "k8Day"));
    if (m.k502?.length) await step("leadership", 4000, async (out, fail, late) => {
      const q = m.k502!;
      for (let k = 0; k < 6 && q.length && !late(); k++) {
        const x = q[0], co = sc.byCik.get(x.c);
        if (!co || m.seen[`kl:${x.a}`] != null || Date.parse(`${x.d}T00:00:00Z`) < env.now() - 7 * DAY) { q.shift(); continue; }
        let r: { status: number; text: string } | null = null;
        try { r = await env.get(`https://www.sec.gov/Archives/edgar/data/${x.c}/${x.a.replace(/-/g, "")}/${x.f.split("/").pop()}`, { ...ua, Accept: "text/html" }); }
        catch { r = null; }
        q.shift();
        if (!r || r.status !== 200) { if (++x.n < 5) q.push(x); return fail(r ? httpErr("8-K", r.status) : "8-K: no answer"); }
        m.seen[`kl:${x.a}`] = env.now();
        const got = leadershipIn(r.text);
        if (got) out.push(...take([{ id: `kc:${x.a}`, at: env.now(), ticker: co[0], name: co[1], src: "event", topic: "leadership", tier: got.tier,
          title: `${co[0]}: ${got.role} change (8-K)`, body: `${co[1]} · ${got.line}`,
          url: `https://www.sec.gov/Archives/edgar/data/${x.c}/${x.a.replace(/-/g, "")}/${x.a}-index.htm` }]));
      }
    });
    if (insiders) await step("insider index", 4000, listDays("4", "f4Day"));
    if (insiders) await step("insiders", 5000, async (out, fail, late) => {
      let ok = 0, failed = 0, why = "";
      const tried = new Set<string>();
      while (m.queue.length && !late() && ok + failed < F4_PER_RUN) {
        const q = m.queue[0], co = sc.byCik.get(q.c);
        if (tried.has(q.a)) break;                                       // every waiting one was tried this run
        const old = Date.parse(`${q.d}T00:00:00Z`) < env.now() - QUEUE_DAYS * DAY;
        if (!co || old || q.d < firstDay || m.seen[`f4:${q.a}`] != null) { m.queue.shift(); if (old && co) m.dropped++; continue; }
        let r: { status: number; text: string } | null = null;
        try { r = await env.get(`https://www.sec.gov/Archives/edgar/data/${q.c}/${q.a.replace(/-/g, "")}/${q.f.split("/").pop()}`, { ...ua, Accept: "application/xml,text/xml" }); }
        catch { r = null; }
        m.queue.shift();
        if (!r || r.status !== 200) {                                    // this one again later, the others first; it is given up only when 3 weeks old
          tried.add(q.a); q.n++; m.queue.push(q); failed++;
          why = r ? httpErr("Form 4", r.status) : "Form 4: no answer";
          continue;
        }
        ok++;
        const f4 = parseForm4(r.text);
        m.seen[`f4:${q.a}`] = env.now();
        if (f4.issuer && f4.issuer !== q.c) continue;                    // about another company: not this one's insider
        const got = insiderAlerts(f4, co, q.a, cfg, env.now(), Date.parse(`${q.d}T00:00:00Z`) + DAY);
        out.push(...take(got.alerts));
        if (got.buy) {
          (m.buys[co[0]] ??= []).push(got.buy);
          const c = clusterAlert(m, co, cfg, env.now());
          if (c) out.push(...take([c]));
        }
      }
      if (failed && !ok) fail(why);                                     // some read: the rest are only retried later, not an outage
    });
  }

  // headlines: the 15 largest US companies every run and one more group of 15 in turn; the markets you added, one
  // group of 15 a run in their own turn (so a big market added does not slow the US news down) (best effort)
  const all = cfg.headlines ? [...sc.byTicker.values()] : [];
  const list = all.filter((x) => isUs(x[2])).sort((a, b) => b[3] - a[3]), added = all.filter((x) => !isUs(x[2])).sort((a, b) => b[3] - a[3]);
  if (added.length) await step("headlines abroad", 2000, async (out, fail) => {
    const chunks = Math.ceil(added.length / NEWS_CHUNK), i = (m.addedCursor ?? 0) % chunks, chunk = added.slice(i * NEWS_CHUNK, (i + 1) * NEWS_CHUNK);
    const r = await appGet(`${YNEWS}?s=${chunk.map((x) => encodeURIComponent(x[0])).join(",")}&region=US&lang=en-US`, "application/rss+xml,application/xml");
    if (r.status !== 200) return fail(httpErr("headlines: Yahoo", r.status));
    out.push(...take(newsAlerts(parseRss(r.text), chunk, cfg, env.now())));
    m.addedCursor = (i + 1) % chunks;
  });
  if (list.length) await step("headlines", 3000, async (out, fail, late) => {
    const chunks = Math.ceil(list.length / NEWS_CHUNK), rest = Math.max(1, chunks - 1);
    const order = chunks > 1 ? [0, 1 + (m.newsCursor % rest)] : [0];
    for (const i of order) {
      if (late()) break;
      const chunk = list.slice(i * NEWS_CHUNK, (i + 1) * NEWS_CHUNK);
      const r = await appGet(`${YNEWS}?s=${chunk.map((x) => encodeURIComponent(x[0])).join(",")}&region=US&lang=en-US`, "application/rss+xml,application/xml");
      if (r.status !== 200) return fail(httpErr("headlines: Yahoo", r.status));
      out.push(...take(newsAlerts(parseRss(r.text), chunk, cfg, env.now())));
      if (i > 0) m.newsCursor = (m.newsCursor + 1) % rest;
    }
  });
  Object.assign(m.status.ok, okAt);
  m.status.at = env.now();
  commit([]);
  if (opts.flush !== false) flushNotes(env);        // on its own (tests); a whole check shows its one notification at its end
  return count;
}
