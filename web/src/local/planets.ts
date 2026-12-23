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
import { getJson, getRaw, HttpError, pool } from "./http";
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
  // more markets, picked with "+ Market" (each list read and checked on Wikipedia; exchanges that open after 00:00 UTC only,
  // so their prices are dated from one batch answer: UTC_SAFE)
  sp600: { name: "S&P SmallCap 600", pages: ["List of S&P 600 companies"], suffix: "", region: "US" },
  tsx60: { name: "S&P/TSX 60", pages: ["S&P/TSX 60"], suffix: ".TO", region: "Canada" },
  ftse250: { name: "FTSE 250", pages: ["FTSE 250 Index"], suffix: ".L", region: "UK" },
  stoxx50: { name: "Euro Stoxx 50", pages: ["EURO STOXX 50"], suffix: "", region: "Eurozone" },
  mdax: { name: "MDAX", pages: ["MDAX"], suffix: ".DE", region: "Germany" },
  aex: { name: "AEX 25", pages: ["AEX index"], suffix: ".AS", region: "Netherlands" },
  ibex35: { name: "IBEX 35", pages: ["IBEX 35"], suffix: ".MC", region: "Spain" },
  ftsemib: { name: "FTSE MIB", pages: ["FTSE MIB"], suffix: ".MI", region: "Italy" },
  omxs30: { name: "OMX Stockholm 30", pages: ["OMX Stockholm 30"], suffix: ".ST", region: "Sweden" },
  omxh25: { name: "OMX Helsinki 25", pages: ["OMX Helsinki 25"], suffix: ".HE", region: "Finland" },
  psi: { name: "PSI", pages: ["PSI-20"], suffix: ".LS", region: "Portugal" },
};
export const PRESETS = ["sp500", "ndx"];
const WIKI = "https://en.wikipedia.org/w/api.php";
const WIKI_REST = "https://en.wikipedia.org/api/rest_v1/page/html/";
const UA = "ProjectInvest/1.0 (personal portfolio app; reads index member lists)";
const Q = "https://query2.finance.yahoo.com";
export const MAX_MEMBERS = 900;
const TTL = 20 * 60_000, LIST_TTL = 24 * 3600_000, RETRY = 120_000, JOBS_MAX = 3;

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
const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", shy: "",
  rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…", eacute: "é", egrave: "è", auml: "ä", ouml: "ö", uuml: "ü", szlig: "ß", ccedil: "ç" };
const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
  if (e[0] === "#") { const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
  return ENT[e.toLowerCase()] ?? m;
});

/** Every top-level <table class="wikitable"> as rows of cell text (nested tables, footnote marks and styles skipped). */
export function tables(html: string): (string[][] | null)[] {
  const out: (string[][] | null)[] = [];
  let depth = 0, skip = 0, row: string[] | null = null, cell: string[] | null = null;
  // A tag (its attributes may hold ">" inside quotes), a comment, text, or a lone "<" (text too).
  const re = /<(\/?)([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|<!--[\s\S]*?-->|([^<]+)|(<)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const text = m[4] ?? m[5];
    if (text != null) { if (cell && !skip) cell.push(decode(text)); continue; }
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

export type Quotes = { rows: YQuote[]; missed: number; error?: string };
const FIELDS = "symbol,currency,financialCurrency,marketCap,regularMarketChangePercent,regularMarketPrice,averageAnalystRating,twoHundredDayAverage,"
  + "fiftyTwoWeekHigh,epsTrailingTwelveMonths,epsForward,earningsTimestamp,earningsTimestampStart,shortName";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const timing = { backoff: 2000 };     // tests set 0

/** Yahoo's quotes, a request per 100 stocks (only the fields a planet uses), inside its visitor session (the same one
 *  the insiders use). A refused session is opened again once; a busy answer (429) is asked again once, a little later.
 *  A batch that still fails is counted, not thrown: the rest of the planet comes. */
export async function yahooQuotes(symbols: string[], get: typeof getRaw = getRaw): Promise<Quotes> {
  const parts: string[][] = [];
  for (let i = 0; i < symbols.length; i += 100) parts.push(symbols.slice(i, i + 100));
  let missed = 0, error: string | undefined;
  const one = async (part: string[], fresh = true, busy = true): Promise<YQuote[]> => {
    const s = await yahooSession();
    const r = await get(`${Q}/v7/finance/quote?symbols=${encodeURIComponent(part.join(","))}&fields=${FIELDS}&formatted=false&crumb=${encodeURIComponent(s.crumb)}`,
                        s.cookie ? { Cookie: s.cookie, Accept: "application/json" } : { Accept: "application/json" });
    if ((r.status === 401 || r.status === 403) && fresh) { dropSession(); return one(part, false, busy); }
    if (r.status === 429 && busy) { await sleep(timing.backoff); return one(part, fresh, false); }
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    const d = r.data as { quoteResponse?: { result?: YQuote[] } };
    return d?.quoteResponse?.result ?? [];
  };
  const got = await pool(parts, 3, (p) => one(p).catch((e: Error) => { missed += p.length; error ??= String(e?.message ?? e).slice(0, 80); return [] as YQuote[]; }));
  return { rows: got.flat(), missed, error };
}

export type Closes = { dates: string[]; c: Record<string, (number | null)[]> };
type ByTicker = Map<string, Map<string, number>>;

export type SparkRow = [string, number[], (number | null)[], number | null];

/** Yahoo's spark answer, in either of its two shapes: {T: {timestamp, close}} or {spark: {result: [{symbol, response:
 *  [chart]}]}}. The last item is the exchange's offset from UTC in seconds, when the answer has it (null if not). */
export function sparkRows(d: unknown): SparkRow[] {
  const out: SparkRow[] = [];
  const o = d as Record<string, unknown> | null;
  type Chart = { timestamp?: number[]; meta?: { gmtoffset?: number }; indicators?: { quote?: { close?: (number | null)[] }[] } };
  const res = (o?.spark as { result?: { symbol?: string; response?: Chart[] }[] } | undefined)?.result;
  if (Array.isArray(res)) {
    for (const r of res) {
      const c = r.response?.[0];
      const off = typeof c?.meta?.gmtoffset === "number" ? c.meta.gmtoffset : null;
      if (r.symbol && c?.timestamp && c.indicators?.quote?.[0]?.close) out.push([r.symbol, c.timestamp, c.indicators.quote[0].close, off]);
    }
    return out;
  }
  for (const [t, v] of Object.entries(o ?? {})) {
    const x = v as { timestamp?: number[]; close?: (number | null)[] } | null;
    if (x && Array.isArray(x.timestamp) && Array.isArray(x.close)) out.push([t, x.timestamp, x.close, null]);
  }
  return out;
}

// Exchanges that open after 00:00 UTC: a bar's UTC day is its own day there. Others (Asia, Australia) need the
// exchange's offset to date a bar, so without it they are read one by one (history() has it).
const UTC_SAFE = /^[^.]*$|\.(L|DE|PA|AS|BR|MI|MC|SW|TA|LS|VI|HE|CO|ST|OL|IR|TO)$/;

/** One spark answer as each stock's closes by day (bad prints dropped, as in history()); and the asked stocks it
 *  could not date or left out (read one by one). */
export function sparkMaps(d: unknown, group: string[], start: string): { got: ByTicker; missing: string[] } {
  const got: ByTicker = new Map();
  const want = new Set(group);
  for (const [t, ts, raw, off] of sparkRows(d)) {
    if (!want.has(t) || (off == null && !UTC_SAFE.test(t))) continue;
    const cs = yahoo.dropBadPrints(raw.slice(0, ts.length));
    const m = new Map<string, number>();
    ts.forEach((x, i) => { const c = cs[i], day = new Date((x + (off ?? 0)) * 1000).toISOString().slice(0, 10); if (c != null && c > 0 && day >= start) m.set(day, c); });
    if (m.size) got.set(t, m);
  }
  return { got, missing: group.filter((t) => !got.has(t)) };
}

/** A year of daily closes for many stocks: Yahoo's spark (20 a request, 4 at a time). A stock an answer leaves out, or
 *  a group Yahoo calls bad (400/404), is read on its own. A busy or failed group is asked once more, then skipped:
 *  reading its stocks one by one would only make Yahoo busier. The one-by-one reads stop at the first "busy" (429) or
 *  after 3 failed connections in a row. */
export async function yahooCloses(symbols: string[], get: typeof getJson = getJson, one: typeof yahoo.history = yahoo.history): Promise<ByTicker> {
  const out: ByTicker = new Map();
  const start = new Date(Date.now() - 400 * 86400_000).toISOString().slice(0, 10);
  const groups: string[][] = [];
  for (let i = 0; i < symbols.length; i += 20) groups.push(symbols.slice(i, i + 20));
  const alone: string[] = [];
  await pool(groups, 4, async (g) => {
    for (let tries = 0; tries < 2; tries++) {
      try {
        const d = await get<unknown>(`${Q}/v8/finance/spark?symbols=${encodeURIComponent(g.join(","))}&range=2y&interval=1d`);     // ranges come in years: 2y, trimmed to the same 400 days
        const { got, missing } = sparkMaps(d, g, start);
        got.forEach((m, t) => out.set(t, m));
        alone.push(...missing);
        return;
      } catch (e) {
        const st = e instanceof HttpError ? e.status : 0;
        if (st === 400 || st === 404) { alone.push(...g); return; }
        if (!tries) await sleep(timing.backoff);
      }
    }
  });
  let stop = false, down = 0;
  await pool(alone, 6, async (t) => {
    if (stop) return;
    try { const m = await one(t, start); down = 0; if (m.size) out.set(t, m); }
    catch (e) {
      const st = e instanceof HttpError ? e.status : 0;
      if (st === 429) stop = true;
      else if (st === 0 && ++down >= 3) stop = true;
    }
  });
  return out;
}

// A stock's closes packed: days since 1970 (ascending) and the closes. A year of 1,200 stocks is ~6 MB this way, a
// Map of date strings several times that.
type Packed = { days: Int32Array; c: Float64Array };
const DAY = 86400_000;
const dayNum = (iso: string) => Math.round(Date.parse(iso + "T00:00:00Z") / DAY);
const dayIso = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);
function pack(m: Map<string, number>): Packed {
  const e = [...m.entries()].map(([d, v]) => [dayNum(d), v] as const).filter(([d]) => Number.isFinite(d)).sort((a, b) => a[0] - b[0]);
  return { days: Int32Array.from(e, (x) => x[0]), c: Float64Array.from(e, (x) => x[1]) };
}

// A year of closes per stock, kept in memory a short while: planets share most of their stocks.
const CLOSES_TTL = 15 * 60_000, CLOSES_MAX = 1200;
const closesMemo = new Map<string, { at: number; p: Packed }>();
export async function closesOf(symbols: string[], fetch: (s: string[]) => Promise<ByTicker> = yahooCloses, now = Date.now()): Promise<Closes> {
  for (const [k, v] of closesMemo) if (now - v.at >= CLOSES_TTL) closesMemo.delete(k);
  const have = new Map<string, Packed>();
  for (const t of symbols) { const v = closesMemo.get(t); if (v) have.set(t, v.p); }
  const todo = symbols.filter((t) => !have.has(t));
  if (todo.length) {
    const got = await fetch(todo);
    for (const [t, m] of got) { if (m.size) { const p = pack(m); closesMemo.set(t, { at: now, p }); have.set(t, p); } }
    if (closesMemo.size > CLOSES_MAX) [...closesMemo.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, closesMemo.size - CLOSES_MAX).forEach(([k]) => closesMemo.delete(k));
  }
  return framePacked(symbols.filter((t) => have.has(t)).map((t) => [t, have.get(t)!] as const));
}
export function clearMemo() { closesMemo.clear(); lists.clear(); jobs.clear(); sectorMemo.clear(); fxMemo = null; }

/** Several stocks' closes on one calendar of days (a day one exchange was shut: empty for its stocks). */
export function frameOf(cols: (readonly [string, Map<string, number>])[]): Closes {
  return framePacked(cols.map(([t, m]) => [t, pack(m)] as const));
}
function framePacked(cols: (readonly [string, Packed])[]): Closes {
  const all = new Set<number>();
  for (const [, p] of cols) for (const d of p.days) all.add(d);
  const days = Int32Array.from(all).sort();
  const c: Record<string, (number | null)[]> = {};
  for (const [t, p] of cols) {
    const row: (number | null)[] = new Array(days.length).fill(null);
    for (let i = 0, k = 0; i < p.days.length; i++) {      // both ascending: one walk
      while (days[k] < p.days[i]) k++;
      row[k] = p.c[i];
    }
    c[t] = row;
  }
  return { dates: Array.from(days, dayIso), c };
}

/** The price, 200-day average, 52-week high and day's change from the closes, for a stock without them in its quote. */
export function fillFromCloses(q: YQuote, s: (number | null)[] | undefined): YQuote {
  const xs = (s ?? []).filter((v): v is number => v != null);
  if (xs.length < 200 || ["regularMarketPrice", "twoHundredDayAverage", "fiftyTwoWeekHigh"].every((k) => q[k] != null)) return q;
  const px = xs[xs.length - 1], prev = xs[xs.length - 2];
  const chg = prev ? (px / prev - 1) * 100 : null;
  const last200 = xs.slice(-200), last252 = xs.slice(-252);
  return { ...q, regularMarketPrice: px, twoHundredDayAverage: last200.reduce((a, v) => a + v, 0) / 200,
           fiftyTwoWeekHigh: Math.max(...last252), regularMarketChangePercent: "regularMarketChangePercent" in q ? q.regularMarketChangePercent : chg };
}

// Exchange rates to the dollar: one quote request for all of them (kept for the planet's refresh time); the app's
// own quote reader for any it leaves out.
let fxMemo: { at: number; r: Record<string, number> } | null = null;
async function fxRates(currencies: Set<string>): Promise<Record<string, number>> {
  const want = [...currencies].filter((c) => c && c !== "USD");
  const out: Record<string, number> = { USD: 1 };
  if (fxMemo && Date.now() - fxMemo.at >= TTL) fxMemo = null;
  for (const c of want) if (fxMemo?.r[c]) out[c] = fxMemo.r[c];
  let left = want.filter((c) => !out[c]);
  if (!left.length) return out;
  const sym = (c: string) => `${c}USD=X`;
  const got = await yahooQuotes(left.map(sym)).catch(() => null);
  for (const q of got?.rows ?? []) { const c = left.find((x) => sym(x) === q.symbol), p = num(q.regularMarketPrice); if (c && p) out[c] = p; }
  left = left.filter((c) => !out[c]);
  if (left.length) {
    const r = await yahoo.quotes(left.map((c) => yahoo.fxTicker(c, "USD")));
    for (const c of left) { const p = r.quotes[yahoo.fxTicker(c, "USD")]?.price; if (p) out[c] = p; }
  }
  fxMemo = { at: fxMemo?.at ?? Date.now(), r: { ...(fxMemo?.r ?? {}), ...out } };
  return out;
}

// ------------------------------------------------------------------ the bull/bear score (code)
const num = (x: unknown): number | null => { const v = typeof x === "number" ? x : typeof x === "string" && x.trim() ? Number(x) : NaN; return Number.isFinite(v) ? v : null; };
const clip = (x: number) => Math.max(-1, Math.min(1, x));
/** Python's round(): a tie goes to the even number (2.5 -> 2), as the PC's texts do. */
export const roundEven = (v: number) => { const f = Math.floor(v); return v - f === 0.5 ? (f % 2 ? f + 1 : f) : Math.round(v); };
const pctText = (x: number) => { const v = roundEven(x * 100); return `${v < 0 || Object.is(v, -0) || (v === 0 && x < 0) ? "-" : "+"}${Math.abs(v)}%`; };
const RATING_WORDS: Record<number, string> = { 1: "Strong Buy", 2: "Buy", 3: "Hold", 4: "Underperform", 5: "Sell" };
const r2 = (x: number) => roundEven(x * 100) / 100;                 // Python's round(x, 2): a tie goes to the even digit

/** The stock's place from bearish (-1) to bullish (+1): the weighted mean of the checks that have data (two at least). */
export function score(q: YQuote, mom: number | null, medianMom: number | null): { score: number | null; parts: Part[] } {
  const parts: Part[] = [];
  const m = /^\s*([\d.]+)/.exec(String(q.averageAnalystRating ?? ""));
  const r = m ? num(m[1]) : null;
  if (r != null && r >= 1 && r <= 5)
    parts.push({ k: "analysts", w: 1, s: clip((2.5 - r) / 1.0), text: `Analysts' mean rating ${r.toFixed(1)} (${RATING_WORDS[Math.min(5, Math.max(1, roundEven(r)))]})` });
  const px = num(q.regularMarketPrice), ma200 = num(q.twoHundredDayAverage), hi = num(q.fiftyTwoWeekHigh);
  if (px && ma200 && hi) {
    const a = px / ma200 - 1, b = px / hi - 1;
    parts.push({ k: "trend", w: 1, s: clip((clip(a / 0.15) + clip((b + 0.15) / 0.15)) / 2),
                 text: `Price ${pctText(a)} vs its 200-day average, ${b >= 0 ? "at a new 52-week high" : `${roundEven(Math.abs(b) * 100)}% below its 52-week high`}` });
  }
  if (mom != null && medianMom != null)
    parts.push({ k: "momentum", w: 1, s: clip((mom - medianMom) / 0.3), text: `12-month return ${pctText(mom)} (this planet's median ${pctText(medianMom)})` });
  const ttm = num(q.epsTrailingTwelveMonths), fwd = num(q.epsForward);
  // Tel Aviv: the past year's EPS comes in shekels and the forecast in the currency the company reports in (Teva: dollars)
  const mixed = q.currency === "ILA" && q.financialCurrency != null && q.financialCurrency !== "ILS";
  if (ttm != null && fwd != null && !mixed) {
    if (ttm > 0) { const g = fwd / ttm - 1; parts.push({ k: "outlook", w: 1, s: clip(g / 0.25), text: `Next-year EPS forecast ${pctText(g)} vs the last 12 months` }); }
    else if (fwd > 0) parts.push({ k: "outlook", w: 1, s: 0.5, text: "Forecast to turn a profit next year (a loss in the last 12 months)" });
    else parts.push({ k: "outlook", w: 1, s: -0.75, text: "Losses in the last 12 months and forecast for next year" });
  }
  const w = parts.reduce((a, p) => a + p.w, 0);
  const val = parts.length >= 2 ? roundEven((parts.reduce((a, p) => a + p.w * p.s, 0) / w) * 1000) / 1000 : null;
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
  const k = xs.length, out = Array.from({ length: k }, () => new Float64Array(k).fill(NaN));
  const row = corrRows(xs, minPeriods);
  for (let i = 0; i < k; i++) { const r = row(i); for (let j = i; j < k; j++) { out[i][j] = r[j]; out[j][i] = r[j]; } }
  return out;
}

/** corrRows(xs)(i): series i's correlation with each series j >= i (entries below i are not filled). Series with
 *  their gaps on the same days (most stocks of one market) are standardized once, so a pair is one dot product;
 *  other pairs are summed over the days both have. */
function corrRows(xs: Float64Array[], minPeriods: number): (i: number) => Float64Array {
  const k = xs.length, n = xs[0]?.length ?? 0;
  const keyOf = (x: Float64Array) => { let s = ""; for (let d = 0; d < n; d++) s += x[d] === x[d] ? "1" : "0"; return s; };
  const keys = xs.map(keyOf), count = new Map<string, number>();
  for (const key of keys) count.set(key, (count.get(key) ?? 0) + 1);
  let base = "", most = 0;
  for (const [key, c] of count) if (c > most) { most = c; base = key; }
  const have = [...base].filter((ch) => ch === "1").length;
  // z: centred, unit length over the shared days, 0 on gaps. A flat series: null (correlates with nothing).
  const z = xs.map((x, i) => {
    if (keys[i] !== base) return undefined;
    let m = 0; for (let d = 0; d < n; d++) if (x[d] === x[d]) m += x[d];
    m /= have || 1;
    const o = new Float64Array(n); let ss = 0;
    for (let d = 0; d < n; d++) if (x[d] === x[d]) { o[d] = x[d] - m; ss += o[d] * o[d]; }
    if (!(ss > 0)) return null;
    const sd = Math.sqrt(ss); for (let d = 0; d < n; d++) o[d] /= sd;
    return o;
  });
  const slow = (a: Float64Array, b: Float64Array) => {
    let c = 0, sa = 0, sb = 0;
    for (let d = 0; d < n; d++) { const x = a[d], y = b[d]; if (x === x && y === y) { c++; sa += x; sb += y; } }
    if (c < minPeriods) return NaN;
    const ma = sa / c, mb = sb / c;
    let cov = 0, va = 0, vb = 0;
    for (let d = 0; d < n; d++) { const x = a[d], y = b[d]; if (x === x && y === y) { const p = x - ma, q = y - mb; cov += p * q; va += p * p; vb += q * q; } }
    const den = Math.sqrt(va * vb);
    return den > 0 ? Math.max(-1, Math.min(1, cov / den)) : NaN;
  };
  return (i) => {
    const out = new Float64Array(k).fill(NaN), zi = z[i];
    for (let j = i; j < k; j++) {
      const zj = z[j];
      if (zi === undefined || zj === undefined) { out[j] = slow(xs[i], xs[j]); continue; }
      if (zi === null || zj === null || have < minPeriods) continue;
      let dot = 0; for (let d = 0; d < n; d++) dot += zi[d] * zj[d];
      out[j] = Math.max(-1, Math.min(1, dot));
    }
    return out;
  };
}

const nanMeanAcross = (xs: Float64Array[], n: number) => {
  const out = new Float64Array(n).fill(NaN);
  for (let d = 0; d < n; d++) { let s = 0, c = 0; for (const x of xs) { const v = x[d]; if (v === v) { s += v; c++; } } if (c) out[d] = s / c; }
  return out;
};

type LinkPair = [string, string, number];

/** Stock pairs whose extra daily moves (minus the planet's average that day) correlate at `minR` or more over the last
 *  year, at most `top` per stock; and each sector's strongest partner sector at 0.3 or more. */
export function links(cl: Closes, sectors: Record<string, string>, top = 2, minR = 0.45): [LinkPair[], LinkPair[]] {
  const run = linkSteps(cl, sectors, top, minR);
  for (;;) { const s = run.next(); if (s.done) return s.value; }
}

/** links(), giving the screen a moment every ~12 ms (a 900-stock planet is ~400k pairs). */
export async function linksAsync(cl: Closes, sectors: Record<string, string>, top = 2, minR = 0.45): Promise<[LinkPair[], LinkPair[]]> {
  const run = linkSteps(cl, sectors, top, minR);
  let t0 = Date.now();
  for (;;) {
    const s = run.next();
    if (s.done) return s.value;
    if (Date.now() - t0 > 12) { await new Promise((r) => setTimeout(r, 0)); t0 = Date.now(); }
  }
}

function* linkSteps(cl: Closes, sectors: Record<string, string>, top: number, minR: number): Generator<void, [LinkPair[], LinkPair[]]> {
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
  yield;
  const K = names.length, c = Array.from({ length: K }, () => new Float64Array(K));
  const row = corrRows(resid, 150);
  for (let i = 0; i < K; i++) {
    const r = row(i);
    for (let j = i; j < K; j++) { const v = j === i || !(r[j] === r[j]) ? -1 : r[j]; c[i][j] = v; c[j][i] = v; }
    yield;
  }
  const k = Math.min(top, K - 1);
  const pairs = new Map<string, number>();
  const bestJ = new Int32Array(k), bestR = new Float64Array(k);
  for (let i = 0; i < K; i++) {                      // each stock's k strongest partners: one pass, no sort
    bestJ.fill(-1); bestR.fill(-Infinity);
    const ci = c[i];
    for (let j = 0; j < K; j++) {
      const v = ci[j];
      if (v <= bestR[k - 1]) continue;
      let p = k - 1;
      while (p > 0 && v > bestR[p - 1]) { bestR[p] = bestR[p - 1]; bestJ[p] = bestJ[p - 1]; p--; }
      bestR[p] = v; bestJ[p] = j;
    }
    for (let x = 0; x < k; x++) if (bestJ[x] >= 0 && bestR[x] >= minR) pairs.set([names[i], names[bestJ[x]]].sort().join("\u0000"), r2(bestR[x]));
  }
  const stock = [...pairs.entries()].sort((p, q) => q[1] - p[1]).map(([key, r]) => { const [a, b] = key.split("\u0000"); return [a, b, r] as LinkPair; });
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
  return [stock, [...sec.entries()].map(([key, r]) => { const [a, b] = key.split("\u0000"); return [a, b, r] as LinkPair; })];
}

// ------------------------------------------------------------------ building a planet
const tsDay = (x: unknown) => { const v = num(x); return v ? new Date(v * 1000).toISOString().slice(0, 10) : null; };
const MINOR: Record<string, string> = { GBp: "GBP", GBX: "GBP", ILA: "ILS", ZAc: "ZAR" };
const major = (c: string) => MINOR[c] ?? c.toUpperCase();
const sig5 = (v: number) => Number(v.toPrecision(5));

export type Deps = {
  membersOf: (mid: string) => Promise<Row[]>;
  quotesOf: (syms: string[]) => Promise<YQuote[] | Quotes>;
  closesOf: (syms: string[]) => Promise<Closes>;
  fxOf: (curs: Set<string>) => Promise<Record<string, number>>;
  sectorOf: (t: string) => Promise<{ sector?: string; name?: string } | null>;
};
// A stock's sector from Yahoo's search (for stocks no list names), kept a day: it rarely changes.
const sectorMemo = new Map<string, { at: number; v: { sector?: string; name?: string } | null }>();
async function sectorLookup(t: string) {
  const hit = sectorMemo.get(t);
  if (hit && Date.now() - hit.at < LIST_TTL) return hit.v;
  const h = (await yahoo.search(t)).find((x) => x.ticker === t);
  const v = h ? { sector: h.sector ?? undefined, name: h.name ?? undefined } : null;
  if (sectorMemo.size > 2000) sectorMemo.clear();
  sectorMemo.set(t, { at: Date.now(), v });
  return v;
}
const DEPS: Deps = {
  membersOf: (mid) => marketMembers(mid), quotesOf: (s) => yahooQuotes(s), closesOf: (s) => closesOf(s), fxOf: fxRates, sectorOf: sectorLookup,
};
const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const tick = (t: unknown) => (typeof t === "string" ? t.trim().toUpperCase() : "");

/** spec: {markets, tickers, portfolio, sectors (names to keep, or none)}. */
export async function build(spec: Spec, holdings: Pick<Holding, "ticker" | "name" | "sector" | "value">[],
                            progress: (stage: string, p: number) => void = () => undefined, deps: Partial<Deps> = {},
                            today = localDay()): Promise<PlanetData> {
  const d = { ...DEPS, ...deps };
  const added = [...new Set((spec.tickers ?? []).map(tick).filter(Boolean))];
  if (!(spec.markets ?? []).some((m) => MARKETS[m]) && !added.length && !spec.portfolio) throw new Error("Pick a market, your portfolio or some stocks");
  const members = new Map<string, { t: string; n: string; s: string; mk: string[]; pos?: number | null }>();
  const errors: string[] = [];
  progress("members", 0.05);
  for (const mid of [...new Set(spec.markets ?? [])].filter((m) => MARKETS[m])) {
    try { for (const r of await d.membersOf(mid)) { if (!members.has(r.t)) members.set(r.t, { ...r, mk: [] }); members.get(r.t)!.mk.push(mid); } }
    catch (e) { errors.push(`${MARKETS[mid].name}: ${String((e as Error).message).slice(0, 120)}`); }
  }
  if (spec.portfolio) for (const h of holdings) {
    if (!members.has(h.ticker)) members.set(h.ticker, { t: h.ticker, n: h.name || h.ticker, s: sectorName(h.sector), mk: [] });
    const m = members.get(h.ticker)!;
    m.mk.push("portfolio"); m.pos = num(h.value);
  }
  for (const t of added) { if (!members.has(t)) members.set(t, { t, n: t, s: "Other", mk: [] }); members.get(t)!.mk.push("added"); }
  // a sector filter keeps stocks whose sector is not known yet ("Other"): Yahoo's sector is read below, then they are filtered
  const keep = new Set(spec.sectors ?? []);
  if (keep.size) for (const [t, m] of members) if (!keep.has(m.s) && m.s !== "Other") members.delete(t);
  // past the limit, the user's own stocks (holdings, added) stay and the markets' last ones go
  const own = (t: string) => members.get(t)!.mk.some((k) => k === "portfolio" || k === "added");
  let syms = [...members.keys()].sort((a, b) => (own(a) ? 0 : 1) - (own(b) ? 0 : 1)).slice(0, MAX_MEMBERS);
  // The closes are the slow part: they start first and load while the quotes and sectors come.
  const closesJob = d.closesOf([...new Set([...syms, "SPY"])]).then((c) => ({ c, e: null as Error | null }), (e: Error) => ({ c: null as Closes | null, e }));
  progress("quotes", 0.15);
  const quotes = new Map<string, YQuote>();
  try {
    const got = await d.quotesOf(syms);
    const rows = Array.isArray(got) ? got : got.rows;
    for (const q of rows) if (q.symbol) quotes.set(q.symbol, q);
    if (!Array.isArray(got) && got.missed) errors.push(`Ratings and market caps (Yahoo) did not load for ${got.missed} of ${syms.length} stocks${got.error ? ` (${got.error})` : ""}`);
  } catch (e) { errors.push(`Ratings and market caps (Yahoo) did not load: ${String((e as Error).message).slice(0, 100)}`); }
  progress("history", 0.35);
  let fx: Record<string, number> = { USD: 1 };
  try { fx = await d.fxOf(new Set([...quotes.values()].map((q) => (typeof q.currency === "string" ? major(q.currency) : "")).filter(Boolean))); }
  catch { /* caps without a rate stay empty */ }
  const unknown = syms.filter((t) => members.get(t)!.s === "Other");
  await pool(unknown, 6, async (t) => {
    const info = await d.sectorOf(t).catch(() => null);
    const m = members.get(t)!;
    m.s = sectorName(info?.sector);
    if (m.n === t && info?.name) m.n = info.name.slice(0, 60);
  });
  if (keep.size) {
    syms = syms.filter((t) => keep.has(members.get(t)!.s));
    for (const t of unknown) if (!keep.has(members.get(t)!.s)) members.delete(t);
  }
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
    // Yahoo's earningsTimestamp is often the LAST report and ...Start the next one: the nearest day still ahead
    const earn = [tsDay(q.earningsTimestamp), tsDay(q.earningsTimestampStart)].filter((d): d is string => !!d && today <= d && d <= soon).sort()[0] ?? null;
    const name = typeof q.shortName === "string" && m.n === t ? q.shortName.slice(0, 60) : m.n;
    return { t, n: name, s: m.s, mk: m.mk, cap: cap && rate ? Math.round(cap * rate) : null, cur, chg: num(q.regularMarketChangePercent),
             ...sc, earn,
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
      [stockLinks, sectorLinks] = await linksAsync(mine, Object.fromEntries(syms.map((t) => [t, members.get(t)!.s])));
    } catch (e) { errors.push(`Links: ${String((e as Error).message).slice(0, 120)}`); }
  }
  progress("done", 1);
  return { state: "ready", members: out, links: stockLinks, sector_links: sectorLinks, series, errors,
           truncated: members.size > MAX_MEMBERS, as_of: Date.now() / 1000,
           sources: [...((spec.markets ?? []).length ? ["Members: Wikipedia lists (CC BY-SA)"] : []), "Prices and ratings: Yahoo Finance"] };
}

// ------------------------------------------------------------------ jobs: one per planet spec, served while they run
export const specKey = (s: Spec) => [
  (s.markets ?? []).filter((m) => MARKETS[m]).sort().join(","), [...new Set((s.tickers ?? []).map(tick).filter(Boolean))].sort().join(","),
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
    if (jobs.size > JOBS_MAX) [...jobs.entries()].filter(([k, x]) => k !== key && !x.running).sort((a, b) => a[1].at - b[1].at)
      .slice(0, jobs.size - JOBS_MAX).forEach(([k]) => jobs.delete(k));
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

export const markets = () => ({ markets: Object.entries(MARKETS).map(([id, m]) => ({ id, name: m.name, region: m.region, page: m.pages[0] })), presets: PRESETS });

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
    return [{ id, name, spec: { markets: list(s.markets, 8, (m) => !!MARKETS[m]), tickers: [...new Set(list(s.tickers, 300, () => true).map(tick).filter((t) => /^[A-Z0-9.^=-]{1,20}$/.test(t)))],
                                portfolio: s.portfolio === true, sectors: list(s.sectors, 20, (v) => v.length <= 40 && !/[,|]/.test(v)) } }];
  });
}
