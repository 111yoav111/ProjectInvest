export type Holding = {
  ticker: string; name: string; kind: string | null; sector: string | null; industry: string | null;
  country: string | null; currency: string; shares: number; price: number; prev_close: number | null;
  change_pct: number | null; avg_cost: number | null; value: number; cost: number | null; pl: number | null;
  pl_pct: number | null; day_change: number | null; realized: number; weight: number; first_date: string | null;
  // Phone app (Yahoo intraday data); absent from the PC server.
  market_state?: MarketState; market_time?: number | null;
  ext_session?: "pre" | "post" | null; ext_price?: number | null; ext_change_pct?: number | null; ext_change?: number | null;
  ext_time?: number | null;
};
export type MarketState = "open" | "pre" | "post" | "closed" | "24h";
export type Group = { name: string; value: number; weight: number };
export type Snapshot = {
  base_currency: string; total_value: number; invested_value: number; cash_value: number;
  day_change: number; day_change_pct: number | null; total_cost: number | null; total_pl: number | null;
  total_pl_pct: number | null; cost_coverage: number | null; holdings: Holding[];
  cash: { currency: string; amount: number; value: number | null }[]; missing_quotes: string[];
  by_sector: Group[]; by_kind: Group[]; provider: string; as_of: number;
  // Phone app extras:
  market?: { state: "open" | "pre" | "post" | "closed"; last_trade: number | null };
  ext_change?: number | null;          // value change in pre-market / after-hours vs the regular close
  ext_session?: "pre" | "post" | null;
  price_errors?: Record<string, string>;
};
export type History = { base_currency: string; mode: string; points: { date: string; value: number }[] };
/** Everything the stock page shows (phone: from Yahoo; PC server: from yfinance, with fundamentals). */
export type StockDetail = {
  ticker: string; name: string; exchange: string | null; currency: string; kind: string | null;
  sector: string | null; industry: string | null;
  quote: { price: number; prev_close: number | null; change_pct: number | null; market_state?: MarketState | null;
           market_time?: number | null; ext?: { session: "pre" | "post"; price: number; change_pct: number; time: number } | null } | null;
  day?: { high: number | null; low: number | null; volume: number | null } | null;
  range_52w?: [number, number] | null;
  stats?: { ret_1m: number | null; ret_3m: number | null; ret_1y: number | null; off_high: number | null; volatility: number | null } | null;
  fundamentals?: { market_cap?: string | null; pe_ttm?: number | null; pe_fwd?: number | null; dividend_yield_pct?: number | null;
                   beta?: number | null; about?: string | null;
                   rev_growth?: number | null; op_margin?: number | null; net_margin?: number | null;
                   debt_to_equity?: number | null; free_cash_flow?: string | null } | null;
  analysts?: { buy_pct?: number | null; target_mean?: number | null; upside_pct?: number | null; n?: number | null;
               rating?: string | null;
               mix?: { strong_buy: number; buy: number; hold: number; sell: number; strong_sell: number } | null;
               recent?: { date: string; firm: string; action: string; grade: string | null }[] } | null;
  /** What the company does (the ⓘ panel). */
  about?: { summary: string; url: string | null; source: string } | null;
  profile?: { country?: string | null; employees?: number | null; website?: string | null } | null;
  /** Trend facts from daily prices (no opinion). */
  technicals?: { sma50: number | null; sma200: number | null; vs_sma50: number | null; vs_sma200: number | null;
                 rsi14: number | null; trend: "up" | "down" | "mixed" | null } | null;
  news: { title: string; publisher: string | null; url: string; time: number | null }[];
  source: string;
};
export type StockSeries = {
  range: string; currency: string; prev_close: number | null;
  points: { t: number; p: number; ext?: boolean }[];       // t = epoch seconds; ext = pre/after-hours bar
};
export const STOCK_RANGES = ["1D", "5D", "1M", "6M", "1Y", "5Y"] as const;

/** One company in a sector, with the numbers needed to compare it with the sector index. */
export type SectorMember = {
  ticker: string; name: string; currency: string; price: number | null; change_pct: number | null;
  ret_3m: number | null; ret_1y: number | null; volatility: number | null;
};
export type SectorDetail = {
  sector: string;
  etf: { ticker: string; name: string } | null;          // the sector's index fund (null = no index for this sector)
  etf_detail: StockDetail | null;
  benchmark: { ticker: string; ret_1m: number | null; ret_3m: number | null; ret_1y: number | null } | null;
  members: SectorMember[];
  news: StockDetail["news"];
  source: string;
};

export type Trade = {
  id: number; ticker: string; side: "buy" | "sell"; shares: number; price: number; fee: number;
  date: string; cost_known: number; source: string; note: string | null;
};
export type Quote = { ticker: string; price: number; prev_close: number | null; currency: string; change_pct: number | null };
export type WatchItem = { ticker: string; note: string | null; added_at: string; name: string | null; quote: Quote | null };
export type LookupHit = { ticker: string; name: string | null; exchange: string | null; kind: string; sector?: string | null; industry?: string | null };

export type Profile = {
  configured: boolean; risk_tolerance: string | null; horizon: string | null; styles: string[];
  avoid_sectors: string[]; max_position_pct: number | null; notes: string;
};
export type Accent = "blue" | "emerald" | "violet";
export type Settings = {
  base_currency: string; refresh_seconds: number;
  layout: { main_chart: "holdings" | "sector" | "kind"; show_sector_chart: boolean; show_history: boolean;
            show_table: boolean; history_range: string; history_mode: "actual" | "current"; accent?: Accent };
  profile: Profile;
  scans: { daily_report: { enabled: boolean; time: string; scope: string };
           alerts: { enabled: boolean; move_pct: number; news: boolean }; default_universe: string };
  agent: { allow_portfolio_edits: "never" | "on_request"; web_chat: boolean };
};

export type Source = { title?: string; url: string };
export type Chart =
  | { type: "bar"; title?: string; unit?: string; labels: string[]; values: number[] }
  | { type: "line"; title?: string; unit?: string; series: { name: string; points: [string, number][] }[] };
export type Section = {
  id?: string; title: string; signal?: "bullish" | "bearish" | "neutral" | "mixed" | "n/a";
  points?: string[]; sources?: Source[]; chart?: Chart;
};
export type ReportBody = {
  summary: string; tickers?: string[]; sections?: Section[];
  ai_opinion?: { stance?: string; text: string; risks?: string[]; confidence?: string };
  data_gaps?: string[];
  prices?: Record<string, number>;
  /** Stamped by `report save`: prices checked against the market when the report was saved. */
  checked?: { at: string; prices?: Record<string, { price: number; currency?: string; last_trade?: string }>; unverified?: string[]; sources?: number };
};
export type ReportMeta = { id: number; created_at: string; title: string; kind: string; tickers: string[]; source: string; summary: string };
export type Report = ReportMeta & { body: ReportBody };

export interface Backend {
  readonly kind: "server" | "phone";
  portfolio(force?: boolean): Promise<Snapshot>;
  history(range: string, mode: string): Promise<History>;
  setHolding(h: Record<string, unknown>): Promise<unknown>;
  deleteHolding(t: string): Promise<unknown>;
  trades(t?: string): Promise<Trade[]>;
  addTrade(t: Record<string, unknown>): Promise<{ id: number }>;
  deleteTrade(id: number): Promise<unknown>;
  setCash(currency: string, amount: number): Promise<unknown>;
  lookup(q: string): Promise<LookupHit[]>;
  watchlist(): Promise<WatchItem[]>;
  watch(ticker: string): Promise<unknown>;
  unwatch(t: string): Promise<unknown>;
  settings(): Promise<Settings>;
  patchSettings(p: Record<string, unknown>): Promise<Settings>;
  reports(): Promise<ReportMeta[]>;
  report(id: number): Promise<Report>;
  deleteReport(id: number): Promise<unknown>;
  stock(ticker: string): Promise<StockDetail>;
  stockSeries(ticker: string, range: string): Promise<StockSeries>;
  sector(name: string): Promise<SectorDetail>;
}

/** Talks to the Python server: same origin on the PC, or your PC's address
 *  (e.g. over Tailscale) from the phone app, with an access token. */
export class ServerBackend implements Backend {
  readonly kind = "server" as const;
  constructor(readonly base = "", readonly token: string | null = null) {}

  headers(json = false): Record<string, string> {
    const h: Record<string, string> = {};
    if (json) h["Content-Type"] = "application/json";
    if (this.token) h["X-Invest-Token"] = this.token;
    return h;
  }

  async req<T>(method: string, url: string, body?: unknown): Promise<T> {
    const r = await fetch(this.base + url, {
      method, headers: this.headers(body !== undefined),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!r.ok) {
      let msg = `${r.status} ${r.statusText}`;
      try {
        const j = await r.json();
        msg = typeof j.detail === "string" ? j.detail : JSON.stringify(j.detail ?? j);
      } catch { /* not json */ }
      throw new Error(msg);
    }
    return r.json() as Promise<T>;
  }

  portfolio = (force = false) => this.req<Snapshot>("GET", `/api/portfolio${force ? "?force=true" : ""}`);
  history = (range: string, mode: string) => this.req<History>("GET", `/api/history?range=${range}&mode=${mode}`);
  setHolding = (h: Record<string, unknown>) => this.req("POST", "/api/holdings", h);
  deleteHolding = (t: string) => this.req("DELETE", `/api/holdings/${encodeURIComponent(t)}`);
  trades = (t?: string) => this.req<Trade[]>("GET", `/api/transactions${t ? `?ticker=${encodeURIComponent(t)}` : ""}`);
  addTrade = (t: Record<string, unknown>) => this.req<{ id: number }>("POST", "/api/transactions", t);
  deleteTrade = (id: number) => this.req("DELETE", `/api/transactions/${id}`);
  setCash = (currency: string, amount: number) => this.req("PUT", "/api/cash", { currency, amount });
  lookup = (q: string) => this.req<LookupHit[]>("GET", `/api/lookup?q=${encodeURIComponent(q)}`);
  watchlist = () => this.req<WatchItem[]>("GET", "/api/watchlist");
  watch = (ticker: string) => this.req("POST", "/api/watchlist", { ticker });
  unwatch = (t: string) => this.req("DELETE", `/api/watchlist/${encodeURIComponent(t)}`);
  settings = () => this.req<Settings>("GET", "/api/settings");
  patchSettings = (p: Record<string, unknown>) => this.req<Settings>("PATCH", "/api/settings", p);
  reports = () => this.req<ReportMeta[]>("GET", "/api/reports");
  report = (id: number) => this.req<Report>("GET", `/api/reports/${id}`);
  deleteReport = (id: number) => this.req("DELETE", `/api/reports/${id}`);
  stock = (t: string) => this.req<StockDetail>("GET", `/api/stock/${encodeURIComponent(t)}`);
  stockSeries = (t: string, range: string) => this.req<StockSeries>("GET", `/api/stock/${encodeURIComponent(t)}/series?range=${range}`);
  sector = (name: string) => this.req<SectorDetail>("GET", `/api/sector/${encodeURIComponent(name)}`);
}

let active: Backend = new ServerBackend();
const listeners = new Set<() => void>();

/** Switch where data comes from (phone storage or a ProjectInvest server). */
export function setBackend(b: Backend) {
  active = b;
  listeners.forEach((f) => f());
}
export const getBackend = () => active;
export function onBackendChange(f: () => void) { listeners.add(f); return () => { listeners.delete(f); }; }

/** The UI calls `api.x()`; it is forwarded to the active backend. */
export const api: Omit<Backend, "kind"> = {
  portfolio: (force) => active.portfolio(force),
  history: (r, m) => active.history(r, m),
  setHolding: (h) => active.setHolding(h),
  deleteHolding: (t) => active.deleteHolding(t),
  trades: (t) => active.trades(t),
  addTrade: (t) => active.addTrade(t),
  deleteTrade: (id) => active.deleteTrade(id),
  setCash: (c, a) => active.setCash(c, a),
  lookup: (q) => active.lookup(q),
  watchlist: () => active.watchlist(),
  watch: (t) => active.watch(t),
  unwatch: (t) => active.unwatch(t),
  settings: () => active.settings(),
  patchSettings: (p) => active.patchSettings(p),
  reports: () => active.reports(),
  report: (id) => active.report(id),
  deleteReport: (id) => active.deleteReport(id),
  stock: (t) => active.stock(t),
  stockSeries: (t, r) => active.stockSeries(t, r),
  sector: (n) => active.sector(n),
};
