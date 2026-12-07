// A company's own insiders and biggest holders on the phone: the same data and the same rules as
// backend/invest/disclosures/insiders.py (insiders from the SEC's Form 4s with the user's contact, else from Yahoo). Yahoo serves this only inside a session (a cookie
// and a short token it hands out to any visitor), which is what the PC's data library does too.
import type { Holder, InsidersCompany, InsiderTrade } from "../../api";
import { getRaw } from "../http";
import { secInsiderTrades } from "./sec";

const Q = "https://query2.finance.yahoo.com";
let session: { cookie: string; crumb: string; at: number } | null = null;
const cache = new Map<string, { at: number; data: CompanyPart }>();
export type CompanyPart = Pick<InsidersCompany, "insider_trades" | "insider_summary" | "institutions" | "funds" | "ownership" | "sources" | "gaps" | "insider_source">;

/** "A1=abc; Path=/; ..., A3=def; ..." (or one entry per cookie) -> "A1=abc; A3=def" */
export function cookieHeader(setCookie: string | string[] | undefined): string {
  const parts = (Array.isArray(setCookie) ? setCookie : (setCookie ?? "").split(/,(?=\s*[A-Za-z0-9_.-]+=)/)).map((c) => c.split(";")[0].trim());
  return parts.filter((c) => /^[A-Za-z0-9_.-]+=.+/.test(c)).join("; ");
}

/** The cookie (name=value pairs) from an answer's Set-Cookie header, whatever its case or shape. */
export function setCookieOf(headers: Record<string, string | string[]>): string {
  const key = Object.keys(headers).find((k) => k.toLowerCase() === "set-cookie");
  return cookieHeader(key ? headers[key] : undefined);
}
/**
 * Yahoo's visitor session (also used for a market's list of stocks, notify/universe.ts). The visitor cookie comes
 * from fc.yahoo.com (read without following a redirect, which would drop it); if the phone's network stack keeps
 * cookies itself and shows none, the token is asked for without one, and works when that stack sends it.
 */
let opening: Promise<{ cookie: string; crumb: string }> | null = null;
export async function open(): Promise<{ cookie: string; crumb: string }> {
  if (session && Date.now() - session.at < 30 * 60 * 1000) return session;
  // several parts of the app asking at once (calendar tiles, insiders, the weekly recap) share one new session
  opening ??= openNow().finally(() => { opening = null; });
  return opening;
}
/** A refused session (HTTP 401/403): forgotten, so the next open() starts a new one. */
export function dropSession() { session = null; }
async function openNow(): Promise<{ cookie: string; crumb: string }> {
  let cookie = "";
  for (const url of ["https://fc.yahoo.com/", "https://finance.yahoo.com/"]) {
    try { cookie = setCookieOf((await getRaw(url, undefined, { noRedirect: true })).headers); } catch { /* the next one */ }
    if (cookie) break;
  }
  const c = await getRaw(`${Q}/v1/test/getcrumb`, cookie ? { Cookie: cookie } : undefined);
  const crumb = typeof c.data === "string" ? c.data.trim() : "";
  if (c.status !== 200 || !crumb || crumb.length > 40 || crumb.includes("<") || crumb.includes("{"))
    throw new Error(`Yahoo did not start a session (${cookie ? `token: HTTP ${c.status}` : "no visitor cookie"})`);
  session = { cookie, crumb, at: Date.now() };
  return session;
}

const KIND: [string, string][] = [["sale", "sell"], ["purchase", "buy"], ["buy", "buy"], ["award", "award"], ["grant", "award"],
  ["option exercise", "option exercise"], ["exercise", "option exercise"], ["gift", "gift"], ["conversion", "conversion"], ["tax", "tax withholding"]];
/** What the insider did. Only "buy" and "sell" are open-market decisions; the rest is pay or paperwork. */
export const kindOf = (text: string) => KIND.find(([k]) => text.toLowerCase().includes(k))?.[1] ?? "other";

type Raw = { raw?: number; fmt?: string };
type Tx = { shares?: Raw; value?: Raw; transactionText?: string; filerName?: string; filerRelation?: string; startDate?: Raw; ownership?: string };
type Own = { reportDate?: Raw; organization?: string; pctHeld?: Raw; position?: Raw; value?: Raw; pctChange?: Raw };
type Summary = { insiderTransactions?: { transactions?: Tx[] }; institutionOwnership?: { ownershipList?: Own[] }; fundOwnership?: { ownershipList?: Own[] };
  majorHoldersBreakdown?: { insidersPercentHeld?: Raw; institutionsPercentHeld?: Raw; institutionsCount?: Raw } };
const title = (s: string) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

export function parseSummary(ticker: string, r: Summary): CompanyPart {
  const rows: InsiderTrade[] = (r.insiderTransactions?.transactions ?? []).map((t) => ({
    date: t.startDate?.fmt ?? "", name: title(t.filerName ?? ""), role: t.filerRelation || null, kind: kindOf(t.transactionText ?? ""),
    shares: t.shares?.raw ?? null, value: t.value?.raw || null, text: t.transactionText || null, direct: t.ownership === "D" }))
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  const buys = rows.filter((x) => x.kind === "buy"), sells = rows.filter((x) => x.kind === "sell");
  const sum = (xs: InsiderTrade[]) => xs.reduce((a, x) => a + (x.value ?? 0), 0);
  const holders = (l?: Own[]): Holder[] => (l ?? []).map((o) => ({ holder: o.organization ?? "", pct: o.pctHeld?.raw ?? null, shares: o.position?.raw ?? null,
    value: o.value?.raw ?? null, change_pct: o.pctChange?.raw ?? null, reported: o.reportDate?.fmt ?? "" }));
  const m = r.majorHoldersBreakdown;
  return {
    insider_trades: rows, insider_source: "Yahoo Finance", gaps: [],
    insider_summary: { buys: buys.length, sells: sells.length, buy_value: sum(buys), sell_value: sum(sells), people_buying: new Set(buys.map((x) => x.name)).size,
                       people_selling: new Set(sells.map((x) => x.name)).size, from: rows.length ? rows[rows.length - 1].date : null },
    institutions: holders(r.institutionOwnership?.ownershipList), funds: holders(r.fundOwnership?.ownershipList),
    ownership: m ? { insiders_pct: m.insidersPercentHeld?.raw ?? null, institutions_pct: m.institutionsPercentHeld?.raw ?? null, institutions: m.institutionsCount?.raw ?? null } : null,
    sources: { insiders: `https://finance.yahoo.com/quote/${ticker}/insider-transactions`, holders: `https://finance.yahoo.com/quote/${ticker}/holders`,
               sec: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${ticker}&type=4&owner=include&count=40` },
  };
}

/** Yahoo's insider trades and holders for one stock. */
async function yahooPart(ticker: string): Promise<CompanyPart> {
  for (let attempt = 0; ; attempt++) {
    const s = await open();
    const r = await getRaw(`${Q}/v10/finance/quoteSummary/${encodeURIComponent(ticker)}?modules=insiderTransactions,institutionOwnership,fundOwnership,majorHoldersBreakdown&crumb=${encodeURIComponent(s.crumb)}`,
                           s.cookie ? { Cookie: s.cookie } : undefined);
    if ((r.status === 401 || r.status === 403) && attempt === 0) { session = null; continue; }      // the session expired: open a new one once
    const res = (r.data as { quoteSummary?: { result?: Summary[] } } | undefined)?.quoteSummary?.result?.[0];
    if (r.status !== 200 || !res) throw new Error(r.status === 404 ? "Yahoo has no insider data for this symbol" : `Yahoo answered HTTP ${r.status}`);
    return parseSummary(ticker, res);
  }
}
const summaryOf = (rows: InsiderTrade[]) => {
  const buys = rows.filter((x) => x.kind === "buy"), sells = rows.filter((x) => x.kind === "sell");
  const sum = (xs: InsiderTrade[]) => xs.reduce((a, x) => a + (x.value ?? 0), 0);
  return { buys: buys.length, sells: sells.length, buy_value: sum(buys), sell_value: sum(sells), people_buying: new Set(buys.map((x) => x.name)).size,
           people_selling: new Set(sells.map((x) => x.name)).size, from: rows.length ? rows[rows.length - 1].date : null };
};
/**
 * Insider trades and holders for one stock (kept in memory for 10 minutes). With the SEC contact from Settings >
 * Data sources, insider trades come from the official Form 4 filings, as on the PC; holders always come from Yahoo.
 * Either source failing leaves the other's part and says what is missing.
 */
export async function companyInsiders(ticker: string, contact = ""): Promise<CompanyPart> {
  const key = `${ticker}|${contact}`, hit = cache.get(key);
  if (hit && Date.now() - hit.at < 600000) return hit.data;
  let data: CompanyPart;
  if (!contact) data = await yahooPart(ticker);
  else {
    const [sec, y] = await Promise.allSettled([secInsiderTrades(ticker, contact), yahooPart(ticker)]);
    const yp = y.status === "fulfilled" ? y.value : null, gaps: string[] = [];
    if (!yp) gaps.push(`Biggest holders did not load (${(y as PromiseRejectedResult).reason?.message ?? "Yahoo"}).`);
    if (sec.status === "fulfilled") {
      const rows = sec.value.rows;
      if (sec.value.failed) gaps.push(`${sec.value.failed} of the latest ${sec.value.filings} SEC Form 4 filings could not be read (asked again soon).`);
      data = { ...(yp ?? { institutions: [], funds: [], ownership: null, sources: {} }), insider_trades: rows, insider_summary: summaryOf(rows),
               insider_source: "SEC Form 4 (official)", gaps, sources: { ...(yp?.sources ?? {}), sec: sec.value.source } };
    } else if (yp) {
      data = { ...yp, insider_source: "Yahoo Finance", gaps: [...yp.gaps, `SEC Form 4 did not load (${sec.reason?.message ?? "error"}); showing Yahoo's list.`] };
    } else throw sec.reason;
  }
  // An answer with a gap is asked again after a minute instead of ten (the PC's shorter cache for a partial answer).
  cache.set(key, { at: data.gaps?.length ? Date.now() - 540000 : Date.now(), data });
  return data;
}
export function resetCompanySession() { session = null; cache.clear(); }
