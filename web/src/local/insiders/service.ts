// The Insiders tab on the phone: the same answers as backend/invest/disclosures/service.py, built on the
// phone itself. To stay light it reads a window of recent reports (the last 4 months by default, more on
// request) instead of a whole year, three downloads at a time, one PDF parsed at a time, newest first, and
// shows rows as they arrive. Everything stays in memory; nothing is written to the phone's storage.
import type { FeedStatus, FilingLink, InsidersCompany, InsidersEu, InsidersExecutive, InsidersOverview, InsidersPerson,
  InsidersStatus, Mep, MepDeclaration, OfficialTrade, Signal, UkHolding } from "../../api";
import { getJson, pool } from "../http";
import { getBytes, text, unzip } from "./bytes";
import { parsePtr } from "./house";
import { parse278t } from "./oge";
import { dataRows, dataStatus, isPaperUrl } from "./opendata";
import { pdfLines } from "./pdfText";

export const WINDOW_STEP = 4;                 // months read at first, and added by "load more"
export const MAX_MONTHS = 24;
const LATE_DAYS = 45;                          // the STOCK Act deadline
const FRESH = 15 * 60 * 1000;                  // re-check the lists of reports this often
const STOCKLIKE = ["stock", "option", "ETF"];
const HOUSE = "https://disclosures-clerk.house.gov/public_disc";
const OGE = "https://extapps2.oge.gov/201/Presiden.nsf/API.xsp/v3/rest";

type Row = Omit<OfficialTrade, "late_days"> & { last?: string; filed: string; doc_id: string; notified_late?: boolean | null };
type Info = { filings: number; scanned: FilingLink[]; failed: FilingLink[]; partial: FilingLink[]; newest: string | null; posted?: number };

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const today = () => iso(new Date());
const daysAgo = (n: number) => iso(new Date(Date.now() - n * 86400000));
export const sinceFor = (months: number) => daysAgo(Math.round(months * 30.44));

// ---------------------------------------------------------------- a source read in the background
class Feed {
  rows: Row[] = [];
  info: Info = { filings: 0, scanned: [], failed: [], partial: [], newest: null };
  done = 0; total = 0; state: FeedStatus["state"] = "idle"; error: string | null = null; loadedAt = 0;
  private pending: Row[] | null = null;
  private run: Promise<void> | null = null;
  constructor(readonly name: string) {}
  expect(n: number) { this.total = n; }
  add(rows: Row[]) { (this.pending ?? this.rows).push(...rows); this.done++; }
  busy() { return this.run != null; }
  /** Run `reader` unless it is running. A refresh keeps the old rows on screen until the new set is complete. */
  start(reader: (f: Feed) => Promise<void>): void {
    if (this.run) return;
    const refresh = this.rows.length > 0;
    this.pending = refresh ? [] : null;
    if (!refresh) this.rows = [];
    this.done = this.total = 0; this.state = "loading"; this.error = null;
    this.run = reader(this).then(() => { if (this.pending) this.rows = this.pending; this.state = "ready"; })
      .catch((e: unknown) => { this.state = this.rows.length ? "ready" : "error"; this.error = `${this.name}: ${(e as Error).message || e}`.slice(0, 200); })
      .finally(() => { this.loadedAt = Date.now(); this.pending = null; this.run = null; });
  }
  status(): FeedStatus {
    return { source: this.name, state: this.state, done: this.done, total: this.total, error: this.error, rows: this.rows.length,
             loaded_at: this.loadedAt ? this.loadedAt / 1000 : null };
  }
}

const state = { months: WINDOW_STEP, house: new Feed("House"), exec: new Feed("Executive"), houseSince: "", execSince: "" };
const ptrCache = new Map<string, Row[] | "failed">();         // parsed reports of this run (a refresh only downloads new ones)
const ogeCache = new Map<string, { electronic: boolean; rows: Row[]; unread: number }>();


// ---------------------------------------------------------------- US House
type Filing = { doc_id: string; name: string; last: string; district: string; filed: string; year: number };

/** The year's Periodic Transaction Reports from the Clerk's index (a small ZIP with one XML file). */
export function parseHouseIndex(xml: string, year: number): Filing[] {
  const out: Filing[] = [];
  for (const m of xml.matchAll(/<Member>([\s\S]*?)<\/Member>/g)) {
    const f = (tag: string) => (new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(m[1])?.[1] ?? "").trim();
    if (f("FilingType") !== "P") continue;
    const [mo, d, y] = (f("FilingDate") || "1/1/1900").split("/");
    out.push({ doc_id: f("DocID"), name: [f("First"), f("Last"), f("Suffix")].filter(Boolean).join(" "), last: f("Last"), district: f("StateDst"),
               filed: `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`, year: Number(f("Year")) || year });
  }
  return out;
}
const isPaper = (id: string) => id.length <= 8 && "89".includes(id[0]);       // scanned paper filings carry no text
const ptrUrl = (year: number, id: string) => `${HOUSE}/ptr-pdfs/${year}/${id}.pdf`;

async function readHouse(f: Feed, since: string): Promise<void> {
  const years: number[] = [];
  for (let y = new Date().getFullYear(); y >= Number(since.slice(0, 4)); y--) years.push(y);
  let all: (Filing & { fileYear: number })[] = [];
  for (const y of years) {
    try {
      const xml = text(await unzip(await getBytes(`${HOUSE}/financial-pdfs/${y}FD.zip`), `${y}FD.xml`));
      all = all.concat(parseHouseIndex(xml, y).map((x) => ({ ...x, fileYear: y })));
    } catch (e) { if (y === years[0]) throw e; }                 // an older year missing is not fatal
  }
  const inWindow = all.filter((x) => x.filed >= since).sort((a, b) => (a.filed < b.filed ? 1 : -1));
  const todo = inWindow.filter((x) => !isPaper(x.doc_id));
  f.info = { filings: inWindow.length, failed: [], partial: [], newest: todo[0]?.filed ?? null,
             scanned: inWindow.filter((x) => isPaper(x.doc_id)).map((x) => ({ name: x.name, filed: x.filed, source: ptrUrl(x.fileYear, x.doc_id) })) };
  f.expect(todo.length);
  await pool(todo, 3, async (x) => {
    const url = ptrUrl(x.fileYear, x.doc_id);
    let rows = ptrCache.get(x.doc_id);
    if (rows === undefined || rows === "failed") {
      try {
        rows = parsePtr(await pdfLines(await getBytes(url))).trades.map((t): Row => ({
          ...t, name: x.name, last: x.last, district: x.district, filed: x.filed, doc_id: x.doc_id, source: url, chamber: "house",
          date_suspect: t.date > t.notified }));
      } catch { rows = "failed"; }
      ptrCache.set(x.doc_id, rows);
    }
    if (rows === "failed") { f.info.failed.push({ name: x.name, filed: x.filed, source: url }); f.add([]); } else f.add(rows);
  });
}

// ---------------------------------------------------------------- US executive branch (OGE 278-T)
type OgeFiling = { name: string; title: string; agency: string; filed: string; url: string };

export function parseOgeRows(data: { type?: string; name?: string; title?: string; agency?: string; docDate?: string }[]): OgeFiling[] {
  const out: OgeFiling[] = [];
  for (const r of data) {
    const m = /href='([^']+)'/.exec(r.type ?? "");
    if (!m || !m[1].includes("$FILE")) continue;                 // only reports OGE posts directly (the rest need a request form)
    const [last, first = ""] = (r.name ?? "").split(",");
    out.push({ name: `${first.trim()} ${last.trim()}`.trim(), title: (r.title ?? "").trim(), agency: (r.agency ?? "").trim(),
               filed: (r.docDate ?? "").slice(0, 10), url: m[1].replace(/\\\//g, "/") });
  }
  return out;
}

async function readExec(f: Feed, since: string): Promise<void> {
  // The posted reports carry "278T" (or "278-T") in their file name, so two short searches list them all
  // (about 6 small requests) instead of paging through every filing OGE holds.
  const seen = new Map<string, OgeFiling>();
  for (const q of ["278T", "278-T"]) {
    for (let start = 0; start < 2000; start += 100) {
      const j = await getJson<{ recordsFiltered?: number; data?: object[] }>(`${OGE}?draw=1&start=${start}&length=100&search%5Bvalue%5D=${encodeURIComponent(q)}`);
      for (const x of parseOgeRows((j.data ?? []) as never)) seen.set(x.url, x);
      if (start + 100 >= (j.recordsFiltered ?? 0)) break;
    }
  }
  const todo = [...seen.values()].filter((x) => x.filed >= since).sort((a, b) => (a.filed < b.filed ? 1 : -1));
  f.info = { filings: todo.length, posted: todo.length, scanned: [], failed: [], partial: [], newest: todo[0]?.filed ?? null };
  f.expect(todo.length);
  await pool(todo, 2, async (x) => {                             // OGE drops connections when asked faster
    let hit = ogeCache.get(x.url);
    if (!hit) {
      try {
        const r = parse278t(await pdfLines(await getBytes(x.url, 4)));
        hit = { electronic: r.electronic, unread: r.unread_rows, rows: r.trades.map((t): Row => ({
          name: x.name, district: x.title.slice(0, 60), agency: x.agency, asset: t.asset, ticker: t.ticker, type: t.type, tx: t.tx, date: t.date,
          notified: x.filed, filed: x.filed, owner: "self", amount: t.amount, amount_min: t.amount_min, amount_max: t.amount_max, source: x.url,
          doc_id: x.url, chamber: "executive", date_suspect: t.date > x.filed, comment: t.comment, notified_late: t.notified_late })) };
        ogeCache.set(x.url, hit);
      } catch { f.info.failed.push({ name: x.name, filed: x.filed, source: x.url }); f.add([]); return; }
    }
    if (!hit.electronic) f.info.scanned.push({ name: x.name, title: x.title, filed: x.filed, source: x.url });
    else if (hit.unread) f.info.partial.push({ name: x.name, filed: x.filed, unread_rows: hit.unread, source: x.url });
    f.add(hit.rows);
  });
}

// ---------------------------------------------------------------- keeping the feeds current
function stale(f: Feed, since: string, want: string): boolean {
  if (f.busy()) return false;
  if (f.state === "idle" || since !== want) return true;
  return Date.now() - f.loadedAt > (f.state === "error" ? 5 * 60 * 1000 : FRESH);
}
function ensure(): Feed[] {
  const since = sinceFor(state.months);
  if (stale(state.house, state.houseSince, since)) { state.houseSince = since; state.house.start((f) => readHouse(f, since)); }
  return [state.house];
}
function ensureExec(): Feed {
  const since = sinceFor(state.months);
  if (stale(state.exec, state.execSince, since)) { state.execSince = since; state.exec.start((f) => readExec(f, since)); }
  return state.exec;
}
/** "Load more": widen the window by 4 months. Reports already read are reused; only the older ones are downloaded. */
export function loadMore(): number {
  state.months = Math.min(MAX_MONTHS, state.months + WINDOW_STEP);
  return state.months;
}
const progress = (feeds: Feed[]) => { const st = feeds.map((f) => f.status()); return { st, partial: st.some((x) => x.state === "loading") }; };
/** How many months of officials' reports are read now. */
export const windowMonths = () => state.months;
const windowInfo = () => ({ months: state.months, since: sinceFor(state.months), step: WINDOW_STEP, max: MAX_MONTHS });

// ---------------------------------------------------------------- the same rules as service.py
const who = (t: Row) => t.chamber === "senate" ? `senate|${t.name.toLowerCase().split(/\s+/).join(" ")}`
  : `${t.district ?? ""}|${(t.last || t.name.split(" ").pop() || "").toLowerCase()}`;
const reported = (t: Row) => t.filed || t.notified;
function late(t: Row): number | null {
  if (t.date_suspect || t.chamber === "executive") return null;
  const d = Math.round((Date.parse(reported(t)) - Date.parse(t.date)) / 86400000);
  return Number.isFinite(d) && d > LATE_DAYS ? d : null;
}
const out = (t: Row): OfficialTrade => ({ name: t.name, district: t.district, asset: t.asset, ticker: t.ticker, type: t.type, tx: t.tx, date: t.date,
  owner: t.owner, amount: t.amount, amount_min: t.amount_min, amount_max: t.amount_max, source: t.source, date_suspect: t.date_suspect,
  chamber: t.chamber, notified: reported(t), late_days: late(t), late_notice: t.notified_late ?? undefined, agency: t.agency, comment: t.comment, via: t.via });
const isBuy = (t: { tx: string }) => t.tx === "buy", isSell = (t: { tx: string }) => t.tx.startsWith("sell");

/** An amended report lists its trades again: keep the copies from the newest report only. */
export function dedupe(rows: Row[]): { rows: Row[]; removed: number } {
  const key = (t: Row) => [who(t), t.ticker || t.asset, t.tx, t.date, t.amount, t.owner].join("|");
  const doc = (t: Row) => `${t.filed || t.notified}|${t.doc_id || t.source}`;
  const newest = new Map<string, string>();
  for (const t of rows) { const k = key(t), d = doc(t); if (!newest.has(k) || d > newest.get(k)!) newest.set(k, d); }
  const kept = rows.filter((t) => doc(t) === newest.get(key(t)));
  return { rows: kept, removed: rows.length - kept.length };
}

function signals(tr: Row[]): InsidersOverview["signals"] {
  const now = today(), since = daysAgo(90);
  const by = new Map<string, { ticker: string; name: string; buyers: Map<string, string>; sellers: Map<string, string>; last: string }>();
  for (const t of tr) {
    if (!t.ticker || !STOCKLIKE.includes(t.type) || t.date_suspect || t.date < since || t.date > now) continue;
    let s = by.get(t.ticker);
    if (!s) by.set(t.ticker, s = { ticker: t.ticker, name: t.asset.split(" (")[0].slice(0, 50), buyers: new Map(), sellers: new Map(), last: "" });
    if (isBuy(t)) s.buyers.set(who(t), t.name); else if (isSell(t)) s.sellers.set(who(t), t.name);
    if (t.date > s.last) s.last = t.date;
  }
  const pack = (side: "buyers" | "sellers"): Signal[] => [...by.values()].filter((s) => s[side].size >= 2)
    .map((s) => ({ ticker: s.ticker, name: s.name, people: s[side].size, names: [...s[side].values()].sort().slice(0, 6),
                   other_side: s[side === "buyers" ? "sellers" : "buyers"].size, last: s.last }))
    .sort((a, b) => b.people - a.people || (a.last < b.last ? 1 : -1)).slice(0, 10);
  const largest = tr.filter((t) => STOCKLIKE.includes(t.type) && (t.amount_min ?? 0) >= 250001 && !t.date_suspect)
    .sort((a, b) => (b.amount_min! - a.amount_min!) || (a.date < b.date ? 1 : -1)).slice(0, 12).map(out);
  return { window_days: 90, bought_by_several: pack("buyers"), sold_by_several: pack("sellers"), largest };
}

/** Reports the phone cannot read itself, from the open dataset: scanned paper House reports and the Senate. */
function congressExtra(since: string): Row[] {
  return dataRows().filter((t) => t.filed >= since && ((t.chamber === "house" && isPaperUrl(t.source)) || t.chamber === "senate"));
}

function congress() {
  const feeds = ensure();
  const extra = congressExtra(state.houseSince || sinceFor(state.months));
  const d = dedupe([...feeds.flatMap((f) => f.rows), ...extra]);
  const filled = new Set(extra.filter((t) => t.chamber === "house").map((t) => t.source));
  const base = feeds[0].info;
  const info = { ...base, scanned: base.scanned.map((x) => ({ ...x, filled: filled.has(x.source) })),
                 scannedFilled: base.scanned.filter((x) => filled.has(x.source)).length, senate: extra.some((t) => t.chamber === "senate") };
  const { st, partial } = progress(feeds);
  return { tr: d.rows, dup: d.removed, info, st: [...st, dataStatus()], partial };
}

/** Executive reports the phone did not read from their text (scanned 278-Ts, the President's), from the open dataset. */
function execExtra(): Row[] {
  const own = new Set(state.exec.rows.map((t) => t.source));
  const since = state.execSince || sinceFor(state.months);
  return dataRows().filter((t) => t.chamber === "executive" && t.filed >= since && !own.has(t.source));
}

export function status(): InsidersStatus {
  const { st, partial } = progress([...ensure(), ensureExec()]);
  return { year: new Date().getFullYear(), partial, progress: st, senate_enabled: false };
}

export function overview(): InsidersOverview & { window: ReturnType<typeof windowInfo> } {
  const { tr, dup, info, st, partial } = congress();
  const people = new Map<string, { name: string; district: string; trades: number; buys: number; sells: number; min_total: number; last: string; tk: Map<string, number> }>();
  const stocks = new Map<string, { ticker: string; name: string; buys: number; sells: number; people: Set<string>; last: string }>();
  for (const t of tr) {
    const k = who(t);
    let p = people.get(k);
    if (!p) people.set(k, p = { name: t.name, district: t.district ?? "", trades: 0, buys: 0, sells: 0, min_total: 0, last: "", tk: new Map() });
    p.trades++; if (isBuy(t)) p.buys++; else if (isSell(t)) p.sells++;
    p.min_total += t.amount_min ?? 0;
    if (!t.date_suspect && t.date > p.last) p.last = t.date;
    if (t.ticker) p.tk.set(t.ticker, (p.tk.get(t.ticker) ?? 0) + 1);
    if (t.ticker && STOCKLIKE.includes(t.type)) {
      let s = stocks.get(t.ticker);
      if (!s) stocks.set(t.ticker, s = { ticker: t.ticker, name: t.asset.split(" (")[0].slice(0, 60), buys: 0, sells: 0, people: new Set(), last: "" });
      if (isBuy(t)) s.buys++; else if (isSell(t)) s.sells++;
      s.people.add(k);
      if (!t.date_suspect && t.date > s.last) s.last = t.date;
    }
  }
  const members = [...people.values()].sort((a, b) => b.trades - a.trades)
    .map(({ tk, ...p }) => ({ ...p, tickers: [...tk.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([t]) => t) }));
  const top = [...stocks.values()].map((s) => ({ ...s, people: s.people.size })).sort((a, b) => (b.buys + b.sells) - (a.buys + a.sells));
  const latest = [...tr].sort((a, b) => (reported(a) === reported(b) ? (a.date < b.date ? 1 : -1) : reported(a) < reported(b) ? 1 : -1));
  return {
    year: new Date().getFullYear(), source: "Clerk of the U.S. House of Representatives (Periodic Transaction Reports)"
      + (info.senate || info.scannedFilled ? "; scanned and Senate reports via kadoa's open dataset" : ""),
    chambers: info.senate ? ["House", "Senate"] : ["House"], senate_enabled: false, senate_error: null,
    scanned_filled: info.scannedFilled, senate_via_dataset: info.senate, ai_available: false, partial, progress: st, newest_report: info.newest, loaded_at: st[0].loaded_at,
    filings: info.filings, read: st[0].done - info.failed.length, scanned_paper: info.scanned, failed: info.failed.map((x) => ({ ...x, error: "download failed" })),
    totals: { trades: tr.length, members: people.size, buys: tr.filter(isBuy).length, sells: tr.filter(isSell).length,
              late: tr.filter((t) => late(t)).length, amended_duplicates_removed: dup },
    members, stocks: top.slice(0, 60), latest: latest.slice(0, 300).map(out), signals: signals(tr), window: windowInfo(),
  };
}

const execRows = () => [...state.exec.rows, ...execExtra()];

export function person(name: string): InsidersPerson {
  const { tr, info, st, partial } = congress();
  const q = name.toLowerCase().trim();
  const rows = [...tr.filter((t) => t.name.toLowerCase().includes(q)), ...execRows().filter((t) => t.name.toLowerCase().includes(q))]
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  const by = new Map<string, { stock: string; buys: number; sells: number; min_total: number }>();
  for (const t of rows) {
    const k = t.ticker || t.asset.slice(0, 40);
    let b = by.get(k);
    if (!b) by.set(k, b = { stock: k, buys: 0, sells: 0, min_total: 0 });
    if (isBuy(t)) b.buys++; else if (isSell(t)) b.sells++;
    b.min_total += t.amount_min ?? 0;
  }
  return { year: new Date().getFullYear(), query: name, matches: [...new Set(rows.map((t) => t.name))].sort(), trades: rows.map(out), partial, progress: st,
           by_stock: [...by.values()].sort((a, b) => b.min_total - a.min_total), scanned_paper: info.scanned.filter((p) => p.name.toLowerCase().includes(q)) };
}

export function ticker(symbol: string): InsidersCompany["officials"] & { partial: boolean } {
  const s = symbol.toUpperCase().trim();
  const { tr, st, partial } = congress();
  const rows = [...tr.filter((t) => t.ticker === s), ...execRows().filter((t) => t.ticker === s)].sort((a, b) => (a.date < b.date ? 1 : -1));
  const ppl = new Map<string, { name: string; district: string; buys: number; sells: number; last: string; min_total: number }>();
  for (const t of rows) {
    let w = ppl.get(who(t));
    if (!w) ppl.set(who(t), w = { name: t.name, district: t.district ?? "", buys: 0, sells: 0, last: t.date, min_total: 0 });
    if (isBuy(t)) w.buys++; else if (isSell(t)) w.sells++;
    w.min_total += t.amount_min ?? 0;
  }
  const y = new Date().getFullYear();
  return { ticker: s, years: [y, y - 1], trades: rows.map(out), people: [...ppl.values()].sort((a, b) => b.min_total - a.min_total),
           loading: partial ? st.filter((x) => x.state === "loading") : null, partial };
}

/** The officials who traded this stock, only when the Insiders tab has already read the reports (null otherwise):
 *  the stock page's lobbying cross-link never starts reading House reports on its own. */
export function tradersIfRead(symbol: string): InsidersCompany["officials"]["people"] | null {
  if (state.house.state !== "ready" || Date.now() - state.house.loadedAt > FRESH) return null;     // read, and fresh: ticker() starts nothing
  return ticker(symbol).people;
}

/** The officials' trades in this stock, only when the Insiders tab has already read the reports (null otherwise): the
 *  Filings card never starts reading House reports on its own. */
export function tradesIfRead(symbol: string): InsidersCompany["officials"]["trades"] | null {
  if (state.house.state !== "ready" || Date.now() - state.house.loadedAt > FRESH) return null;
  return ticker(symbol).trades;
}

export function executive(name?: string): InsidersExecutive {
  const f = ensureExec(), { st, partial } = progress([f]);
  st.push(dataStatus());
  const q = (name ?? "").toLowerCase().trim();
  const extra = execExtra(), filledE = new Set(extra.map((t) => t.source));
  const tr = [...f.rows, ...extra].filter((t) => !q || t.name.toLowerCase().includes(q))
    .sort((a, b) => (reported(a) === reported(b) ? (a.date < b.date ? 1 : -1) : reported(a) < reported(b) ? 1 : -1));
  const people = new Map<string, InsidersExecutive["people"][number]>();
  for (const t of tr) {
    let p = people.get(t.name);
    if (!p) people.set(t.name, p = { name: t.name, title: t.district ?? "", agency: t.agency ?? null, trades: 0, buys: 0, sells: 0, min_total: 0, last: "" });
    p.trades++; if (isBuy(t)) p.buys++; else if (isSell(t)) p.sells++;
    p.min_total += t.amount_min ?? 0;
    if (t.date > p.last) p.last = t.date;
  }
  const match = (r: FilingLink) => !q || r.name.toLowerCase().includes(q);
  return {
    source: "U.S. Office of Government Ethics, OGE Form 278-T (periodic transaction reports)",
    note: `Reports posted by OGE in the last ${state.months} months. Most officials' reports are released only on request and are not listed on the phone.`,
    partial, progress: st, newest_report: f.info.newest, filings: f.info.filings, posted: f.info.posted ?? f.info.filings,
    totals: { trades: tr.length, people: people.size, buys: tr.filter(isBuy).length, sells: tr.filter(isSell).length, late: tr.filter((t) => t.notified_late).length },
    people: [...people.values()].sort((a, b) => b.trades - a.trades), trades: tr.map(out),
    scanned: f.info.scanned.filter(match).map((x) => ({ ...x, filled: filledE.has(x.source) })), partial_reports: f.info.partial.filter(match), on_request: [],
    scanned_filled: f.info.scanned.filter((x) => filledE.has(x.source)).length, ai_available: false,
  };
}

// ---------------------------------------------------------------- UK MPs' shareholdings
let ukCache: { at: number; rows: UkHolding[] } | null = null;
type UkItem = { id?: number; summary?: string; registrationDate?: string; member?: { nameDisplayAs?: string; party?: string; memberFrom?: string };
  fields?: { name?: string; value?: unknown }[] };
export function parseUk(items: UkItem[]): UkHolding[] {
  const field = (it: UkItem, n: string) => (it.fields ?? []).find((f) => f.name === n)?.value as string | null | undefined ?? null;
  return items.map((it) => ({ name: it.member?.nameDisplayAs ?? "", party: it.member?.party ?? "", constituency: it.member?.memberFrom ?? "",
    company: field(it, "OrganisationName") || it.summary || "", business: field(it, "OrganisationDescription"), threshold: field(it, "ShareholdingThreshold") ?? "",
    since: field(it, "RegistrableDate"), ended: field(it, "EndDate"), held_for: field(it, "HeldOnBehalfOf"), registered: it.registrationDate ?? "",
    source: `https://interests-api.parliament.uk/api/v1/Interests/${it.id}` }));
}
export async function uk(company?: string) {
  if (!ukCache || Date.now() - ukCache.at > 6 * 3600 * 1000) {
    const api = "https://interests-api.parliament.uk/api/v1/Interests?CategoryId=8&Take=20&Skip=";
    const first = await getJson<{ totalResults?: number; items?: UkItem[] }>(api + 0);
    const skips: number[] = [];
    for (let s = 20; s < (first.totalResults ?? 0); s += 20) skips.push(s);
    const rest = await pool(skips, 4, (s) => getJson<{ items?: UkItem[] }>(api + s));
    const rows = parseUk([first, ...rest].flatMap((j) => j.items ?? [])).sort((a, b) => (a.registered < b.registered ? 1 : -1));
    ukCache = { at: Date.now(), rows };
  }
  const q = (company ?? "").toLowerCase();
  return { source: "UK Parliament, Register of Members' Financial Interests (category 7, shareholdings)",
           note: "The UK publishes holdings above GBP 70,000 or 15% of a company, not individual trades.",
           holdings: q ? ukCache.rows.filter((r) => r.company.toLowerCase().includes(q)) : ukCache.rows };
}

// ---------------------------------------------------------------- European Parliament
let mepCache: { at: number; rows: Mep[] } | null = null;
const declCache = new Map<string, Pick<Mep, "links" | "declaration" | "error">>();
const EU_HOSTS = ["https://www.europarl.europa.eu/", "https://data.europarl.europa.eu/"];
const slug = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z]+/g, "_").replace(/^_+|_+$/g, "").toUpperCase();

export function declarationLinks(html: string): NonNullable<Mep["links"]> {
  const outL: NonNullable<Mep["links"]> = [], seen = new Set<string>();
  for (const m of html.matchAll(/href="([^"]+\.pdf)"[^>]*>([\s\S]{0,1200}?)<\/a>/g)) {
    const u = m[1].startsWith("http") ? m[1] : "https://www.europarl.europa.eu" + m[1];
    const title = m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (seen.has(u) || !EU_HOSTS.some((h) => u.startsWith(h)) || !(u.includes("/DPI/") || u.includes("mepdif") || title.toLowerCase().includes("private interests"))) continue;
    seen.add(u);
    const d = /(\d{2})-(\d{2})-(\d{4})/.exec(title);
    outL.push({ url: u, title: title.replace(/\s*\(\d+ KB\)/, "") || "Declaration", date: d ? `${d[3]}-${d[2]}-${d[1]}` : "" });
  }
  return outL.sort((a, b) => (a.date < b.date ? 1 : -1));
}

/** A declaration's numbered entries per lettered part (A-G), as written, in any language. */
export function parseDeclaration(lines: string[]): MepDeclaration {
  const parts = new Map<string, string[]>();
  let cur: string[] | null = null;
  for (const raw of lines) {
    const ln = raw.replace(/\s+/g, " ").trim();
    const part = /^\(([A-G])\)\s+\S/.exec(ln);
    if (part) { cur = parts.has(part[1]) ? cur : []; if (!parts.has(part[1])) parts.set(part[1], cur!); continue; }
    if (!cur || !ln) continue;
    const e = /^\d{1,2}\.\s+(\S.*)$/.exec(ln);
    if (e) cur.push(e[1]);
    else if (cur.length && !/^[A-Z]{2}$/.test(ln) && ln !== ln.toUpperCase() && cur[cur.length - 1].length < 400) cur[cur.length - 1] += " " + ln;
  }
  const dates = [...lines.join("\n").matchAll(/\b(\d{2})\/(\d{2})\/(\d{4})\b/g)], last = dates[dates.length - 1];
  const get = (k: string) => parts.get(k) ?? null;
  return { found: parts.has("D") && parts.size >= 4, past_jobs: get("A"), paid_work: get("B"), boards: get("C"), holdings: get("D"),
           other_interests: get("F"), declared: last ? `${last[3]}-${last[2]}-${last[1]}` : null };
}

async function meps(): Promise<Mep[]> {
  if (!mepCache || Date.now() - mepCache.at > 6 * 3600 * 1000) {
    type M = { identifier?: string; label?: string; givenName?: string; familyName?: string; "api:country-of-representation"?: string; "api:political-group"?: string };
    let rows: M[] = [];
    for (let off = 0; off < 2000; off += 500) {
      const j = await getJson<{ data?: M[] }>(`https://data.europarl.europa.eu/api/v2/meps/show-current?format=application%2Fld%2Bjson&offset=${off}&limit=500`);
      rows = rows.concat(j.data ?? []);
      if ((j.data ?? []).length < 500) break;
    }
    mepCache = { at: Date.now(), rows: rows.filter((m) => m.identifier).map((m) => {
      const name = `${m.givenName ?? ""} ${m.familyName ?? ""}`.trim() || m.label || "";
      return { id: String(m.identifier), name, country: m["api:country-of-representation"] ?? null, group: m["api:political-group"] ?? null,
               page: `https://www.europarl.europa.eu/meps/en/${m.identifier}/${slug(m.label || name)}/declarations` };
    }) };
  }
  return mepCache.rows;
}

export async function eu(name?: string): Promise<InsidersEu> {
  const all = await meps();
  if (!name) return { source: "European Parliament open data", members: all };
  const q = slug(name).replace(/_/g, " ");
  const found = all.filter((m) => q && slug(m.name).replace(/_/g, " ").includes(q)).slice(0, 8);
  let blocked: string | null = null;
  const members: Mep[] = [];
  for (const [i, m] of found.entries()) {
    if (i >= 2) { members.push({ ...m, links: [], declaration: null, error: null, not_read: true }); continue; }      // phone: read at most two
    let hit = declCache.get(m.id);
    if (!hit) {
      hit = { links: [], declaration: null, error: null };
      try {
        hit.links = declarationLinks(text(await getBytes(m.page, 2))).slice(0, 5);
        if (hit.links.length) hit.declaration = parseDeclaration(await pdfLines(await getBytes(hit.links[0].url, 2)));
        declCache.set(m.id, hit);
      } catch (e) { hit.error = blocked = `the Parliament's site did not serve the page (${(e as Error).message})`; }
    }
    members.push({ ...m, ...hit });
  }
  return { source: "European Parliament (open data API, declarations of private interests)", blocked, members,
           note: "No trade reports exist for MEPs. They declare outside work, board seats, and only holdings that could affect public policy or give significant influence, so most declare no holdings. Shown as written, in the member's language." };
}

// ---------------------------------------------------------------- one company (officials only on the phone)
export const DEFAULT_COMPANIES = ["AAPL", "MSFT", "NVDA", "MU", "GOOGL", "AMZN", "META", "AVGO", "TSLA", "AMD", "TSM", "ORCL", "NFLX", "PLTR", "INTC", "LMT"];

export async function company(symbol: string, companyName: string | null, quick = false, contact = ""): Promise<InsidersCompany> {
  ensureExec();
  const off = ticker(symbol);
  const key = (companyName || symbol).split(",")[0].replace(/ Inc\.?| Corporation/g, "").trim().toLowerCase();
  const held = ukCache?.rows ?? null;
  if (!held) void uk().catch(() => undefined);
  const { companyInsiders } = await import("./company");
  let part: Awaited<ReturnType<typeof companyInsiders>> & { insiders_pending?: boolean };
  if (quick) part = { insider_trades: [], institutions: [], funds: [], ownership: null, sources: {}, insider_source: undefined, gaps: [], insiders_pending: true };
  else try { part = await companyInsiders(off.ticker, contact); }
  catch (e) {
    part = { insider_trades: [], institutions: [], funds: [], ownership: null, sources: {}, insider_source: undefined,
             gaps: [`Company insiders and holders did not load (${(e as Error).message}).`] };
  }
  return { ticker: off.ticker, name: companyName, ...part, officials: off, uk: held && key ? held.filter((h) => h.company.toLowerCase().includes(key)) : [],
           uk_loading: !held, partial: off.partial } as InsidersCompany;
}
