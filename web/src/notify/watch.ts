// Alerts for the user's stocks, checked in the background (chart: Android runs it about every 30 minutes, only
// with a network, batched with other apps) and when the app opens. Plain TypeScript with no app imports: the same
// module is unit-tested here and bundled into the background runner (notify/runner.ts), which has no web page.
//
// Nothing slips: every report or headline seen is remembered by id (60 days). A stock's existing items are taken
// in silently the first time it is checked, so only what is new after that alerts. A source that fails is retried
// on the next run; nothing is marked as seen unless it was read. Only recent items alert (reports filed in the last
// 30 days, insider trades from the last 21 days, headlines from the last 3 days).
//
// Battery: the officials' dataset is one small "has it changed?" request per run (it changes about once a day);
// insiders and news are read for a few stocks per run, in turn; a run stops early when its time budget is used.

export type Fetched = { status: number; text: string; header(name: string): string | null };
export type Env = {
  get(url: string, headers?: Record<string, string>): Promise<Fetched>;
  kv: { get(key: string): string | null; set(key: string, value: string): void };
  notify(notes: Note[]): void;
  now(): number;                                   // ms
};
export type Note = { id: number; title: string; body: string; group?: string };
export type Kind = "official" | "insider" | "news";
export type Alert = { id: string; at: number; ticker: string; kind: Kind; title: string; body: string; url?: string };
export type Config = {
  enabled: boolean;
  tickers: string[];                               // the user's holdings and/or watchlist (as chosen in Settings)
  names: Record<string, string>;                   // ticker -> company name (for headlines that name the company)
  officials: boolean; insiders: boolean; news: boolean;
};
export type Status = {
  at: number;                                      // last run (ms), 0 = never
  ok: Partial<Record<"officials" | "insiders" | "news", number>>;    // last success per source (ms)
  err: Partial<Record<"officials" | "insiders" | "news", string>>;   // last error per source (cleared on success)
  insidersInApp: boolean;                          // the background could not open Yahoo's session: insiders are read when the app opens
  inAppAt?: number;                                // since when (the background tries again a day later)
};
type State = {
  v: 1;
  seen: Record<string, number>;                    // item id -> when first seen (ms)
  base: Record<string, number>;                    // "source:TICKER" -> when that stock's existing items were taken in
  etag?: string; sha?: string;                     // the officials' dataset version
  cursor: number;                                  // where the next run continues in the list of stocks
  session?: { cookie: string; crumb: string; at: number };
  status: Status;
  alerts: Alert[];                                 // newest first, for the app's list
};

export const DATASET = "https://raw.githubusercontent.com/kadoa-org/congress-trading-monitor/main/public/data/trades.json";
export const DATASET_VERSION = "https://api.github.com/repos/kadoa-org/congress-trading-monitor/commits?path=public/data/trades.json&per_page=1";
const Q = "https://query2.finance.yahoo.com";
const UA = { "User-Agent": "ProjectInvest-phone/1.0 (open-source portfolio app)", Accept: "application/json" };
const DAY = 86400000;
export const KEEP_SEEN = 60 * DAY, OFFICIAL_RECENT = 30 * DAY, INSIDER_RECENT = 21 * DAY, NEWS_RECENT = 3 * DAY;
export const PER_RUN = 6;                          // stocks whose insiders and news one run reads
export const BUDGET_MS = 20000;                    // a run starts no new stock after this
const SESSION_TTL = 12 * 3600000;
const MAX_ALERTS = 60, MAX_NOTES = 3;

// ---------------------------------------------------------------- state
const emptyState = (): State => ({ v: 1, seen: {}, base: {}, cursor: 0, status: { at: 0, ok: {}, err: {}, insidersInApp: false }, alerts: [] });
export function loadState(env: Env): State {
  try {
    const s = JSON.parse(env.kv.get("state") ?? "null") as State | null;
    return s && s.v === 1 ? { ...emptyState(), ...s, status: { ...emptyState().status, ...s.status } } : emptyState();
  } catch { return emptyState(); }
}
const save = (env: Env, s: State) => env.kv.set("state", JSON.stringify(s));
export function loadConfig(env: Env): Config | null {
  try { return JSON.parse(env.kv.get("config") ?? "null") as Config | null; } catch { return null; }
}
export function saveConfig(env: Env, c: Config): void {
  env.kv.set("config", JSON.stringify({ ...c, tickers: [...new Set(c.tickers.map((t) => t.toUpperCase()))].slice(0, 200) }));
}

/** A 31-bit notification id from an item id (Android notification ids are 32-bit ints). */
export function noteId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 1) || 1;
}
/** 1234567 -> "1,234,567" (the runner's engine has no Intl). */
export const thousands = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const money = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}K` : `$${Math.round(n)}`);

/**
 * The stocks whose items are new to the watch are taken in silently (their base time is set); others alert.
 * `items` are this source's current items for one stock; returns the ones to alert on and marks all as seen.
 */
function diff<T>(s: State, source: string, ticker: string, items: { id: string; when: number; item: T }[], recent: number, now: number): T[] {
  const key = `${source}:${ticker}`, first = s.base[key] == null;
  if (first) s.base[key] = now;
  const out: T[] = [];
  for (const x of items) {
    if (s.seen[x.id] != null) continue;
    s.seen[x.id] = now;
    if (!first && x.when >= now - recent) out.push(x.item);
  }
  return out;
}

// ---------------------------------------------------------------- officials (Congress and executive branch)
type Raw = { id?: string; source_id?: string; transaction_date?: string; filing_date?: string; owner?: string | null; ticker?: string | null;
  asset_name?: string; asset_type?: string | null; transaction_type?: string; amount_range_label?: string; filer_name?: string; office?: string | null; doc_url?: string };
const STOCKLIKE = new Set(["st", "stock", "op", "stock option", "ef", "etf"]);
const OWNER: Record<string, string> = { sp: "spouse", spouse: "spouse", jt: "joint", joint: "joint", dc: "dependent child", child: "dependent child" };
const who = (r: Raw) => (r.source_id === "senate_efd" ? "Sen." : r.source_id === "oge_executive" ? "" : "Rep.") + " " + (r.filer_name ?? "").replace(/\s+/g, " ").trim();

/** Officials' trades in the dataset for the watched stocks: id, the day the report was filed, and the alert. */
export function officialItems(rows: Raw[], tickers: Set<string>, now: number): Map<string, { id: string; when: number; item: Alert }[]> {
  const out = new Map<string, { id: string; when: number; item: Alert }[]>();
  for (const r of rows) {
    const t = (r.ticker ?? "").trim().toUpperCase();
    if (!tickers.has(t)) continue;
    const tx = (r.transaction_type ?? "").toLowerCase();
    const side = tx.startsWith("purchase") ? "bought" : tx.startsWith("sale") ? "sold" : null;
    const filed = Date.parse(`${(r.filing_date ?? "").slice(0, 10)}T00:00:00Z`);
    if (!side || !Number.isFinite(filed) || !STOCKLIKE.has((r.asset_type ?? "").trim().toLowerCase())) continue;
    const id = `o:${r.id ?? `${r.doc_url}|${t}|${r.transaction_date}|${tx}|${r.amount_range_label}|${r.owner}`}`;
    const owner = OWNER[(r.owner ?? "").trim().toLowerCase()];
    const item: Alert = { id, at: now, ticker: t, kind: "official", title: `${t}: ${who(r).trim()} ${side}${tx.includes("partial") ? " (part)" : ""}`,
      body: `${r.amount_range_label || "amount not given"} · traded ${(r.transaction_date ?? "").slice(0, 10)}, reported ${iso(filed)}${owner ? ` · ${owner}'s account` : ""}`,
      url: r.doc_url };
    (out.get(t) ?? out.set(t, []).get(t)!).push({ id, when: filed, item });
  }
  return out;
}

async function officials(env: Env, s: State, cfg: Config, now: number): Promise<Alert[]> {
  // Is there a new version? An ETag answer costs nothing; without one, GitHub's API names the file's last commit.
  let r: Fetched;
  if (s.etag) {
    r = await env.get(DATASET, { ...UA, "If-None-Match": s.etag });
    if (r.status === 304) return [];
  } else {
    if (s.sha) {
      const v = await env.get(DATASET_VERSION, UA);
      const sha = v.status === 200 ? (JSON.parse(v.text) as { sha?: string }[])[0]?.sha : undefined;
      if (sha && sha === s.sha) return [];
    }
    r = await env.get(DATASET, UA);
  }
  if (r.status !== 200) throw new Error(`dataset: HTTP ${r.status}`);
  const rows = JSON.parse(r.text) as Raw[];
  const etag = r.header("etag");
  if (etag) s.etag = etag;
  else {
    const v = await env.get(DATASET_VERSION, UA).catch(() => null);
    const sha = v && v.status === 200 ? (JSON.parse(v.text) as { sha?: string }[])[0]?.sha : undefined;
    if (sha) s.sha = sha;
  }
  const by = officialItems(Array.isArray(rows) ? rows : [], new Set(cfg.tickers), now);
  const out: Alert[] = [];
  // Officials are one dataset: a stock's base is the time it joined the watch, so a report filed after that alerts
  // even when the stock had no report the first time (time-based, not set-based like the per-stock sources).
  for (const t of cfg.tickers) {
    const key = `official:${t}`;
    const since = s.base[key] ?? (s.base[key] = now);
    for (const x of by.get(t) ?? []) {
      if (s.seen[x.id] != null) continue;
      s.seen[x.id] = now;
      if (x.when >= since - 2 * DAY && x.when >= now - OFFICIAL_RECENT) out.push(x.item);
    }
  }
  return out;
}

// ---------------------------------------------------------------- company insiders (Form 4, via Yahoo's list)
type YTx = { shares?: { raw?: number }; value?: { raw?: number }; transactionText?: string; filerName?: string; filerRelation?: string; startDate?: { raw?: number; fmt?: string } };
const titleCase = (x: string) => x.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
/** Open-market buys and sells only (awards, option exercises, gifts and tax withholding are pay or paperwork). */
export function sideOf(text: string): "bought" | "sold" | null {
  const t = text.toLowerCase();
  if (/\bsale\b|\bsold\b/.test(t)) return "sold";
  if (/\bpurchase\b|\bbought\b|\bbuy\b/.test(t)) return "bought";
  return null;
}
export function insiderItems(ticker: string, txs: YTx[]): { id: string; when: number; item: Alert }[] {
  const out: { id: string; when: number; item: Alert }[] = [];
  for (const x of txs) {
    const side = sideOf(x.transactionText ?? "");
    const date = x.startDate?.fmt ?? (x.startDate?.raw ? iso(x.startDate.raw * 1000) : "");
    const when = Date.parse(`${date}T00:00:00Z`);
    if (!Number.isFinite(when)) continue;
    const name = titleCase(x.filerName ?? "?"), sh = x.shares?.raw ?? 0, v = x.value?.raw ?? 0;
    // one id whichever path read it (the app title-cases names, Yahoo sends them in capitals)
    const id = `i:${ticker}|${(x.filerName ?? "").toUpperCase()}|${date}|${sh}|${(x.transactionText ?? "").slice(0, 60)}`;
    if (!side) { out.push({ id, when: -Infinity, item: null as unknown as Alert }); continue; }     // remembered, never alerts
    out.push({ id, when, item: { id, at: 0, ticker, kind: "insider",
      title: `${ticker}: ${x.filerRelation ? `${titleCase(x.filerRelation)} ` : ""}${name} ${side}${sh ? ` ${thousands(sh)} shares` : ""}`,
      body: `${v ? `${money(v)} · ` : ""}${date} · Form 4`, url: `https://finance.yahoo.com/quote/${ticker}/insider-transactions` } });
  }
  return out;
}
/** Yahoo serves insiders inside a session: a cookie from fc.yahoo.com and a crumb. Kept 12 hours. */
async function session(env: Env, s: State, now: number): Promise<{ cookie: string; crumb: string } | null> {
  if (s.session && now - s.session.at < SESSION_TTL) return s.session;
  const first = await env.get("https://fc.yahoo.com/", UA);
  const raw = first.header("set-cookie");
  const cookie = (raw ?? "").split(/,(?=\s*[A-Za-z0-9_]+=)/).map((c) => c.split(";")[0].trim()).filter((c) => c.includes("=")).join("; ");
  if (!cookie) return null;                         // this engine does not show cookies: insiders are read in the app
  const c = await env.get(`${Q}/v1/test/getcrumb`, { ...UA, Cookie: cookie });
  const crumb = c.text.trim();
  if (c.status !== 200 || !crumb || crumb.length > 40 || crumb.includes("<")) throw new Error(`insiders: Yahoo session HTTP ${c.status}`);
  s.session = { cookie, crumb, at: now };
  return s.session;
}
async function insidersOf(env: Env, s: State, ticker: string, now: number): Promise<Alert[] | null> {
  const ss = await session(env, s, now);
  if (!ss) return null;
  const r = await env.get(`${Q}/v10/finance/quoteSummary/${encodeURIComponent(ticker)}?modules=insiderTransactions&crumb=${encodeURIComponent(ss.crumb)}`,
                          { ...UA, Cookie: ss.cookie });
  if (r.status === 401 || r.status === 403) { s.session = undefined; throw new Error(`insiders: Yahoo HTTP ${r.status}`); }
  if (r.status === 404) return [];
  if (r.status !== 200) throw new Error(`insiders: Yahoo HTTP ${r.status}`);
  const j = JSON.parse(r.text) as { quoteSummary?: { result?: { insiderTransactions?: { transactions?: YTx[] } }[] } };
  return ingestInsidersInto(s, ticker, j.quoteSummary?.result?.[0]?.insiderTransactions?.transactions ?? [], now);
}
function ingestInsidersInto(s: State, ticker: string, txs: YTx[], now: number): Alert[] {
  return diff(s, "insider", ticker, insiderItems(ticker, txs), INSIDER_RECENT, now).filter(Boolean).map((a) => ({ ...a, at: now }));
}

// ---------------------------------------------------------------- major news
type YNews = { uuid?: string; title?: string; publisher?: string; link?: string; providerPublishTime?: number; relatedTickers?: string[] };
// What a holder must know: legal or regulatory action, a shock to the company, a change at the top, a deal, a cut
// forecast. Ordinary market chatter (price moves, ratings, "should you buy") does not alert.
const MAJOR: [RegExp, string][] = [
  [/\b(investigat\w*|probes?|probed|subpoena\w*|indict\w*|criminal|fraud|raid(ed)?|wiretap)\b/i, "investigation"],
  [/\b(sec|doj|ftc|fda|department of justice|justice department|european commission|eu regulators?|antitrust|regulators?)\b.{0,40}\b(charg\w*|sues?|sued|fine[sd]?|penalt\w*|block\w*|ban\w*|reject\w*|halt\w*|warn\w*|order\w*|approv\w*)\b/i, "regulator"],
  [/\b(lawsuit|sued|sues|class action|settle\w*)\b/i, "lawsuit"],
  [/\b(bankrupt\w*|chapter 11|insolven\w*|delist\w*|going concern|default(s|ed)? on)\b/i, "solvency"],
  [/\b(trading halt\w*|halts? trading|recall\w*|data breach|cyber ?attack|hack(ed|ers)?|outage)\b/i, "incident"],
  [/\b(restat\w*|accounting (irregular\w*|probe|issue\w*)|auditor resign\w*|short[- ]seller|short report)\b/i, "accounting"],
  [/\b(ceo|cfo|chief executive|chief financial officer|chair(man|woman)?|founder)\b.{0,40}\b(resign\w*|steps? down|stepping down|ousted|fired|depart\w*|to leave|retir\w*|dies|died|arrested)\b/i, "leadership"],
  [/\b(to acquire|acquisition of|agrees? to buy|merger|takeover|buyout|tender offer|hostile bid|to be acquired|bid for)\b/i, "deal"],
  [/\b(cuts?|lowers?|slash\w*|withdraws?|suspends?)\b.{0,20}\b(guidance|forecast|outlook|dividend)\b|\bprofit warning\b/i, "outlook"],
  [/\b(export (ban|curb|restriction|control)s?|sanction\w*|tariff\w*)\b/i, "trade rules"],
];
const CHATTER = /\b(should you|is it time|top \d+|\d+ (stocks|reasons)|buy now|better buy|price target|analyst|rating|upgrade|downgrade|stocks? to (buy|watch)|motley|zacks|earnings preview|what to expect|here'?s why|watch list)\b/i;
const GENERIC = new Set(["the", "inc", "corp", "corporation", "company", "co", "ltd", "limited", "plc", "group", "holdings", "holding", "class", "common", "stock",
  "shares", "trust", "fund", "etf", "international", "global", "industries", "technologies", "technology"]);
/** Why a headline about this stock matters ("investigation", "deal", ...), or null when it is ordinary news. */
export function majorWhy(title: string): string | null {
  if (!title || CHATTER.test(title)) return null;
  return MAJOR.find(([re]) => re.test(title))?.[1] ?? null;
}
/** Is the headline about this stock: tagged by Yahoo with it among a few tickers, or naming the company or ticker. */
export function about(n: YNews, ticker: string, name: string): boolean {
  const tags = (n.relatedTickers ?? []).map((t) => t.toUpperCase());
  const title = (n.title ?? "").toLowerCase();
  const base = ticker.split(/[.\-=]/)[0].toLowerCase();
  const word = name.toLowerCase().replace(/[^a-z0-9& ]+/g, " ").split(/\s+/).find((w) => w.length >= 3 && !GENERIC.has(w));
  const named = (!!word && new RegExp(`\\b${word.replace(/[^a-z0-9]/g, "")}\\b`).test(title)) || (base.length >= 3 && new RegExp(`\\b${base}\\b`).test(title));
  return named || (tags.includes(ticker.toUpperCase()) && tags.length <= 3);
}
export function newsItems(ticker: string, name: string, news: YNews[]): { id: string; when: number; item: Alert }[] {
  return news.filter((n) => n.title && n.link).map((n) => {
    const id = `n:${n.uuid ?? n.link}`;
    const why = about(n, ticker, name) ? majorWhy(n.title!) : null;
    return { id, when: why ? (n.providerPublishTime ?? 0) * 1000 : -Infinity,
      item: why ? { id, at: 0, ticker, kind: "news" as const, title: `${ticker}: ${n.title!.slice(0, 120)}`, body: `${n.publisher ?? "News"} · ${why}`, url: n.link } : null as unknown as Alert };
  });
}
async function newsOf(env: Env, s: State, ticker: string, name: string, now: number): Promise<Alert[]> {
  const q = encodeURIComponent(ticker);
  const r = await env.get(`${Q}/v1/finance/search?q=${q}&quotesCount=0&newsCount=10&listsCount=0`, UA);
  if (r.status !== 200) throw new Error(`news: Yahoo HTTP ${r.status}`);
  const j = JSON.parse(r.text) as { news?: YNews[] };
  return diff(s, "news", ticker, newsItems(ticker, name, j.news ?? []), NEWS_RECENT, now).filter(Boolean).map((a) => ({ ...a, at: now }));
}

// ---------------------------------------------------------------- one run
/** Notifications for new alerts: each on its own when there are a few, one summary when there are many. */
export function notesFor(alerts: Alert[]): Note[] {
  if (alerts.length <= MAX_NOTES) return alerts.map((a) => ({ id: noteId(a.id), title: a.title, body: a.body, group: a.ticker }));
  const by = new Map<string, number>();
  for (const a of alerts) by.set(a.ticker, (by.get(a.ticker) ?? 0) + 1);
  const what = [...by].map(([t, n]) => `${t} ${n}`).join(", ");
  return [{ id: noteId(`summary:${alerts.map((a) => a.id).join("|")}`), title: `${alerts.length} new alerts for your stocks`, body: `${what}. Open ProjectInvest to see them.` }];
}
function record(env: Env, s: State, alerts: Alert[]): void {
  if (!alerts.length) return;
  s.alerts = [...alerts, ...s.alerts].slice(0, MAX_ALERTS);
  env.notify(notesFor(alerts));
}
function prune(s: State, now: number): void {
  for (const k of Object.keys(s.seen)) if (s.seen[k] < now - KEEP_SEEN) delete s.seen[k];
}

/**
 * One check. Each source is independent: one failing does not stop the others, and the state is saved after each
 * source, so a run cut short by the system keeps what it did.
 */
export async function check(env: Env, opts: { budgetMs?: number; perRun?: number } = {}): Promise<Status & { alerts: number }> {
  const cfg = loadConfig(env), s = loadState(env), start = env.now();
  let count = 0;
  if (!cfg || !cfg.enabled || !cfg.tickers.length) return { ...s.status, alerts: 0 };
  const done = (src: "officials" | "insiders" | "news", e?: unknown) => {
    if (e === undefined) { s.status.ok[src] = env.now(); delete s.status.err[src]; }
    else s.status.err[src] = String((e as Error)?.message ?? e).slice(0, 120);
  };
  if (cfg.officials) {
    try { const a = await officials(env, s, cfg, env.now()); record(env, s, a); count += a.length; done("officials"); }
    catch (e) { done("officials", e); }
    save(env, s);
  }
  if (cfg.insiders || cfg.news) {
    const n = cfg.tickers.length, per = Math.min(n, opts.perRun ?? PER_RUN);
    let insidersOk = true, newsOk = true;
    for (let k = 0; k < per; k++) {
      if (env.now() - start > (opts.budgetMs ?? BUDGET_MS)) break;     // the next run continues from here
      const t = cfg.tickers[s.cursor % n];             // the cursor moves one stock per step
      const retry = s.status.insidersInApp && env.now() - (s.status.inAppAt ?? 0) > DAY;
      if (cfg.insiders && (!s.status.insidersInApp || retry)) {
        try {
          const a = await insidersOf(env, s, t, env.now());
          if (a === null) { if (!s.status.insidersInApp || retry) s.status.inAppAt = env.now(); s.status.insidersInApp = true; }
          else { s.status.insidersInApp = false; record(env, s, a); count += a.length; }
        } catch (e) { insidersOk = false; done("insiders", e); }
      }
      if (cfg.news) {
        try { const a = await newsOf(env, s, t, cfg.names[t] ?? t, env.now()); record(env, s, a); count += a.length; }
        catch (e) { newsOk = false; done("news", e); }
      }
      s.cursor = (s.cursor + 1) % n;
      save(env, s);
    }
    if (cfg.insiders && insidersOk && !s.status.insidersInApp) done("insiders");
    if (cfg.news && newsOk) done("news");
  }
  prune(s, env.now());
  s.status.at = env.now();
  save(env, s);
  return { ...s.status, alerts: count };
}

/** Insiders read by the app itself (when the background cannot open Yahoo's session): same rules, same memory. */
export function ingestInsiders(env: Env, ticker: string, txs: YTx[]): number {
  const cfg = loadConfig(env);
  if (!cfg?.enabled || !cfg.insiders || !cfg.tickers.includes(ticker.toUpperCase())) return 0;
  const s = loadState(env), now = env.now();
  const a = ingestInsidersInto(s, ticker.toUpperCase(), txs, now);
  record(env, s, a);
  s.status.ok.insiders = now;
  delete s.status.err.insiders;
  save(env, s);
  return a.length;
}
export const alertsOf = (env: Env) => loadState(env).alerts;
