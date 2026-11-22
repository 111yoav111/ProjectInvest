// The stocks of the markets chosen for whole-market alerts, with each one's size, built by the app (it has the
// network stack and Yahoo's session the background engine lacks) and handed to the background runner.
//   US (Nasdaq, NYSE, NYSE American): the SEC's list of listed companies (ticker, name, exchange, CIK) and each
//     company's public float from its latest annual report (the SEC's XBRL "frames": one file per quarter-end).
//     Both need the SEC contact from Settings > Data sources (the SEC asks every automated tool to name one).
//     Foreign companies that file 20-Fs report no float: their size is unknown (0), so they count only at "any size".
//   TASE: Yahoo's screener, largest first, market values turned into US dollars at today's rate.
// Refreshed every 14 days, or when the markets change; a failed part keeps the list it had.
import { getJson, postJson } from "../local/http";
import { open as yahooSession } from "../local/insiders/company";
import type { Listed, Market } from "./market";

export const REFRESH_MS = 14 * 86400000;
const SEC_LIST = "https://www.sec.gov/files/company_tickers_exchange.json";
const frame = (q: string) => `https://data.sec.gov/api/xbrl/frames/dei/EntityPublicFloat/USD/${q}I.json`;

/** "Nasdaq" -> nasdaq, "NYSE" -> nyse, "NYSE American" (or the older "NYSE MKT") -> amex; anything else (OTC, CBOE) -> null. */
export function exchangeOf(x: string): Market | null {
  const e = (x ?? "").trim().toLowerCase();
  if (e === "nasdaq") return "nasdaq";
  if (e === "nyse") return "nyse";
  if (/^nyse (american|mkt)$|^amex$/.test(e)) return "amex";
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
  if (markets.includes("amex") && !out.some((x) => x[2] === "amex"))
    throw new Error("the SEC's list names no NYSE American companies (it may count them as NYSE): choose NYSE for them");
  return out;
}

type Quote = { symbol?: string; shortName?: string; longName?: string; marketCap?: number; currency?: string; regularMarketPrice?: number; sharesOutstanding?: number };
export function taseList(quotes: Quote[], usdIls: number): Listed[] {
  if (!(usdIls > 0)) throw new Error("the shekel rate did not load");
  return quotes.filter((q) => q.symbol?.endsWith(".TA")).map((q) => {
    // Tel Aviv prices are in agorot (ILA). Yahoo's market value should be in shekels; if it is price x shares in agorot, /100.
    let cap = q.marketCap ?? 0;
    const p = q.regularMarketPrice ?? 0, sh = q.sharesOutstanding ?? 0;
    if ((q.currency ?? "").toUpperCase() === "ILA" && p && sh && Math.abs(cap / (p * sh) - 1) < 0.05) cap /= 100;
    return [q.symbol!, q.longName || q.shortName || q.symbol!, "tase", Math.round(cap / usdIls)] as Listed;
  });
}
const Q = "https://query2.finance.yahoo.com";
const usdIls = () => getJson<{ chart?: { result?: { meta?: { regularMarketPrice?: number } }[] } }>(`${Q}/v8/finance/chart/ILS=X?range=1d&interval=1d`)
  .then((r) => r.chart?.result?.[0]?.meta?.regularMarketPrice ?? 0);
async function yahooTase(rate: number): Promise<Listed[]> {
  const s = await yahooSession();
  const quotes: Quote[] = [];
  for (let offset = 0; offset < 750; offset += 250) {
    const r = await postJson(`${Q}/v1/finance/screener?crumb=${encodeURIComponent(s.crumb)}&lang=en-US&region=IL&formatted=false`,
      { size: 250, offset, sortField: "intradaymarketcap", sortType: "DESC", quoteType: "EQUITY", userId: "", userIdType: "guid",
        query: { operator: "AND", operands: [{ operator: "eq", operands: ["exchange", "TLV"] }] } }, s.cookie ? { Cookie: s.cookie } : undefined);
    if (r.status !== 200) throw new Error(`Yahoo's list of Tel Aviv stocks: HTTP ${r.status}`);
    const res = (r.data as { finance?: { result?: { total?: number; quotes?: Quote[] }[] } })?.finance?.result?.[0];
    quotes.push(...(res?.quotes ?? []));
    if (!res?.quotes?.length || quotes.length >= (res.total ?? 0)) break;
  }
  if (!quotes.length) throw new Error("Yahoo listed no Tel Aviv stocks");
  return taseList(quotes, rate);
}

// Wikidata (open data, CC0; no session): the companies listed in Tel Aviv with their tickers and the latest market value
// recorded there (in shekels, often a few years old: enough to tell a large company from a small one).
const TASE_QID = "Q1507974", SHEKEL = "Q131309", DOLLAR = "Q4917";
export const WIKIDATA_QUERY = `SELECT ?t ?name ?cap ?unit ?date WHERE { ?c p:P414 ?s. ?s ps:P414 wd:${TASE_QID}; pq:P249 ?t.
  FILTER NOT EXISTS { ?s pq:P582 ?ended } FILTER NOT EXISTS { ?c wdt:P576 ?dissolved }
  OPTIONAL { ?c p:P2226 ?cs. ?cs psv:P2226 ?v. ?v wikibase:quantityAmount ?cap; wikibase:quantityUnit ?unit. OPTIONAL { ?cs pq:P585 ?date. } }
  OPTIONAL { ?c rdfs:label ?name FILTER(lang(?name) = "en") } }`;
type Binding = Record<string, { value: string } | undefined>;
export function wikidataTase(rows: Binding[], usdIls: number): Listed[] {
  const best = new Map<string, { name: string; usd: number; date: string }>();
  for (const r of rows) {
    const t = (r.t?.value ?? "").trim().toUpperCase().replace(/\.TA$/, "");
    if (!/^[A-Z0-9.-]{1,10}$/.test(t)) continue;
    const unit = (r.unit?.value ?? "").split("/").pop(), cap = Number(r.cap?.value ?? 0), date = r.date?.value ?? "";
    const usd = !cap ? 0 : unit === SHEKEL ? cap / usdIls : unit === DOLLAR ? cap : 0;
    const had = best.get(t);
    if (!had || (usd && (!had.usd || date > had.date))) best.set(t, { name: r.name?.value || had?.name || t, usd, date });
  }
  return [...best].map(([t, x]) => [`${t}.TA`, x.name, "tase", Math.round(x.usd)] as Listed).sort((a, b) => b[3] - a[3]);
}
async function wikidataList(rate: number): Promise<Listed[]> {
  const r = await getJson<{ results?: { bindings?: Binding[] } }>(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(WIKIDATA_QUERY)}`,
    { "User-Agent": "ProjectInvest-phone/1.0 (open-source portfolio app)", Accept: "application/sparql-results+json" });
  const list = wikidataTase(r.results?.bindings ?? [], rate);
  if (!list.length) throw new Error("Wikidata listed no Tel Aviv stocks");
  return list;
}
/** Tel Aviv's stocks: Yahoo's screener (current values), or Wikidata's open list when Yahoo will not start a session. */
export async function buildTase(): Promise<{ list: Listed[]; via: "Yahoo" | "Wikidata"; note?: string }> {
  const rate = await usdIls();
  if (!(rate > 0)) throw new Error("the shekel rate did not load");
  try { return { list: await yahooTase(rate), via: "Yahoo" }; }
  catch (e) { return { list: await wikidataList(rate), via: "Wikidata", note: (e as Error).message }; }
}
