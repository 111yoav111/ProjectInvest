import type { Tx } from "./local/portfolio";
export type Holding = {
  ticker: string; name: string; kind: string | null; sector: string | null; industry: string | null;
  country: string | null; currency: string; shares: number; price: number; prev_close: number | null;
  change_pct: number | null; avg_cost: number | null; value: number; cost: number | null; pl: number | null;
  pl_pct: number | null; day_change: number | null;
  /** Today on what you hold: from the last close, or from the buy price for shares bought today. */
  day_change_pct?: number | null; realized: number; weight: number; first_date: string | null;
  // Phone app (Yahoo intraday data); absent from the PC server.
  market_state?: MarketState; market_time?: number | null;
  ext_session?: ExtSession | null; ext_price?: number | null; ext_change_pct?: number | null; ext_change?: number | null;
  ext_time?: number | null;
  ext_via?: string | null;              // where a night price came from when not Yahoo ("Alpaca", "Alpaca, estimate")
  quote_time?: number | null;           // when this price was fetched
};
export type MarketState = "open" | "pre" | "post" | "night" | "closed" | "24h";
/** A US trade outside the regular session: pre-market, after hours, or the night session (21:00-04:00 New York). */
export type ExtSession = "pre" | "post" | "night";
export type Group = { name: string; value: number; weight: number };
/** One sale and its profit: sale price minus the average buy price, minus fees (null: a buy price was missing). */
export type SoldRow = { ticker: string; name: string; date: string; shares: number; profit: number | null };
export type Snapshot = {
  base_currency: string; total_value: number; invested_value: number; cash_value: number;
  day_change: number; day_change_pct: number | null; total_cost: number | null; total_pl: number | null;
  total_pl_pct: number | null; cost_coverage: number | null; holdings: Holding[];
  sales?: SoldRow[]; sales_pl?: number | null;     // every sale with its profit (also sold-out stocks), newest first
  cash: { currency: string; amount: number; value: number | null }[]; missing_quotes: string[];
  splits_unread?: string[] | null;     // PC: stocks whose splits Yahoo has not told yet (share counts may be off)
  by_sector: Group[]; by_kind: Group[]; provider: string; as_of: number;
  // Phone app extras:
  market?: { state: "open" | "pre" | "post" | "night" | "closed"; last_trade: number | null };
  ext_change?: number | null;          // value change outside the regular session vs the regular close
  ext_session?: ExtSession | null;
  price_errors?: Record<string, string>;
};
export type History = { base_currency: string; mode: string; points: { date: string; value: number; ret?: number }[];   // ret ("actual"): your time-weighted return since the first point
  started_by?: string[];             // ("actual" mode) holdings with no earlier prices, which made the chart start later
  missing?: string[];                // held in this range, but no prices (or exchange rate) loaded: the line lacks them
  joined?: { ticker: string; from: string }[];    // ("current" mode) holdings with prices only from a later day
  parts?: HistoryParts | null };                    // what moved the line, per holding (null: the parts do not add up)
/** What moved the history line: per holding, the running total of its gain (price + currency effect) since the first
 *  point, one per point, and the money put in or taken out by trades. A period's parts are the differences of its ends. */
export type HistoryParts = { tickers: string[]; gain: number[][]; flow: number[] };
/** What moved the portfolio over a range, per holding, in the base currency (backend/invest/portfolio.py `explain`).
 *  gain = price + fx (the currency effect, null when priced in the base currency); flow = money in (+) or out (-) by
 *  trades. start_value + gain + flows = end_value exactly; when the parts do not add up, `exact` is false and no rows. */
export type Attribution = {
  base_currency: string; range?: string; from: string | null; to: string | null; start_value: number | null; end_value: number | null;
  flows: number | null; gain: number | null; pct: number | null; exact: boolean; missing: string[];
  rows: { ticker: string; currency: string; gain: number; price: number; fx: number | null; flow: number; pct: number | null }[];
};
/** Everything the stock page shows (phone: from Yahoo; PC server: from yfinance, with fundamentals). */
export type StockDetail = {
  gaps?: string[];                      // parts that did not load this time (the page shows the rest)
  ticker: string; name: string; exchange: string | null; currency: string; kind: string | null;
  sector: string | null; industry: string | null;
  quote: { price: number; prev_close: number | null; change_pct: number | null; market_state?: MarketState | null;
           market_time?: number | null; ext?: { session: ExtSession; price: number; change_pct: number; time: number; source?: string; estimate?: boolean } | null } | null;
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
  utc_offset?: number;                                      // the exchange's offset from UTC in seconds (its calendar day)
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

/** Time-of-day statistics (packages/intraday_timing; the phone computes the same in web/src/local/timing.ts). */
export type TimingWindow = {
  start: string; end: string; slot_from: number; slot_to: number; minutes: number;
  share: number; count: number; days: number; chance: number; excess: number;
  z?: number; p?: number; high_share?: number; high_chance?: number; p_single?: number;
};
export type TimingSlot = {
  label: string; end: string; low_share: number; low_chance: number; high_share: number; high_chance: number;
  vs_day_avg_pct: number; se_pct: number; t: number; cheaper_share: number; p25_pct: number; p75_pct: number;
  from_open_pct: number[];                    // p10, p25, median, p75, p90 of the move since the open
};
/** Close -> next open ("night") against open -> close ("day"), from years of daily prices. */
export type Overnight = {
  level: "tendency" | "weak" | "none" | "insufficient"; nights: number; reason?: string;
  direction?: "up" | "down"; from?: string; to?: string;
  night_pct?: number; night_t?: number; p?: number; night_up_share?: number; day_pct?: number; day_t?: number; day_up_share?: number;
  night_total_pct?: number; day_total_pct?: number; confirmed?: boolean;
  older?: { nights: number; night_pct: number; t: number }; newer?: { nights: number; night_pct: number; t: number };
  years?: { year: string; nights: number; night_pct: number; day_pct: number; night_total_pct: number; day_total_pct: number }[];
};
export type TimingView = "15m" | "30m" | "1h";
export type Timing = {
  version: string; days: number; n_slots: number; slot_minutes: number | null; from: string | null; to: string | null;
  labels: string[]; close_label: string; n_sims: number;
  headline: TimingWindow;                     // the window that beats chance the most (p is corrected for the search)
  most_common: TimingWindow;                  // the two-hour window that most often held the day's low
  high_window: TimingWindow;
  holdout: { train_days: number; test_days: number; window?: TimingWindow; same_as_headline?: boolean; headline_in_test?: TimingWindow;
             entry?: { slot: string; vs_day_avg_pct: number; cheaper_share: number; t: number } };
  halves: { from: string; to: string; share: number }[];
  entry: { slot: string; slot_index: number; vs_day_avg_pct: number; cheaper_share: number; t: number; p: number };
  slots: TimingSlot[];
  verdict: { level: "tendency" | "weak" | "none" | "insufficient"; reason?: string; p_search_corrected: number; holdout_p: number | null;
             holdout_confirms: boolean; entry_level: "tendency" | "weak" | "none" };
  recent: { date: string; low_slot: number; high_slot: number; rel_pct: number[]; day_range_pct: number }[];
  today?: { date: string; bars: number; from_open_pct: number[]; last_pct: number; low_so_far: string; high_so_far: string };
  overnight?: Overnight | null;
  ticker?: string; view?: TimingView; timezone?: string | null; dropped_days?: number; source?: string; fetched_at?: number;
};

/** Pattern history (packages/pattern_engine, PC only): past periods shaped like the recent one, and what followed. */
export type PatternHorizon = {
  horizon_days: number; verdict: "insufficient_data" | "no_clear_edge" | "above_baseline" | "below_baseline";
  independent_periods: number; matches: number; median_return: string | null; range_p10_p90: (string | null)[];
  share_up: number | null; baseline_median: string | null; baseline_share_up: number | null;
  edge_vs_market?: string | null; edge_vs_market_95ci?: (string | null)[] | null; edge_vs_baseline?: string | null;
};
export type PatternMatch = {
  ticker: string; start: string; end: string; similarity: number; window_path: (number | null)[]; forward_path: (number | null)[];
  forward_days: number; after: Record<string, number | null>;
};
export type PatternPage = {
  interpretation: string; window_bars: number; outcomes_by_horizon: PatternHorizon[]; matches: PatternMatch[];
  query_path: (number | null)[] | null; query_dates?: string[]; cone?: Record<"p10" | "p25" | "p50" | "p75" | "p90", (number | null)[]>; cone_days?: number;
  searched: string; data_through?: string; stale?: string; warnings?: string[]; seconds: number;
};

/** Whale alerts: big buys and sells (Form 4) and 5%+ stakes (Schedules 13D / 13G), straight from SEC filings. */
export type WhaleRow = {
  kind: "trade" | "stake"; who: string; famous: boolean; ticker: string | null; company: string; filed: string; date: string; url: string;
  side?: "buy" | "sell"; role?: string | null; value?: number; shares?: number; price?: number | null; plan?: boolean;   // trades
  security?: string | null; joint?: boolean;
  form?: "13D" | "13G"; amended?: boolean;                                                                                  // stakes
};
export type WhalesAnswer = { rows: WhaleRow[]; partial: boolean; progress: { state: string; done: number; total: number; error: string | null; loaded_at: number; failed?: number };
  min_value: number; source: string; needs_contact?: string };
/** Big investors: a fund's latest Form 13F (holdings at the quarter's end) and the changes since the one before. */
export type FundHolding = { name: string; class: string; cusip: string; value: number; shares: number; unit: string; put_call: string | null;
  weight?: number | null; change?: "new" | "added" | "reduced" | "same" | "sold out" | null; shares_before?: number | null; change_pct?: number | null;
  split?: string | null };
export type FundAnswer = { cik: number; name: string; period: string; filed: string; previous_period: string | null; total: number;
  holdings: FundHolding[]; sold_out: FundHolding[]; amended_since: string[]; warnings?: string[]; url: string; note: string; needs_contact?: string };
export type FundSearch = { query: string; matches: { cik: number; name: string; last_filed?: string }[]; suggest: string[]; needs_contact?: string };
/** One holding of a fund over its last 8 quarters (Form 13F, amendments applied; read false: that filing could not be read). */
export type FundQuarter = { period: string; filed: string; read: boolean; shares: number | null; value: number | null;
  change: "new" | "added" | "cut" | "sold" | "same" | null; change_pct: number | null; split: string | null };
export type FundHistory = { cik: number; cusip: string; quarters: FundQuarter[]; partial: boolean; done: number; total: number; failed: number;
  error: string | null; amended: string[]; warnings: string[]; needs_contact?: string };
/** Famous funds holding one stock at their latest 13F (matched by CUSIP only). */
export type FamousHolder = { cik: number; name: string; period: string; filed: string; url: string; value: number; shares: number;
  weight: number | null; change: FundHolding["change"]; change_pct: number | null; split: string | null };
export type FamousFunds = { ticker: string; cusip: string | null; holders: FamousHolder[]; partial: boolean;
  progress: { done: number; total: number; failed: number }; unmatched?: string | null; needs_contact?: string };

/** Insiders tab (PC): official disclosures, read live by the server. */
export type OfficialTrade = {
  name: string; district: string | null; asset: string; ticker: string | null; type: string; tx: string; date: string; notified: string;
  owner: string; amount: string; amount_min: number | null; amount_max: number | null; source: string; late_days: number | null;
  date_suspect?: boolean;               // the filed trade date is after the report date: a typo in the filing
  chamber?: string; agency?: string | null; comment?: string | null; late_notice?: boolean;
  via?: string;                         // not read by the app itself: "kadoa open dataset" or "read by AI from the scan"
};
/** One source being read in the background: rows are shown as they arrive. */
export type FeedStatus = { source: string; state: "idle" | "loading" | "ready" | "error" | "off"; done: number; total: number; error: string | null; rows: number; loaded_at: number | null };
/** One day's buys or sells of a stock by officials or by the company's insiders, for the price chart. */
export type ChartMark = { group: "officials" | "insiders"; side: "buy" | "sell"; date: string; n: number; who: string[];
  min: number; max: number; open_ended: boolean; reported: string | null; source: string | null };
/** Bars for the full chart page (PC): split-adjusted OHLCV in the listing's currency. */
export type Ohlc = {
  ticker: string; currency: string; interval: string; range: string; days: number | null; clamped: boolean;
  tz: string | null; gmtoffset: number; bars: { t: number; o: number; h: number; l: number; c: number; v: number }[];
  events: { dividends: { t: number; amount: number }[]; splits: { t: number; ratio: string }[] }; prev_close: number | null; fetched_at: number;
};
/** The server sends bars as columns (a third smaller and faster to encode and parse than one object per bar). */
export type OhlcColumns = { t: number[]; o: number[]; h: number[]; l: number[]; c: number[]; v: number[] };
export function barsFromColumns(b: OhlcColumns): Ohlc["bars"] {
  const n = b.t.length, out: Ohlc["bars"] = new Array(n);
  for (let i = 0; i < n; i++) out[i] = { t: b.t[i], o: b.o[i], h: b.h[i], l: b.l[i], c: b.c[i], v: b.v[i] };
  return out;
}
export type ChartMarks = { ticker: string; marks: ChartMark[]; partial: boolean; officials_years: number[]; insider_source: string | null; gaps: string[] };
type SideCounts = { buys: number; sells: number; buyers: number; sellers: number; buy_amount: number; sell_amount: number };
export type StockInsiders = {
  ticker: string; partial: boolean; gaps: string[]; insider_source: string | null; how_to_read: string;
  insiders: { d90: SideCounts; d365: SideCounts; line: string }; officials: { d90: SideCounts; d365: SideCounts; line: string };
  notable: { group: "insider" | "official"; date: string; first: string; n: number; who: string; role: string | null; side: "buy" | "sell";
             amount: number | null; amount_max: number | null; open_ended: boolean; planned: boolean; owner: string | null; reported: string | null; late_days: number | null; source: string | null }[];
};
export type InsidersStatus = { year: number; partial: boolean; progress: FeedStatus[]; senate_enabled: boolean };
export type Signal = { ticker: string; name: string; people: number; names: string[]; other_side: number; last: string };
/** A scanned report: `filled` when its rows came from the open dataset or the AI; `ai` is the AI reading's state (PC). */
export type AiState = { state: "reading" | "done" | "error"; error?: string | null; rows?: unknown[]; unread?: number } | null;
export type FilingLink = { name: string; title?: string; agency?: string; filed: string; source: string; unread_rows?: number; filled?: boolean; ai?: AiState };
export type InsidersExecutive = {
  partial: boolean; progress: FeedStatus[]; newest_report: string | null; source: string; note: string; filings: number; posted: number;
  totals: { trades: number; people: number; buys: number; sells: number; late: number };
  people: { name: string; title: string; agency: string | null; trades: number; buys: number; sells: number; min_total: number; last: string }[];
  trades: OfficialTrade[]; scanned: FilingLink[]; partial_reports: FilingLink[]; on_request: FilingLink[];
  scanned_filled?: number; ai_available?: boolean; ai_reading?: boolean;
};
export type MepDeclaration = { found: boolean; past_jobs: string[] | null; paid_work: string[] | null; boards: string[] | null;
  holdings: string[] | null; other_interests: string[] | null; declared: string | null };
export type Mep = { id: string; name: string; country: string | null; group: string | null; page: string; not_read?: boolean;
  links?: { url: string; title: string; date: string }[]; declaration?: MepDeclaration | null; error?: string | null };
export type InsidersEu = { source: string; note?: string; blocked?: string | null; members: Mep[] };
export type InsidersOverview = {
  partial: boolean; progress: FeedStatus[]; newest_report: string | null; loaded_at: number | null; year: number; source: string; filings: number; read: number;
  signals: { window_days: number; bought_by_several: Signal[]; sold_by_several: Signal[]; largest: OfficialTrade[] };
  window?: { months: number; since: string; step: number; max: number };      // phone: how far back it has read
  chambers?: string[]; senate_enabled?: boolean; senate_error?: string | null;
  scanned_paper: FilingLink[]; failed: { name: string; source: string; error: string }[];
  scanned_filled?: number; senate_via_dataset?: boolean; ai_available?: boolean; ai_reading?: boolean;
  totals: { trades: number; members: number; buys: number; sells: number; late: number; amended_duplicates_removed: number };
  members: { name: string; district: string; trades: number; buys: number; sells: number; min_total: number; last: string; tickers: string[] }[];
  stocks: { ticker: string; name: string; buys: number; sells: number; people: number; last: string }[];
  latest: OfficialTrade[];
};
export type InsidersPerson = {
  partial: boolean; progress: FeedStatus[]; year: number; query: string; matches: string[]; trades: OfficialTrade[];
  by_stock: { stock: string; buys: number; sells: number; min_total: number }[]; scanned_paper: { name: string; filed: string; source: string }[];
};
export type InsiderTrade = { date: string; name: string; role: string | null; kind: string; shares: number | null; value: number | null; text: string | null; direct: boolean; planned_10b5_1?: boolean; price?: number | null; source?: string };
/** A company's recent SEC filings (8-K items as filed) and open-market insider buys, for the portfolio page's Filings card. */
export type SecFiling = { form: string; date: string; items: string[]; url: string };
export type SecFilings = { ticker: string; filings: SecFiling[]; buys: InsiderTrade[]; unmatched?: string | null; needs_contact?: string };
export type Holder = { holder: string; pct: number | null; shares: number | null; value: number | null; change_pct: number | null; reported: string };
export type UkHolding = { name: string; party: string; constituency: string; company: string; business: string | null; threshold: string;
  since: string | null; ended: string | null; held_for: string | null; registered: string; source: string };
export type UkAnswer = { source: string; note: string; holdings: UkHolding[]; partial?: boolean; progress?: { done: number; total: number }; error?: string | null };
export type InsidersCompany = {
  ticker: string; name: string | null; gaps: string[]; insider_source?: string;
  insiders_pending?: boolean;          // the quick answer: insiders and holders are still being fetched
  insider_trades: InsiderTrade[];
  insider_summary?: { buys: number; sells: number; buy_value: number; sell_value: number; people_buying: number; people_selling: number; from: string | null };
  institutions: Holder[]; funds: Holder[]; ownership: { insiders_pct: number | null; institutions_pct: number | null; institutions: number | null } | null;
  officials: { ticker: string; years: number[]; trades: OfficialTrade[]; loading: FeedStatus[] | null;
               people: { name: string; district: string; buys: number; sells: number; last: string; min_total: number }[] };
  uk: UkHolding[]; uk_loading?: boolean; sources: Record<string, string>;
};

export type Trade = {
  id: number; ticker: string; side: "buy" | "sell"; shares: number; price: number; fee: number;
  date: string; cost_known: number; source: string; note: string | null;
  created_at?: string;        // the day a typed holding was entered
  split_factor?: number;      // above 1 (or below, for a reverse split): a later stock split applies; totals count shares x factor
};
export type Quote = { ticker: string; price: number; prev_close: number | null; currency: string; change_pct: number | null };
export type WatchItem = { ticker: string; note: string | null; added_at: string; name: string | null; quote: Quote | null };
/** A price level to be told about (in the stock's own currency); `*_hit`: when the PC's alert check sent it (null: not yet). */
export type PriceAlert = { ticker: string; below: number | null; above: number | null; below_hit: string | null; above_hit: string | null };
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
           alerts: { enabled: boolean; move_pct: number; news: boolean }; default_universe: string;
           preopen?: { enabled: boolean; time: string } };   // PC: the pre-open brief (New York time, weekdays)
  agent: { allow_portfolio_edits: "never" | "on_request"; web_chat: boolean; provider?: string; models?: Record<string, string>; keys?: Record<string, string> };
  sources?: { senate_terms_accepted: boolean; sec_contact_name: string; sec_contact_email: string;
             alpaca_key_id?: string; alpaca_secret?: string };   // optional night prices (the user's own key)
};

export type Source = { title?: string; url: string };
export type Chart =
  | { type: "bar"; title?: string; unit?: string; labels: string[]; values: number[] }
  | { type: "line"; title?: string; unit?: string; series: { name: string; points: [string, number][] }[] };
/** A report point: text, or text with its own source and, for the map, a signal and weight (1-3). */
export type Point = string | { text?: string; label?: string; url?: string; date?: string; signal?: "bull" | "bear" | "neutral"; weight?: number };
/** A cross-area relation for the map: ids are a section id or "<section id>.<n>" (derived, see reportGraph.ts). */
export type ReportLink = { from: string; to: string; why?: string };
export type Section = {
  id?: string; title: string; signal?: "bullish" | "bearish" | "neutral" | "mixed" | "n/a";
  points?: Point[]; sources?: Source[]; chart?: Chart; weight?: number;
  /** In a report on several stocks: the stock this area is about (none: an area about all of them). */
  ticker?: string;
};
export type ReportBody = {
  summary: string; tickers?: string[]; sections?: Section[];
  ai_opinion?: { stance?: string; text: string; risks?: string[]; confidence?: string; stances?: Record<string, string> };
  data_gaps?: string[];
  /** Each ticker's code votes, as `brief` printed them. */
  votes?: Record<string, { tally?: { bull?: number; bear?: number } }>;
  prices?: Record<string, number>;
  links?: ReportLink[];
  /** Stamped by the fact check: which points passed, which were removed (their ids keep their number). */
  fact_ids?: { verified?: string[]; removed?: { id: string; section: string; text: string; signal?: string }[] };
  /** Stamped by `report save`: prices checked against the market when the report was saved. */
  checked?: { at: string; prices?: Record<string, { price: number; currency?: string; last_trade?: string }>; unverified?: string[]; sources?: number };
};
export type ReportMeta = { id: number; created_at: string; title: string; kind: string; tickers: string[]; source: string; summary: string };
export type Report = ReportMeta & { body: ReportBody };

/** Thesis tracker (PC server and phone): the user's "why" and 2-4 conditions, tested by code. */
export type ThesisCondition = { metric: string; op: ">" | "<"; value: number };
export type ThesisInfo = { ticker: string; thesis: { why: string; conditions: ThesisCondition[]; created_at: string; reviewed_at: string | null } | null;
  review_due: string | null; buy_note: string | null; metrics: { id: string; label: string; unit: string }[] };
export type ThesisCheck = { ticker: string; conditions?: { text: string; status: "holds" | "failed" | "unknown"; value?: number; as_of?: string; source?: string }[];
  failed?: string[]; review_due?: string | null };

/** A stock's calendar: the next (and last) earnings day and its dividend; null parts are not known. */
export type StockCalendar = {
  ticker: string;
  earnings: { next: string | null; in_days: number | null; last: string | null };
  dividends: { yield_pct: number | null; rate: number | null; ex_date: string | null; pay_date: string | null;
               last: { date: string | null; amount: number } | null } | null;
};

/** Rates and the economic calendar (official sources; a part that could not be confirmed is null, never guessed). */
export type MacroEvent = { date: string; kind: "fed" | "fed_change"; label: string; detail: string; past: boolean; bp: number | null };
export type Macro = {
  fed: { date: string; effr: number | null; low: number; high: number } | null;
  yields: { date: string; m3: number | null; y2: number; y10: number; y30: number | null; spread: number; curve: "inverted" | "normal" } | null;
  events: MacroEvent[];
  next: MacroEvent | null;
  data: { cpi: { period: string; yoy: number } | null; jobs: { period: string; change_k: number; preliminary: boolean } | null;
          unemployment: { period: string; rate: number } | null };
  note: string;
  sources: Record<"treasury" | "nyfed" | "fomc" | "bls", { ok: boolean; read_at: number | null; error: string | null }>;
  as_of: number;
};

/** Ten years of yearly figures (PC: backend/invest/fundamentals.py; phone: local/fundamentals.ts). Each figure comes
 *  whole from one source: "SEC" values carry their filing (form, filed date, link); "Yahoo" fills what the SEC lacks. */
export type FinKey = "revenue" | "net_income" | "eps" | "fcf" | "cash" | "debt" | "shares" | "buybacks";
export type FinPoint = { end: string; value: number; form?: string; filed?: string | null; accn?: string | null; url?: string | null };
export type FinFigure = { label: string; source: "SEC" | "Yahoo"; tag: string; unit: string; points: FinPoint[] };
export type StockFinancials = {
  ticker: string; cik: number | null; name: string | null; currency: string | null; source: string | null;
  last_filed: string | null; figures: Partial<Record<FinKey, FinFigure>>; notes: string[]; fetched_at: number;
};

/** Government contracts (USAspending.gov) and lobbying (LDA.gov) on the stock page: null = nothing to show. */
export type GovContracts = {
  matched: { name: string; uei: string; how: "parent" | "name"; url: string; recipients: number };
  years: { fy: number; amount: number; still_reported?: boolean }[] | null; agencies: { name: string; amount: number }[];
  largest: { id: string | null; recipient: string | null; amount: number; agency: string | null; start: string | null; what: string | null; url: string } | null;
  as_of: string; source: string; source_url: string;
};
export type Lobbying = {
  client: string; total: number; quarters: { year: number; quarter: number; amount: number; own_report: boolean; firms: number }[];
  period: string; self_filer: boolean; firms: number; issues: { code: string; label: string; reports: number }[]; bills: string[];
  reports: number; document: string | null; search_url: string; retrieved: string; source: string; disclaimer: string;
};
export type LobbyingOverlap = { name: string; district: string; buys: number; sells: number; committees: string[]; issues: string[] };
export type LobbyingAnswer = { lobbying: Lobbying | null; overlap: LobbyingOverlap[]; partial: boolean; committees_as_of?: string | null };

/** Dividend income per holding and year, estimated from the trades (before tax). `unread`: stocks not read this time. */
export type Dividends = { base_currency: string; years: { year: string; total: number; complete: boolean }[];
  rows: { ticker: string; currency: string; year: string; amount: number; payments: number }[]; note: string; unread: string[] };

export interface Backend {
  readonly kind: "server" | "phone";
  portfolio(force?: boolean): Promise<Snapshot>;
  history(range: string, mode: string): Promise<History>;
  /** What moved the portfolio over a range (1D, 1W, 1M, YTD, 1Y, MAX). */
  attribution?(range: string): Promise<Attribution>;
  /** Dividend income per holding and year, estimated from the trades. */
  dividends?(): Promise<Dividends>;
  /** Price now and its currency, per ticker (a typed buy price is checked against it). Missing tickers are left out. */
  livePrices?(tickers: string[]): Promise<Record<string, { price: number; currency: string }>>;
  setHolding(h: Record<string, unknown>): Promise<unknown>;
  deleteHolding(t: string): Promise<unknown>;
  trades(t?: string): Promise<Trade[]>;
  addTrade(t: Record<string, unknown>): Promise<{ id: number }>;
  /** All of one stock's trades replaced in one step (an import), or nothing changed. */
  replaceTrades(ticker: string, txs: Tx[]): Promise<unknown>;
  deleteTrade(id: number): Promise<unknown>;
  setCash(currency: string, amount: number): Promise<unknown>;
  lookup(q: string): Promise<LookupHit[]>;
  watchlist(): Promise<WatchItem[]>;
  watch(ticker: string): Promise<unknown>;
  unwatch(t: string): Promise<unknown>;
  /** The watchlist item's own note (empty: none). */
  watchNote?(t: string, note: string): Promise<unknown>;
  priceAlerts?(): Promise<PriceAlert[]>;
  /** Both null: no alert for this stock. */
  setPriceAlert?(t: string, below: number | null, above: number | null): Promise<PriceAlert>;
  settings(): Promise<Settings>;
  patchSettings(p: Record<string, unknown>): Promise<Settings>;
  /** Settings' test of the optional Alpaca night-price key. */
  alpacaCheck?(): Promise<{ ok: boolean; message: string }>;
  reports(): Promise<ReportMeta[]>;
  report(id: number): Promise<Report>;
  deleteReport(id: number): Promise<unknown>;
  /** PC: build the Portfolio Constellation (the holdings and their saved scans as one map report); returns its id. */
  portfolioMap?(): Promise<{ id: number }>;
  /** PC: keep a fact a map chat added for the stock's next scan (it checks it against its source). */
  keepChatFact?(rid: number, nodeId: string, keep: boolean): Promise<{ body: ReportBody }>;
  stock(ticker: string): Promise<StockDetail>;
  stockSeries(ticker: string, range: string): Promise<StockSeries>;
  stockCalendar(ticker: string): Promise<StockCalendar>;
  /** The rates strip and the calendar's Fed / Treasury / BLS events. */
  macro?(): Promise<Macro>;
  /** Ten years of yearly figures; a backend without them leaves the stock page's yearly row out. */
  stockFinancials?(ticker: string): Promise<StockFinancials>;
  stockContracts?(ticker: string, name: string): Promise<{ contracts: GovContracts | null }>;
  stockLobbying?(ticker: string, name: string): Promise<LobbyingAnswer>;
  sector(name: string): Promise<SectorDetail>;
  timing(ticker: string, view: TimingView): Promise<Timing>;
  // Insiders tab (the phone reads a window of recent reports itself; the PC server reads whole years)
  insidersStatus(year: number): Promise<InsidersStatus>;
  insidersOverview(year: number): Promise<InsidersOverview>;
  insidersPerson(name: string, year: number): Promise<InsidersPerson>;
  /** quick: only what is already in memory (officials); the page then asks again for insiders and holders. */
  insidersCompany(ticker: string, year: number, quick?: boolean): Promise<InsidersCompany>;
  insidersUk(company?: string): Promise<UkAnswer>;
  insidersExecutive(name?: string): Promise<InsidersExecutive>;
  insidersEu(name?: string): Promise<InsidersEu>;
  insidersDefaults(): Promise<{ companies: string[] }>;
  insidersWhales?(): Promise<WhalesAnswer>;
  insidersFunds?(q: string): Promise<FundSearch>;
  insidersFund?(cik: number): Promise<FundAnswer>;
  insidersFundHistory?(cik: number, cusip: string): Promise<FundHistory>;
  famousFunds?(ticker: string, ciks: number[]): Promise<FamousFunds>;
  secFilings?(ticker: string): Promise<SecFilings>;
  /** Phone only: read 4 more months of reports. */
  insidersMore?(): Promise<{ months: number }>;
  /** Officials' trades in this stock, from what is already read (the PC reads in the background; the phone only once the
   *  Insiders tab has read the reports, null before): the Filings card never starts reading reports by itself. */
  officialsIfRead?(t: string): Promise<OfficialTrade[] | null>;
  // the stock page's insiders box (a backend without it hides the box)
  insidersSummary?(t: string): Promise<StockInsiders>;
  // thesis tracker (a backend without it hides the panel)
  thesis?(t: string): Promise<ThesisInfo>;
  saveThesis?(t: string, body: { why: string; conditions: ThesisCondition[] }): Promise<unknown>;
  thesisCheck?(t: string): Promise<ThesisCheck>;
  thesisReviewed?(t: string): Promise<unknown>;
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
    }).catch(() => {      // no answer at all (the browser only says "Failed to fetch")
      throw new Error(this.base ? "The PC did not answer. Check that ProjectInvest runs there and that both are on the same network."
        : "ProjectInvest is not running on this computer. Start it again (start.sh or start.bat), then press ↻.");
    });
    if (!r.ok) throw new Error(await errorText(r));
    return r.json() as Promise<T>;
  }

  portfolio = (force = false) => this.req<Snapshot>("GET", `/api/portfolio${force ? "?force=true" : ""}`);
  portfolioMap = () => this.req<{ id: number }>("POST", "/api/portfolio/map", {});
  keepChatFact = (rid: number, nodeId: string, keep: boolean) =>
    this.req<{ body: ReportBody }>("PATCH", `/api/reports/${rid}/map/${encodeURIComponent(nodeId)}`, { keep });
  history = (range: string, mode: string) => this.req<History>("GET", `/api/history?range=${range}&mode=${mode}`);
  attribution = (range: string) => this.req<Attribution>("GET", `/api/attribution?range=${encodeURIComponent(range)}`);
  dividends = () => this.req<Dividends>("GET", "/api/dividends");
  livePrices = async (tickers: string[]) => {
    const r = await this.req<Record<string, { price: number | null; currency: string }>>("GET", `/api/quotes?tickers=${encodeURIComponent(tickers.slice(0, 50).join(","))}`);
    return Object.fromEntries(Object.entries(r).filter(([, q]) => q.price != null && q.price > 0).map(([t, q]) => [t, { price: q.price!, currency: q.currency }]));
  };
  setHolding = (h: Record<string, unknown>) => this.req("POST", "/api/holdings", h);
  deleteHolding = (t: string) => this.req("DELETE", `/api/holdings/${encodeURIComponent(t)}`);
  trades = (t?: string) => this.req<Trade[]>("GET", `/api/transactions${t ? `?ticker=${encodeURIComponent(t)}` : ""}`);
  replaceTrades = (ticker: string, txs: Tx[]) => this.req("PUT", `/api/holdings/${encodeURIComponent(ticker)}/trades`, { trades: txs.map((t) => ({
    side: t.side, shares: t.shares, price: t.price, fee: t.fee ?? 0, date: t.date.slice(0, 10), cost_known: !!(t.cost_known ?? 1), source: t.source || "trade",
    note: t.note ?? null, created_at: t.created_at?.slice(0, 10) ?? null })) });
  addTrade = (t: Record<string, unknown>) => this.req<{ id: number }>("POST", "/api/transactions", t);
  deleteTrade = (id: number) => this.req("DELETE", `/api/transactions/${id}`);
  setCash = (currency: string, amount: number) => this.req("PUT", "/api/cash", { currency, amount });
  lookup = (q: string) => this.req<LookupHit[]>("GET", `/api/lookup?q=${encodeURIComponent(q)}`);
  watchlist = () => this.req<WatchItem[]>("GET", "/api/watchlist");
  watch = (ticker: string) => this.req("POST", "/api/watchlist", { ticker });
  unwatch = (t: string) => this.req("DELETE", `/api/watchlist/${encodeURIComponent(t)}`);
  watchNote = (t: string, note: string) => this.req("PATCH", `/api/watchlist/${encodeURIComponent(t)}`, { note });
  priceAlerts = () => this.req<PriceAlert[]>("GET", "/api/price-alerts");
  setPriceAlert = (t: string, below: number | null, above: number | null) =>
    this.req<PriceAlert>("PUT", `/api/price-alerts/${encodeURIComponent(t)}`, { below, above });
  settings = () => this.req<Settings>("GET", "/api/settings");
  patchSettings = (p: Record<string, unknown>) => this.req<Settings>("PATCH", "/api/settings", p);
  alpacaCheck = () => this.req<{ ok: boolean; message: string }>("POST", "/api/sources/alpaca/check", {});
  reports = () => this.req<ReportMeta[]>("GET", "/api/reports");
  report = (id: number) => this.req<Report>("GET", `/api/reports/${id}`);
  deleteReport = (id: number) => this.req("DELETE", `/api/reports/${id}`);
  stock = (t: string) => this.req<StockDetail>("GET", `/api/stock/${encodeURIComponent(t)}`);
  stockSeries = (t: string, range: string) => this.req<StockSeries>("GET", `/api/stock/${encodeURIComponent(t)}/series?range=${range}`);
  stockCalendar = (t: string) => this.req<StockCalendar>("GET", `/api/stock/${encodeURIComponent(t)}/calendar`);
  macro = () => this.req<Macro>("GET", "/api/macro");
  stockFinancials = (t: string) => this.req<StockFinancials>("GET", `/api/stock/${encodeURIComponent(t)}/financials`);
  stockContracts = (t: string, name: string) => this.req<{ contracts: GovContracts | null }>("GET", `/api/stock/${encodeURIComponent(t)}/contracts?name=${encodeURIComponent(name)}`);
  stockLobbying = (t: string, name: string) => this.req<LobbyingAnswer>("GET", `/api/stock/${encodeURIComponent(t)}/lobbying?name=${encodeURIComponent(name)}`);
  sector = (name: string) => this.req<SectorDetail>("GET", `/api/sector/${encodeURIComponent(name)}`);
  patterns = (t: string, window: string) => this.req<PatternPage>("GET", `/api/patterns/${encodeURIComponent(t)}?window=${window}`);
  insidersStatus = (year: number) => this.req<InsidersStatus>("GET", `/api/insiders/status?year=${year}`);
  insidersOverview = (year: number) => this.req<InsidersOverview>("GET", `/api/insiders/overview?year=${year}`);
  insidersPerson = (name: string, year: number) => this.req<InsidersPerson>("GET", `/api/insiders/person?name=${encodeURIComponent(name)}&year=${year}`);
  officialsIfRead = (t: string) => this.insidersCompany(t, new Date().getFullYear(), true).then((c) => c.officials.trades);
  insidersCompany = (t: string, year: number, quick = false) => this.req<InsidersCompany>("GET", `/api/insiders/company/${encodeURIComponent(t)}?year=${year}${quick ? "&quick=true" : ""}`);
  insidersWhales = () => this.req<WhalesAnswer>("GET", "/api/insiders/whales");
  insidersFunds = (q: string) => this.req<FundSearch>("GET", `/api/insiders/funds?q=${encodeURIComponent(q)}`);
  insidersFund = (cik: number) => this.req<FundAnswer>("GET", `/api/insiders/fund/${cik}`);
  insidersFundHistory = (cik: number, cusip: string) => this.req<FundHistory>("GET", `/api/insiders/fund/${cik}/history?cusip=${encodeURIComponent(cusip)}`);
  famousFunds = (t: string, ciks: number[]) => this.req<FamousFunds>("GET", `/api/insiders/famous-funds/${encodeURIComponent(t)}?ciks=${ciks.join(",")}`);
  insidersUk = (company?: string) => this.req<UkAnswer>("GET", `/api/insiders/uk${company ? `?company=${encodeURIComponent(company)}` : ""}`);
  secFilings = (t: string) => this.req<SecFilings>("GET", `/api/sec/filings/${encodeURIComponent(t)}`);
  insidersSummary = (t: string) => this.req<StockInsiders>("GET", `/api/insiders/summary/${encodeURIComponent(t)}`);
  insidersAiRead = (url: string) => this.req<{ state: string }>("POST", "/api/insiders/ai-read", { url });
  earnings = (t: string) => this.req<{ ticker: string; dates: string[]; next: string | null; in_days: number | null }>("GET", `/api/stock/${encodeURIComponent(t)}/earnings`);
  ohlc = (t: string, interval: string, range: string) =>
    this.req<Omit<Ohlc, "bars"> & { bars: OhlcColumns }>("GET", `/api/stock/${encodeURIComponent(t)}/ohlc?interval=${encodeURIComponent(interval)}&range=${encodeURIComponent(range)}`)
      .then((r) => ({ ...r, bars: barsFromColumns(r.bars) }));
  insidersMarks = (t: string) => this.req<ChartMarks>("GET", `/api/insiders/marks/${encodeURIComponent(t)}`);
  insidersExecutive = (name?: string) => this.req<InsidersExecutive>("GET", `/api/insiders/executive${name ? `?name=${encodeURIComponent(name)}` : ""}`);
  insidersEu = (name?: string) => this.req<InsidersEu>("GET", `/api/insiders/eu${name ? `?name=${encodeURIComponent(name)}` : ""}`);
  insidersDefaults = () => this.req<{ companies: string[] }>("GET", "/api/insiders/defaults");
  timing = (t: string, view: TimingView) => this.req<Timing>("GET", `/api/timing/${encodeURIComponent(t)}?view=${view}`);
  thesis = (t: string) => this.req<ThesisInfo>("GET", `/api/thesis/${encodeURIComponent(t)}`);
  saveThesis = (t: string, body: { why: string; conditions: ThesisCondition[] }) => this.req("PUT", `/api/thesis/${encodeURIComponent(t)}`, body);
  thesisCheck = (t: string) => this.req<ThesisCheck>("GET", `/api/thesis/${encodeURIComponent(t)}/check`);
  thesisReviewed = (t: string) => this.req("POST", `/api/thesis/${encodeURIComponent(t)}/reviewed`);
}

let active: Backend = new ServerBackend();
/** Switch where data comes from (phone storage or a ProjectInvest server). */
export function setBackend(b: Backend) {
  active = b;
}
export const getBackend = () => active;

/** The UI calls `api.x()`; it is forwarded to the active backend. */
export const api: Omit<Backend, "kind"> = {
  portfolio: (force) => active.portfolio(force),
  history: (r, m) => active.history(r, m),
  attribution: (r) => active.attribution ? active.attribution(r) : Promise.reject(new Error("Not available here")),
  dividends: () => active.dividends ? active.dividends() : Promise.reject(new Error("Not available here")),
  livePrices: (ts) => (active.livePrices && ts.length ? active.livePrices(ts) : Promise.resolve({})),
  setHolding: (h) => active.setHolding(h),
  deleteHolding: (t) => active.deleteHolding(t),
  trades: (t) => active.trades(t),
  addTrade: (t) => active.addTrade(t),
  replaceTrades: (t, txs) => active.replaceTrades(t, txs),
  deleteTrade: (id) => active.deleteTrade(id),
  setCash: (c, a) => active.setCash(c, a),
  lookup: (q) => active.lookup(q),
  watchlist: () => active.watchlist(),
  watch: (t) => active.watch(t),
  unwatch: (t) => active.unwatch(t),
  watchNote: (t, n) => active.watchNote ? active.watchNote(t, n) : Promise.reject(new Error("Not available here")),
  priceAlerts: () => active.priceAlerts ? active.priceAlerts() : Promise.resolve([]),
  setPriceAlert: (t, b, a) => active.setPriceAlert ? active.setPriceAlert(t, b, a) : Promise.reject(new Error("Not available here")),
  settings: () => active.settings(),
  patchSettings: (p) => active.patchSettings(p),
  alpacaCheck: () => active.alpacaCheck ? active.alpacaCheck() : Promise.reject(new Error("Not available here")),
  reports: () => active.reports(),
  report: (id) => active.report(id),
  deleteReport: (id) => active.deleteReport(id),
  portfolioMap: () => active.portfolioMap ? active.portfolioMap() : Promise.reject(new Error("Not available here")),
  keepChatFact: (r, n, k) => active.keepChatFact ? active.keepChatFact(r, n, k) : Promise.reject(new Error("Not available here")),
  stock: (t) => active.stock(t),
  stockSeries: (t, r) => active.stockSeries(t, r),
  stockCalendar: (t) => active.stockCalendar(t),
  macro: () => active.macro ? active.macro() : Promise.reject(new Error("Not available here")),
  stockFinancials: (t) => active.stockFinancials ? active.stockFinancials(t) : Promise.reject(new Error("Not available here")),
  stockContracts: (t, n) => active.stockContracts ? active.stockContracts(t, n) : Promise.resolve({ contracts: null }),
  stockLobbying: (t, n) => active.stockLobbying ? active.stockLobbying(t, n) : Promise.resolve({ lobbying: null, overlap: [], partial: false }),
  sector: (n) => active.sector(n),
  timing: (t, v) => active.timing(t, v),
  insidersStatus: (y) => active.insidersStatus(y),
  insidersOverview: (y) => active.insidersOverview(y),
  insidersPerson: (n, y) => active.insidersPerson(n, y),
  insidersCompany: (t, y, q) => active.insidersCompany(t, y, q),
  officialsIfRead: (t) => (active.officialsIfRead ? active.officialsIfRead(t) : Promise.resolve(null)),
  insidersUk: (c) => active.insidersUk(c),
  insidersExecutive: (n) => active.insidersExecutive(n),
  insidersEu: (n) => active.insidersEu(n),
  insidersDefaults: () => active.insidersDefaults(),
  insidersMore: () => active.insidersMore ? active.insidersMore() : Promise.resolve({ months: 0 }),
  // whales and big investors: the PC server reads the SEC; the phone reads it itself when it can
  insidersWhales: () => active.insidersWhales ? active.insidersWhales() : Promise.reject(new Error("Not available here")),
  insidersFunds: (q) => active.insidersFunds ? active.insidersFunds(q) : Promise.reject(new Error("Not available here")),
  insidersFund: (c) => active.insidersFund ? active.insidersFund(c) : Promise.reject(new Error("Not available here")),
  insidersFundHistory: (c, u) => active.insidersFundHistory ? active.insidersFundHistory(c, u) : Promise.reject(new Error("Not available here")),
  famousFunds: (t, c) => active.famousFunds ? active.famousFunds(t, c) : Promise.reject(new Error("Not available here")),
  secFilings: (t) => active.secFilings ? active.secFilings(t) : Promise.reject(new Error("Not available here")),
};

/** FastAPI validation errors ([{loc: ["body", "amount"], msg: "..."}]) as one sentence. */
/** What went wrong, in words, from an answer that is not ok. */
export async function errorText(r: Response): Promise<string> {
  try {
    const j = await r.json();
    return typeof j.detail === "string" ? j.detail : readableDetail(j.detail ?? j);
  } catch { return `${r.status} ${r.statusText}`; }        // not json
}
export function readableDetail(d: unknown): string {
  if (Array.isArray(d)) {
    return d.map((e: { loc?: (string | number)[]; msg?: string; type?: string }) => {
      const field = String(e?.loc?.[e.loc.length - 1] ?? "value").replace(/_/g, " ");
      const what = /float|int|number/.test(e?.type ?? "") ? "must be a number" : (e?.msg ?? "is not valid").replace(/^Input should be/, "should be");
      return `${field[0].toUpperCase()}${field.slice(1)} ${what}.`;
    }).join(" ");
  }
  return typeof d === "string" ? d : JSON.stringify(d);
}
