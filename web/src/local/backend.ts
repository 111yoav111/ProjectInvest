// "Phone mode" backend: implements the same API as the Python server, but on
// the phone itself. Data = one small JSON document in app-private storage.
import { validTx } from "../importer";
import type { Attribution, StockCalendar, Backend, History, SectorDetail, StockDetail, StockSeries, LookupHit, Report, ReportMeta, Settings, Timing, TimingView, Snapshot, Trade, WatchItem } from "../api";
import { DEFAULT_SETTINGS, mergeSettings } from "../settingsDefaults";
import { store } from "./storage";
import { asOf, closedLately, explain, historyBuild, historySeries, liveFrame, openPositions, snapshot, tradeDay, splitAdjust, type Asset, type Split, type Tx } from "./portfolio";
import { analyzeTiming, overnightGap, toDays } from "./timing";
import * as alpaca from "./alpaca";
import * as yahoo from "./yahoo";
import { localDay, spanDays } from "../format";
import { stripUnsafeKeys } from "../safe";

const KEY = "pi.data.v1";

export type Data = {
  v: 1; next_id: number;
  txs: Tx[]; cash: Record<string, number>; assets: Record<string, Asset>;
  watchlist: { ticker: string; note: string | null; added_at: string }[];
  settings: Partial<Settings>;
};

export const emptyData = (): Data => ({ v: 1, next_id: 1, txs: [], cash: {}, assets: {}, watchlist: [], settings: {} });

/** Today's date where the user is (not UTC: an evening trade must not land on tomorrow). */
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const nowSql = () => new Date().toISOString().slice(0, 19).replace("T", " ");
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
    const got = await store.getJson<Partial<Data>>(KEY, {});
    // Two first reads can overlap (settings and prices load together): never let a late one replace a newer write.
    if (!this.data) this.data = { ...emptyData(), ...got } as Data;
    return this.data;
  }
  /** Serialize writes: read-modify-write under one queue. */
  private mutate<T>(fn: (d: Data) => T | Promise<T>): Promise<T> {
    const run = this.chain.then(async () => {
      const d = await this.load();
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
    return d;
  }
  async importData(d: Data): Promise<void> {
    if (d?.v !== 1 || !Array.isArray(d.txs)) throw new Error("Not a ProjectInvest phone backup");
    stripUnsafeKeys(d);                       // a file from outside: Object.assign with a "__proto__" key would swap the prototype
    // A code from the PC carries no phone settings (`settings: {}`): keep this phone's own then.
    await this.mutate((cur) => {
      const settings = d.settings && Object.keys(d.settings).length ? d.settings : cur.settings;
      const mine = (cur.settings as { sources?: Record<string, unknown> }).sources;
      if (mine?.alpaca_key_id && settings !== cur.settings) {          // an imported backup has no key: keep this device's own
        const s = settings as { sources?: Record<string, unknown> };
        s.sources = { ...(s.sources ?? {}), alpaca_key_id: mine.alpaca_key_id, alpaca_secret: mine.alpaca_secret };
      }
      Object.assign(cur, emptyData(), d, { settings, assets: { ...cur.assets, ...(d.assets ?? {}) } });
    });
  }

  // ---------------------------------------------------------------- prices
  private ttl = async () => (await this.settings()).refresh_seconds * 1000;
  private qerrors = new Map<string, string>();
  private splitCache = new Map<string, { until: number; day: string; list: Split[] }>();     // in memory; asked again on a new day

  /** The trades all the math uses: as entered, in today's share units where a split came after them.
   *  Only tickers with a row dated before today are looked up (a split whose ex-date is today applies to yesterday's
   *  trades: today's price is already split); a failed lookup means "as entered" for 10 minutes. Same rule as the PC. */
  private async adjusted(txs: Tx[]): Promise<Tx[]> {
    const d = today();
    const old = [...new Set(txs.filter((t) => asOf(t) < d).map((t) => t.ticker))].filter((t) => !t.endsWith("-USD") && !t.includes("="));
    if (!old.length) return txs;
    const now = Date.now(), by: Record<string, Split[]> = {};
    await Promise.all(old.map(async (t) => {
      const hit = this.splitCache.get(t);
      if (hit && now < hit.until && hit.day === d) { by[t] = hit.list; return; }
      try { by[t] = await yahoo.splits(t); this.splitCache.set(t, { until: now + 86400000, day: d, list: by[t] }); }
      catch { by[t] = []; this.splitCache.set(t, { until: now + 600000, day: d, list: [] }); }
    }));
    return splitAdjust(txs, by);
  }
  async livePrices(tickers: string[]): Promise<Record<string, { price: number; currency: string }>> {
    const qs = await this.quotes(tickers.slice(0, 50));
    return Object.fromEntries(Object.values(qs).filter((q) => q.price > 0).map((q) => [q.ticker, { price: q.price, currency: q.currency }]));
  }
  async quotes(tickers: string[], force = false): Promise<Record<string, yahoo.Quote>> {
    const ttl = await this.ttl();
    const now = Date.now();
    const stale = [...new Set(tickers)].filter((t) => force || !this.qcache.has(t) || now - this.qcache.get(t)!.fetched_at * 1000 > ttl);
    if (stale.length) {
      const r = await yahoo.quotes(stale);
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
    const txs = await this.adjusted(d.txs);
    const tickers = [...openPositions(txs).keys()];
    const qs = await this.quotes([...tickers, ...closedLately(txs)], force);
    const fx = await this.fxMap([...Object.values(qs).map((q) => q.currency), ...Object.keys(d.cash)], base, force);
    this.refreshPending(tickers).catch(() => undefined);
    const snap = snapshot({ txs, cash: d.cash, assets: d.assets, base, quotes: qs, fx, provider: "Yahoo (on phone)" });
    const errs = Object.fromEntries(tickers.filter((t) => this.qerrors.has(t)).map((t) => [t, this.qerrors.get(t)!]));
    if (Object.keys(errs).length) snap.price_errors = errs;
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
    await Promise.all(tickers.map(async (t) => { try { closes[t] = await yahoo.history(t, start); } catch { /* missing */ } }));
    const curs = [...new Set(tickers.map((t) => d.assets[t]?.currency || "USD"))].filter((c) => c !== base);
    const fxCloses: Record<string, Map<string, number>> = {};
    await Promise.all(curs.map(async (c) => { try { fxCloses[c] = await yahoo.history(yahoo.fxTicker(c, base), start); } catch { /* missing */ } }));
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
      openPositions(await this.adjusted([...d.txs.filter((x) => x.ticker === ticker), tx]));   // throws on oversell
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
      openPositions(await this.adjusted(rows));                 // throws on a sale of more than was held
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
      openPositions(await this.adjusted(d.txs.filter((x) => x.ticker === row.ticker && x.id !== id)));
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
      d.watchlist = [{ ticker: t, note: null, added_at: nowSql() }, ...d.watchlist.filter((w) => w.ticker !== t)];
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
    const d = await yahoo.stockDetail(t, q);
    const a = (await this.load()).assets[t];          // keep the sector we stored when it was added
    return { ...d, sector: d.sector ?? a?.sector ?? null, industry: d.industry ?? a?.industry ?? null };
  }
  stockSeries(ticker: string, range: string): Promise<StockSeries> { return yahoo.series(validTicker(ticker), range); }
  stockCalendar(ticker: string): Promise<StockCalendar> { return yahoo.stockCalendar(validTicker(ticker)); }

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
  async insidersCompany(ticker: string, _year?: number, quick = false) {
    const t = validTicker(ticker);
    if (quick) return (await this.ins()).company(t, (await this.load()).assets[t]?.name ?? null, true);
    let name = (await this.load()).assets[t]?.name ?? null;
    if (!name) { try { name = (await yahoo.quoteWithMeta(t)).meta.name ?? null; } catch { /* the name is optional */ } }
    return (await this.ins()).company(t, name);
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
