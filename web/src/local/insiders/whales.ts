// Whale alerts and big investors on the phone, from the SEC's own filings only: the same sources, rules and rows as
// the PC (backend/invest/disclosures/whales.py). Form 4 open-market buys and sells of $1M+ and 5% stakes (13D / 13G),
// filed today and the business day before; a fund's latest Form 13F and the changes since the one before.
// Requests carry the user's own contact (Settings > Data sources), at most 8 a second. Kept in memory only.
import type { FundAnswer, FundHolding, FundSearch, WhaleRow, WhalesAnswer } from "../../api";
import { parseForm4 } from "../../notify/market";
import { HttpError, getJson, getRaw } from "../http";
import { secHeaders } from "./sec";

export const EFTS = "https://efts.sec.gov/LATEST/search-index";
export const MIN_VALUE = 1_000_000;
const STAKE_FORMS = ["SC 13D", "SC 13D/A", "SC 13G", "SC 13G/A", "SCHEDULE 13D", "SCHEDULE 13D/A", "SCHEDULE 13G", "SCHEDULE 13G/A"];
const REFRESH = 180_000;
// Well-known investors and funds, by the names they file under (the PC's list): highlighted, never the only ones shown.
export const FAMOUS = ["berkshire hathaway", "buffett", "icahn", "pershing square", "ackman", "elliott investment", "elliott associates",
  "third point", "trian", "valueact", "starboard value", "scion asset", "burry", "duquesne", "druckenmiller",
  "appaloosa", "tepper", "soros fund", "bridgewater", "baupost", "greenlight capital", "einhorn", "tiger global",
  "coatue", "ark investment", "saba capital", "jana partners", "cevian", "carl c. icahn", "carl icahn",
  "ken griffin", "citadel advisors", "renaissance technologies", "d. e. shaw", "two sigma", "point72", "cohen steven",
  "loeb daniel", "peltz", "dalio", "gates foundation", "melinda", "bezos", "musk elon", "zuckerberg", "huang jen"];
export const SUGGEST = ["Berkshire Hathaway", "Pershing Square", "Scion Asset Management", "Duquesne Family Office", "Appaloosa",
  "Bridgewater Associates", "Baupost Group", "Third Point", "Tiger Global", "ARK Investment Management",
  "Soros Fund Management", "Icahn"];
const NEEDS = "Add a contact name and email in Settings > Data sources (the SEC requires it for automated requests).";

export const famous = (name: string) => { const n = name.toLowerCase(); return FAMOUS.some((f) => n.includes(f)); };
const title = (x: string) => x.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
const unxml = (s: string) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&apos;/g, "'").replace(/&quot;/g, '"');

/** Today in New York and the business days before it (weekends skipped), newest first. */
export function businessDays(now: Date, n: number): string[] {
  const ny = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const d = new Date(`${ny}T12:00:00Z`), out: string[] = [];
  while (out.length < n) {
    if (d.getUTCDay() % 6 !== 0) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return out;
}

type Hit = { _id?: string; _source?: { form?: string; file_date?: string; adsh?: string; ciks?: string[]; display_names?: string[] } };
type Search = { hits?: { total?: { value?: number }; hits?: Hit[] }; errorType?: string; timed_out?: boolean; _shards?: { failed?: number } };
/** The SEC search's answer: a partial answer is an error (never shown as "nothing filed"). */
export function hits(j: Search): [number, Hit[]] {
  const h = j.hits;
  if (j.errorType || j.timed_out || j._shards?.failed || !h || !Array.isArray(h.hits)) throw new Error("SEC search: incomplete answer");
  return [Number(h.total?.value ?? h.hits.length) || h.hits.length, h.hits];
}
export const indexUrl = (cik: number, adsh: string) => `https://www.sec.gov/Archives/edgar/data/${cik}/${adsh.replace(/-/g, "")}/${adsh}-index.htm`;

/** One Form 4 -> its open-market buys and sells (codes P / S), each summed into one row when worth at least `min`. */
export function whaleRows(xml: string, url: string, filed: string, min = MIN_VALUE): WhaleRow[] {
  const f = parseForm4(xml);
  const ticker = unxml(xml.match(/<issuerTradingSymbol>\s*([^<]*)/)?.[1] ?? "").trim().toUpperCase();
  const company = unxml(xml.match(/<issuerName>\s*([^<]*)/)?.[1] ?? "").trim();
  const out: WhaleRow[] = [];
  for (const [side, code] of [["buy", "P"], ["sell", "S"]] as const) {
    const txs = f.trades.filter((t) => t.code === code && t.shares * t.price > 0);
    const value = txs.reduce((a, t) => a + t.shares * t.price, 0);
    if (!txs.length || value < min) continue;
    const shares = txs.reduce((a, t) => a + t.shares, 0);
    out.push({ kind: "trade", side, who: f.name, role: f.role || null, famous: famous(f.name), ticker: ticker || null, company,
      value: Math.round(value * 100) / 100, shares, price: shares ? Math.round((value / shares) * 1e4) / 1e4 : null,
      date: txs.map((t) => t.day).sort().pop() ?? "", filed, plan: f.plan, url });
  }
  return out;
}

/** "NVIDIA CORP  (NVDA)  (CIK 0001045810)" -> ["NVIDIA CORP", "NVDA", 1045810]; a person has no ticker. */
export function splitName(display: string): [string, string | null, number | null] {
  const m = display.trim().match(/^(.*?)\s*(?:\(([^()]*)\)\s*)?\(CIK (\d+)\)\s*$/);
  if (!m) return [display.trim(), null, null];
  return [m[1].trim(), (m[2] ?? "").split(",")[0].trim() || null, Number(m[3])];
}

/** A Schedule 13D / 13G hit -> who filed, about which listed company (the name with a ticker). */
export function stakeRow(h: Hit): WhaleRow | null {
  const s = h._source ?? {}, form = String(s.form ?? "");
  const names = (s.display_names ?? []).map(splitName);
  const co = names.find((n) => n[1]);
  if (!co) return null;
  const filers = names.filter((n) => n !== co).map((n) => n[0]);
  if (!filers.length) return null;
  const adsh = s.adsh || String(h._id ?? "").split(":")[0];
  const who = filers.slice(0, 3).map(title).join(", ") + (filers.length > 3 ? ` and ${filers.length - 3} more` : "");
  return { kind: "stake", form: form.includes("13D") ? "13D" : "13G", amended: form.endsWith("/A"), who, famous: filers.some(famous),
    ticker: co[1], company: title(co[0]), filed: s.file_date ?? "", date: s.file_date ?? "", url: indexUrl(co[2] ?? 0, adsh) };
}

// ---------------------------------------------------------------- requests: the user's contact, at most 8 a second
let last = 0;
async function slot() {
  const at = Math.max(Date.now(), last + 125);
  last = at;
  if (at > Date.now()) await new Promise((r) => setTimeout(r, at - Date.now()));
}
const refusedMsg = "The SEC refused the request (403): check the contact name and email in Settings > Data sources.";
async function json<T>(url: string, contact: string): Promise<T> {
  await slot();
  try { return await getJson<T>(url, secHeaders(contact)); }
  catch (e) { throw e instanceof HttpError && e.status === 403 ? new Error(refusedMsg) : e; }
}
async function text(url: string, contact: string): Promise<string | null> {
  await slot();
  const x = await getRaw(url, secHeaders(contact, "application/xml,text/xml"));
  if (x.status === 403) throw new Error(refusedMsg);
  return x.status === 200 && typeof x.data === "string" ? x.data : null;
}
const search = async (contact: string, forms: string[], day: string, from: number) =>
  hits(await json<Search>(`${EFTS}?forms=${encodeURIComponent(forms.join(","))}&dateRange=custom&startdt=${day}&enddt=${day}&from=${from}`, contact));

// ---------------------------------------------------------------- whale feed (rows shown as they arrive)
type Feed = { rows: WhaleRow[]; pending: WhaleRow[] | null; done: number; total: number; state: "idle" | "loading" | "ready" | "error";
  error: string | null; loadedAt: number; running: boolean };
const feed: Feed = { rows: [], pending: null, done: 0, total: 0, state: "idle", error: null, loadedAt: 0, running: false };
let f4 = new Map<string, WhaleRow[]>();          // whale rows per Form 4 accession (a filing never changes)
const add = (rows: WhaleRow[], step = 1) => { (feed.pending ?? feed.rows).push(...rows); feed.done += step; };

async function read(contact: string, days: string[]) {
  const keep = new Map<string, WhaleRow[]>();
  for (const day of days) {
    const seen = new Set<string>();
    for (let from = 0, total = 1; from < total;) {
      const [t, hs] = await search(contact, STAKE_FORMS, day, from);
      total = t;
      const rows: WhaleRow[] = [];
      for (const h of hs) {
        const adsh = h._source?.adsh || String(h._id ?? "").split(":")[0];
        if (seen.has(adsh)) continue;
        seen.add(adsh);
        const r = stakeRow(h);
        if (r) rows.push(r);
      }
      add(rows, 0);
      from += hs.length || total;
    }
    for (let from = 0, total = 1; from < total;) {
      const [t, hs] = await search(contact, ["4"], day, from);
      total = t;
      const todo: [string, string, number, string][] = [];
      for (const h of hs) {
        const s = h._source ?? {}, id = String(h._id ?? ""), adsh = id.split(":")[0], name = id.split(":").slice(1).join(":");
        const ciks = s.ciks ?? [];
        if (s.form !== "4" || !name.toLowerCase().endsWith(".xml") || !ciks.length || seen.has(adsh)) continue;
        seen.add(adsh);
        todo.push([adsh, name, Number(ciks[ciks.length - 1]), s.file_date || day]);       // the company is the last filer
      }
      feed.total += todo.length;
      let i = 0;
      await Promise.all(Array.from({ length: Math.min(3, todo.length) }, async () => {
        while (i < todo.length) {
          const [adsh, name, cik, filed] = todo[i++];
          let hit = f4.get(adsh);
          if (!hit) {
            try {
              const xml = await text(`https://www.sec.gov/Archives/edgar/data/${cik}/${adsh.replace(/-/g, "")}/${name}`, contact);
              hit = xml ? whaleRows(xml, indexUrl(cik, adsh), filed) : undefined;
            } catch (e) { if ((e as Error).message === refusedMsg) throw e; }     // one unreadable filing never stops the rest
          }
          if (hit) keep.set(adsh, hit);
          add(hit ?? []);
        }
      }));
      from += hs.length || total;
    }
  }
  f4 = keep;                                     // filings that left the window are forgotten
}

function start(contact: string, days: number, now: Date) {
  if (feed.running) return;
  const refresh = feed.rows.length > 0;          // a refresh keeps the old rows on screen until the new set is complete
  feed.pending = refresh ? [] : null;
  if (!refresh) feed.rows = [];
  Object.assign(feed, { done: 0, total: 0, state: "loading", error: null, running: true });
  read(contact, businessDays(now, days)).then(() => {
    if (feed.pending) feed.rows = feed.pending;
    Object.assign(feed, { state: "ready", loadedAt: Date.now() });
  }, (e: Error) => {
    Object.assign(feed, { state: feed.rows.length ? "ready" : "error", error: e.message.slice(0, 240), loadedAt: Date.now() });
  }).finally(() => { feed.pending = null; feed.running = false; });
}

/** The latest whale filings (read in the background; rows arrive as they are found). */
export function whales(contact: string, days = 2, now = new Date()): WhalesAnswer {
  const base = { min_value: MIN_VALUE, source: "https://www.sec.gov/edgar/search/" };
  if (!contact) return { rows: [], partial: false, progress: { state: "off", done: 0, total: 0, error: null, loaded_at: 0 }, ...base, needs_contact: NEEDS };
  if (feed.state === "idle" || feed.state === "error" || (feed.state === "ready" && Date.now() - feed.loadedAt > REFRESH)) start(contact, days, now);
  const rows = [...feed.rows].sort((a, b) => (a.filed === b.filed ? (b.value ?? 0) - (a.value ?? 0) : a.filed < b.filed ? 1 : -1));
  return { rows, partial: feed.state === "loading", progress: { state: feed.state, done: feed.done, total: feed.total, error: feed.error, loaded_at: feed.loadedAt / 1000 }, ...base };
}
/** Tests: forget everything read. */
export function resetWhales() {
  Object.assign(feed, { rows: [], pending: null, done: 0, total: 0, state: "idle", error: null, loadedAt: 0, running: false });
  f4 = new Map();
}

// ---------------------------------------------------------------- big investors (Form 13F)
type Raw = Omit<FundHolding, "weight" | "change" | "shares_before" | "change_pct">;
const blocks = (x: string, tag: string) => [...x.matchAll(new RegExp(`<(?:[\\w-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>`, "g"))].map((m) => m[1]);
const field = (x: string, tag: string) => unxml(x.match(new RegExp(`<(?:[\\w-]+:)?${tag}(?:\\s[^>]*)?>([^<]*)<`))?.[1] ?? "").trim();

/** A 13F information table -> one row per security (summed when listed several times), options apart.
 *  `dollars`: filings from 2023 report values in dollars, older ones in thousands. */
export function parse13f(xml: string, dollars = true): Raw[] {
  const agg = new Map<string, Raw>();
  for (const b of blocks(xml, "infoTable")) {
    const cusip = field(b, "cusip").toUpperCase(), pcRaw = field(b, "putCall"), pc = pcRaw ? title(pcRaw) : "";
    const sh = blocks(b, "shrsOrPrnAmt")[0] ?? "";
    const value = Number(field(b, "value") || 0) * (dollars ? 1 : 1000), shares = Number(field(sh, "sshPrnamt") || 0);
    if (!Number.isFinite(value) || !Number.isFinite(shares)) continue;
    const k = `${cusip}|${pc}`;
    let r = agg.get(k);
    if (!r) agg.set(k, r = { name: title(field(b, "nameOfIssuer")), class: field(b, "titleOfClass"), cusip, value: 0, shares: 0,
      unit: field(sh, "sshPrnamtType") || "SH", put_call: pc || null });
    r.value += value;
    r.shares += shares;
  }
  return [...agg.values()];
}

/** Each holding's change since the quarter before (by CUSIP, long positions), and what was sold out. */
export function changes(now: Raw[], before: Raw[]): [FundHolding[], FundHolding[]] {
  const prev = new Map(before.filter((r) => !r.put_call).map((r) => [r.cusip, r]));
  const out = now.map((r): FundHolding => {
    const p = r.put_call ? undefined : prev.get(r.cusip);
    const change = r.put_call ? null : !p ? "new" : r.shares > p.shares ? "added" : r.shares < p.shares ? "reduced" : "same";
    return { ...r, change, shares_before: p ? p.shares : null, change_pct: p && p.shares ? Math.round((r.shares / p.shares - 1) * 1000) / 10 : null };
  });
  const held = new Set(now.filter((r) => !r.put_call).map((r) => r.cusip));
  const gone = [...prev.values()].filter((p) => !held.has(p.cusip)).map((p): FundHolding => ({ ...p, change: "sold out" })).sort((a, b) => b.value - a.value);
  return [out, gone];
}

const searches = new Map<string, FundSearch>();
/** 13F filers whose reports mention the name (the SEC's full-text search), grouped by filer. */
export async function fundSearch(q: string, contact: string): Promise<FundSearch> {
  if (!contact) return { query: q, matches: [], suggest: SUGGEST, needs_contact: NEEDS };
  const key = q.trim().toLowerCase(), hit = searches.get(key);
  if (hit) return hit;
  const [, hs] = hits(await json<Search>(`${EFTS}?q=${encodeURIComponent(`"${q.trim()}"`)}&forms=13F-HR`, contact));
  const out = new Map<number, { cik: number; name: string; last_filed?: string }>();
  for (const h of hs) {
    const disp = h._source?.display_names?.[0];
    if (!disp) continue;
    const [name, , cik] = splitName(disp);
    if (cik && !out.has(cik)) out.set(cik, { cik, name: title(name), last_filed: h._source?.file_date });
  }
  const words = key.split(/\s+/), all = (n: string) => words.every((w) => n.toLowerCase().includes(w));
  const matches = [...out.values()].sort((a, b) => Number(!all(a.name)) - Number(!all(b.name)) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).slice(0, 12);
  const res = { query: q, matches, suggest: SUGGEST };
  searches.set(key, res);
  return res;
}

const tables = new Map<string, Raw[]>();         // 13F holdings per accession (a filing never changes)
async function holdings(cik: number, adsh: string, filed: string, contact: string): Promise<Raw[]> {
  const hit = tables.get(adsh);
  if (hit) return hit;
  const base = `https://www.sec.gov/Archives/edgar/data/${cik}/${adsh.replace(/-/g, "")}`;
  const idx = await json<{ directory: { item: { name: string }[] } }>(`${base}/index.json`, contact);
  const xml = idx.directory.item.map((i) => i.name).find((n) => n.toLowerCase().endsWith(".xml") && n.toLowerCase() !== "primary_doc.xml");
  if (!xml) throw new Error("this 13F has no information table");
  const body = await text(`${base}/${xml}`, contact);
  if (body == null) throw new Error("the SEC did not send this 13F's information table");
  const rows = parse13f(body, filed >= "2023-01-03");
  tables.set(adsh, rows);
  return rows;
}

type Sub = { name?: string; filings: { recent: { form: string[]; accessionNumber: string[]; filingDate: string[]; reportDate: string[] } } };
/** A filer's latest 13F holdings (by value, with weights) and the changes since its previous 13F. */
export async function fund(cik: number, contact: string): Promise<FundAnswer> {
  if (!contact) throw new Error(NEEDS);
  const sub = await json<Sub>(`https://data.sec.gov/submissions/CIK${String(cik).padStart(10, "0")}.json`, contact);
  const r = sub.filings.recent;
  const reports = r.form.map((f, i) => [f, r.accessionNumber[i], r.filingDate[i], r.reportDate[i]] as const).filter((x) => x[0] === "13F-HR");
  const amended = r.form.map((f, i) => [f, r.filingDate[i]] as const).filter((x) => x[0] === "13F-HR/A").map((x) => x[1]);
  if (!reports.length) throw new Error(`${sub.name || cik} has no 13F holdings report`);
  const [now, before] = await Promise.all(reports.slice(0, 2).map(([, a, f]) => holdings(cik, a, f, contact)));
  const [rows, gone] = changes(now, before ?? []);
  const total = rows.filter((x) => !x.put_call).reduce((a, x) => a + x.value, 0);
  for (const x of rows) x.weight = total && !x.put_call ? Math.round((x.value / total) * 1e4) / 100 : null;
  rows.sort((a, b) => Number(a.put_call != null) - Number(b.put_call != null) || b.value - a.value);
  const latest = reports[0];
  return { cik, name: title(sub.name ?? ""), period: latest[3], filed: latest[2], previous_period: reports[1]?.[3] ?? null, total,
    holdings: rows, sold_out: gone, amended_since: amended.filter((d) => d > latest[2]), url: indexUrl(cik, latest[1]),
    note: "Form 13F: US-listed holdings at the quarter's end, filed up to 45 days later. Long positions; options listed apart." };
}
