export type Holding = {
  ticker: string; name: string; kind: string | null; sector: string | null; industry: string | null;
  country: string | null; currency: string; shares: number; price: number; prev_close: number | null;
  change_pct: number | null; avg_cost: number | null; value: number; cost: number | null; pl: number | null;
  pl_pct: number | null; day_change: number | null; realized: number; weight: number; first_date: string | null;
};
export type Group = { name: string; value: number; weight: number };
export type Snapshot = {
  base_currency: string; total_value: number; invested_value: number; cash_value: number;
  day_change: number; day_change_pct: number | null; total_cost: number | null; total_pl: number | null;
  total_pl_pct: number | null; cost_coverage: number | null; holdings: Holding[];
  cash: { currency: string; amount: number; value: number | null }[]; missing_quotes: string[];
  by_sector: Group[]; by_kind: Group[]; provider: string; as_of: number;
};
export type History = { base_currency: string; mode: string; points: { date: string; value: number }[] };
export type Trade = {
  id: number; ticker: string; side: "buy" | "sell"; shares: number; price: number; fee: number;
  date: string; cost_known: number; source: string; note: string | null;
};
export type Quote = { ticker: string; price: number; prev_close: number | null; currency: string; change_pct: number | null };
export type WatchItem = { ticker: string; note: string | null; added_at: string; name: string | null; quote: Quote | null };
export type LookupHit = { ticker: string; name: string | null; exchange: string | null; kind: string };

export type Profile = {
  configured: boolean; risk_tolerance: string | null; horizon: string | null; styles: string[];
  avoid_sectors: string[]; max_position_pct: number | null; notes: string;
};
export type Settings = {
  base_currency: string; refresh_seconds: number;
  layout: { main_chart: "holdings" | "sector" | "kind"; show_sector_chart: boolean; show_history: boolean;
            show_table: boolean; history_range: string; history_mode: "actual" | "current" };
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
};
export type ReportMeta = { id: number; created_at: string; title: string; kind: string; tickers: string[]; source: string; summary: string };
export type Report = ReportMeta & { body: ReportBody };

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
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

export const api = {
  portfolio: (force = false) => req<Snapshot>("GET", `/api/portfolio${force ? "?force=true" : ""}`),
  history: (range: string, mode: string) => req<History>("GET", `/api/history?range=${range}&mode=${mode}`),
  setHolding: (h: Record<string, unknown>) => req("POST", "/api/holdings", h),
  deleteHolding: (t: string) => req("DELETE", `/api/holdings/${encodeURIComponent(t)}`),
  trades: (t?: string) => req<Trade[]>("GET", `/api/transactions${t ? `?ticker=${encodeURIComponent(t)}` : ""}`),
  addTrade: (t: Record<string, unknown>) => req<{ id: number }>("POST", "/api/transactions", t),
  deleteTrade: (id: number) => req("DELETE", `/api/transactions/${id}`),
  setCash: (currency: string, amount: number) => req("PUT", "/api/cash", { currency, amount }),
  lookup: (q: string) => req<LookupHit[]>("GET", `/api/lookup?q=${encodeURIComponent(q)}`),
  watchlist: () => req<WatchItem[]>("GET", "/api/watchlist"),
  watch: (ticker: string) => req("POST", "/api/watchlist", { ticker }),
  unwatch: (t: string) => req("DELETE", `/api/watchlist/${encodeURIComponent(t)}`),
  settings: () => req<Settings>("GET", "/api/settings"),
  patchSettings: (p: Record<string, unknown>) => req<Settings>("PATCH", "/api/settings", p),
  reports: () => req<ReportMeta[]>("GET", "/api/reports"),
  report: (id: number) => req<Report>("GET", `/api/reports/${id}`),
  deleteReport: (id: number) => req("DELETE", `/api/reports/${id}`),
};
