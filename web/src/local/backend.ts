// "Phone mode" backend: implements the same API as the Python server, but on
// the phone itself. Data = one small JSON document in app-private storage.
import { validTx } from "../importer";
import type { Attribution, Dividends, LobbyingAnswer, OfficialTrade, PriceAlert, StockCalendar, Backend, History, SectorDetail, StockDetail, StockSeries, LookupHit, Report, ReportMeta, Settings, Timing, TimingView, Snapshot, StockInsiders, ThesisCheck, ThesisCondition, ThesisInfo, Trade, WatchItem } from "../api";
import { DEFAULT_SETTINGS, mergeSettings } from "../settingsDefaults";
import { store } from "./storage";
import { asOf, closedLately, dividendIncome, explain, historyBuild, historySeries, liveFrame, openPositions, snapshot, tradeDay, splitAdjust, splitFactor, type Asset, type Split, type Tx } from "./portfolio";
import type { Thesis } from "./thesis";
import { analyzeTiming, overnightGap, toDays } from "./timing";
import * as alpaca from "./alpaca";
import * as yahoo from "./yahoo";
import { pool } from "./http";
import { localDay, spanDays } from "../format";
import { stripUnsafeKeys } from "../safe";

const KEY = "pi.data.v1";
const THESES = "pi.theses.v1";            // the thesis tracker: the user's own text, on the phone only
const PLANETS = "pi.planets";          // the user's own planets: names and what they hold
const ALERTS = "pi.price-alerts";      // price levels per ticker (the phone's own)

export type Data = {
  v: 1; next_id: number;
  txs: Tx[]; cash: Record<string, number>; assets: Record<string, Asset>;
  watchlist: { ticker: string; note: string | null; added_at: string }[];
  settings: Partial<Settings>;
};

export const emptyData = (): Data => ({ v: 1, next_id: 1, txs: [], cash: {}, assets: {}, watchlist: [], settings: {} });
/** Only the document's own fields (a backup from elsewhere may carry more: they are never stored). */
const FIELDS = ["v", "next_id", "txs", "cash", "assets", "watchlist", "settings"] as const;
export const pick = (d: Partial<Data>): Partial<Data> =>
  Object.fromEntries(FIELDS.filter((k) => d[k] !== undefined).map((k) => [k, d[k]])) as Partial<Data>;
export const BROKEN = "pi.data.v1.unreadable";       // a saved portfolio the app could not read, kept as it was
export const UNREADABLE = "This phone's saved portfolio could not be read, so nothing was changed and a copy was kept. "
  + "Restore a backup in Settings → Privacy & backup to carry on.";

/** Today's date where the user is (not UTC: an evening trade must not land on tomorrow). */
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const nowSql = () => new Date().toISOString().slice(0, 19).replace("T", " ");
const CLOSED_TTL = 600_000;
const RANGES: Record<string, number | null> = { "1M": 31, "3M": 92, "6M": 183, YTD: null, "1Y": 366, "3Y": 1098, "5Y": 1830, MAX: 14640 };

/** Best guess of a ticker's currency from its suffix (used only until Yahoo answers). */
export function guessCurrency(t: string): string {
  const sfx: Record<string, string> = { TA: "ILS", L: "GBP", TO: "CAD", V: "CAD", DE: "EUR", PA: "EUR", AS: "EUR", MI: "EUR", MC: "EUR",
    SW: "CHF", T: "JPY", HK: "HKD", AX: "AUD", NS: "INR", BO: "INR", KS: "KRW", SA: "BRL" };
  const pair = t.match(/-([A-Z]{3})$/);            // BTC-USD, ETH-EUR (but not BRK-B)
  if (pair) return pair[1];
  const m = t.match(/\.([A-Z]{1,2})$/);
  return (m && sfx[m[1]]) || "USD";
}

export function validTicker(t: string): string {
  const s = t.trim().toUpperCase();
  if (!s || s.length > 24 || !/^[A-Z0-9.\-=^]+$/.test(s)) throw new Error(`Invalid ticker "${t}"`);
  return s;
}

/** A number the user typed, or a readable error (NaN would be stored as null in the JSON document). */
function finite(v: unknown, what: string): number {
  const n = typeof v === "string" && v.trim() === "" ? NaN : Number(v);
  if (!Number.isFinite(n)) throw new Error(`${what} must be a number (got "${String(v)}")`);
  return n;
}

export class LocalBackend implements Backend {
  readonly kind = "phone" as const;
  private data: Data | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private qcache = new Map<string, yahoo.Quote>();

  // ---------------------------------------------------------------- persistence
  async load(): Promise<Data> {
    if (this.data) return this.data;
    const got = await store.readJson<Partial<Data>>(KEY);
    if (got.state === "bad" || (got.state === "ok" && (typeof got.value !== "object" || got.value === null || Array.isArray(got.value)))) {
      // Never replace a saved portfolio the app cannot read with an empty one: keep a copy and stop writing.
      const raw = got.state === "bad" ? got.raw : JSON.stringify(got.value);
      if (!(await store.get(BROKEN))) await store.set(BROKEN, raw);
      throw new Error(UNREADABLE);
    }
    // Two first reads can overlap (settings and prices load together): never let a late one replace a newer write.
    if (!this.data) this.data = { ...emptyData(), ...pick(got.state === "ok" ? got.value : {}) } as Data;
    return this.data;
  }
  /** Serialize writes: read-modify-write under one queue. */
  private mutate<T>(fn: (d: Data) => T | Promise<T>, replace = false): Promise<T> {
    const run = this.chain.then(async () => {
      const d = replace ? emptyData() : await this.load();
      const draft: Data = JSON.parse(JSON.stringify(d));
      const res = await fn(draft);
      await store.setJson(KEY, draft);
      this.data = draft;
      return res;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }
  async exportData(): Promise<Data> {
    const d: Data = JSON.parse(JSON.stringify(await this.load()));
    const src = (d.settings as { sources?: Record<string, unknown> }).sources;
    if (src) { delete src.alpaca_key_id; delete src.alpaca_secret; }      // a key is never in a transfer code or backup file
    for (const t of d.txs) {                 // for the other side's preview: the split since then, when known (never asked for here)
      const f = splitFactor(t, this.splitCache.get(t.ticker)?.list ?? []);
      if (f !== 1) t.split_factor = f;
    }
    return d;
  }
  async importData(d: Data): Promise<void> {
    if (d?.v !== 1 || !Array.isArray(d.txs)) throw new Error("Not a ProjectInvest phone backup");
    const bad = d.txs.findIndex((t) => !validTx(t));             // one damaged trade would leave a portfolio the app cannot read
    if (bad >= 0) throw new Error(`trade ${bad + 1}${d.txs[bad]?.ticker ? ` (${String(d.txs[bad].ticker).slice(0, 20)})` : ""} is damaged. Nothing was changed.`);
    stripUnsafeKeys(d);                       // a file from outside: Object.assign with a "__proto__" key would swap the prototype
    // A code from the PC carries no phone settings (`settings: {}`): keep this phone's own then.
    // A restore may replace a saved portfolio this app could not read (that copy stays under BROKEN).
    const readable = await this.load().then(() => true, () => false);
    await this.mutate((cur) => {
      const settings = d.settings && Object.keys(d.settings).length ? d.settings : cur.settings;
      const mine = (cur.settings as { sources?: Record<string, unknown> }).sources;
      if (mine?.alpaca_key_id && settings !== cur.settings) {          // an imported backup has no key: keep this device's own
        const s = settings as { sources?: Record<string, unknown> };
        s.sources = { ...(s.sources ?? {}), alpaca_key_id: mine.alpaca_key_id, alpaca_secret: mine.alpaca_secret };
      }
      Object.assign(cur, emptyData(), pick(d), { txs: d.txs.map(({ split_factor: _f, ...t }) => t),        // the factor was for a preview only
        settings, assets: { ...cur.assets, ...(d.assets ?? {}) } });
    }, !readable);
  }

  // ---------------------------------------------------------------- prices
  private ttl = async () => (await this.settings()).refresh_seconds * 1000;
  private qerrors = new Map<string, string>();
  private askedAt = new Map<string, number>();               // when a price's last good fetch began (fetched_at: when the answer came)
  private splitCache = new Map<string, { until: number; day: string; list: Split[] }>();     // in memory; asked again on a new day

  private splitsUnread = new Set<string>();     // never read since the app opened: "no splits" is only a guess
  /** The trades all the math uses: as entered, in today's share units where a split came after them.
   *  Only tickers with a row dated before today are looked up (a split whose ex-date is today applies to yesterday's
   *  trades: today's price is already split). A failed lookup keeps the last known list, or "as entered" with a note on the
   *  dashboard, and is asked again after a minute (at once on Refresh: `force`). Same rule as the PC. */
  private async adjusted(txs: Tx[], force = false): Promise<Tx[]> {
    const d = today();
    const old = [...new Set(txs.filter((t) => asOf(t) < d).map((t) => t.ticker))].filter((t) => !t.endsWith("-USD") && !t.includes("="));
    if (!old.length) return txs;
    const now = Date.now(), by: Record<string, Split[]> = {};
    await Promise.all(old.map(async (t) => {
      const hit = this.splitCache.get(t);
      if (hit && now < hit.until && hit.day === d && !(force && this.splitsUnread.has(t))) { by[t] = hit.list; return; }
      try { by[t] = await yahoo.splits(t); this.splitsUnread.delete(t); this.splitCache.set(t, { until: now + 86400000, day: d, list: by[t] }); }
      catch { by[t] = hit?.list ?? []; if (!hit) this.splitsUnread.add(t); this.splitCache.set(t, { until: now + 60000, day: d, list: by[t] }); }
    }));
    return splitAdjust(txs, by);
  }
  /** Open positions; a sale of "too much" is first a sign of a split Yahoo has not told yet. */
  private positions(txs: Tx[]) {
    try { return openPositions(txs); } catch (e) {
      const t = [...this.splitsUnread].find((x) => (e as Error).message.startsWith(`${x}: selling`));
      if (t) throw new Error(`Yahoo is not answering about ${t}'s stock splits, so its share counts may be wrong. Try again in a minute.`, { cause: e });
      throw e;
    }
  }
  async livePrices(tickers: string[]): Promise<Record<string, { price: number; currency: string }>> {
    const qs = await this.quotes(tickers.slice(0, 50));
    return Object.fromEntries(Object.values(qs).filter((q) => q.price > 0).map((q) => [q.ticker, { price: q.price, currency: q.currency }]));
  }
  async quotes(tickers: string[], force = false): Promise<Record<string, yahoo.Quote>> {
    const ttl = await this.ttl();
    const now = Date.now();
    // A market that is closed (no pre, after or night session either) has nothing new: asked every 10 minutes then, not each refresh.
    const age = (q: yahoo.Quote) => (q.market_state === "closed" ? Math.max(ttl, CLOSED_TTL) : ttl);
    const stale = [...new Set(tickers)].filter((t) => { const q = this.qcache.get(t); return force || !q || now - (this.askedAt.get(t) ?? 0) >= age(q) - 1000; });
    if (stale.length) {
      const r = await yahoo.quotes(stale);
      Object.keys(r.quotes).forEach((t) => this.askedAt.set(t, now));      // the page asks every `ttl`: counted from the start, every time is due
      await this.addNight(Object.values(r.quotes));
      Object.values(r.quotes).forEach((q) => { this.qcache.set(q.ticker, q); this.qerrors.delete(q.ticker); });
      Object.entries(r.errors).forEach(([t, e]) => this.qerrors.set(t, e));
    }
    const out: Record<string, yahoo.Quote> = {};
    tickers.forEach((t) => { const q = this.qcache.get(t); if (q) out[t] = q; });   // last good price if a refresh failed
    return out;
  }
  /** The optional night-session prices (local/alpaca.ts) for US stocks Yahoo had none for; nothing without a key. */
  private async addNight(qs: yahoo.Quote[]): Promise<void> {
    const need = qs.filter((q) => q.market_state === "night" && q.currency === "USD" && q.price && q.ext?.session !== "night");
    if (!need.length) return;
    const k = alpaca.keysOf((await this.settings()).sources);
    if (!k) return;
    const got = await alpaca.night(need.map((q) => q.ticker), k);
    for (const q of need) {
      const v = got[q.ticker];
      if (v) q.ext = { session: "night", price: v.price, change_pct: v.price / q.price - 1, time: v.time, source: "Alpaca", estimate: v.estimate };
    }
  }
  /** Planets (local/planets.ts, loaded when the tab opens): the same answers the PC server gives (planets/data.ts). */
  planets = {
    markets: async () => (await import("./planets")).markets(),
    saved: async () => (await import("./planets")).cleanSaved(await store.getJson<unknown>(PLANETS, [])),
    save: async (list: unknown) => { const c = (await import("./planets")).cleanSaved(list); await store.setJson(PLANETS, c); return c; },
    load: async (spec: import("../planets/data").Spec) => {
      const P = await import("./planets");
      return P.load(spec, async (s, prog) => P.build(s, s.portfolio ? (await this.portfolio()).holdings : [], prog));
    },
  };
  async alpacaCheck() { return alpaca.check(alpaca.keysOf((await this.settings()).sources)); }
  private async fxMap(currencies: string[], base: string, force = false): Promise<(c: string) => number | null> {
    const need = [...new Set(currencies)].filter((c) => c !== base);
    const qs = await this.quotes(need.map((c) => yahoo.fxTicker(c, base)), force);
    return (c: string) => (c === base ? 1 : qs[yahoo.fxTicker(c, base)]?.price ?? null);
  }
  private async ensureAsset(d: Data, ticker: string): Promise<void> {
    if (d.assets[ticker] && !d.assets[ticker].pending) return;
    let meta: Asset;
    try {
      meta = (await yahoo.quoteWithMeta(ticker)).meta;
    } catch (e) {
      if (e instanceof yahoo.NotFoundError) throw e;
      // Data source unreachable right now: save the holding anyway; details are filled in later.
      d.assets[ticker] ??= { ticker, name: ticker, kind: ticker.endsWith("-USD") ? "crypto" : "stock",
                             currency: guessCurrency(ticker), exchange: null, sector: null, industry: null, country: null, pending: true };
      return;
    }
    try {   // sector/industry come from search results when Yahoo provides them
      const hit = (await yahoo.search(ticker)).find((h) => h.ticker === ticker);
      if (hit?.sector) meta.sector = hit.sector;
      if (hit?.industry) meta.industry = hit.industry;
    } catch { /* optional */ }
    d.assets[ticker] = meta;
  }
  /** Fresh price for a ticker the user is adding. Distinguishes "no such symbol"
   *  (NotFoundError) from "Yahoo unreachable" (other errors, with the real reason). */
  private async priceOf(ticker: string): Promise<yahoo.Quote> {
    const q = (await this.quotes([ticker], true))[ticker];
    if (q) return q;
    const why = this.qerrors.get(ticker) ?? `No price for ${ticker}`;
    if (why.includes("wasn't found") || why.startsWith("No price available")) throw new yahoo.NotFoundError(why);
    throw new Error(why);
  }
  /** Like priceOf, but returns null (instead of failing) when only the network is the problem. */
  private async priceOrNull(ticker: string): Promise<yahoo.Quote | null> {
    try { return await this.priceOf(ticker); } catch (e) { if (e instanceof yahoo.NotFoundError) throw e; return null; }
  }
  /** Fill in details for holdings that were added while offline. */
  private async refreshPending(tickers: string[]) {
    const d = await this.load();
    const pending = tickers.filter((t) => d.assets[t]?.pending && this.qcache.has(t));
    if (pending.length) await this.mutate(async (dd) => { for (const t of pending) await this.ensureAsset(dd, t); });
  }

  // ---------------------------------------------------------------- Backend API
  async portfolio(force = false): Promise<Snapshot> {
    const d = await this.load();
    const base = (await this.settings()).base_currency;
    const txs = await this.adjusted(d.txs, force);
    const tickers = [...this.positions(txs).keys()];
    const qs = await this.quotes([...tickers, ...closedLately(txs)], force);
    const fx = await this.fxMap([...Object.values(qs).map((q) => q.currency), ...Object.keys(d.cash)], base, force);
    this.refreshPending(tickers).catch(() => undefined);
    const snap = snapshot({ txs, cash: d.cash, assets: d.assets, base, quotes: qs, fx, provider: "Yahoo (on phone)" });
    const errs = Object.fromEntries(tickers.filter((t) => this.qerrors.has(t)).map((t) => [t, this.qerrors.get(t)!]));
    if (Object.keys(errs).length) snap.price_errors = errs;
    const unread = tickers.filter((t) => this.splitsUnread.has(t));
    if (unread.length) snap.splits_unread = unread;
    return snap;
  }

  async history(range: string, mode: string): Promise<History> {
    return historySeries(await this.historyArgs(range, mode));
  }

  /** What moved the portfolio over a range (same as /api/attribution on the PC): 1D from the live prices, the rest
   *  from the daily closes of what was actually held, trades counted as flows. */
  async attribution(range: string): Promise<Attribution> {
    const r = range.trim().toUpperCase();
    const base = (await this.settings()).base_currency;
    if (r !== "1D") return { ...explain(historyBuild({ ...await this.historyArgs(r, "actual"), whole: r === "MAX" }).frame, base), range: r };
    const d = await this.load();
    const txs = await this.adjusted(d.txs);
    const day = today();
    const tickers = [...openPositions(txs).keys(), ...closedLately(txs, day)];
    const qs = await this.quotes(tickers);
    const curs = [...new Set(Object.values(qs).map((q) => q.currency))].filter((c) => c !== base);
    const fq = await this.quotes(curs.map((c) => yahoo.fxTicker(c, base)));
    return { ...explain(liveFrame({ txs, today: day, base, quotes: qs, fxQuote: (c) => fq[yahoo.fxTicker(c, base)] ?? null }), base), range: r };
  }

  /** Dividend income per holding and year, estimated from the trades (the PC's /api/dividends): each stock's dividends are
   *  read once a day (a failed read is asked again after 10 minutes and listed in `unread`). */
  private divCache = new Map<string, { until: number; got: [string, [string, number][]] | null }>();
  async dividends(): Promise<Dividends> {
    const d = await this.load();
    const txs = await this.adjusted(d.txs);
    const base = (await this.settings()).base_currency;
    const now = Date.now(), divs: Record<string, [string, [string, number][]]> = {}, unread: string[] = [];
    const tickers = [...new Set(txs.map((t) => t.ticker))].filter((t) => !t.endsWith("-USD") && !t.includes("=")).sort();
    await pool(tickers, 4, async (t) => {
      let hit = this.divCache.get(t);
      if (!hit || now >= hit.until) {
        const got = await yahoo.dividends(t).catch(() => null);
        this.divCache.set(t, hit = { until: now + (got ? 86_400_000 : 600_000), got });
      }
      if (hit.got) divs[t] = hit.got; else unread.push(t);
    });
    const curs = [...new Set(Object.values(divs).map(([c]) => c))].filter((c) => c !== base);
    const fq = curs.length ? await this.quotes(curs.map((c) => yahoo.fxTicker(c, base))) : {};
    const rates = Object.fromEntries(curs.map((c) => [c, fq[yahoo.fxTicker(c, base)]?.price ?? null]));
    return { ...dividendIncome(txs, divs, rates, base, today()), unread: unread.sort() };
  }

  private closeMemo = new Map<string, { at: number; start: string; day: string; p: Promise<Map<string, number>> }>();
  /** A symbol's daily closes, kept in memory for 10 minutes (as on the PC) and shared by charts that ask at once. */
  private async closes(t: string, start: string): Promise<Map<string, number>> {
    const now = Date.now(), day = today(), hit = this.closeMemo.get(t);
    if (hit && hit.day === day && now - hit.at < 600_000 && hit.start <= start) {
      const m = await hit.p;
      return hit.start === start ? m : new Map([...m].filter(([d]) => d >= start));
    }
    const e = { at: now, start, day, p: yahoo.history(t, start) };
    this.closeMemo.set(t, e);
    e.p.catch(() => { if (this.closeMemo.get(t) === e) this.closeMemo.delete(t); });       // a failed read is asked again
    return e.p;
  }

  private async historyArgs(range: string, mode: string) {
    const d = await this.load();
    const base = (await this.settings()).base_currency;
    const r = range.toUpperCase();
    const days = r in RANGES ? RANGES[r] : spanDays(r);
    if (r !== "YTD" && days == null) throw new Error(`range must be one of ${Object.keys(RANGES).join(", ")} or a span like 90D, 6W, 18M, 2Y`);
    const now = new Date();
    // on the user's own calendar, as the PC (ranges.start_date): the UTC day is a day off in the evening west of UTC
    const back = new Date(now); back.setDate(back.getDate() - days!);
    const start = r === "YTD" ? `${now.getFullYear()}-01-01` : localDay(back);
    const m = mode === "current" ? "current" : "actual";
    const txs = await this.adjusted(d.txs);
    const tickers = m === "actual" ? [...new Set(txs.map((t) => t.ticker))] : [...openPositions(txs).keys()];
    const closes: Record<string, Map<string, number>> = {};
    // Four at a time, as quotes and dividends: a long trade history must not send dozens of requests at once (Yahoo answers 429).
    await pool(tickers, 4, async (t) => { try { closes[t] = await this.closes(t, start); } catch { /* missing */ } });
    const curs = [...new Set(tickers.map((t) => d.assets[t]?.currency || "USD"))].filter((c) => c !== base);
    const fxCloses: Record<string, Map<string, number>> = {};
    await pool(curs, 4, async (c) => { try { fxCloses[c] = await this.closes(yahoo.fxTicker(c, base), start); } catch { /* missing */ } });
    return { txs, mode: m, base, start, closes, fxCloses, assets: d.assets } as const;
  }

  async setHolding(h: Record<string, unknown>): Promise<unknown> {
    const ticker = validTicker(String(h.ticker ?? ""));
    const hasCost = h.avg_cost != null && h.avg_cost !== "";
    // With a buy price we can save even if Yahoo is unreachable right now.
    let q: yahoo.Quote | null;
    try {
      q = h.mode === "shares" && hasCost ? await this.priceOrNull(ticker) : await this.priceOf(ticker);
    } catch (e) {
      if (e instanceof yahoo.NotFoundError || h.mode !== "shares") throw e;
      throw new Error(`${(e as Error).message} Tip: enter your average buy price to save it now; the live price fills in later.`, { cause: e });
    }
    const date = tradeDay(h.date, today());
    let shares: number, price: number, known: boolean;
    if (h.mode === "shares") {
      shares = finite(h.shares, "shares");
      if (!(shares > 0)) throw new Error("shares must be > 0");
      known = hasCost;
      price = known ? finite(h.avg_cost, "avg buy price") : q!.price;
      if (!(price >= 0)) throw new Error("avg buy price must be >= 0");
    } else {
      if (!q) throw new Error("No price right now");
      const amount = finite(h.amount, "amount");
      if (!(amount > 0)) throw new Error("amount must be > 0");
      const cur = String(h.currency || (await this.settings()).base_currency).toUpperCase();
      const rate = (await this.fxMap([cur], q.currency))(cur);
      if (rate == null) throw new Error(`No FX rate ${cur}->${q.currency}`);
      shares = (amount * rate) / q.price;
      known = h.cost_basis != null && h.cost_basis !== "";
      price = known ? (finite(h.cost_basis, "total paid") * rate) / shares : q.price;
      if (!(price >= 0)) throw new Error("total paid must be >= 0");
    }
    return this.mutate(async (d) => {
      await this.ensureAsset(d, ticker);
      d.txs = d.txs.filter((t) => t.ticker !== ticker);
      d.txs.push({ id: d.next_id++, ticker, side: "buy", shares, price, fee: 0, date, cost_known: known ? 1 : 0,
                   source: h.mode === "shares" ? "shares" : "amount", note: null, created_at: today() });
      return { ok: true };
    });
  }

  deleteHolding(t: string) {
    return this.mutate((d) => { const n = d.txs.length; d.txs = d.txs.filter((x) => x.ticker !== t.toUpperCase()); return { deleted: n - d.txs.length }; });
  }

  async trades(t?: string): Promise<Trade[]> {
    const d = await this.load();
    const rows = d.txs.filter((x) => !t || x.ticker === t.toUpperCase());
    const f = new Map((await this.adjusted(rows)).map((x) => [x.id, x.split_factor ?? 1]));      // shown as entered, with the factor
    return rows.map((x) => ({ ...x, split_factor: f.get(x.id) ?? 1 }))
      .sort((a, b) => (a.date === b.date ? b.id - a.id : a.date < b.date ? 1 : -1)) as Trade[];
  }

  async addTrade(t: Record<string, unknown>): Promise<{ id: number }> {
    const ticker = validTicker(String(t.ticker ?? ""));
    await this.priceOrNull(ticker);                // checks the symbol exists; offline is OK (price is given)
    const shares = finite(t.shares, "shares"), price = finite(t.price, "price"), fee = finite(t.fee ?? 0, "fee");
    if (!(shares > 0) || !(price >= 0) || !(fee >= 0)) throw new Error("shares must be > 0, price and fee >= 0");
    if (t.side !== "buy" && t.side !== "sell") throw new Error("side must be buy or sell");
    return this.mutate(async (d) => {
      const tx: Tx = { id: d.next_id, ticker, side: t.side as "buy" | "sell", shares, price, fee, date: tradeDay(t.date, today()),
                       cost_known: 1, source: "trade", note: (t.note as string) ?? null };
      this.positions(await this.adjusted([...d.txs.filter((x) => x.ticker === ticker), tx]));   // throws on oversell
      await this.ensureAsset(d, ticker);
      d.next_id++;
      d.txs.push(tx);
      return { id: tx.id };
    });
  }

  /** All of one stock's trades replaced in one step (an import): checked first, so a refused one leaves what was there. */
  async replaceTrades(t: string, txs: Tx[]): Promise<unknown> {
    const ticker = validTicker(t);
    if (!txs.length) throw new Error("no trades");
    const bad = txs.find((x) => !validTx({ ...x, ticker }));
    if (bad) throw new Error(`${ticker}: a trade in this file is damaged`);
    if (!(await this.load()).assets[ticker]) await this.priceOrNull(ticker);      // a new stock: does the symbol exist? (offline is OK)
    return this.mutate(async (d) => {
      const rows: Tx[] = txs.map((x, i) => {
        const source = x.source === "shares" || x.source === "amount" ? x.source : "trade";
        return { id: d.next_id + i, ticker, side: x.side, shares: x.shares, price: x.price, fee: x.fee ?? 0, date: tradeDay(x.date, today()),
                 cost_known: (x.cost_known ?? 1) ? 1 : 0, source, note: x.note ?? null,
                 ...(source === "trade" ? {} : { created_at: x.created_at?.slice(0, 10) ?? today() }) };
      });
      this.positions(await this.adjusted(rows));                 // throws on a sale of more than was held
      await this.ensureAsset(d, ticker);
      d.txs = [...d.txs.filter((x) => x.ticker !== ticker), ...rows];
      d.next_id += rows.length;
      return { ok: true };
    });
  }

  deleteTrade(id: number) {
    return this.mutate(async (d) => {
      const row = d.txs.find((x) => x.id === id);
      if (!row) throw new Error(`No transaction ${id}`);
      this.positions(await this.adjusted(d.txs.filter((x) => x.ticker === row.ticker && x.id !== id)));
      d.txs = d.txs.filter((x) => x.id !== id);
      return { ok: true };
    });
  }

  setCash(currency: string, amount: number) {
    return this.mutate((d) => {
      amount = finite(amount, "cash amount");
      const c = currency.trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(c)) throw new Error("Currency must be a 3-letter code");
      if (amount === 0) delete d.cash[c]; else d.cash[c] = amount;
      return { ok: true };
    });
  }

  async lookup(q: string): Promise<LookupHit[]> { return yahoo.search(q); }

  /** The watchlist item's own note (empty: none). */
  async watchNote(ticker: string, note: string) {
    const t = validTicker(ticker), n = note.trim().slice(0, 1000) || null;
    return this.mutate((d) => {
      const w = d.watchlist.find((x) => x.ticker === t);
      if (!w) throw new Error(`${t} is not on the watchlist`);
      w.note = n;
      return { ticker: t, note: n };
    });
  }
  /** Price levels (the phone's own, beside the portfolio document): the screens mark a level reached from the price shown,
   *  and the background check tells it once (notify/watch.ts). */
  async priceAlerts(): Promise<PriceAlert[]> {
    const all = await store.getJson<Record<string, PriceAlert>>(ALERTS, {});
    return Object.values(all).filter((a) => a && typeof a.ticker === "string").sort((a, b) => (a.ticker < b.ticker ? -1 : 1));
  }
  async setPriceAlert(ticker: string, below: number | null, above: number | null): Promise<PriceAlert> {
    const t = validTicker(ticker);
    const b = below == null ? null : finite(below, "the 'under' price"), o = above == null ? null : finite(above, "the 'over' price");
    if ((b != null && b <= 0) || (o != null && o <= 0)) throw new Error("Prices must be above 0.");
    if (b != null && o != null && b >= o) throw new Error("The 'under' price must be below the 'over' price.");
    const all = await store.getJson<Record<string, PriceAlert>>(ALERTS, {});
    const a: PriceAlert = { ticker: t, below: b, above: o, below_hit: null, above_hit: null };
    if (b == null && o == null) delete all[t]; else all[t] = a;
    await store.setJson(ALERTS, all);
    return a;
  }

  async watchlist(): Promise<WatchItem[]> {
    const d = await this.load();
    const qs = await this.quotes(d.watchlist.map((w) => w.ticker));
    return d.watchlist.map((w) => ({ ...w, name: d.assets[w.ticker]?.name ?? null, quote: qs[w.ticker] ?? null }));
  }
  async watch(ticker: string) {
    const t = validTicker(ticker);
    await this.priceOrNull(t);
    return this.mutate(async (d) => {
      await this.ensureAsset(d, t);
      const was = d.watchlist.find((w) => w.ticker === t);
      if (was) return { ticker: t };                          // watching again keeps the item's note and date
      d.watchlist = [{ ticker: t, note: null, added_at: nowSql() }, ...d.watchlist];
      return { ticker: t };
    });
  }
  unwatch(t: string) { return this.mutate((d) => { d.watchlist = d.watchlist.filter((w) => w.ticker !== t.toUpperCase()); return { ok: true }; }); }

  async settings(): Promise<Settings> { return mergeSettings(DEFAULT_SETTINGS, (await this.load()).settings); }
  async patchSettings(p: Record<string, unknown>): Promise<Settings> {
    const unknown = Object.keys(p).filter((k) => !(k in DEFAULT_SETTINGS));
    if (unknown.length) throw new Error(`Unknown settings: ${unknown.join(", ")}`);
    if (p.refresh_seconds != null && Number(p.refresh_seconds) < 15) throw new Error("refresh_seconds must be >= 15 (free data sources rate-limit)");
    if (typeof p.base_currency === "string") p.base_currency = p.base_currency.toUpperCase();
    await this.mutate((d) => { d.settings = mergeSettings(d.settings as Settings, p as Partial<Settings>); });
    return this.settings();
  }

  // The advisor runs on the PC only; the phone app has no reports.
  async reports(): Promise<ReportMeta[]> { return []; }
  async report(_id: number): Promise<Report> { throw new Error("Reports are part of the PC app"); }
  async deleteReport(_id: number) { return { ok: true }; }

  async stock(ticker: string): Promise<StockDetail> {
    const t = validTicker(ticker);
    const q = (await this.quotes([t]))[t] ?? null;
    const [d, an] = await Promise.all([yahoo.stockDetail(t, q),
      yahoo.stockAnalysts(t, q?.price ?? null).catch(() => null)]);      // ratings are a side note: a refusal shows the rest
    const a = (await this.load()).assets[t];          // keep the sector we stored when it was added
    return { ...d, ...(an && d.kind === "stock" ? an : {}), sector: d.sector ?? a?.sector ?? null, industry: d.industry ?? a?.industry ?? null };
  }
  stockSeries(ticker: string, range: string): Promise<StockSeries> { return yahoo.series(validTicker(ticker), range); }
  stockCalendar(ticker: string): Promise<StockCalendar> { return yahoo.stockCalendar(validTicker(ticker)); }
  /** Rates and the economic calendar, read on the phone from the official sources (local/macro.ts). */
  macro = async () => (await import("./macro")).macro();
  /** Ten years of yearly figures: SEC filings with the user's contact, else Yahoo (local/fundamentals.ts). */
  stockFinancials = async (ticker: string) => (await import("./fundamentals")).stockFinancials(validTicker(ticker), await this.contact());
  /** Government contracts (USAspending.gov) and lobbying (LDA.gov), read on the phone; null = nothing to show. */
  async stockContracts(ticker: string, name: string) {
    validTicker(ticker);
    return { contracts: await (await import("./gov")).stockContracts(name) };
  }
  async stockLobbying(ticker: string, name: string): Promise<LobbyingAnswer> {
    const t = validTicker(ticker), lob = await import("./lobbying");
    const l = await lob.lobbying(name);
    if (!l?.issues.length) return { lobbying: l, overlap: [], partial: false };
    try {   // officials' trades only when the Insiders tab has already read them: the stock page never starts that
      const people = (await this.ins()).tradersIfRead(t);
      if (!people?.length) return { lobbying: l, overlap: [], partial: false };
      const h = await lob.house();
      return { lobbying: l, overlap: lob.overlap(people, l.issues, h), partial: false, committees_as_of: h.published };
    } catch { return { lobbying: l, overlap: [], partial: false }; }
  }

  /** Time-of-day statistics, computed on the phone (same algorithm as the PC: packages/intraday_timing). */
  private timingCache = new Map<string, { at: number; res: Timing }>();
  // ---------------------------------------------------------------- Insiders (read on the phone, kept in memory only)
  private ins = () => import("./insiders/service");            // loaded with the tab, not with the app
  insidersStatus = async () => (await this.ins()).status();
  insidersOverview = async () => (await this.ins()).overview();
  insidersPerson = async (name: string) => (await this.ins()).person(name);
  insidersExecutive = async (name?: string) => (await this.ins()).executive(name);
  insidersUk = async (company?: string) => (await this.ins()).uk(company);
  insidersEu = async (name?: string) => (await this.ins()).eu(name);
  insidersDefaults = async () => ({ companies: (await this.ins()).DEFAULT_COMPANIES });
  insidersMore = async () => ({ months: (await this.ins()).loadMore() });
  private contact = async () => (await import("./insiders/sec")).contactOf((await this.settings()).sources);
  private whale = () => import("./insiders/whales");
  insidersWhales = async () => (await this.whale()).whales(await this.contact());
  insidersFunds = async (q: string) => (await this.whale()).fundSearch(q, await this.contact());
  insidersFund = async (cik: number) => (await this.whale()).fund(cik, await this.contact());
  insidersFundHistory = async (cik: number, cusip: string) => (await this.whale()).fundHistory(cik, cusip, await this.contact());
  famousFunds = async (t: string, ciks: number[]) => (await this.whale()).famousHolders(t, ciks, await this.contact());
  secFilings = async (t: string) => {
    const { DAYS, daysBefore } = await import("./filings");
    return (await import("./insiders/sec")).secRecent(validTicker(t), await this.contact(), daysBefore(localDay(), DAYS));
  };
  /** Officials' trades in this stock, only when the Insiders tab has read the reports (null otherwise). */
  async officialsIfRead(ticker: string): Promise<OfficialTrade[] | null> {
    return (await this.ins()).tradesIfRead(validTicker(ticker));
  }
  async insidersCompany(ticker: string, _year?: number, quick = false) {
    const t = validTicker(ticker);
    if (quick) return (await this.ins()).company(t, (await this.load()).assets[t]?.name ?? null, true);
    let name = (await this.load()).assets[t]?.name ?? null;
    if (!name) { try { name = (await yahoo.quoteWithMeta(t)).meta.name ?? null; } catch { /* the name is optional */ } }
    const { contactOf } = await import("./insiders/sec");
    return (await this.ins()).company(t, name, false, contactOf((await this.settings()).sources));
  }

  // ---------------------------------------------------------------- thesis tracker (the PC's thesis.py, ported: ./thesis)
  private theses = async () => store.getJson<Record<string, Thesis>>(THESES, {});
  private thesisChain: Promise<unknown> = Promise.resolve();
  private editTheses<T>(fn: (all: Record<string, Thesis>) => T): Promise<T> {
    const run = this.thesisChain.then(async () => { const all = await this.theses(); const r = fn(all); await store.setJson(THESES, all); return r; });
    this.thesisChain = run.catch(() => undefined);
    return run;
  }
  async thesis(ticker: string): Promise<ThesisInfo> {
    const t = validTicker(ticker), row = (await this.theses())[t] ?? null;
    const notes = (await this.load()).txs.filter((x) => x.ticker === t && x.side === "buy" && x.note).map((x) => x.note as string);
    const { METRICS, reviewDue } = await import("./thesis");
    return { ticker: t, thesis: row, review_due: row ? reviewDue(row, today()) : null, buy_note: notes.length ? notes[notes.length - 1] : null,
             metrics: Object.entries(METRICS).map(([id, m]) => ({ id, ...m })) };
  }
  async saveThesis(ticker: string, body: { why: string; conditions: ThesisCondition[] }) {
    const t = validTicker(ticker), { saved } = await import("./thesis");
    return this.editTheses((all) => (all[t] = saved(all[t], t, body.why, body.conditions, today())));
  }
  async thesisReviewed(ticker: string) {
    const t = validTicker(ticker);
    await this.editTheses((all) => { if (all[t]) all[t].reviewed_at = today(); });
    return { ok: true };
  }
  async thesisCheck(ticker: string): Promise<ThesisCheck> {
    const t = validTicker(ticker), row = (await this.theses())[t];
    if (!row) return { ticker: t, conditions: [], failed: [], review_due: null };
    const th = await import("./thesis");
    let facts: Record<string, import("./thesis").Fact> = {};
    if (row.conditions.length) {
      const [q, s] = await Promise.all([yahoo.quoteWithMeta(t).then((x) => x.quote).catch(() => null), yahoo.thesisSummary(t).catch(() => ({}))]);
      facts = th.factsFrom(t, s, q ? { value: q.price, currency: q.currency, as_of: q.market_time ? new Date(q.market_time * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "" } : null);
    }
    const rows = th.evaluate(row.conditions, facts);
    return { ticker: t, conditions: rows, failed: rows.filter((r) => r.status === "failed").map((r) => r.text), review_due: th.reviewDue(row, today()) };
  }

  /** The stock page's insiders box: the same summary as the PC's, from what the phone reads itself (officials over the
   *  Insiders tab's window of months, company insiders from SEC Form 4 or Yahoo). */
  async insidersSummary(ticker: string): Promise<StockInsiders> {
    const c = await this.insidersCompany(ticker);
    const { stockSummary } = await import("./insiders/summary");
    const months = (await this.ins()).windowMonths();
    return stockSummary({ ticker: c.ticker, partial: !!(c as { partial?: boolean }).partial, insiders: c.insider_trades, officials: c.officials.trades,
      insiderSource: c.insider_source ?? null, gaps: [...c.gaps, `Officials: the last ${months} months of reports (the Insiders tab can load more).`] });
  }

  async timing(ticker: string, view: TimingView): Promise<Timing> {
    const t = validTicker(ticker), key = `${t}|${view}`;
    const hit = this.timingCache.get(key);
    if (hit && Date.now() - hit.at < 600_000) return hit.res;
    const [{ bars, step, timezone }, daily] = await Promise.all([yahoo.intradayBars(t, view), yahoo.dailyOpenClose(t).catch(() => null)]);
    const d = toDays(bars, step);
    if (!d.dates.length) throw new Error(`No complete trading days for ${t}`);
    const res: Timing = { ...analyzeTiming(d), overnight: daily ? overnightGap(daily.open, daily.close, daily.dates) : null, ticker: t, view, timezone, dropped_days: d.dropped_days, source: "Yahoo Finance (on phone)", fetched_at: Date.now() / 1000 };
    this.timingCache.set(key, { at: Date.now(), res });
    return res;
  }

  /** Sector page: its index fund, big companies (plus the ones you hold) and news. */
  async sector(name: string): Promise<SectorDetail> {
    const d = await this.load();
    const mine = [...openPositions(await this.adjusted(d.txs)).keys()].filter((t) => d.assets[t]?.sector === name);
    const cfg = yahoo.sectorConfig(name);
    const q = cfg ? (await this.quotes([cfg.etf]))[cfg.etf] ?? null : null;
    return yahoo.sectorDetail(name, q, mine);
  }
}
