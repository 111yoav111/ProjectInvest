// "Phone mode" backend: implements the same API as the Python server, but on
// the phone itself. Data = one small JSON document in app-private storage.
import type { Backend, History, LookupHit, Report, ReportBody, ReportMeta, Settings, Snapshot, Trade, WatchItem } from "../api";
import { DEFAULT_SETTINGS, mergeSettings } from "../settingsDefaults";
import { store } from "./storage";
import { historySeries, openPositions, snapshot, type Asset, type Tx } from "./portfolio";
import * as yahoo from "./yahoo";

const KEY = "pi.data.v1";

export type LocalReport = ReportMeta & { body: ReportBody; ext_id?: string };
export type Data = {
  v: 1; next_id: number;
  txs: Tx[]; cash: Record<string, number>; assets: Record<string, Asset>;
  watchlist: { ticker: string; note: string | null; added_at: string }[];
  settings: Partial<Settings>; reports: LocalReport[];
};

export const emptyData = (): Data => ({ v: 1, next_id: 1, txs: [], cash: {}, assets: {}, watchlist: [], settings: {}, reports: [] });

const today = () => new Date().toISOString().slice(0, 10);
const nowSql = () => new Date().toISOString().slice(0, 19).replace("T", " ");
const RANGES: Record<string, number | null> = { "1M": 31, "3M": 92, "6M": 183, YTD: null, "1Y": 366, "3Y": 1098, "5Y": 1830, MAX: 14640 };

export function validTicker(t: string): string {
  const s = t.trim().toUpperCase();
  if (!s || s.length > 24 || !/^[A-Z0-9.\-=^]+$/.test(s)) throw new Error(`Invalid ticker "${t}"`);
  return s;
}

export class LocalBackend implements Backend {
  readonly kind = "phone" as const;
  private data: Data | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private qcache = new Map<string, yahoo.Quote>();

  // ---------------------------------------------------------------- persistence
  async load(): Promise<Data> {
    if (!this.data) this.data = { ...emptyData(), ...(await store.getJson<Partial<Data>>(KEY, {})) } as Data;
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
  async exportData(): Promise<Data> { return JSON.parse(JSON.stringify(await this.load())); }
  async importData(d: Data): Promise<void> {
    if (d?.v !== 1 || !Array.isArray(d.txs)) throw new Error("Not a ProjectInvest phone backup");
    await this.mutate((cur) => Object.assign(cur, emptyData(), d));
  }

  // ---------------------------------------------------------------- prices
  private ttl = async () => (await this.settings()).refresh_seconds * 1000;
  async quotes(tickers: string[], force = false): Promise<Record<string, yahoo.Quote>> {
    const ttl = await this.ttl();
    const now = Date.now();
    const stale = [...new Set(tickers)].filter((t) => force || !this.qcache.has(t) || now - this.qcache.get(t)!.fetched_at * 1000 > ttl);
    if (stale.length) Object.values(await yahoo.quotes(stale)).forEach((q) => this.qcache.set(q.ticker, q));
    const out: Record<string, yahoo.Quote> = {};
    tickers.forEach((t) => { const q = this.qcache.get(t); if (q) out[t] = q; });
    return out;
  }
  private async fxMap(currencies: string[], base: string, force = false): Promise<(c: string) => number | null> {
    const need = [...new Set(currencies)].filter((c) => c !== base);
    const qs = await this.quotes(need.map((c) => yahoo.fxTicker(c, base)), force);
    return (c: string) => (c === base ? 1 : qs[yahoo.fxTicker(c, base)]?.price ?? null);
  }
  private async ensureAsset(d: Data, ticker: string): Promise<void> {
    if (d.assets[ticker]) return;
    const { meta } = await yahoo.quoteWithMeta(ticker);
    try {   // sector/industry come from search results when Yahoo provides them
      const hit = (await yahoo.search(ticker)).find((h) => h.ticker === ticker);
      if (hit?.sector) meta.sector = hit.sector;
      if (hit?.industry) meta.industry = hit.industry;
    } catch { /* optional */ }
    d.assets[ticker] = meta;
  }
  private async priceOf(ticker: string): Promise<yahoo.Quote> {
    const q = (await this.quotes([ticker]))[ticker];
    if (!q) throw new Error(`No price found for ${ticker}. Check the symbol (e.g. TEVA.TA for Tel Aviv, BTC-USD for crypto).`);
    return q;
  }

  // ---------------------------------------------------------------- Backend API
  async portfolio(force = false): Promise<Snapshot> {
    const d = await this.load();
    const base = (await this.settings()).base_currency;
    const tickers = [...openPositions(d.txs).keys()];
    const qs = await this.quotes(tickers, force);
    const fx = await this.fxMap([...Object.values(qs).map((q) => q.currency), ...Object.keys(d.cash)], base, force);
    return snapshot({ txs: d.txs, cash: d.cash, assets: d.assets, base, quotes: qs, fx, provider: "Yahoo (on phone)" });
  }

  async history(range: string, mode: string): Promise<History> {
    const d = await this.load();
    const base = (await this.settings()).base_currency;
    const r = range.toUpperCase();
    if (!(r in RANGES)) throw new Error(`range must be one of ${Object.keys(RANGES).join(", ")}`);
    const now = new Date();
    const start = r === "YTD" ? `${now.getFullYear()}-01-01` : new Date(now.getTime() - RANGES[r]! * 86400000).toISOString().slice(0, 10);
    const m = mode === "current" ? "current" : "actual";
    const tickers = m === "actual" ? [...new Set(d.txs.map((t) => t.ticker))] : [...openPositions(d.txs).keys()];
    const closes: Record<string, Map<string, number>> = {};
    await Promise.all(tickers.map(async (t) => { try { closes[t] = await yahoo.history(t, start); } catch { /* missing */ } }));
    const curs = [...new Set(tickers.map((t) => d.assets[t]?.currency || "USD"))].filter((c) => c !== base);
    const fxCloses: Record<string, Map<string, number>> = {};
    await Promise.all(curs.map(async (c) => { try { fxCloses[c] = await yahoo.history(yahoo.fxTicker(c, base), start); } catch { /* missing */ } }));
    return historySeries({ txs: d.txs, mode: m, base, start, closes, fxCloses, assets: d.assets });
  }

  async setHolding(h: Record<string, unknown>): Promise<unknown> {
    const ticker = validTicker(String(h.ticker ?? ""));
    const q = await this.priceOf(ticker);
    const date = (h.date as string) || today();
    let shares: number, price: number, known: boolean;
    if (h.mode === "shares") {
      shares = Number(h.shares);
      if (!(shares > 0)) throw new Error("shares must be > 0");
      known = h.avg_cost != null && h.avg_cost !== "";
      price = known ? Number(h.avg_cost) : q.price;
    } else {
      const amount = Number(h.amount);
      if (!(amount > 0)) throw new Error("amount must be > 0");
      const cur = String(h.currency || (await this.settings()).base_currency).toUpperCase();
      const rate = (await this.fxMap([cur], q.currency))(cur);
      if (rate == null) throw new Error(`No FX rate ${cur}->${q.currency}`);
      shares = (amount * rate) / q.price;
      known = h.cost_basis != null && h.cost_basis !== "";
      price = known ? (Number(h.cost_basis) * rate) / shares : q.price;
    }
    return this.mutate(async (d) => {
      await this.ensureAsset(d, ticker);
      d.txs = d.txs.filter((t) => t.ticker !== ticker);
      d.txs.push({ id: d.next_id++, ticker, side: "buy", shares, price, fee: 0, date, cost_known: known ? 1 : 0,
                   source: h.mode === "shares" ? "shares" : "amount", note: null });
      return { ok: true };
    });
  }

  deleteHolding(t: string) {
    return this.mutate((d) => { const n = d.txs.length; d.txs = d.txs.filter((x) => x.ticker !== t.toUpperCase()); return { deleted: n - d.txs.length }; });
  }

  async trades(t?: string): Promise<Trade[]> {
    const d = await this.load();
    return d.txs.filter((x) => !t || x.ticker === t.toUpperCase())
      .sort((a, b) => (a.date === b.date ? b.id - a.id : a.date < b.date ? 1 : -1)) as Trade[];
  }

  async addTrade(t: Record<string, unknown>): Promise<{ id: number }> {
    const ticker = validTicker(String(t.ticker ?? ""));
    await this.priceOf(ticker);
    const shares = Number(t.shares), price = Number(t.price), fee = Number(t.fee ?? 0);
    if (!(shares > 0) || !(price >= 0) || !(fee >= 0)) throw new Error("shares must be > 0, price and fee >= 0");
    if (t.side !== "buy" && t.side !== "sell") throw new Error("side must be buy or sell");
    return this.mutate(async (d) => {
      const tx: Tx = { id: d.next_id, ticker, side: t.side as "buy" | "sell", shares, price, fee, date: (t.date as string) || today(),
                       cost_known: 1, source: "trade", note: (t.note as string) ?? null };
      openPositions([...d.txs.filter((x) => x.ticker === ticker), tx]);   // throws on oversell
      await this.ensureAsset(d, ticker);
      d.next_id++;
      d.txs.push(tx);
      return { id: tx.id };
    });
  }

  deleteTrade(id: number) {
    return this.mutate((d) => {
      const row = d.txs.find((x) => x.id === id);
      if (!row) throw new Error(`No transaction ${id}`);
      openPositions(d.txs.filter((x) => x.ticker === row.ticker && x.id !== id));
      d.txs = d.txs.filter((x) => x.id !== id);
      return { ok: true };
    });
  }

  setCash(currency: string, amount: number) {
    return this.mutate((d) => {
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
    await this.priceOf(t);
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

  async reports(): Promise<ReportMeta[]> {
    return (await this.load()).reports.map(({ body, ext_id: _e, ...m }) => ({ ...m, summary: body.summary ?? "" }))
      .sort((a, b) => b.id - a.id);
  }
  async report(id: number): Promise<Report> {
    const r = (await this.load()).reports.find((x) => x.id === id);
    if (!r) throw new Error("report not found");
    return r;
  }
  deleteReport(id: number) { return this.mutate((d) => { d.reports = d.reports.filter((r) => r.id !== id); return { ok: true }; }); }

  /** Store a report produced by the advisor (GitHub sync or pasted code). Dedupes by ext_id. */
  addReport(r: { title: string; kind?: string; tickers?: string[]; created_at?: string; body: ReportBody }, extId?: string): Promise<number | null> {
    if (!r?.body || typeof r.body.summary !== "string") return Promise.reject(new Error("Not a ProjectInvest report"));
    return this.mutate((d) => {
      if (extId && d.reports.some((x) => x.ext_id === extId)) return null;
      const id = d.next_id++;
      d.reports.push({ id, created_at: r.created_at || nowSql(), title: String(r.title || "Advisor report").slice(0, 200),
                       kind: r.kind || "analysis", tickers: (r.tickers ?? r.body.tickers ?? []).map((t) => t.toUpperCase()),
                       source: extId ? "github" : "import", summary: r.body.summary, body: r.body, ext_id: extId });
      return id;
    });
  }
}
