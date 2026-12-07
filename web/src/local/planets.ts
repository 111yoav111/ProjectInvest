// Planets on the phone: the same data and rules as the PC's backend/invest/planets.py (planets.test.ts mirrors
// tests/test_planets.py), read inside the app since the phone has no server. No AI here: the bull/bear position is
// code. The PC also counts a saved advisor scan; the phone has no advisor, so its positions use the other checks.
// - Members: a market's stocks and sectors from its Wikipedia list (Wikipedia's own APIs, with this app's name in
//   Api-User-Agent; facts only: ticker, name, sector), the portfolio's holdings, or stocks the user added.
// - Quotes (Yahoo, 100 stocks a request inside its visitor session): market cap, the day's move, analysts' rating,
//   200-day average, 52-week high, EPS, next earnings.
// - One year of daily closes (Yahoo, 20 stocks a request, else one by one): the time-lapse, momentum, and which
//   stocks move together beyond the planet's average.
// Everything stays in memory; only the user's own list of planets is saved on the phone.
import type { Holding } from "../api";
import type { Member, Part, PlanetData, PlanetLoad, Saved, Series, Spec } from "../planets/data";
import { getJson, getRaw } from "./http";
import { open as yahooSession, dropSession } from "./insiders/company";
import * as yahoo from "./yahoo";

export const MARKETS: Record<string, { name: string; pages: string[]; suffix: string; region: string }> = {
  sp500: { name: "S&P 500", pages: ["List of S&P 500 companies"], suffix: "", region: "US" },
  ndx: { name: "NASDAQ-100", pages: ["List of NASDAQ-100 companies", "Nasdaq-100"], suffix: "", region: "US" },
  dow: { name: "Dow Jones 30", pages: ["List of Dow Jones Industrial Average companies", "Dow Jones Industrial Average"], suffix: "", region: "US" },
  sp400: { name: "S&P MidCap 400", pages: ["List of S&P 400 companies"], suffix: "", region: "US" },
  ftse100: { name: "FTSE 100", pages: ["FTSE 100 Index"], suffix: ".L", region: "UK" },
  dax: { name: "DAX 40", pages: ["DAX"], suffix: ".DE", region: "Germany" },
  cac40: { name: "CAC 40", pages: ["CAC 40"], suffix: ".PA", region: "France" },
  ta35: { name: "TA-35", pages: ["TA-35 Index"], suffix: ".TA", region: "Israel" },
};
export const PRESETS = ["sp500", "ndx"];
const WIKI = "https://en.wikipedia.org/w/api.php";
const WIKI_REST = "https://en.wikipedia.org/api/rest_v1/page/html/";
const UA = "ProjectInvest/1.0 (personal portfolio app; reads index member lists)";
const Q = "https://query2.finance.yahoo.com";
export const MAX_MEMBERS = 900;
const TTL = 20 * 60_000, LIST_TTL = 24 * 3600_000, RETRY = 120_000;

// GICS / ICB / Yahoo sector names -> the app's names, so planets from different lists merge.
const SECTORS: Record<string, string> = {
  "information technology": "Technology", technology: "Technology", software: "Technology",
  "health care": "Healthcare", healthcare: "Healthcare", pharmaceuticals: "Healthcare",
  financials: "Financial Services", "financial services": "Financial Services", financial: "Financial Services",
  banks: "Financial Services", insurance: "Financial Services", finance: "Financial Services",
  "consumer discretionary": "Consumer Cyclical", "consumer cyclical": "Consumer Cyclical",
  "consumer staples": "Consumer Defensive", "consumer defensive": "Consumer Defensive",
  materials: "Basic Materials", "basic materials": "Basic Materials", "basic resources": "Basic Materials",
  chemicals: "Basic Materials", mining: "Basic Materials",
  "communication services": "Communication Services", telecommunications: "Communication Services",
  "telecommunication services": "Communication Services", media: "Communication Services",
  industrials: "Industrials", industrial: "Industrials", energy: "Energy", "oil & gas": "Energy",
  utilities: "Utilities", "real estate": "Real Estate",
};
// Words in finer sector names (ICB sectors, local lists), checked in this order.
const SECTOR_WORDS: [string, string][] = [
  ["real estate", "Real Estate"], ["reit", "Real Estate"], ["bank", "Financial Services"], ["brokerage", "Financial Services"],
  ["insur", "Financial Services"], ["investment", "Financial Services"], ["credit", "Financial Services"],
  ["asset management", "Financial Services"], ["pharma", "Healthcare"], ["biotech", "Healthcare"], ["medical", "Healthcare"],
  ["health", "Healthcare"], ["software", "Technology"], ["computer", "Technology"], ["semiconductor", "Technology"],
  ["electronic", "Technology"], ["tech", "Technology"], ["telecom", "Communication Services"], ["media", "Communication Services"],
  ["oil", "Energy"], ["gas producers", "Energy"], ["energy", "Energy"], ["electricity", "Utilities"], ["water", "Utilities"],
  ["utilit", "Utilities"], ["gas", "Utilities"], ["mining", "Basic Materials"], ["metal", "Basic Materials"],
  ["chemical", "Basic Materials"], ["paper", "Basic Materials"], ["beverage", "Consumer Defensive"], ["food", "Consumer Defensive"],
  ["tobacco", "Consumer Defensive"], ["personal care", "Consumer Defensive"], ["household", "Consumer Defensive"],
  ["retail", "Consumer Cyclical"], ["travel", "Consumer Cyclical"], ["leisure", "Consumer Cyclical"], ["automo", "Consumer Cyclical"],
  ["commerce", "Consumer Cyclical"], ["hotel", "Consumer Cyclical"],
  ["touris", "Consumer Cyclical"], ["consumer goods", "Consumer Defensive"], ["logistic", "Industrials"], ["distribution", "Industrials"],
  ["consumer services", "Consumer Cyclical"], ["personal goods", "Consumer Cyclical"], ["apparel", "Consumer Cyclical"],
  ["aerospace", "Industrials"], ["defen", "Industrials"], ["construction", "Industrials"], ["transport", "Industrials"],
  ["support services", "Industrials"], ["engineering", "Industrials"], ["industrial", "Industrials"], ["waste", "Industrials"],
];

export function sectorName(raw?: string | null): string {
  const s = (raw ?? "").trim().replace(/\s+/g, " ");
  if (!s) return "Other";
  const k = s.toLowerCase();
  if (SECTORS[k]) return SECTORS[k];
  for (const [word, name] of Object.entries(SECTORS)) if (word.length > 5 && k.includes(word)) return name;
  for (const [word, name] of SECTOR_WORDS) if (k.includes(word)) return name;
  return s.slice(0, 40);
}

// ------------------------------------------------------------------ member lists (Wikipedia)
const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—" };
const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
  if (e[0] === "#") { const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
  return ENT[e.toLowerCase()] ?? m;
});

/** Every top-level <table class="wikitable"> as rows of cell text (nested tables, footnote marks and styles skipped). */
export function tables(html: string): (string[][] | null)[] {
  const out: (string[][] | null)[] = [];
  let depth = 0, skip = 0, row: string[] | null = null, cell: string[] | null = null;
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^>]*)>|<!--[\s\S]*?-->|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m[4] != null) { if (cell && !skip) cell.push(decode(m[4])); continue; }
    if (!m[2]) continue;
    const close = m[1] === "/", tag = m[2].toLowerCase();
    const cur = depth === 1 && out.length ? out[out.length - 1] : null;
    if (!close) {
      if (tag === "table") {
        depth++;
        if (depth === 1) out.push(/class\s*=\s*["'][^"']*\bwikitable\b/i.test(m[3]) ? [] : null);
      } else if (cur) {
        if (tag === "tr") row = [];
        else if ((tag === "td" || tag === "th") && row) cell = [];
        else if (tag === "sup" || tag === "style") { if (!/\/\s*$/.test(m[3])) skip++; }
        else if (tag === "br" && cell) cell.push(" ");
      }
    } else if (tag === "table") depth--;
    else if (cur) {
      if ((tag === "sup" || tag === "style") && skip) skip--;
      else if ((tag === "td" || tag === "th") && cell && row) { row.push(cell.join("").replace(/\s+/g, " ").trim()); cell = null; }
      else if (tag === "tr" && row) { if (row.length) cur.push(row); row = null; }
    }
  }
  return out;
}

function col(head: string[], pats: RegExp[], avoid = /$^/): number | null {
  for (const p of pats) for (let i = 0; i < head.length; i++) { const k = head[i].toLowerCase(); if (p.test(k) && !avoid.test(k)) return i; }
  return null;
}

/** A list's ticker cell as a Yahoo symbol: "BRK.B" -> "BRK-B"; "BT.A" on a ".L" list -> "BT-A.L". */
export function yahooSymbol(raw: string, suffix: string): string | null {
  let t = raw.trim().replace(/^(nyse|nasdaq|lse|xetra|tase|euronext)\s*:\s*/i, "").split(" ")[0].toUpperCase();
  t = t.replace(/^[.,;]+|[.,;]+$/g, "");
  if (!t || !/^[A-Z0-9][A-Z0-9.-]{0,11}$/.test(t)) return null;
  if (suffix && t.endsWith(suffix.toUpperCase())) return t;
  if (/\.(L|DE|PA|AS|BR|MI|MC|SW|TA|LS|VI|HE|CO|ST|OL|IR)$/.test(t)) return t;   // listed with its own exchange
  return t.replace(/\./g, "-") + suffix;
}

export type Row = { t: string; n: string; s: string };

/** The page's member table: the wikitable with a ticker column and the most rows. */
export function parseMembers(html: string, suffix: string): Row[] {
  let best: Row[] = [];
  const TICK = [/^(ticker|symbol)/, /ticker|symbol|epic/];
  for (const tb0 of tables(html)) {
    if (!tb0 || !tb0.length) continue;
    const at = tb0.slice(0, 3).findIndex((r) => col(r, TICK) != null);
    if (at < 0) continue;
    const tb = tb0.slice(at), head = tb[0];
    const ti = col(head, TICK)!;
    const ni = col(head, [/^(security|company|name|constituent|corporation)/, /company|name|corporation/], /ticker|symbol/);
    const si = col(head, [/gics sector/, /icb industry/, /sector/, /^industry$/, /industry/], /sub-?(industry|sector)/);
    const rows: Row[] = [], seen = new Set<string>();
    for (const r of tb.slice(1)) {
      if (r.length <= ti) continue;
      const t = yahooSymbol(r[ti], suffix);
      if (!t || seen.has(t)) continue;
      seen.add(t);
      rows.push({ t, n: (ni != null && r.length > ni ? r[ni] : t).replace(/\s*\[[a-z]{2,3}\]$/, "").slice(0, 60),
                  s: sectorName(si != null && r.length > si ? r[si] : null) });
    }
    if (rows.length > best.length) best = rows;
  }
  return best;
}

export class PageGone extends Error {}

/** The page's HTML from Wikipedia's page API; its action API when that one is busy. */
async function wikiHtml(page: string): Promise<string> {
  const h = { "Api-User-Agent": UA, Accept: "text/html" };
  const r = await getRaw(WIKI_REST + encodeURIComponent(page.replace(/ /g, "_")), h);
  if (r.status === 404) throw new PageGone(`no Wikipedia page ${page}`);
  if (r.status < 400 && typeof r.data === "string") return r.data;
  const j = await getJson<{ parse?: { text?: string } }>(
    `${WIKI}?action=parse&page=${encodeURIComponent(page)}&prop=text&format=json&formatversion=2&redirects=1&origin=*`, { "Api-User-Agent": UA });
  if (!j.parse?.text) throw new Error("Wikipedia sent no page");
  return j.parse.text;
}

const lists = new Map<string, { at: number; rows: Row[] }>();
export async function marketMembers(mid: string, fetch: (page: string) => Promise<string> = wikiHtml, now = Date.now()): Promise<Row[]> {
  const m = MARKETS[mid];
  const hit = lists.get(mid);
  if (hit && now - hit.at < LIST_TTL) return hit.rows;
  let rows: Row[] = [];
  for (const page of m.pages) {
    try { rows = parseMembers(await fetch(page), m.suffix); }
    catch (e) { if (e instanceof PageGone) continue; throw e; }
    if (rows.length >= 10) break;
  }
  if (rows.length < 10) throw new Error(`The ${m.name} member table was not found on Wikipedia`);
  lists.set(mid, { at: now, rows });
  return rows;
}

// ------------------------------------------------------------------ quotes and closes (Yahoo)
export type YQuote = Record<string, unknown> & { symbol?: string };

/** Yahoo's quotes, a request per 100 stocks, inside its visitor session (the same one the insiders use). */
async function yahooQuotes(symbols: string[]): Promise<YQuote[]> {
  const parts: string[][] = [];
  for (let i = 0; i < symbols.length; i += 100) parts.push(symbols.slice(i, i + 100));
  const one = async (part: string[], again = true): Promise<YQuote[]> => {
    const s = await yahooSession();
    const r = await getRaw(`${Q}/v7/finance/quote?symbols=${encodeURIComponent(part.join(","))}&formatted=false&crumb=${encodeURIComponent(s.crumb)}`,
                           s.cookie ? { Cookie: s.cookie, Accept: "application/json" } : { Accept: "application/json" });
    if ((r.status === 401 || r.status === 403) && again) { dropSession(); return one(part, false); }
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    const d = r.data as { quoteResponse?: { result?: YQuote[] } };
    return d?.quoteResponse?.result ?? [];
  };
  const out: YQuote[] = [];
  for (let i = 0; i < parts.length; i += 3) (await Promise.all(parts.slice(i, i + 3).map((p) => one(p)))).forEach((x) => out.push(...x));
  return out;
}

export type Closes = { dates: string[]; c: Record<string, (number | null)[]> };
type ByTicker = Map<string, Map<string, number>>;

/** Yahoo's spark answer, in either of its two shapes: {T: {timestamp, close}} or {spark: {result: [{symbol, response: [chart]}]}}. */
export function sparkRows(d: unknown): [string, number[], (number | null)[]][] {
  const out: [string, number[], (number | null)[]][] = [];
  const o = d as Record<string, unknown> | null;
  const res = (o?.spark as { result?: { symbol?: string; response?: { timestamp?: number[]; indicators?: { quote?: { close?: (number | null)[] }[] } }[] }[] } | undefined)?.result;
  if (Array.isArray(res)) {
    for (const r of res) {
      const c = r.response?.[0];
      if (r.symbol && c?.timestamp && c.indicators?.quote?.[0]?.close) out.push([r.symbol, c.timestamp, c.indicators.quote[0].close]);
    }
    return out;
  }
  for (const [t, v] of Object.entries(o ?? {})) {
    const x = v as { timestamp?: number[]; close?: (number | null)[] } | null;
    if (x && Array.isArray(x.timestamp) && Array.isArray(x.close)) out.push([t, x.timestamp, x.close]);
  }
  return out;
}

/** A year of daily closes for many stocks: Yahoo's spark (20 a request), a stock it leaves out read on its own. */
async function yahooCloses(symbols: string[]): Promise<ByTicker> {
  const out: ByTicker = new Map();
  const start = new Date(Date.now() - 400 * 86400_000).toISOString().slice(0, 10);
  const groups: string[][] = [];
  for (let i = 0; i < symbols.length; i += 20) groups.push(symbols.slice(i, i + 20));
  const spark = async (g: string[]) => {
    try {
      const d = await getJson<unknown>(`${Q}/v8/finance/spark?symbols=${encodeURIComponent(g.join(","))}&range=2y&interval=1d`);     // ranges come in years: 2y, trimmed to the same 400 days below
      for (const [t, ts, cs] of sparkRows(d)) {
        if (!g.includes(t)) continue;
        const m = new Map<string, number>();
        ts.forEach((x, i) => { const c = cs[i], day = new Date(x * 1000).toISOString().slice(0, 10); if (c != null && c > 0 && day >= start) m.set(day, c); });
        if (m.size) out.set(t, m);
      }
    } catch { /* read one by one below */ }
  };
  for (let i = 0; i < groups.length; i += 4) await Promise.all(groups.slice(i, i + 4).map(spark));
  const left = symbols.filter((t) => !out.has(t));
  for (let i = 0; i < left.length; i += 6) {
    await Promise.all(left.slice(i, i + 6).map(async (t) => { try { const m = await yahoo.history(t, start); if (m.size) out.set(t, m); } catch { /* none */ } }));
  }
  return out;
}

// A year of closes per stock, kept in memory a short while: planets share most of their stocks.
const CLOSES_TTL = 15 * 60_000, CLOSES_MAX = 3000;
const closesMemo = new Map<string, { at: number; m: Map<string, number> }>();
export async function closesOf(symbols: string[], fetch: (s: string[]) => Promise<ByTicker> = yahooCloses, now = Date.now()): Promise<Closes> {
  const have: ByTicker = new Map();
  for (const t of symbols) { const v = closesMemo.get(t); if (v && now - v.at < CLOSES_TTL) have.set(t, v.m); }
  const todo = symbols.filter((t) => !have.has(t));
  if (todo.length) {
    const got = await fetch(todo);
    for (const [t, m] of got) { if (m.size) { closesMemo.set(t, { at: now, m }); have.set(t, m); } }
    if (closesMemo.size > CLOSES_MAX) [...closesMemo.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, closesMemo.size - CLOSES_MAX).forEach(([k]) => closesMemo.delete(k));
  }
  return frameOf(symbols.filter((t) => have.has(t)).map((t) => [t, have.get(t)!] as const));
}
export function clearMemo() { closesMemo.clear(); lists.clear(); jobs.clear(); }

/** Several stocks' closes on one calendar of days (a day one exchange was shut: empty for its stocks). */
export function frameOf(cols: (readonly [string, Map<string, number>])[]): Closes {
  const days = [...new Set(cols.flatMap(([, m]) => [...m.keys()]))].sort();
  return { dates: days, c: Object.fromEntries(cols.map(([t, m]) => [t, days.map((d) => m.get(d) ?? null)])) };
}

/** The price, 200-day average, 52-week high and day's change from the closes, for a stock without them in its quote. */
export function fillFromCloses(q: YQuote, s: (number | null)[] | undefined): YQuote {
  const xs = (s ?? []).filter((v): v is number => v != null);
  if (xs.length < 200 || ["regularMarketPrice", "twoHundredDayAverage", "fiftyTwoWeekHigh"].every((k) => q[k] != null)) return q;
  const px = xs[xs.length - 1], prev = xs[xs.length - 2];
  const chg = prev ? (px / prev - 1) * 100 : null;
  const last200 = xs.slice(-200), last252 = xs.slice(-252);
  return { ...q, regularMarketPrice: px, twoHundredDayAverage: last200.reduce((a, v) => a + v, 0) / 200,
           fiftyTwoWeekHigh: Math.max(...last252), regularMarketChangePercent: q.regularMarketChangePercent ?? chg };
}

async function fxRates(currencies: Set<string>): Promise<Record<string, number>> {
  const want = [...currencies].filter((c) => c && c !== "USD");
  const out: Record<string, number> = { USD: 1 };
  if (!want.length) return out;
  const r = await yahoo.quotes(want.map((c) => yahoo.fxTicker(c, "USD")));
  for (const c of want) { const p = r.quotes[yahoo.fxTicker(c, "USD")]?.price; if (p) out[c] = p; }
  return out;
}

// ------------------------------------------------------------------ the bull/bear score (code)
const num = (x: unknown): number | null => { const v = typeof x === "number" ? x : typeof x === "string" && x.trim() ? Number(x) : NaN; return Number.isFinite(v) ? v : null; };
const clip = (x: number) => Math.max(-1, Math.min(1, x));
const pctText = (x: number) => `${x >= 0 ? "+" : "-"}${Math.abs(Math.round(x * 100))}%`;
const RATING_WORDS: Record<number, string> = { 1: "Strong Buy", 2: "Buy", 3: "Hold", 4: "Underperform", 5: "Sell" };
const r2 = (x: number) => Math.round(x * 100) / 100;

/** The stock's place from bearish (-1) to bullish (+1): the weighted mean of the checks that have data (two at least). */
export function score(q: YQuote, mom: number | null, medianMom: number | null): { score: number | null; parts: Part[] } {
  const parts: Part[] = [];
  const m = /^\s*([\d.]+)/.exec(String(q.averageAnalystRating ?? ""));
  const r = m ? num(m[1]) : null;
  if (r != null && r >= 1 && r <= 5)
    parts.push({ k: "analysts", w: 1, s: clip((2.5 - r) / 1.0), text: `Analysts' mean rating ${r.toFixed(1)} (${RATING_WORDS[Math.min(5, Math.max(1, Math.round(r)))]})` });
  const px = num(q.regularMarketPrice), ma200 = num(q.twoHundredDayAverage), hi = num(q.fiftyTwoWeekHigh);
  if (px && ma200 && hi) {
    const a = px / ma200 - 1, b = px / hi - 1;
    parts.push({ k: "trend", w: 1, s: clip((clip(a / 0.15) + clip((b + 0.15) / 0.15)) / 2),
                 text: `Price ${pctText(a)} vs its 200-day average, ${Math.round(Math.abs(b) * 100)}% below its 52-week high` });
  }
  if (mom != null && medianMom != null)
    parts.push({ k: "momentum", w: 1, s: clip((mom - medianMom) / 0.3), text: `12-month return ${pctText(mom)} (this planet's median ${pctText(medianMom)})` });
  const ttm = num(q.epsTrailingTwelveMonths), fwd = num(q.epsForward);
  if (ttm != null && fwd != null) {
    if (ttm > 0) { const g = fwd / ttm - 1; parts.push({ k: "outlook", w: 1, s: clip(g / 0.25), text: `Next-year EPS forecast ${pctText(g)} vs the last 12 months` }); }
    else if (fwd > 0) parts.push({ k: "outlook", w: 1, s: 0.5, text: "Forecast to turn a profit next year (a loss in the last 12 months)" });
    else parts.push({ k: "outlook", w: 1, s: -0.75, text: "Losses in the last 12 months and forecast for next year" });
  }
  const w = parts.reduce((a, p) => a + p.w, 0);
  const val = parts.length >= 2 ? Math.round((parts.reduce((a, p) => a + p.w * p.s, 0) / w) * 1000) / 1000 : null;
  return { score: val, parts: parts.map((p) => ({ ...p, s: r2(p.s) })) };
}

// ------------------------------------------------------------------ links: what moves together beyond the market
/** Daily log returns, each stock on its own trading days (a gap's move is kept on the next close). [day][stock], NaN = none. */
export function logReturns(cols: (number | null)[][]): Float64Array[] {
  const n = cols[0]?.length ?? 0;
  return cols.map((cs) => {
    const out = new Float64Array(n).fill(NaN);
    let prev = NaN;
    for (let i = 0; i < n; i++) {
      const v = cs[i];
      if (v == null || !(v > 0)) continue;
      if (prev > 0) out[i] = Math.log(v / prev);
      prev = v;
    }
    return out;
  });
}

/** Pearson correlation of every pair of series over the days both have (pairwise complete); fewer than `minPeriods`
 *  shared days, or a flat line: NaN. Series are columns (one array per stock). */
export function pairCorr(xs: Float64Array[], minPeriods: number): Float64Array[] {
  const k = xs.length, n = xs[0]?.length ?? 0;
  const out = Array.from({ length: k }, () => new Float64Array(k).fill(NaN));
  for (let i = 0; i < k; i++) {
    for (let j = i; j < k; j++) {
      const a = xs[i], b = xs[j];
      let c = 0, sa = 0, sb = 0;
      for (let d = 0; d < n; d++) { const x = a[d], y = b[d]; if (x === x && y === y) { c++; sa += x; sb += y; } }
      if (c < minPeriods) continue;
      const ma = sa / c, mb = sb / c;
      let cov = 0, va = 0, vb = 0;
      for (let d = 0; d < n; d++) { const x = a[d], y = b[d]; if (x === x && y === y) { const p = x - ma, q = y - mb; cov += p * q; va += p * p; vb += q * q; } }
      const den = Math.sqrt(va * vb);
      const r = den > 0 ? Math.max(-1, Math.min(1, cov / den)) : NaN;
      out[i][j] = r; out[j][i] = r;
    }
  }
  return out;
}

const nanMeanAcross = (xs: Float64Array[], n: number) => {
  const out = new Float64Array(n).fill(NaN);
  for (let d = 0; d < n; d++) { let s = 0, c = 0; for (const x of xs) { const v = x[d]; if (v === v) { s += v; c++; } } if (c) out[d] = s / c; }
  return out;
};

/** Stock pairs whose extra daily moves (minus the planet's average that day) correlate at `minR` or more over the last
 *  year, at most `top` per stock; and each sector's strongest partner sector at 0.3 or more. */
export function links(cl: Closes, sectors: Record<string, string>, top = 2, minR = 0.45): [[string, string, number][], [string, string, number][]] {
  const all = Object.keys(cl.c);
  if (all.length < 3) return [[], []];
  const full = logReturns(all.map((t) => cl.c[t]));
  const n0 = cl.dates.length, from = Math.max(0, n0 - 252), n = n0 - from;
  const rets: Float64Array[] = [], names: string[] = [];
  full.forEach((r, i) => {
    const s = r.subarray(from);
    let have = 0;
    for (let d = 0; d < n; d++) if (s[d] === s[d]) have++;
    if (have >= 150) { rets.push(s); names.push(all[i]); }
  });
  if (names.length < 3) return [[], []];
  const day = nanMeanAcross(rets, n);
  const resid = rets.map((r) => { const o = new Float64Array(n); for (let d = 0; d < n; d++) o[d] = r[d] - day[d]; return o; });
  const c = pairCorr(resid, 150);
  const k = Math.min(top, names.length - 1);
  const pairs = new Map<string, number>();
  names.forEach((a, i) => {
    const best = names.map((_, j) => [j, j === i || !(c[i][j] === c[i][j]) ? -1 : c[i][j]] as const).sort((p, q) => q[1] - p[1]).slice(0, k);
    for (const [j, r] of best) if (r >= minR) pairs.set([a, names[j]].sort().join("\u0000"), r2(r));
  });
  const stock = [...pairs.entries()].sort((p, q) => q[1] - p[1]).map(([key, r]) => { const [a, b] = key.split("\u0000"); return [a, b, r] as [string, string, number]; });
  const groups = [...new Set(names.map((t) => sectors[t] ?? "Other"))].sort();
  const sec = new Map<string, number>();
  if (groups.length >= 3) {
    const by = groups.map((g) => nanMeanAcross(resid.filter((_, i) => (sectors[names[i]] ?? "Other") === g), n));
    const sc = pairCorr(by, 150);
    groups.forEach((a, i) => {
      let j = -1, best = -Infinity;
      sc[i].forEach((v, x) => { const r = x === i || !(v === v) ? -1 : v; if (r > best) { best = r; j = x; } });
      if (j >= 0 && best >= 0.3) sec.set([a, groups[j]].sort().join("\u0000"), r2(best));
    });
  }
  return [stock, [...sec.entries()].map(([key, r]) => { const [a, b] = key.split("\u0000"); return [a, b, r] as [string, string, number]; })];
}

// ------------------------------------------------------------------ building a planet
const tsDay = (x: unknown) => { const v = num(x); return v ? new Date(v * 1000).toISOString().slice(0, 10) : null; };
const MINOR: Record<string, string> = { GBp: "GBP", GBX: "GBP", ILA: "ILS", ZAc: "ZAR" };
const major = (c: string) => MINOR[c] ?? c.toUpperCase();
const sig5 = (v: number) => Number(v.toPrecision(5));

export type Deps = {
  membersOf: (mid: string) => Promise<Row[]>;
  quotesOf: (syms: string[]) => Promise<YQuote[]>;
  closesOf: (syms: string[]) => Promise<Closes>;
  fxOf: (curs: Set<string>) => Promise<Record<string, number>>;
  sectorOf: (t: string) => Promise<{ sector?: string; name?: string } | null>;
};
const DEPS: Deps = {
  membersOf: (mid) => marketMembers(mid), quotesOf: yahooQuotes, closesOf: (s) => closesOf(s), fxOf: fxRates,
  sectorOf: async (t) => { const h = (await yahoo.search(t)).find((x) => x.ticker === t); return h ? { sector: h.sector ?? undefined, name: h.name ?? undefined } : null; },
};

/** spec: {markets, tickers, portfolio, sectors (names to keep, or none)}. */
export async function build(spec: Spec, holdings: Pick<Holding, "ticker" | "name" | "sector" | "value">[],
                            progress: (stage: string, p: number) => void = () => undefined, deps: Partial<Deps> = {},
                            today = new Date().toISOString().slice(0, 10)): Promise<PlanetData> {
  const d = { ...DEPS, ...deps };
  const members = new Map<string, { t: string; n: string; s: string; mk: string[]; pos?: number | null }>();
  const errors: string[] = [];
  progress("members", 0.05);
  for (const mid of (spec.markets ?? []).filter((m) => MARKETS[m])) {
    try { for (const r of await d.membersOf(mid)) { if (!members.has(r.t)) members.set(r.t, { ...r, mk: [] }); members.get(r.t)!.mk.push(mid); } }
    catch (e) { errors.push(`${MARKETS[mid].name}: ${String((e as Error).message).slice(0, 120)}`); }
  }
  if (spec.portfolio) for (const h of holdings) {
    if (!members.has(h.ticker)) members.set(h.ticker, { t: h.ticker, n: h.name || h.ticker, s: sectorName(h.sector), mk: [] });
    const m = members.get(h.ticker)!;
    m.mk.push("portfolio"); m.pos = num(h.value);
  }
  for (const t of spec.tickers ?? []) { if (!members.has(t)) members.set(t, { t, n: t, s: "Other", mk: [] }); members.get(t)!.mk.push("added"); }
  const keep = new Set(spec.sectors ?? []);
  if (keep.size) for (const [t, m] of members) if (!keep.has(m.s)) members.delete(t);
  const syms = [...members.keys()].slice(0, MAX_MEMBERS);
  progress("quotes", 0.15);
  const quotes = new Map<string, YQuote>();
  try { for (const q of await d.quotesOf(syms)) if (q.symbol) quotes.set(q.symbol, q); }
  catch (e) { errors.push(`Ratings and market caps (Yahoo) did not load: ${String((e as Error).message).slice(0, 100)}`); }
  progress("history", 0.35);
  const closesJob = d.closesOf([...syms, "SPY"]).then((c) => ({ c, e: null as Error | null }), (e: Error) => ({ c: null as Closes | null, e }));
  let fx: Record<string, number> = { USD: 1 };
  try { fx = await d.fxOf(new Set([...quotes.values()].map((q) => (typeof q.currency === "string" ? major(q.currency) : "")).filter(Boolean))); }
  catch { /* caps without a rate stay empty */ }
  const unknown = syms.filter((t) => members.get(t)!.s === "Other");
  for (let i = 0; i < unknown.length; i += 6) await Promise.all(unknown.slice(i, i + 6).map(async (t) => {
    const info = await d.sectorOf(t).catch(() => null);
    const m = members.get(t)!;
    m.s = sectorName(info?.sector);
    if (m.n === t && info?.name) m.n = info.name.slice(0, 60);
  }));
  const job = await closesJob;
  const closes = job.c;
  if (job.e) errors.push(`Price history did not load: ${String(job.e.message).slice(0, 100)}`);
  progress("scores", 0.85);
  const moms = new Map<string, number>();
  if (closes && closes.dates.length > 253) for (const t of syms) {
    const s = (closes.c[t] ?? []).filter((v): v is number => v != null);
    if (s.length > 253 && s[s.length - 253] > 0) moms.set(t, s[s.length - 22] / s[s.length - 253] - 1);
  }
  const sortedM = [...moms.values()].sort((a, b) => a - b);
  const med = sortedM.length >= 5 ? sortedM[Math.floor(sortedM.length / 2)] : null;
  const soon = new Date(Date.parse(today + "T00:00:00Z") + 21 * 86400_000).toISOString().slice(0, 10);
  const out: Member[] = syms.map((t) => {
    const m = members.get(t)!;
    const q = closes ? fillFromCloses(quotes.get(t) ?? {}, closes.c[t]) : quotes.get(t) ?? {};
    const curRaw = typeof q.currency === "string" ? q.currency : null;
    const cur = curRaw ? major(curRaw) : null, cap = curRaw ? num(q.marketCap) : null;
    const rate = cur ? fx[cur] ?? null : null;
    const sc = score(q, moms.get(t) ?? null, med);
    const earn = tsDay(q.earningsTimestamp) ?? tsDay(q.earningsTimestampStart);
    const name = typeof q.shortName === "string" && m.n === t ? q.shortName.slice(0, 60) : m.n;
    return { t, n: name, s: m.s, mk: m.mk, cap: cap && rate ? Math.round(cap * rate) : null, cur, chg: num(q.regularMarketChangePercent),
             ...sc, earn: earn && today <= earn && earn <= soon ? earn : null,
             ...(m.pos !== undefined ? { pos: m.pos != null ? Math.round(m.pos * 100) / 100 : null } : {}) };
  });
  let stockLinks: [string, string, number][] = [], sectorLinks: [string, string, number][] = [];
  let series: Series | null = null;
  if (closes && closes.dates.length) {
    const from = Math.max(0, closes.dates.length - 130);
    series = { dates: closes.dates.slice(from),
               c: Object.fromEntries(Object.entries(closes.c).filter(([t]) => members.has(t) || t === "SPY")
                 .map(([t, v]) => [t, v.slice(from).map((x) => (x == null ? null : sig5(x)))])) };
    try {
      const mine: Closes = { dates: closes.dates, c: Object.fromEntries(syms.filter((t) => closes.c[t]).map((t) => [t, closes.c[t]])) };
      [stockLinks, sectorLinks] = links(mine, Object.fromEntries(syms.map((t) => [t, members.get(t)!.s])));
    } catch (e) { errors.push(`Links: ${String((e as Error).message).slice(0, 120)}`); }
  }
  progress("done", 1);
  return { state: "ready", members: out, links: stockLinks, sector_links: sectorLinks, series, errors,
           truncated: members.size > MAX_MEMBERS, as_of: Date.now() / 1000 };
}

// ------------------------------------------------------------------ jobs: one per planet spec, served while they run
export const specKey = (s: Spec) => [
  (s.markets ?? []).filter((m) => MARKETS[m]).sort().join(","), [...new Set((s.tickers ?? []).map((t) => t.toUpperCase()))].sort().join(","),
  s.portfolio ? "p" : "", [...(s.sectors ?? [])].sort().join(","),
].join("|");

type Job = { running: boolean; stage: string; p: number; at: number; data?: PlanetData; error?: string | null };
const jobs = new Map<string, Job>();

/** The planet's data when ready (a fresh build starts in the background when it is old), else its progress. */
export function load(spec: Spec, run: (s: Spec, prog: (st: string, p: number) => void) => Promise<PlanetData>, now = Date.now()): PlanetLoad {
  const key = specKey(spec);
  let j = jobs.get(key);
  const age = j?.data ? now - j.data.as_of * 1000 : 0;
  const stale = !j || (j.data && age > (j.data.errors.length ? RETRY : TTL)) || (!!j.error && now - j.at > 60_000);
  if (stale && !j?.running) {
    j = { ...(j ?? {}), running: true, stage: "members", p: 0, at: now, error: null };
    jobs.set(key, j);
    if (jobs.size > 6) [...jobs.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, jobs.size - 6).forEach(([k]) => { if (k !== key) jobs.delete(k); });
    const job = j;
    run(spec, (stage, p) => { job.stage = stage; job.p = p; })
      .then((data) => { job.data = data; job.running = false; job.error = null; })
      .catch((e: Error) => { job.running = false; job.error = String(e?.message ?? e).slice(0, 200); job.at = Date.now(); });
  }
  j = jobs.get(key)!;
  if (j.data) return { ...j.data, refreshing: j.running };
  if (j.error) return { state: "error", error: j.error };
  return { state: "loading", stage: j.stage, progress: Math.round(j.p * 100) / 100 };
}

export const markets = () => ({ markets: Object.entries(MARKETS).map(([id, m]) => ({ id, name: m.name, region: m.region })), presets: PRESETS });

/** The user's own planets (the only part kept on the phone): names and what they hold, nothing else. */
export function cleanSaved(items: unknown): Saved[] {
  if (!Array.isArray(items)) return [];
  const str = (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : "");
  const list = (v: unknown, n: number, ok: (s: string) => boolean) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && ok(x)).slice(0, n) : []);
  return items.slice(0, 40).flatMap((x) => {
    const o = x as { id?: unknown; name?: unknown; spec?: Record<string, unknown> };
    const id = str(o?.id, 40), name = str(o?.name, 60).trim();
    if (!/^[\w-]{1,40}$/.test(id) || !name) return [];
    const s = o.spec ?? {};
    return [{ id, name, spec: { markets: list(s.markets, 8, (m) => !!MARKETS[m]), tickers: list(s.tickers, 300, (t) => /^[A-Z0-9.^=-]{1,20}$/i.test(t)),
                                portfolio: s.portfolio === true, sectors: list(s.sectors, 20, (v) => v.length <= 40) } }];
  });
}
