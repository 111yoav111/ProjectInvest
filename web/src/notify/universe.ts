// The stocks of the markets chosen for whole-market alerts, with each one's size, built by the app (it has the
// network stack and Yahoo's session the background engine lacks) and handed to the background runner.
//   US (Nasdaq, NYSE with NYSE American): the SEC's list of listed companies (ticker, name, exchange, CIK) and each
//     company's public float from its latest annual report (the SEC's XBRL "frames": one file per quarter-end).
//     Both need the SEC contact from Settings > Data sources (the SEC asks every automated tool to name one).
//     Foreign companies that file 20-Fs report no float: their size is unknown (0), so they count only at "any size".
//   Markets you add (London, Tokyo, Tel Aviv...): Wikidata's open list of each exchange (headlines only).
// Refreshed every 14 days, or when the markets change; a failed part keeps the list it had.
import { getJson } from "../local/http";
import type { Listed, Market } from "./market";

export const REFRESH_MS = 14 * 86400000;
const SEC_LIST = "https://www.sec.gov/files/company_tickers_exchange.json";
const frame = (q: string) => `https://data.sec.gov/api/xbrl/frames/dei/EntityPublicFloat/USD/${q}I.json`;

/** "Nasdaq" -> nasdaq; "NYSE", and NYSE American under any name -> nyse; anything else (OTC, CBOE) -> null. */
export function exchangeOf(x: string): Market | null {
  const e = (x ?? "").trim().toLowerCase();
  if (e === "nasdaq") return "nasdaq";
  if (e === "nyse") return "nyse";
  if (/^nyse (american|mkt)$|^amex$/.test(e)) return "nyse";
  return null;
}
/** The quarter-ends whose frames hold every company's latest public float (a float is measured once a year, at the
 *  end of the company's second quarter, and filed with the annual report up to about 5 months later). */
export function floatQuarters(now: number): string[] {
  const d = new Date(now), out: string[] = [];
  let y = d.getUTCFullYear(), q = Math.floor(d.getUTCMonth() / 3) + 1;
  for (let k = 0; k < 8; k++) {                    // from the last finished quarter back 2 years (a June float is filed up to March)
    q -= 1; if (q === 0) { q = 4; y -= 1; }
    out.push(`CY${y}Q${q}`);
  }
  return out;
}
type SecList = { fields: string[]; data: (string | number)[][] };
type Frame = { data?: { cik: number; val: number; end: string }[] };
export function usList(list: SecList, frames: Frame[], markets: Market[]): Listed[] {
  const f = Object.fromEntries(list.fields.map((k, i) => [k, i]));
  const float = new Map<number, { val: number; end: string }>();
  for (const fr of frames) for (const r of fr.data ?? []) {
    const had = float.get(r.cik);
    if (!had || r.end > had.end) float.set(r.cik, { val: r.val, end: r.end });
  }
  const on = new Set(markets), byCik = new Map<number, Listed>(), out: Listed[] = [];
  for (const row of list.data) {
    const m = exchangeOf(String(row[f.exchange] ?? "")), cik = Number(row[f.cik]), t = String(row[f.ticker] ?? "").toUpperCase();
    if (!m || !on.has(m) || !t) continue;
    const had = byCik.get(cik);
    if (had) { (had[5] ??= []).push(t); continue; }                    // another share class of the same company (GOOG, BRK-A)
    const x: Listed = [t, String(row[f.name] ?? t), m, Math.round(float.get(cik)?.val ?? 0), cik];
    byCik.set(cik, x); out.push(x);
  }
  return out;
}
export async function buildUs(contact: string, markets: Market[], now = Date.now()): Promise<Listed[]> {
  const h = { "User-Agent": `ProjectInvest-phone/1.0 ${contact}`, Accept: "application/json" };
  const list = await getJson<SecList>(SEC_LIST, h);
  const frames: Frame[] = [];
  for (const q of floatQuarters(now)) {
    try { frames.push(await getJson<Frame>(frame(q), h)); } catch { /* a quarter not published yet */ }
  }
  if (!frames.length) throw new Error("the SEC's company sizes did not load");
  const out = usList(list, frames, markets);
  return out;
}

// ---------------------------------------------------------------- markets you add (headlines for their stocks)
// Wikidata (open data, CC0; no session): each exchange's listed companies with their tickers, and a market value where
// one is recorded (for few of them, often years old: so an added market's stocks all count, whatever their size).
// Companies also listed in New York are left out where the US list has them (market.ts scopeOf). Yahoo writes the same stock as the ticker
// plus the exchange's suffix (VOD.L, 7203.T, 0700.HK).
export type Exchange = { id: string; name: string; qid: string; suffix: string; currency: string; pad?: number };
export const EXCHANGES: Exchange[] = [
  { id: "lse", name: "London", qid: "Q171240", suffix: ".L", currency: "GBP" },
  { id: "tse", name: "Toronto", qid: "Q818723", suffix: ".TO", currency: "CAD" },
  { id: "epa", name: "Paris (Euronext)", qid: "Q2385849", suffix: ".PA", currency: "EUR" },
  { id: "fra", name: "Frankfurt", qid: "Q151139", suffix: ".DE", currency: "EUR" },
  { id: "tyo", name: "Tokyo", qid: "Q217475", suffix: ".T", currency: "JPY" },
  { id: "hkex", name: "Hong Kong", qid: "Q496672", suffix: ".HK", currency: "HKD", pad: 4 },
  { id: "asx", name: "Sydney (ASX)", qid: "Q732670", suffix: ".AX", currency: "AUD" },
  { id: "nse", name: "India (NSE)", qid: "Q638740", suffix: ".NS", currency: "INR" },
  { id: "tlv", name: "Tel Aviv", qid: "Q1507974", suffix: ".TA", currency: "ILS" },
];
export const exchangeById = (id: string) => EXCHANGES.find((x) => x.id === id);
// Wikidata's items for the currencies market values are given in
const CURRENCY: Record<string, string> = { Q4917: "USD", Q25224: "GBP", Q4916: "EUR", Q8146: "JPY", Q31015: "HKD", Q259502: "AUD", Q1104069: "CAD",
  Q80524: "INR", Q131309: "ILS" };
export const wikidataQuery = (qid: string) => `SELECT ?t ?name ?cap ?unit ?date WHERE { ?c p:P414 ?s. ?s ps:P414 wd:${qid}; pq:P249 ?t.
  FILTER NOT EXISTS { ?s pq:P582 ?ended } FILTER NOT EXISTS { ?c wdt:P576 ?dissolved }
  OPTIONAL { ?c p:P2226 ?cs. ?cs psv:P2226 ?v. ?v wikibase:quantityAmount ?cap; wikibase:quantityUnit ?unit. OPTIONAL { ?cs pq:P585 ?date. } }
  OPTIONAL { ?c rdfs:label ?name FILTER(lang(?name) = "en") } }`;
type Binding = Record<string, { value: string } | undefined>;
/** The exchange's ticker as Yahoo writes it: "BT.A" -> "BT-A.L", "700" -> "0700.HK". */
export const yahooSymbol = (t: string, x: Exchange) => {
  const base = t.trim().toUpperCase().replace(new RegExp(`\\${x.suffix}$`, "i"), "").replace(/\./g, "-");
  return `${x.pad && /^\d+$/.test(base) ? base.padStart(x.pad, "0") : base}${x.suffix}`;
};
/** Wikidata rows -> the exchange's stocks, the latest market value of each in US dollars (`usd`: dollars per unit). */
export function exchangeList(rows: Binding[], x: Exchange, usd: Record<string, number>): Listed[] {
  const best = new Map<string, { name: string; usd: number; date: string }>();
  for (const r of rows) {
    const raw = (r.t?.value ?? "").trim();
    if (!/^[A-Za-z0-9.\-]{1,12}$/.test(raw)) continue;
    const t = yahooSymbol(raw, x), cur = CURRENCY[(r.unit?.value ?? "").split("/").pop() ?? ""], cap = Number(r.cap?.value ?? 0), date = r.date?.value ?? "";
    const v = !cap || !cur ? 0 : cur === "USD" ? cap : usd[cur] ? cap * usd[cur] : 0;
    const had = best.get(t);
    if (!had || (v && (!had.usd || date > had.date))) best.set(t, { name: r.name?.value || had?.name || t, usd: v, date });
  }
  return [...best].map(([t, y]) => [t, y.name, x.id, Math.round(y.usd)] as Listed).sort((a, b) => b[3] - a[3]);
}
/** Dollars per unit of a currency, from Yahoo's quote of the pair ("GBPUSD=X"). */
const dollarsPer = (cur: string) => getJson<{ chart?: { result?: { meta?: { regularMarketPrice?: number } }[] } }>(
  `https://query2.finance.yahoo.com/v8/finance/chart/${cur}USD=X?range=1d&interval=1d`).then((r) => r.chart?.result?.[0]?.meta?.regularMarketPrice ?? 0);
/** An added market's stocks (Wikidata), sizes in US dollars at today's rate. */
export async function buildExchange(id: string): Promise<Listed[]> {
  const x = exchangeById(id);
  if (!x) throw new Error(`unknown market "${id}"`);
  const rate = await dollarsPer(x.currency).catch(() => 0);
  if (!(rate > 0)) throw new Error(`the ${x.currency} rate did not load`);
  const r = await getJson<{ results?: { bindings?: Binding[] } }>(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(wikidataQuery(x.qid))}`,
    { "User-Agent": "ProjectInvest-phone/1.0 (open-source portfolio app)", Accept: "application/sparql-results+json" });
  const list = exchangeList(r.results?.bindings ?? [], x, { [x.currency]: rate });
  if (!list.length) throw new Error(`Wikidata listed no ${x.name} stocks`);
  return list;
}
