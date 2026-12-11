// Company insiders from the SEC's own Form 4 filings, on the phone: the same source and rules as the PC
// (backend/invest/disclosures/sec.py). Used only with the user's own contact from Settings > Data sources, which
// the SEC asks every automated tool to name in its User-Agent; without one, the app reads Yahoo's shorter list.
// Each filing is read once per app session (a filed Form 4 never changes) and kept in memory only.
import type { InsiderTrade, SecFilings } from "../../api";
import { parseForm4 } from "../../notify/market";
import { HttpError, getJson, pool } from "../http";
import { getRaw } from "../http";

/** Form 4 transaction codes -> what the insider did ("buy" and "sell" are the open-market decisions). */
export const CODES: Record<string, string> = { P: "buy", S: "sell", A: "award", M: "option exercise", X: "option exercise", F: "tax withholding",
  G: "gift", C: "conversion", D: "disposition to the company", J: "other" };
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
/** "Name email" from Settings > Data sources, or "" when it is not set (as on the PC). */
export function contactOf(src?: { sec_contact_name?: string; sec_contact_email?: string } | null): string {
  const name = src?.sec_contact_name?.trim() ?? "", mail = src?.sec_contact_email?.trim() ?? "";
  return name && EMAIL.test(mail) ? `${name} ${mail}` : "";
}
export const secHeaders = (contact: string, accept = "application/json") => ({ "User-Agent": `ProjectInvest-phone/1.0 ${contact}`, Accept: accept });
/** The SEC said no (403): the contact is missing or refused. Every reader stops on it. */
export class SecRefused extends Error {
  constructor() { super("The SEC refused the request (403): check the contact name and email in Settings > Data sources."); }
}
const refused = (e: unknown) => e instanceof HttpError && e.status === 403 ? new SecRefused() : e;

// One gate for every SEC request the app makes (company insiders, whales, funds): at most 8 a second (the SEC allows 10),
// and a pause when the SEC asks to slow down (429) or stumbles (5xx).
let next = 0;
/** The spacing in ms (tests set 0: what they check is the reading, and a real 1/8 s each only makes them slow). */
export const secGate = { gap: 125 };
export async function secSlot(): Promise<void> {
  const at = Math.max(Date.now(), next);
  next = at + secGate.gap;
  if (at > Date.now()) await new Promise((r) => setTimeout(r, at - Date.now()));
}
const backoff = (ms: number) => { next = Math.max(next, Date.now() + ms); };
/** A JSON answer from the SEC through the gate (one retry after a 429 / 5xx). */
export async function secJson<T>(url: string, contact: string): Promise<T> {
  for (let i = 0; ; i++) {
    await secSlot();
    try { return await getJson<T>(url, secHeaders(contact)); }
    catch (e) {
      if (e instanceof HttpError && (e.status === 429 || e.status >= 500) && i === 0) { backoff(e.status === 429 ? 10_000 : 2_000); continue; }
      throw refused(e);
    }
  }
}
/** A text file from the SEC through the gate; null when it is not there. Throws on 403 and on a second 429 / 5xx. */
export async function secText(url: string, contact: string): Promise<string | null> {
  for (let i = 0; ; i++) {
    await secSlot();
    const x = await getRaw(url, secHeaders(contact, "application/xml,text/xml,text/html"));
    if (x.status === 403) throw new SecRefused();
    if ((x.status === 429 || x.status >= 500) && i === 0) { backoff(x.status === 429 ? 10_000 : 2_000); continue; }
    if (x.status === 429 || x.status >= 500) throw new Error(`The SEC did not answer (${x.status})`);
    return x.status === 200 && typeof x.data === "string" ? x.data : null;
  }
}

let tickers: Map<string, number> | null = null;
let filers: Map<number, { title: string; tickers: string[] }> | null = null;
const filings = new Map<string, InsiderTrade[]>();         // accession -> its rows (a filed Form 4 never changes)
export const norm = (t: string) => t.trim().toUpperCase().replace(/[./]/g, "-");
async function table(contact: string): Promise<Map<string, number>> {
  if (!tickers) {
    const j = await secJson<Record<string, { cik_str: number; ticker: string; title?: string }>>("https://www.sec.gov/files/company_tickers.json", contact);
    const by = new Map<number, { title: string; tickers: string[] }>();
    for (const x of Object.values(j)) {
      const f = by.get(x.cik_str) ?? { title: x.title ?? "", tickers: [] };
      f.tickers.push(norm(x.ticker));
      by.set(x.cik_str, f);
    }
    tickers = new Map(Object.values(j).map((x) => [norm(x.ticker), x.cik_str]));
    filers = by;
  }
  return tickers;
}
/** The SEC's ticker -> CIK table (read once per app session). */
export const secTickers = (contact: string) => table(contact);
/** The SEC's own company list: the name a ticker's company files under and every ticker of that filer (null: not in it). */
export async function companyOf(ticker: string, contact: string): Promise<{ cik: number; title: string; tickers: string[] } | null> {
  const c = (await table(contact)).get(norm(ticker));
  return c && filers?.get(c) ? { cik: c, ...filers.get(c)! } : null;
}
async function cik(ticker: string, contact: string): Promise<number> {
  const c = (await table(contact)).get(norm(ticker));
  if (!c) throw new Error(`${ticker} has no SEC filer (not a US-listed company?)`);
  return c;
}
/** One Form 4 -> its open-market and other non-derivative trades, as the Insiders tab shows them. */
export function rowsOf(xml: string, source: string): InsiderTrade[] {
  const f = parseForm4(xml);
  return f.trades.map((t) => ({ date: t.day, name: f.name, role: f.role || null, kind: CODES[t.code] ?? "other", shares: t.shares || null,
    price: t.price || null, value: t.shares && t.price ? t.shares * t.price : null, text: null, direct: t.direct, planned_10b5_1: f.plan, source }));
}
/** One filed Form 4's rows, read once per app session (a filed Form 4 never changes); null when it cannot be read (then it
 *  is asked again next time, and the caller counts it: never shown as "no trades"; the PC's _form4_rows). */
async function form4Rows(c: number, acc: string, doc: string, contact: string): Promise<InsiderTrade[] | null> {
  const hit = filings.get(acc);
  if (hit) return hit;
  const dir = `https://www.sec.gov/Archives/edgar/data/${c}/${acc.replace(/-/g, "")}`;
  try {
    const x = await secText(`${dir}/${doc.split("/").pop()}`, contact);
    if (x == null) return null;
    const rows = rowsOf(x, `${dir}/${acc}-index.htm`);
    filings.set(acc, rows);
    return rows;
  } catch (e) { if (e instanceof SecRefused) throw e; return null; }
}
type Recent = { form: string[]; accessionNumber: string[]; primaryDocument: string[]; filingDate: string[]; items?: string[] };
/** The latest `limit` Form 4s of this company, read 3 at a time (the SEC allows 10 requests a second). */
export async function secInsiderTrades(ticker: string, contact: string, limit = 40): Promise<{ rows: InsiderTrade[]; source: string; filings: number; failed: number }> {
  try {
    const c = await cik(ticker, contact);
    const sub = await secJson<{ filings?: { recent?: Recent } }>(`https://data.sec.gov/submissions/CIK${String(c).padStart(10, "0")}.json`, contact);
    const r = sub.filings?.recent;
    const docs = r ? r.form.map((f, i) => ({ f, acc: r.accessionNumber[i], doc: r.primaryDocument[i] })).filter((x) => x.f === "4").slice(0, limit) : [];
    const per = await pool(docs, 3, ({ acc, doc }) => form4Rows(c, acc, doc, contact));
    return { rows: per.flatMap((x) => x ?? []).sort((a, b) => (a.date < b.date ? 1 : -1)), filings: docs.length, failed: per.filter((x) => x == null).length,
             source: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${c}&type=4&owner=include&count=40` };
  } catch (e) { throw refused(e); }
}

/** The portfolio page's Filings card, as on the PC (sec.py recent_filings): 8-Ks filed since `since` (items as filed) and the
 * open-market buys in the newest `max4` Form 4s filed since then. */
export async function secRecent(ticker: string, contact: string, since: string, max4 = 8): Promise<SecFilings> {
  if (!contact) return { ticker, filings: [], buys: [], needs_contact: "Add a contact name and email in Settings > Data sources (the SEC requires it for automated requests)." };
  try {
    const c = (await table(contact)).get(norm(ticker));
    if (!c) return { ticker, filings: [], buys: [], unmatched: "not in the SEC's company list" };
    const sub = await secJson<{ filings?: { recent?: Recent } }>(`https://data.sec.gov/submissions/CIK${String(c).padStart(10, "0")}.json`, contact);
    return await recentFrom(ticker, c, sub.filings?.recent, since, (acc, doc) => form4Rows(c, acc, doc, contact), max4);
  } catch (e) {
    if (e instanceof SecRefused) return { ticker, filings: [], buys: [], needs_contact: e.message };
    throw e;
  }
}
/** secRecent on an already-read submissions list (`read4` reads one Form 4). */
export async function recentFrom(ticker: string, c: number, r: Recent | undefined, since: string,
  read4: (acc: string, doc: string) => Promise<InsiderTrade[] | null>, max4 = 8): Promise<SecFilings> {
  if (!r) return { ticker, filings: [], buys: [] };
  const idx = r.form.map((_, i) => i).filter((i) => (r.filingDate[i] ?? "") >= since);
  const filings = idx.filter((i) => r.form[i].startsWith("8-K")).map((i) => ({ form: r.form[i], date: r.filingDate[i],
    items: (r.items?.[i] ?? "").split(",").map((x) => x.trim()).filter(Boolean),
    url: `https://www.sec.gov/Archives/edgar/data/${c}/${r.accessionNumber[i].replace(/-/g, "")}/${r.primaryDocument[i]}` }));
  const docs = idx.filter((i) => r.form[i] === "4").slice(0, max4).map((i) => ({ acc: r.accessionNumber[i], doc: r.primaryDocument[i] }));
  const rows = (await pool(docs, 3, ({ acc, doc }) => read4(acc, doc))).flatMap((x) => x ?? []);
  return { ticker, filings, buys: rows.filter((x) => x.kind === "buy" && x.date >= since).sort((a, b) => (a.date < b.date ? 1 : -1)) };
}
