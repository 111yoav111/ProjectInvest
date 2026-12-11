// Big trades and 5% filings ("Whales") and funds' holdings on the phone, from the SEC's own filings only: the same
// sources, rules and rows as the PC (backend/invest/disclosures/whales.py; whales.test.ts mirrors tests/test_whales.py).
// Form 4 buys and sells (codes P / S) of $1M+ per share class, joint filers all named; Schedules 13D / 13G with the
// company the filing's header names; a fund's 13F by quarter, amendments applied and totals checked.
// Requests carry the user's own contact (Settings > Data sources) through one gate of at most 8 a second (sec.ts).
// Kept in memory only. Reading stops soon after the page is closed and goes on from where it was.
import type { FamousFunds, FamousHolder, FundAnswer, FundHistory, FundHolding, FundQuarter, FundSearch, WhaleRow, WhalesAnswer } from "../../api";
import { parseForm4 } from "../../notify/market";
import { pool } from "../http";
import { SecRefused, companyOf, norm, secJson, secText } from "./sec";

export const EFTS = "https://efts.sec.gov/LATEST/search-index";
export const MIN_VALUE = 1_000_000;
const STAKE_FORMS = ["SC 13D", "SC 13D/A", "SC 13G", "SC 13G/A", "SCHEDULE 13D", "SCHEDULE 13D/A", "SCHEDULE 13G", "SCHEDULE 13G/A"];
const REFRESH = 180_000, IDLE_STOP = 20_000, SEARCH_TTL = 3_600_000;
// Well-known investors and funds, by the names they file under (the PC's list): whole words, highlighted, never the only ones shown.
export const FAMOUS = ["berkshire hathaway", "buffett warren", "pershing square", "ackman william", "elliott investment", "elliott associates", "elliott management",
  "third point", "trian fund", "trian partners", "valueact", "starboard value", "scion asset", "burry michael", "duquesne", "druckenmiller",
  "appaloosa", "tepper david", "soros fund", "bridgewater", "baupost", "greenlight capital", "einhorn david", "tiger global",
  "coatue", "ark investment", "saba capital", "jana partners", "cevian", "icahn carl", "icahn enterprises",
  "griffin kenneth", "citadel advisors", "renaissance technologies", "d. e. shaw", "two sigma", "point72", "cohen steven a",
  "loeb daniel s", "peltz nelson", "dalio ray", "gates foundation", "french gates melinda", "bezos jeffrey", "musk elon",
  "zuckerberg mark", "huang jen hsun"];
export const SUGGEST = ["Berkshire Hathaway", "Pershing Square", "Scion Asset Management", "Duquesne Family Office", "Appaloosa",
  "Bridgewater Associates", "Baupost Group", "Third Point", "Tiger Global", "ARK Investment Management",
  "Soros Fund Management", "Icahn"];
const NEEDS = "Add a contact name and email in Settings > Data sources (the SEC requires it for automated requests).";

const words = (x: string) => ` ${x.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
/** Whole words of a well-known name, in the order filed ("Buffett Warren E", not any "Warren"). */
export const famous = (name: string) => { const n = words(name); return FAMOUS.some((f) => n.includes(words(f))); };
const UPPER = new Set(["LLC", "LP", "LLP", "LTD", "PLC", "NV", "SA", "AG", "SE", "II", "III", "IV", "USA", "US", "UK", "ETF", "REIT", "ADR", "NA"]);
const isUpper = (x: string) => x === x.toUpperCase() && x !== x.toLowerCase();
/** An all-caps filer name for reading (the PC's nice_name): words title-cased, but words with "&", an inner ".", a digit or
 *  an apostrophe, and legal forms (LLC, LP, PLC ...), kept exactly as filed. A name in mixed case is left as filed. */
export function niceName(name: string): string {
  if (!isUpper(name)) return name;
  return name.split(" ").map((w) => {
    const core = w.replace(/^[,()]+|[,()]+$/g, "");
    if (!core || /[&'0-9]/.test(core) || core.replace(/\.+$/, "").includes(".") || UPPER.has(core.replace(/\.+$/, ""))) return w;
    const i = Math.max(0, w.search(/[A-Za-z]/));
    return w.slice(0, i) + w.charAt(i).toUpperCase() + w.slice(i + 1).toLowerCase();
  }).join(" ");
}
const unxml = (s: string) => s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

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
  const h = j?.hits;
  if (!j || j.errorType || j.timed_out || j._shards?.failed || !h || !Array.isArray(h.hits)) throw new Error("SEC search: incomplete answer");
  return [Number(h.total?.value ?? h.hits.length) || h.hits.length, h.hits];
}
export const indexUrl = (cik: number, adsh: string) => `https://www.sec.gov/Archives/edgar/data/${cik}/${adsh.replace(/-/g, "")}/${adsh}-index.htm`;
const headerUrl = (cik: number, adsh: string) => `https://www.sec.gov/Archives/edgar/data/${cik}/${adsh.replace(/-/g, "")}/${adsh}-index-headers.html`;

/** One Form 4 -> its buys and its sells (codes P / S: open market or private), summed per side and per class of security,
 *  when worth at least `min`. Joint filings (several owners, one trade) name every owner; the trade counts once. */
export function whaleRows(xml: string, url: string, filed: string, min = MIN_VALUE): WhaleRow[] {
  const f = parseForm4(xml);
  const owners = [...xml.matchAll(/<rptOwnerName>\s*([^<]*)/g)].map((m) => niceName(unxml(m[1]).trim()) || "?");
  const who = owners.slice(0, 3).join(", ") + (owners.length > 3 ? ` and ${owners.length - 3} more` : "");
  const roles = [...new Set(f.owners.flatMap((o) => o.role.split(", ").filter(Boolean)))];
  const ticker = unxml(xml.match(/<issuerTradingSymbol>\s*([^<]*)/)?.[1] ?? "").trim().toUpperCase();
  const company = niceName(unxml(xml.match(/<issuerName>\s*([^<]*)/)?.[1] ?? "").trim());
  const out: WhaleRow[] = [];
  for (const [side, code] of [["buy", "P"], ["sell", "S"]] as const) {
    const txs = f.trades.filter((t) => t.code === code && t.shares * t.price > 0);
    for (const sec of [...new Set(txs.map((t) => t.security))]) {              // Class A and Class C are not one price
      const part = txs.filter((t) => t.security === sec);
      const value = part.reduce((a, t) => a + t.shares * t.price, 0);
      if (value < min) continue;
      const shares = part.reduce((a, t) => a + t.shares, 0);
      out.push({ kind: "trade", side, who, joint: owners.length > 1, role: roles.join(", ") || null, famous: owners.some(famous), ticker: ticker || null,
        company, security: sec || null, value: Math.round(value * 100) / 100, shares, price: shares ? Math.round((value / shares) * 1e4) / 1e4 : null,
        date: part.map((t) => t.day).sort().pop() ?? "", filed, plan: f.plan, url });
    }
  }
  return out;
}

/** "NVIDIA CORP  (NVDA)  (CIK 0001045810)" -> ["NVIDIA CORP", "NVDA", 1045810]; a person has no ticker. */
export function splitName(display: string): [string, string | null, number | null] {
  const m = display.trim().match(/^(.*?)\s*(?:\(([^()]*)\)\s*)?\(CIK (\d+)\)\s*$/);
  if (!m) return [display.trim(), null, null];
  return [m[1].trim(), (m[2] ?? "").split(",")[0].trim() || null, Number(m[3])];
}

/** The filing header's SUBJECT COMPANY (the company the 5% stake is in, as the filing itself labels it). */
export function subjectCik(header: string): number | null {
  const m = unxml(header).match(/<SUBJECT-COMPANY>[\s\S]*?<CIK>\s*(\d+)/);
  return m ? Number(m[1]) : null;
}

/** A Schedule 13D / 13G hit -> who filed, about which listed company: the one the header names (`subject`, its CIK), never
 *  guessed from the names (a listed fund files these too). No subject, or one without a ticker: no row. */
export function stakeRow(h: Hit, subject: number | null): WhaleRow | null {
  const s = h._source ?? {}, form = String(s.form ?? "");
  const names = (s.display_names ?? []).map(splitName);
  const co = names.find((n) => subject != null && n[2] === subject);
  if (!co || !co[1]) return null;
  const filers = names.filter((n) => n !== co).map((n) => n[0]);
  if (!filers.length) return null;
  const adsh = s.adsh || String(h._id ?? "").split(":")[0];
  const who = filers.slice(0, 3).map(niceName).join(", ") + (filers.length > 3 ? ` and ${filers.length - 3} more` : "");
  return { kind: "stake", form: form.includes("13D") ? "13D" : "13G", amended: form.endsWith("/A"), who, famous: filers.some(famous),
    ticker: co[1], company: niceName(co[0]), filed: s.file_date ?? "", date: s.file_date ?? "", url: indexUrl(co[2] ?? 0, adsh) };
}

/** One trade filed twice (a fund and its owner each file their own Form 4 for it): one row naming both. */
export function merged(rows: WhaleRow[]): WhaleRow[] {
  const out = new Map<string, WhaleRow>();
  for (const r of rows) {
    if (r.kind !== "trade") { out.set(`s|${r.url}`, r); continue; }
    const k = [r.ticker, r.side, r.date, r.shares, r.price, r.security].join("|"), o = out.get(k);
    if (!o) { out.set(k, r); continue; }
    out.set(k, { ...o, who: o.who.includes(r.who) ? o.who : `${o.who}, ${r.who}`, joint: o.joint || !o.who.includes(r.who), famous: o.famous || r.famous });
  }
  return [...out.values()];
}

// ---------------------------------------------------------------- the whale feed (rows shown as they arrive)
const search = async (contact: string, forms: string[], day: string, from: number) =>
  hits(await secJson<Search>(`${EFTS}?forms=${encodeURIComponent(forms.join(","))}&dateRange=custom&startdt=${day}&enddt=${day}&from=${from}`, contact));
class Paused extends Error { constructor() { super("paused while the page is closed"); } }

type Feed = { rows: WhaleRow[]; pending: WhaleRow[] | null; done: number; total: number; failed: number; state: "idle" | "loading" | "ready" | "error";
  error: string | null; loadedAt: number; run: number };
const feed: Feed = { rows: [], pending: null, done: 0, total: 0, failed: 0, state: "idle", error: null, loadedAt: 0, run: 0 };
let opened = new Map<string, WhaleRow[]>();        // rows per filing (a filing never changes); kept when a read stops early
let days = new Map<string, WhaleRow[]>();          // past days read in full (their filings are final)
let asked = 0;

async function read(contact: string, window: string[], run: number) {
  const live = () => { if (run !== feed.run) throw new Paused(); if (Date.now() - asked > IDLE_STOP) throw new Paused(); };
  const add = (rows: WhaleRow[], step = 1) => { if (run !== feed.run) return; (feed.pending ?? feed.rows).push(...rows); feed.done += step; };
  const keep = new Set<string>();
  const once = async (key: string, fn: () => Promise<WhaleRow[]>): Promise<WhaleRow[]> => {
    keep.add(key);
    const hit = opened.get(key);
    if (hit) return hit;
    try {
      const rows = await fn();
      opened.set(key, rows);
      return rows;
    } catch (e) {
      if (e instanceof SecRefused || e instanceof Paused) throw e;
      feed.failed++;                                 // counted and shown; asked again on the next read
      return [];
    }
  };
  // three at a time through the shared gate; the first refusal (or the page closing) stops them all
  const each = async <T>(items: T[], fn: (x: T) => Promise<WhaleRow[]>, got: WhaleRow[]) => {
    let i = 0, stop: unknown = null;
    await Promise.all(Array.from({ length: Math.min(3, items.length) }, async () => {
      while (i < items.length && !stop) {
        const x = items[i++];
        try { live(); const rows = await fn(x); if (!stop) { add(rows); got.push(...rows); } }
        catch (e) { stop = e; }
      }
    }));
    if (stop) throw stop;
  };
  for (const [n, day] of window.entries()) {
    const past = days.get(day);
    if (n && past) { add(past, 0); continue; }
    const got: WhaleRow[] = [], fails = feed.failed, seen = new Set<string>();
    for (let from = 0, total = 1; from < total;) {
      live();
      const [t, hs] = await search(contact, STAKE_FORMS, day, from);
      total = t;
      const todo: [Hit, string, number][] = [];
      for (const h of hs) {
        const adsh = h._source?.adsh || String(h._id ?? "").split(":")[0], cik = Number(h._source?.ciks?.[0]);
        if (seen.has(adsh) || !cik) continue;
        seen.add(adsh);
        todo.push([h, adsh, cik]);
      }
      feed.total += todo.length;
      await each(todo, ([h, adsh, cik]) => once(`s:${adsh}`, async () => {
        const head = await secText(headerUrl(cik, adsh), contact);
        if (head == null) throw new Error("no header");
        const r = stakeRow(h, subjectCik(head));
        return r ? [r] : [];
      }), got);
      from += hs.length || total;
    }
    for (let from = 0, total = 1; from < total;) {
      live();
      const [t, hs] = await search(contact, ["4"], day, from);
      total = t;
      const todo: [string, string, number, string][] = [];
      for (const h of hs) {
        const s = h._source ?? {}, id = String(h._id ?? ""), adsh = id.split(":")[0], name = id.split(":").slice(1).join(":").split("/").pop() ?? "";
        const cik = Number(s.ciks?.[0]);
        if (s.form !== "4" || !name.toLowerCase().endsWith(".xml") || !cik || seen.has(adsh)) continue;
        seen.add(adsh);
        todo.push([adsh, name, cik, s.file_date || day]);           // any CIK of the filing works in the archive path
      }
      feed.total += todo.length;
      await each(todo, ([adsh, name, cik, filed]) => once(adsh, async () => {
        const xml = await secText(`https://www.sec.gov/Archives/edgar/data/${cik}/${adsh.replace(/-/g, "")}/${name}`, contact);
        if (xml == null) throw new Error("not there");
        return whaleRows(xml, indexUrl(cik, adsh), filed);
      }), got);
      from += hs.length || total;
    }
    if (n && feed.failed === fails) days.set(day, got);
  }
  opened = new Map([...opened].filter(([k]) => keep.has(k)));          // filings that left the window are forgotten
  days = new Map([...days].filter(([d]) => window.includes(d)));
}

function start(contact: string, n: number, now: Date) {
  if (feed.state === "loading") return;
  const run = ++feed.run, refresh = feed.rows.length > 0;            // a refresh keeps the old rows on screen until the new set is complete
  Object.assign(feed, { pending: refresh ? [] : null, done: 0, total: 0, failed: 0, state: "loading", error: null });
  if (!refresh) feed.rows = [];
  read(contact, businessDays(now, n), run).then(() => {
    if (run !== feed.run) return;
    if (feed.pending) feed.rows = feed.pending;
    Object.assign(feed, { state: "ready", loadedAt: Date.now(), pending: null });
  }, (e: unknown) => {
    if (run !== feed.run) return;
    const paused = e instanceof Paused;
    const msg = e instanceof Error ? e.message : String(e);
    // paused: what was read is kept (in `opened`); the next visit goes on from there
    Object.assign(feed, { state: paused ? "idle" : feed.rows.length ? "ready" : "error", error: paused ? null : msg.slice(0, 240),
      loadedAt: paused ? feed.loadedAt : Date.now(), pending: null });
  });
}

/** The latest big trades and 5% filings (read in the background while the page asks; rows arrive as they are found). */
export function whales(contact: string, n = 2, now = new Date()): WhalesAnswer {
  const base = { min_value: MIN_VALUE, source: "https://www.sec.gov/edgar/search/" };
  if (!contact) return { rows: [], partial: false, progress: { state: "off", done: 0, total: 0, error: null, loaded_at: 0 }, ...base, needs_contact: NEEDS };
  asked = Date.now();
  // after a failure: tried again in 5 minutes, not on every poll of the page (the SEC refusing or no network)
  if (feed.state === "idle" || (feed.state === "error" && Date.now() - feed.loadedAt > 300_000) ||
    (feed.state === "ready" && Date.now() - feed.loadedAt > REFRESH)) start(contact, n, now);
  const rows = merged(feed.rows).sort((a, b) => (a.filed === b.filed ? (b.value ?? 0) - (a.value ?? 0) : a.filed < b.filed ? 1 : -1));
  return { rows, partial: feed.state === "loading", ...base,
    progress: { state: feed.state, done: feed.done, total: feed.total, error: feed.error, loaded_at: feed.loadedAt / 1000, failed: feed.failed } };
}
/** Tests: forget everything read. */
export function resetWhales() {
  Object.assign(feed, { rows: [], pending: null, done: 0, total: 0, failed: 0, state: "idle", error: null, loadedAt: 0, run: feed.run + 1 });
  opened = new Map(); days = new Map(); searches.clear(); reports.clear(); subs.clear(); pages.clear(); hist.clear(); resetFamous();
}

// ---------------------------------------------------------------- funds (Form 13F)
type Raw = Omit<FundHolding, "weight" | "change" | "shares_before" | "change_pct" | "split">;
const blocks = (x: string, tag: string) => [...x.matchAll(new RegExp(`<(?:[\\w-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>`, "g"))].map((m) => m[1]);
const field = (x: string, tag: string) => unxml(x.match(new RegExp(`<(?:[\\w-]+:)?${tag}(?:\\s[^>]*)?>([^<]*)<`))?.[1] ?? "").trim();
const rootTag = (x: string) => x.replace(/<\?[\s\S]*?\?>/g, "").replace(/<!--[\s\S]*?-->/g, "").match(/<(?:[\w-]+:)?([\w-]+)[\s>/]/)?.[1] ?? "";
const title = (x: string) => x.charAt(0).toUpperCase() + x.slice(1).toLowerCase();

/** A 13F information table -> one row per security (summed when listed several times), options apart.
 *  `dollars`: filings from 2023-01-03 report values in dollars, older ones in thousands. */
export function parse13f(xml: string, dollars = true): Raw[] {
  return tableRows(xml, dollars).rows;
}

/** parse13f plus the count of entries whose value or shares cannot be read (the PC's table_rows): an unreadable entry
 *  is counted and the report warns, never quietly left out of the totals. Values with thousands separators are read. */
export function tableRows(xml: string, dollars = true): { rows: Raw[]; bad: number } {
  const agg = new Map<string, Raw>();
  let bad = 0;
  for (const b of blocks(xml, "infoTable")) {
    const cusip = field(b, "cusip").toUpperCase(), pcRaw = field(b, "putCall"), pc = pcRaw ? title(pcRaw) : "";
    const sh = blocks(b, "shrsOrPrnAmt")[0] ?? "";
    const num = (v: string) => Number(v.replace(/,/g, "") || 0);
    const value = num(field(b, "value")) * (dollars ? 1 : 1000), shares = num(field(sh, "sshPrnamt"));
    if (!Number.isFinite(value) || !Number.isFinite(shares)) { bad++; continue; }
    const k = `${cusip}|${pc}`;
    let r = agg.get(k);
    if (!r) agg.set(k, r = { name: niceName(field(b, "nameOfIssuer")), class: field(b, "titleOfClass"), cusip, value: 0, shares: 0,
      unit: field(sh, "sshPrnamtType") || "SH", put_call: pc || null });
    r.value += value;
    r.shares += shares;
  }
  return { rows: [...agg.values()], bad };
}

/** "4:1" (or "1:4") when the share count moved by a whole split ratio while the value stayed about the same. */
export function splitOf(r: Raw, p: Raw): string | null {
  if (!(r.shares && p.shares && r.value && p.value) || r.shares === p.shares) return null;
  const ratio = r.shares / p.shares, vr = r.value / p.value;
  for (const k of [2, 3, 4, 5, 8, 10, 15, 20, 25, 50])
    for (const [want, label] of [[k, `${k}:1`], [1 / k, `1:${k}`]] as const)
      if (Math.abs(ratio / want - 1) < 0.005 && Math.abs(Math.log(vr)) < Math.abs(Math.log(ratio)) / 2) return label;
  return null;
}

/** Each holding's change since the quarter before (by CUSIP, long positions; a split is not a trade), and what was sold out. */
export function changes(now: Raw[], before: Raw[]): [FundHolding[], FundHolding[]] {
  const prev = new Map(before.filter((r) => !r.put_call).map((r) => [r.cusip, r]));
  const out = now.map((r): FundHolding => {
    const p = r.put_call ? undefined : prev.get(r.cusip);
    const sp = p ? splitOf(r, p) : null;
    const change = r.put_call ? null : !p ? "new" : sp ? "same" : r.shares > p.shares ? "added" : r.shares < p.shares ? "reduced" : "same";
    return { ...r, change, shares_before: p ? p.shares : null, split: sp,
      change_pct: p && p.shares && !sp ? Math.round((r.shares / p.shares - 1) * 1000) / 10 : null };
  });
  const held = new Set(now.filter((r) => !r.put_call).map((r) => r.cusip));
  const gone = [...prev.values()].filter((p) => !held.has(p.cusip)).map((p): FundHolding => ({ ...p, change: "sold out" })).sort((a, b) => b.value - a.value);
  return [out, gone];
}

const searches = new Map<string, { at: number; res: FundSearch }>();
/** 13F filers whose reports mention the name (the SEC's full-text search), grouped by filer. */
export async function fundSearch(q: string, contact: string): Promise<FundSearch> {
  if (!contact) return { query: q, matches: [], suggest: SUGGEST, needs_contact: NEEDS };
  if (/^\d+$/.test(q.trim()))            // a filer number (CIK): that filer, opened directly
    return { query: q, matches: [{ cik: Number(q.trim()), name: `CIK ${Number(q.trim())}`, last_filed: undefined }], suggest: SUGGEST };
  const key = q.trim().toLowerCase(), hit = searches.get(key);
  if (hit && Date.now() - hit.at < SEARCH_TTL) return hit.res;
  const [, hs] = hits(await secJson<Search>(`${EFTS}?q=${encodeURIComponent(`"${q.trim()}"`)}&forms=13F-HR`, contact));
  const out = new Map<number, { cik: number; name: string; last_filed?: string }>();
  for (const h of hs) {
    const disp = h._source?.display_names?.[0];
    if (!disp) continue;
    const [name, , cik] = splitName(disp);
    if (cik && !out.has(cik)) out.set(cik, { cik, name: niceName(name), last_filed: h._source?.file_date });
  }
  const ws = key.split(/\s+/), all = (n: string) => ws.every((w) => n.toLowerCase().includes(w));
  // The search reads the reports' text, which includes the companies a fund holds: filers named like the query come
  // first, and when there are any, filers that only hold a company of that name are left out.
  let sorted = [...out.values()].sort((a, b) => Number(!all(a.name)) - Number(!all(b.name)) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (sorted.some((r) => all(r.name))) sorted = sorted.filter((r) => all(r.name));
  const matches = sorted.slice(0, 12);
  const res = { query: q, matches, suggest: SUGGEST };
  if (searches.size > 50) searches.clear();
  searches.set(key, { at: Date.now(), res });
  return res;
}

type Report = { rows: Raw[]; type: string; warnings: string[] };
const reports = new Map<string, Report>();        // per accession (a filing never changes); only the latest `kept.reports`
export const kept = { reports: 24 };              // a big fund's table is megabytes: a phone keeps a few, not every one opened (tests set less)
/** One 13F filing: its cover page (amendment type, declared rows and total) and its information table (the XML whose
 *  root is informationTable, whatever its name), with the PC's checks. */
async function report(cik: number, adsh: string, filed: string, contact: string): Promise<Report> {
  const hit = reports.get(adsh);
  if (hit) { reports.delete(adsh); reports.set(adsh, hit); return hit; }      // used last: kept longest
  const base = `https://www.sec.gov/Archives/edgar/data/${cik}/${adsh.replace(/-/g, "")}`;
  const idx = await secJson<{ directory?: { item?: { name: string }[] } }>(`${base}/index.json`, contact);
  const items = idx?.directory?.item;
  if (!Array.isArray(items)) throw new Error("the SEC sent no file list for this 13F");
  const names = items.map((i) => i.name).filter((n) => n.toLowerCase().endsWith(".xml")).sort((a, b) => Number(a.toLowerCase() !== "primary_doc.xml") - Number(b.toLowerCase() !== "primary_doc.xml"));
  let cover = "", table = "";
  for (const n of names) {
    const x = await secText(`${base}/${n}`, contact);
    if (x == null) continue;
    const tag = rootTag(x);
    if (tag === "edgarSubmission") cover = x;
    else if (tag === "informationTable") { table = x; break; }
  }
  if (!table) throw new Error("this 13F has no information table");
  const dollars = filed >= "2023-01-03", { rows, bad } = tableRows(table, dollars), entries = blocks(table, "infoTable").length, warnings: string[] = [];
  if (bad) warnings.push(`the ${filed} filing has ${bad} row${bad > 1 ? "s" : ""} whose value or shares could not be read (left out of the totals)`);
  const declared = field(cover, "tableEntryTotal").split(".")[0];
  if (declared && declared !== String(entries)) warnings.push(`the ${filed} filing says ${declared} rows but its table has ${entries}`);
  const total = Number(field(cover, "tableValueTotal") || 0), sum = rows.reduce((a, r) => a + r.value, 0) / (dollars ? 1 : 1000);
  if (total && Math.abs(sum - total) > Math.max(total * 0.005, 1000)) warnings.push(`the ${filed} filing's stated total differs from its table's sum`);
  const prices = rows.filter((r) => r.unit === "SH" && r.shares && !r.put_call).map((r) => r.value / r.shares).sort((a, b) => a - b);
  if (prices.length) { const mid = prices[Math.floor(prices.length / 2)]; if (mid < 0.05 || mid > 100_000) warnings.push(`the ${filed} filing's values look off by a factor of 1,000 (a filer's units mistake): check it`); }
  const rep = { rows, type: field(cover, "amendmentType").toUpperCase(), warnings };
  reports.set(adsh, rep);
  for (const k of reports.keys()) { if (reports.size <= kept.reports) break; reports.delete(k); }
  return rep;
}

/** A NEW HOLDINGS amendment adds positions to the report it amends. */
function merge(a: Raw[], b: Raw[]): Raw[] {
  const out = new Map(a.map((r) => [`${r.cusip}|${r.put_call}`, { ...r }]));
  for (const r of b) {
    const o = out.get(`${r.cusip}|${r.put_call}`);
    if (o) { o.value += r.value; o.shares += r.shares; } else out.set(`${r.cusip}|${r.put_call}`, { ...r });
  }
  return [...out.values()];
}

type Filing = [form: string, adsh: string, filed: string, period: string];
/** The holdings at one quarter's end: its 13F-HR, then its amendments in filing order (a RESTATEMENT replaces the report,
 *  NEW HOLDINGS adds to it). */
async function quarter(cik: number, filings: Filing[], period: string, contact: string): Promise<[Raw[], string[], string[]]> {
  const mine = filings.filter((f) => f[3] === period).sort((a, b) => (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0));
  const base = mine.filter((f) => f[0] === "13F-HR").slice(-1);
  if (!base.length) return [[], [], []];
  let rows: Raw[] = [], filingWarn: string[] = [];
  const applied: string[] = [], notes: string[] = [];
  for (const [form, adsh, filed] of [...base, ...mine.filter((f) => f[0] === "13F-HR/A" && f[2] >= base[0][2])]) {
    let rep: Report;
    try { rep = await report(cik, adsh, filed, contact); } catch (e) {
      const why = (e as Error).message;          // the report unreadable: no holdings for this quarter; an amendment: shown
      if (form === "13F-HR") throw new Error(`the ${period} 13F (filed ${filed}) could not be read: ${why}`, { cause: e });
      notes.push(`an amendment filed ${filed} could not be read (${why}): check the filing`);
      continue;
    }
    if (form === "13F-HR") { rows = rep.rows; filingWarn = [...rep.warnings]; }
    else if (rep.type.startsWith("RESTATEMENT")) { rows = rep.rows; filingWarn = [...rep.warnings]; applied.push(`${filed} (restatement)`); }  // the replaced filing's warnings go with it
    else if (rep.type.startsWith("NEW HOLDINGS")) { rows = merge(rows, rep.rows); filingWarn.push(...rep.warnings); applied.push(`${filed} (new holdings)`); }
    else notes.push(`an amendment filed ${filed} could not be applied: check the filing`);
  }
  return [rows, applied, [...filingWarn, ...notes]];
}

type Recent = { form: string[]; accessionNumber: string[]; filingDate: string[]; reportDate: string[] };
type Sub = { name?: string; filings?: { recent?: Recent; files?: { name: string }[] } };
const subs = new Map<number, { at: number; sub: Sub }>();
const take = (r: Recent | undefined): Filing[] => !r || !Array.isArray(r.form) ? [] : r.form.map((f, i) => [f, r.accessionNumber[i], r.filingDate[i], r.reportDate[i]] as Filing)
  .filter((x) => x[0] === "13F-HR" || x[0] === "13F-HR/A");

const pages = new Map<string, Filing[]>();          // older pages of a filer's list (a past page never changes)
/** All of a filer's 13F-HR and 13F-HR/A filings: the recent list (asked again after an hour), plus the older pages when the
 *  recent list has fewer than `need` quarters. */
async function filingsOf(cik: number, contact: string, need = 2): Promise<[Sub, Filing[]]> {
  const hit = subs.get(cik);
  const sub = hit && Date.now() - hit.at < SEARCH_TTL ? hit.sub
    : await secJson<Sub>(`https://data.sec.gov/submissions/CIK${String(cik).padStart(10, "0")}.json`, contact);
  if (!hit || hit.sub !== sub) { if (subs.size > 40) subs.clear(); subs.set(cik, { at: Date.now(), sub }); }
  if (!sub?.filings?.recent) throw new Error("the SEC sent no filing list");
  const filings = take(sub.filings.recent);
  for (const f of sub.filings.files ?? []) {
    if (new Set(filings.filter((x) => x[0] === "13F-HR").map((x) => x[3])).size >= need) break;
    let page = pages.get(f.name);
    if (!page) { page = take(await secJson<Recent>(`https://data.sec.gov/submissions/${f.name}`, contact)); if (pages.size > 60) pages.clear(); pages.set(f.name, page); }
    filings.push(...page);
  }
  return [sub, filings];
}

/** A filer's holdings at the latest quarter's end (by value, with weights, amendments applied) and the changes since the quarter before. */
export async function fund(cik: number, contact: string): Promise<FundAnswer> {
  if (!contact) throw new Error(NEEDS);
  const [sub, filings] = await filingsOf(cik, contact);
  const name = niceName(sub.name ?? "");
  const periods = [...new Set(filings.filter((f) => f[0] === "13F-HR").map((f) => f[3]))].sort().reverse();
  if (!periods.length) throw new Error(`${name || cik} has no 13F holdings report`);
  let beforeErr = "";
  const [[now, applied, warnings0], before] = await Promise.all([quarter(cik, filings, periods[0], contact),
    periods[1] ? quarter(cik, filings, periods[1], contact).then((q) => q[0], (e: Error) => { beforeErr = e.message; return null; })   // changes unknown
      : Promise.resolve([] as Raw[])]);
  const warnings = before ? warnings0 : [...warnings0, `the quarter before could not be read (${beforeErr}), so the changes are not shown`];
  const [rows, gone]: [FundHolding[], FundHolding[]] = before ? changes(now, before)
    : [now.map((r) => ({ ...r, change: null, shares_before: null, split: null, change_pct: null })), []];
  const total = rows.filter((x) => !x.put_call).reduce((a, x) => a + x.value, 0);
  for (const x of rows) x.weight = total && !x.put_call ? Math.round((x.value / total) * 1e4) / 100 : null;
  rows.sort((a, b) => Number(a.put_call != null) - Number(b.put_call != null) || b.value - a.value);
  const first = filings.filter((f) => f[0] === "13F-HR" && f[3] === periods[0]).sort((a, b) => (a[2] < b[2] ? 1 : -1))[0];
  return { cik, name, period: periods[0], filed: first[2], previous_period: periods[1] ?? null, total, holdings: rows, sold_out: gone,
    amended_since: applied, warnings, url: indexUrl(cik, first[1]),
    note: "Form 13F: US-listed holdings at the quarter's end, filed up to 45 days later. Long positions; options listed apart. Positions given confidential treatment are left out until the SEC releases them." };
}

// ---------------------------------------------------------------- one position over the quarters (a fund's page)
export const HIST_Q = 8;                         // quarters shown; one more is read so the oldest shown has its change
const DAY = 86_400_000;
const long = (rows: Raw[] | null | undefined, cusip: string) => (rows ?? []).find((r) => r.cusip === cusip && !r.put_call);
export type HistQuarter = { period: string; filed: string; rows: Raw[] | null; applied?: string[]; warnings?: string[] };

/** One holding (by CUSIP, long position) at each quarter's end, oldest first: shares, value, and what changed since the quarter
 *  before (new, added, cut, sold, the same, or a split). rows null = not read (yet, or it failed): that quarter and the change
 *  after it are unknown, never guessed. */
export function positionHistory(quarters: HistQuarter[], cusip: string, n = HIST_Q): FundQuarter[] {
  const qs = [...quarters].sort((a, b) => (a.period < b.period ? -1 : a.period > b.period ? 1 : 0));
  const out = qs.map((q, i): FundQuarter => {
    const read = q.rows != null, before = i ? qs[i - 1] : null, known = before != null && before.rows != null;
    const r = long(q.rows, cusip), p = known ? long(before!.rows, cusip) : undefined;
    let change: FundQuarter["change"] = null, split: string | null = null, pct: number | null = null;
    if (read && known) {
      if (r && !p) change = "new";
      else if (r && p) {
        split = splitOf(r, p);
        change = split || r.shares === p.shares ? "same" : r.shares > p.shares ? "added" : "cut";
        if ((change === "added" || change === "cut") && p.shares) pct = Math.round((r.shares / p.shares - 1) * 1000) / 10;
      } else if (p) change = "sold";
    }
    return { period: q.period, filed: q.filed, read, shares: r ? r.shares : read ? 0 : null, value: r ? r.value : read ? 0 : null,
      change, change_pct: pct, split };
  });
  return out.slice(-n);
}

type Job = { at: number; state: "loading" | "ready" | "error"; rows: HistQuarter[]; total: number; failed: number; error: string | null };
const hist = new Map<number, Job>();             // per filer: its quarters as read (each filing is kept per accession in `reports`)
function readHistory(cik: number, contact: string): Job {
  const job: Job = { at: Date.now(), state: "loading", rows: [], total: 0, failed: 0, error: null };
  if (hist.size >= 12) for (const [k, j] of hist) if (j.state !== "loading") { hist.delete(k); break; }   // a dozen funds at most
  hist.set(cik, job);
  (async () => {
    const [, filings] = await filingsOf(cik, contact, HIST_Q + 1);
    const periods = [...new Set(filings.filter((f) => f[0] === "13F-HR").map((f) => f[3]))].sort().reverse().slice(0, HIST_Q + 1);
    job.total = periods.length;
    await pool(periods, 2, async (p) => {
      const filed = filings.filter((f) => f[0] === "13F-HR" && f[3] === p).map((f) => f[2]).sort().pop()!;
      try {
        const [rows, applied, warnings] = await quarter(cik, filings, p, contact);
        job.rows.push({ period: p, filed, rows, applied, warnings });
      } catch (e) {
        if (e instanceof SecRefused) throw e;
        job.failed++;                              // counted; that quarter stays unknown
        job.rows.push({ period: p, filed, rows: null });
      }
    });
    Object.assign(job, { state: "ready", at: Date.now() });
  })().catch((e: unknown) => Object.assign(job, { state: job.rows.length ? "ready" : "error", at: Date.now(),
    error: (e instanceof Error ? e.message : String(e)).slice(0, 240) }));
  return job;
}

/** One holding of a fund over its last HIST_Q quarters. Read in the background the first time (all the fund's quarters at once,
 *  so its other holdings open at once too); the answer is partial while quarters arrive. */
export function fundHistory(cik: number, cusip: string, contact: string): FundHistory {
  cusip = cusip.trim().toUpperCase();
  if (!contact) return { cik, cusip, quarters: [], partial: false, done: 0, total: 0, failed: 0, error: null, amended: [], warnings: [], needs_contact: NEEDS };
  let job = hist.get(cik);
  if (!job || job.state === "error" || (job.state === "ready" && Date.now() - job.at > DAY)) job = readHistory(cik, contact);
  const quarters = positionHistory(job.rows, cusip), shown = new Set(quarters.map((q) => q.period));
  const mine = job.rows.filter((r) => shown.has(r.period)).sort((a, b) => (a.period < b.period ? -1 : 1));
  return { cik, cusip, quarters, partial: job.state === "loading", done: job.rows.length, total: job.total, failed: job.failed,
    error: job.state === "error" ? job.error : null, amended: mine.flatMap((r) => r.applied ?? []), warnings: mine.flatMap((r) => r.warnings ?? []) };
}

// ---------------------------------------------------------------- famous funds holding one stock (the stock page)
const LEGAL = new Set(["INC", "CORP", "CORPORATION", "CO", "COMPANY", "LTD", "LIMITED", "PLC", "THE", "NEW", "LLC", "LP", "NV", "SA", "AG", "SE"]);
const NOT_COMMON = /-(?:P[A-Z]?|WT?|WS|UN?|RT?)$/;           // preferred, warrants, units, rights under the same filer
/** An issuer's name for comparing the SEC's company list with a 13F table: case, punctuation, a state tag (/DE/) and legal forms
 *  aside. "Apple Inc." and "APPLE INC" match; "BANK AMER CORP" and "Bank of America Corp" do not. */
export const issuerKey = (name: string) => name.toUpperCase().replace(/\/[A-Z]{2,}\/?/g, " ").replace(/[^A-Z0-9&]+/g, " ").split(" ")
  .filter((w) => w && !LEGAL.has(w)).join(" ");
/** The stock's CUSIP from the 13F tables themselves: the one CUSIP the rows naming this issuer (exactly as the SEC's company list
 *  does) use for a long share position. None when the company lists another share class (GOOG and GOOGL), when no row names it,
 *  or when they disagree. */
export function cusipFor(ticker: string, title: string, tickers: string[], rows: { name: string; cusip: string }[]): [string | null, string] {
  if (tickers.some((t) => t !== ticker && !NOT_COMMON.test(t))) return [null, "several share classes"];
  const key = issuerKey(title), found = new Set(rows.filter((r) => key && r.cusip && issuerKey(r.name) === key).map((r) => r.cusip));
  if (found.size !== 1) return [null, found.size ? "the filings disagree" : "no filing names it"];
  return [[...found][0], ""];
}

type FamFund = { cik: number; name: string; period: string; filed: string; url: string;
  rows: Pick<FundHolding, "cusip" | "name" | "value" | "shares" | "weight" | "change" | "change_pct" | "split">[] };
const fam = { state: "idle" as "idle" | "loading" | "ready" | "error", read: new Map<number, FamFund | null>(), key: "", at: 0, asked: 0, total: 0 };
export function resetFamous() { Object.assign(fam, { state: "idle", read: new Map(), key: "", at: 0, asked: 0, total: 0 }); }
/** The famous funds' latest 13Fs, two at a time through the SEC gate; a pause when the stock page is closed (phone data),
 *  going on from there next time. */
function readFamous(ciks: number[], contact: string) {
  Object.assign(fam, { state: "loading", total: ciks.length });
  for (const c of ciks) if (fam.read.get(c) === null) fam.read.delete(c);           // a fund that could not be read: asked again
  let paused = false;
  pool(ciks.filter((c) => !fam.read.has(c)), 2, async (c) => {
    if (paused || Date.now() - fam.asked > IDLE_STOP) { paused = true; return; }
    try {
      const d = await fund(c, contact);
      fam.read.set(c, { cik: c, name: d.name, period: d.period, filed: d.filed, url: d.url,
        rows: d.holdings.filter((h) => !h.put_call && h.unit === "SH").map(({ cusip, name, value, shares, weight, change, change_pct, split }) =>
          ({ cusip, name, value, shares, weight, change, change_pct, split })) });
    } catch (e) { if (e instanceof SecRefused) throw e; fam.read.set(c, null); }
  }).then(() => Object.assign(fam, paused ? { state: "idle" } : { state: "ready", at: Date.now() }),
    () => Object.assign(fam, { state: "error", at: Date.now() }));
}

/** Which of the famous funds (`ciks`, the page's list) held this stock at their latest quarter's end, and how it changed. Their
 *  13Fs are read once (kept a day in memory) and shared by every stock page; holders show as the funds arrive. Matched by CUSIP
 *  only, and the CUSIP only when the filings name the company unambiguously. */
export async function famousHolders(ticker: string, ciks: number[], contact: string): Promise<FamousFunds> {
  const progress = () => {
    const done = ciks.filter((c) => fam.read.has(c)).length, failed = ciks.filter((c) => fam.read.get(c) === null).length;
    return { done, total: ciks.length, failed };
  };
  if (!contact) return { ticker, cusip: null, holders: [], partial: false, progress: { done: 0, total: 0, failed: 0 }, needs_contact: NEEDS };
  const co = await companyOf(ticker, contact);
  if (!co) return { ticker, cusip: null, holders: [], partial: false, progress: { done: 0, total: 0, failed: 0 }, unmatched: "not in the SEC's company list" };
  ciks = [...new Set(ciks)].slice(0, 40);              // (not a US filer: a fund, crypto, a foreign listing: nothing read)
  fam.asked = Date.now();
  const key = ciks.join(","), age = Date.now() - fam.at, failed = progress().failed;
  if (fam.state !== "loading" && (fam.state !== "ready" || fam.key !== key || age > (failed ? 600_000 : DAY))) {
    if (fam.state === "ready" && age > DAY) fam.read = new Map();
    fam.key = key;
    readFamous(ciks, contact);
  }
  const base = { ticker, partial: fam.state === "loading", progress: progress() };
  const funds = ciks.map((c) => fam.read.get(c)).filter((f): f is FamFund => !!f);
  const [cusip, why] = cusipFor(norm(ticker), co.title, co.tickers, funds.flatMap((f) => f.rows));
  const holders: FamousHolder[] = [];
  for (const f of funds) {
    const r = cusip ? f.rows.find((x) => x.cusip === cusip) : undefined;
    if (r) holders.push({ cik: f.cik, name: f.name, period: f.period, filed: f.filed, url: f.url, value: r.value, shares: r.shares,
      weight: r.weight ?? null, change: r.change ?? null, change_pct: r.change_pct ?? null, split: r.split ?? null });
  }
  holders.sort((a, b) => b.value - a.value);
  return { ...base, cusip, holders, unmatched: why || null };
}
