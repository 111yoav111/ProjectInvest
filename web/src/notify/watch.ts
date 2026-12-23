// Alerts for the user's stocks, checked in the background (Android runs it about every 30 minutes, only with a
// network, batched with other apps). Plain TypeScript with no app imports: the same module is unit-tested here and
// bundled into the background runner (notify/runner.ts), which has no web page.
//
// Nothing slips, nothing twice: every item that can still alert is remembered by id. A stock's items are taken in
// silently the first time a source looks at it, except those dated after the day the stock joined the watch. A
// source that fails is retried on the next run; nothing is marked as seen unless it was read. Only recent items
// alert (reports filed in the last 30 days, insider trades from the last 21 days, headlines from the last 3 days), and
// an item already outside its window is never stored (it can never alert).
// Two writers share the memory: a background check and the app handing over insiders it read (`ingest`). A check
// holds a short lease (one check at a time), and every save re-reads the memory and merges into it, so neither loses
// the other's work, and an item another writer already took in is not notified again. The memory is saved before
// the notifications are shown, so a run cut short never shows an item twice.
//
// Battery: the officials' dataset costs one small "which version?" request per run (it changes about once a day)
// and is downloaded only when it changed; news is one request per stock for 8 stocks per run, in turn; a run starts
// no new stock once its time budget is used. Company insiders need Yahoo's session (cookies), which the background
// engine cannot see, so the app reads them when it opens.

import { checkMarket, isUs, loadMarket, loadMarketConfig, parseRss, type Officials } from "./market";

export type Fetched = { status: number; text: string };            // status -1: the engine's answer for HTTP >= 400
export type Env = {
  get(url: string, headers?: Record<string, string>): Promise<Fetched>;
  kv: { get(key: string): string | null; set(key: string, value: string): void };
  notify(notes: Note[]): void;
  now(): number;                                   // ms
};
export type Note = { id: number; title: string; body: string };
export type Kind = "official" | "insider" | "news" | "level";
export type Alert = { id: string; at: number; ticker: string; kind: Kind; title: string; body: string; url?: string;
  topic?: string;                                  // news: why it matters ("leadership", "lawsuit", ...)
  pub?: number;                                    // news: when it was published (ms)
  silent?: boolean; note?: string };               // listed, not pushed: "Found late" or "More on this story"
export type Level = { t: string; below: number | null; above: number | null };
export type Config = {
  enabled: boolean;
  tickers: string[];                               // the user's holdings and/or watchlist (as chosen in Settings)
  names: Record<string, string>;                   // ticker -> company name (for headlines that name the company)
  officials: boolean; insiders: boolean; news: boolean;
  // quiet hours, for every notification (your stocks and the whole market): what comes in then waits for the morning
  quiet?: [number, number] | null;                 // local hours [from, until), null = off
  tz?: number;                                     // the phone's minutes east of UTC when saved (the app re-sends it)
  tzNext?: { at: number; tz: number };             // the next daylight-saving change: from `at` on, `tz` is this
  levels?: Level[];                                // the price levels set in the app
  hide?: boolean;                                  // lock screen: the alert's text hidden until unlocked (default on)
};
/** Android's channel for an alert: the private one hides its text on a secure lock screen ("Contents hidden") whatever
 *  the phone's own setting; Android only honours that for a channel made private when it was created (AlertClock.java). */
export const channelFor = (cfg: Config | null): string => (cfg?.hide === false ? "pi-alerts" : "pi-alerts-private");
export type Source = "officials" | "insiders" | "news" | "market" | "levels";
export type Status = {
  at: number;                                      // last background check (ms), 0 = never
  ok: Partial<Record<Source, number>>;             // last time each source actually read something (ms)
  err: Partial<Record<Source, string>>;            // last error per source (cleared when it reads again)
};
export type State = {
  v: 2;
  seen: Record<string, number>;                    // item id -> when first seen (ms)
  joined: Record<string, number>;                  // TICKER -> when it joined the watch
  base: Record<string, number>;                    // "source:TICKER" -> when that source first looked at it
  sha?: string;                                    // the officials' dataset version last read
  verAt?: number;                                  // when GitHub last said which version is current
  dlAt?: number;                                   // the last dataset download (ms)
  newsCursor: number;                              // where the next run continues in the list of stocks (news)
  rssCursor?: number;                              // ... and in the groups of the quick headline feed
  status: Status;
  alerts: Alert[];                                 // newest first, for the app's list
};
export type CheckResult = Status & { alerts: number; busy?: boolean };

const REPO = "kadoa-org/congress-trading-monitor", FILE = "public/data/trades.json";
export const DATASET = `https://raw.githubusercontent.com/${REPO}/main/${FILE}`;
export const datasetAt = (sha: string) => `https://raw.githubusercontent.com/${REPO}/${sha}/${FILE}`;
export const DATASET_VERSION = `https://api.github.com/repos/${REPO}/commits?path=${FILE}&per_page=1`;
const Q = "https://query2.finance.yahoo.com";
const UA = { "User-Agent": "ProjectInvest-phone/1.0 (open-source portfolio app)", Accept: "application/json" };
export const DAY = 86400000;
const HOUR = 3600000;
export const KEEP_SEEN = 60 * DAY, OFFICIAL_RECENT = 30 * DAY, INSIDER_RECENT = 21 * DAY, NEWS_RECENT = 3 * DAY;
export const OFFICIAL_GRACE = 4 * DAY;             // the dataset lists a report about 3 days after it was filed
export const NEWS_PER_RUN = 4;                     // stocks whose fuller news one run also reads, in turn (one small request each)
export const BUDGET_MS = 20000;                    // a run starts no new stock after this
export const RUN_MS = 28000;
export const MIN_GAP_MS = 8 * 60000;               // scheduled checks closer than this to the last one are skipped                       // the whole run (my stocks, then the market) starts nothing new after this
export const LEASE_MS = 2 * 60000;                 // a check younger than this is still running: another one skips
export const MAIN_EVERY = 12 * HOUR;               // without GitHub's version answer, the dataset is downloaded this often
const MAX_ALERTS = 150;                         // the Alerts tab lists these (with the whole market's)

// ---------------------------------------------------------------- state
const emptyState = (): State => ({ v: 2, seen: {}, joined: {}, base: {}, newsCursor: 0, status: { at: 0, ok: {}, err: {} }, alerts: [] });
export function loadState(env: Env): State {
  try {
    const s = JSON.parse(env.kv.get("state") ?? "null") as State | null;
    if (!s || s.v !== 2) return emptyState();
    return { ...emptyState(), ...s, status: { at: s.status?.at ?? 0, ok: { ...s.status?.ok }, err: { ...s.status?.err } } };
  } catch { return emptyState(); }
}
export function loadConfig(env: Env): Config | null {
  try { return hereNow(env, JSON.parse(env.kv.get("config") ?? "null") as Config | null); } catch { return null; }
}
/** The phone's own time zone now, written by the alarm (AlertClock.java): after a flight the app's `tz` is the old one. */
export function hereNow<T extends { tz?: number; tzNext?: { at: number; tz: number } }>(env: Env, c: T | null): T | null {
  const z = env.kv.get("tzNow");
  return c && z != null && z !== "" && Number.isFinite(Number(z)) ? { ...c, tz: Number(z), tzNext: undefined } : c;
}
const up = (t: string) => t.trim().toUpperCase();
/** Saves what to watch. Stocks no longer watched are forgotten; turned off, the next look is a fresh silent one. */
export function saveConfig(env: Env, c: Config): void {
  const names: Record<string, string> = {};
  for (const [k, v] of Object.entries(c.names ?? {})) names[up(k)] = v;
  const cfg: Config = { ...c, names, tickers: [...new Set((c.tickers ?? []).map(up).filter(Boolean))].slice(0, 200) };
  env.kv.set("config", JSON.stringify(cfg));
  if (!cfg.enabled && !loadMarketConfig(env)?.on) clearOutbox(env);   // turned off: nothing queued shows up weeks later
  const s = loadState(env);
  tidy(s, cfg, env.now());
  env.kv.set("state", JSON.stringify(s));
}
/** The memory for this config: when each stock joined, no first looks kept for stocks not watched (or when off). */
function tidy(s: State, cfg: Config | null, now: number): void {
  if (!cfg?.enabled) { s.joined = {}; s.base = {}; return; }
  const on = new Set(cfg.tickers);
  for (const t of Object.keys(s.joined)) if (!on.has(t)) delete s.joined[t];
  for (const k of Object.keys(s.base)) if (!on.has(k.slice(k.indexOf(":") + 1))) delete s.base[k];
  for (const t of cfg.tickers) s.joined[t] ??= now;
  for (const k of Object.keys(s.seen)) if (s.seen[k] < now - KEEP_SEEN) delete s.seen[k];
}
const minMerge = (a: Record<string, number>, b: Record<string, number>) => {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = out[k] == null ? v : Math.min(out[k], v);
  return out;
};
/** The list, at most MAX_ALERTS: when full, repeated headlines go first, then headlines, then the oldest filings
 *  (an officials' report or a Form 4 is what a busy news day must not push out). */
function keepList(xs: Alert[]): Alert[] {
  if (xs.length <= MAX_ALERTS) return xs;
  const cost = (a: Alert) => (a.kind !== "news" ? 2 : a.silent ? 0 : 1);
  const drop = new Set(xs.map((a, i) => [a, i] as const).sort((x, y) => cost(x[0]) - cost(y[0]) || y[1] - x[1]).slice(0, xs.length - MAX_ALERTS).map(([a]) => a));
  return xs.filter((a) => !drop.has(a));
}
const OWNS: Record<"check" | "ingest", Source[]> = { check: ["officials", "news", "market", "levels"], ingest: ["insiders"] };
/** The memory as saved now (`fresh`) with this writer's work merged in: see the top of this file. */
export function merge(fresh: State, mine: State, who: "check" | "ingest"): State {
  const byId = new Map<string, Alert>();
  for (const a of [...mine.alerts, ...fresh.alerts]) if (!byId.has(a.id)) byId.set(a.id, a);
  const out: State = { ...fresh, seen: minMerge(fresh.seen, mine.seen), joined: minMerge(fresh.joined, mine.joined), base: minMerge(fresh.base, mine.base),
    alerts: keepList([...byId.values()].sort((a, b) => b.at - a.at)),
    status: { at: fresh.status.at, ok: { ...fresh.status.ok }, err: { ...fresh.status.err } } };
  for (const src of OWNS[who]) {
    if (mine.status.ok[src] != null) out.status.ok[src] = mine.status.ok[src]; else delete out.status.ok[src];
    if (mine.status.err[src] != null) out.status.err[src] = mine.status.err[src]; else delete out.status.err[src];
  }
  if (who === "check") { out.sha = mine.sha; out.verAt = mine.verAt; out.dlAt = mine.dlAt; out.newsCursor = mine.newsCursor; out.rssCursor = mine.rssCursor; out.status.at = mine.status.at; }
  return out;
}
/**
 * Saves this writer's work merged into the memory, then shows the notifications for `found`, minus any item another
 * writer took in meanwhile (and none when alerts were turned off meanwhile). Returns what was notified.
 */
function commit(env: Env, s: State, found: Alert[], who: "check" | "ingest"): Alert[] {
  const fresh = loadState(env), cfg = loadConfig(env), now = env.now();
  const keep = cfg?.enabled ? found.filter((a) => fresh.seen[a.id] == null && (cfg.tickers.includes(a.ticker) || a.kind === "level")) : [];
  quietNews(keep, fresh.alerts, cfg?.names ?? {}, now);
  const merged = merge(fresh, { ...s, alerts: [...keep, ...s.alerts] }, who);
  tidy(merged, cfg, now);
  env.kv.set("state", JSON.stringify(merged));
  Object.assign(s, merged);                        // this writer goes on from the merged memory
  queueNotes(env, keep.filter((a) => !a.silent).map((a) => ({ id: noteId(a.id), title: a.title, body: a.body })));   // shown once the check ends
  return keep;
}

// ---------------------------------------------------------------- news: breaking, and once per story
export const FRESH_MS = 2 * 3600000;               // a headline is pushed only while it is news: published at most this long ago
export const STORY_MS = 24 * 3600000;              // the same story within this long is listed, not pushed again
const STOP = new Set(["the", "and", "for", "with", "from", "after", "over", "into", "its", "his", "her", "their", "says", "said", "amid", "about",
  "stock", "stocks", "shares", "share", "inc", "corp", "corporation", "company", "new", "news", "report", "reports", "update", "live", "today"]);
/** The words that make a headline's story: no ticker, no company name, no filler. */
export function storyWords(title: string, ticker: string, name = ""): Set<string> {
  const skip = new Set([ticker.toLowerCase(), ...name.toLowerCase().split(/[^a-z0-9]+/)]);
  const body = title.startsWith(`${ticker}: `) ? title.slice(ticker.length + 2) : title;
  return new Set(body.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w) && !skip.has(w)));
}
/** Two headlines on one story: mostly the same words ("Nvidia reinstates Jensen Huang as CEO" / "Jensen Huang is back as Nvidia CEO"). */
export function sameStory(a: string, b: string, ticker: string, name = ""): boolean {
  const x = storyWords(a, ticker, name), y = storyWords(b, ticker, name);
  if (!x.size || !y.size) return false;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both) >= 0.25 || both >= 3;
}
// One event reaches the news under several words: a China antitrust case is a "probe", a "regulator" action and a
// "fine". Repeats are judged by these groups, not by the exact topic.
const GROUP: Record<string, string> = { investigation: "legal", regulator: "legal", legal: "legal", lawsuit: "legal",
  solvency: "trouble", delisting: "trouble", accounting: "trouble", incident: "trouble", outlook: "trouble", management: "leadership" };
export const topicGroup = (topic: string | undefined) => GROUP[topic ?? ""] ?? topic ?? "other";
export const NEWS_PUSH_PER_DAY = 2;                // headline notifications per stock in 24 hours (filings are not counted)
/**
 * New headlines that are not breaking news any more are listed but not pushed: one published more than 2 hours ago
 * ("Found late": the app learned of it late); one more headline on a story already told about this stock in the
 * last 24 hours (the same kind of news, mostly the same words: "More on this story"); and past 2 headline notifications for one
 * stock in 24 hours ("Many headlines today"). They are all in the list, folded under the first.
 */
export function quietNews(found: Alert[], earlier: Alert[], names: Record<string, string>, now: number): void {
  const told: Alert[] = [];
  const pushed = (x: Alert) => x.kind === "news" && !x.silent && now - (x.pub ?? x.at) < STORY_MS;
  for (const a of found) {
    if (a.kind !== "news") continue;
    if (a.pub && now - a.pub > FRESH_MS) { a.silent = true; a.note = "Found late"; continue; }
    const recent = [...told, ...earlier].filter((b) => b.ticker === a.ticker && pushed(b));
    if (recent.some((b) => topicGroup(b.topic) === topicGroup(a.topic) && sameStory(a.title, b.title, a.ticker, names[a.ticker]))) { a.silent = true; a.note = "More on this story"; }
    else if (recent.length >= NEWS_PUSH_PER_DAY) { a.silent = true; a.note = "Many headlines today"; }
    else told.push(a);
  }
}

// ---------------------------------------------------------------- the outbox: one notification per check, not a burst
// Every step of a check (officials, each group of news, the whole market) queues what it found here, saved with its
// memory; when the check ends, one notification is shown: the item itself when there is one (a tap opens its story),
// or the first one and "+N more" (a tap opens the Alerts page). A check cut short leaves the outbox for the next one.
type Queued = Note & { at?: number; held?: boolean };
const STALE_MS = 6 * 3600000;                      // a notification never shows up hours after its news
const HELD_MS = 36 * 3600000;                      // except what waited for quiet hours to end: told that morning
/** Inside quiet hours (the phone's local time; `tz`/`tzNext` as sent by the app)? */
export function inQuiet(now: number, cfg: { quiet?: [number, number] | null; tz?: number; tzNext?: { at: number; tz: number } } | null): boolean {
  if (!cfg?.quiet) return false;
  const tz = cfg.tzNext && now >= cfg.tzNext.at ? cfg.tzNext.tz : (cfg.tz ?? 0);
  const h = new Date(now + tz * 60000).getUTCHours(), [a, b] = cfg.quiet;
  return a === b ? false : a < b ? h >= a && h < b : h >= a || h < b;
}
const loadOutbox = (env: Env): Queued[] => { try { return JSON.parse(env.kv.get("outbox") ?? "[]") as Queued[]; } catch { return []; } };
export function queueNotes(env: Env, notes: Note[]): void {
  if (!notes.length) return;
  const q = loadOutbox(env), at = env.now(), held = inQuiet(at, loadConfig(env));
  for (const n of notes) if (!q.some((x) => x.id === n.id)) q.push({ ...n, at, ...(held ? { held } : {}) });
  env.kv.set("outbox", JSON.stringify(q.slice(-50)));
}
export const clearOutbox = (env: Env) => env.kv.set("outbox", "[]");
export function flushNotes(env: Env): Note | null {
  const now = env.now();
  if (inQuiet(now, loadConfig(env))) {             // quiet hours: the outbox waits; the first check after them tells it
    const q = loadOutbox(env);                     // (and what was queued just before they began is kept for it too)
    if (q.some((x) => !x.held)) env.kv.set("outbox", JSON.stringify(q.map((x) => ({ ...x, held: true }))));
    return null;
  }
  const q = loadOutbox(env).filter((x) => !x.at || now - x.at < (x.held ? HELD_MS : STALE_MS)).map(({ at: _at, held: _h, ...n }) => n as Note);
  if (!q.length) { if (env.kv.get("outbox") && env.kv.get("outbox") !== "[]") clearOutbox(env); return null; }
  const more = q.length - 1;
  // a batch replaces the day's earlier batch in the notification shade instead of piling up under it
  const note: Note = !more ? q[0] : { id: noteId(`batch:${new Date(now).toDateString()}`), title: `${q[0].title} · +${more} more`,
    body: `${q.slice(1, 4).map((x) => x.title).join(" · ")}${more > 3 ? ` · and ${more - 3} more` : ""}. Open ProjectInvest to see them all.` };
  clearOutbox(env);                                // emptied first: shown at most once
  env.notify([note]);
  return note;
}

/** A 31-bit notification id from an item id (Android notification ids are 32-bit ints). */
export function noteId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 1) || 1;
}
/** 1234567 -> "1,234,567" (the runner's engine has no Intl). */
export const thousands = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
export const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const dayStart = (ms: number) => Math.floor(ms / DAY) * DAY;
export const money = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}K` : `$${Math.round(n)}`);
const httpErr = (what: string, status: number) => new Error(`${what}: ${status < 0 ? "the server refused (HTTP 4xx/5xx)" : `HTTP ${status}`}`);
const msg = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 120);

type Item = { id: string; when: number; item: Alert };
/**
 * One source's current items for one stock -> the ones to alert on (each item still in its window is marked seen).
 * The first look takes items in silently, except those dated after the stock joined the watch (`exact`: after the
 * moment; otherwise after that day). Later looks alert on every new item; with `grace` (officials) only on reports
 * filed at most that long before the first look (or after the stock joined).
 */
function diff(s: State, source: string, ticker: string, items: Item[], recent: number, now: number, exact = false, grace?: number): Alert[] {
  const key = `${source}:${ticker}`, first = s.base[key] == null;
  if (first) s.base[key] = now;
  const joined = s.joined[ticker] ?? now, after = exact ? joined : dayStart(joined) + DAY;
  const since = first ? after : grace == null ? -Infinity : Math.min(after, s.base[key] - grace);
  const out: Alert[] = [];
  for (const x of items) {
    if (x.when < now - recent || s.seen[x.id] != null) continue;       // out of its window: never stored, never alerts
    s.seen[x.id] = now;
    if (x.when >= since) out.push({ ...x.item, at: now });
  }
  return out;
}

// ---------------------------------------------------------------- officials (Congress and executive branch)
export type Raw = { id?: string; source_id?: string; transaction_date?: string; filing_date?: string; owner?: string | null; ticker?: string | null;
  asset_name?: string | null; asset_type?: string | null; transaction_type?: string; amount_range_label?: string; filer_name?: string; office?: string | null; doc_url?: string };
const STOCKLIKE = new Set(["st", "stock", "op", "stock option", "ef", "etf"]);
const NOT_STOCK = /\b(linked to|note|notes|bond|bonds|perpetual|hybrid|treasury)\b/i;
export const OWNER: Record<string, string> = { sp: "spouse's account", spouse: "spouse's account", jt: "joint account", joint: "joint account",
  dc: "dependent child's account", child: "dependent child's account" };
/** "BRK.B", "BRK/B" and "BRK-B" are one stock. */
export const normTicker = (t: string) => t.trim().toUpperCase().replace(/[./]/g, "-");
export function who(r: Raw): string {
  const name = (r.filer_name ?? "").replace(/\s+/g, " ").trim();
  if (r.source_id === "senate_efd") return `Sen. ${name}`;
  if (r.source_id === "house_clerk") return `Rep. ${name}`;
  const office = (r.office ?? "").replace(/\s+/g, " ").trim();
  return office ? `${name} (${office})` : name;
}
/** A stock (or option, ETF) trade? Rows without a type count unless the asset reads like a note or a bond. */
export function stockLike(r: Raw): boolean {
  const t = (r.asset_type ?? "").trim().toLowerCase();
  return t ? STOCKLIKE.has(t) : !NOT_STOCK.test(r.asset_name ?? "");
}

/** Officials' trades in the dataset for the watched stocks (matched by normalized ticker): id, filing day, alert. */
export function officialItems(rows: Raw[], watched: string[], now: number): Map<string, Item[]> {
  const of = new Map(watched.map((t) => [normTicker(t), t]));
  const out = new Map<string, Item[]>();
  for (const r of rows) {
    const t = of.get(normTicker(r.ticker ?? ""));
    if (!t) continue;
    const tx = (r.transaction_type ?? "").toLowerCase();
    const side = tx.startsWith("purchase") ? "bought" : tx.startsWith("sale") ? "sold" : null;
    const filed = Date.parse(`${(r.filing_date ?? "").slice(0, 10)}T00:00:00Z`);
    if (!side || !Number.isFinite(filed) || !stockLike(r)) continue;
    const id = `o:${r.id ?? `${r.doc_url}|${normTicker(r.ticker ?? "")}|${r.transaction_date}|${tx}|${r.amount_range_label}|${r.owner}`}`;
    const owner = OWNER[(r.owner ?? "").trim().toLowerCase()];
    const item: Alert = { id, at: now, ticker: t, kind: "official", title: `${t}: ${who(r)} ${side}${tx.includes("partial") ? " (part)" : ""}`,
      body: `${r.amount_range_label || "amount not given"} · traded ${(r.transaction_date ?? "").slice(0, 10)}, reported ${iso(filed)}${owner ? ` · ${owner}` : ""}`,
      url: r.doc_url };
    (out.get(t) ?? out.set(t, []).get(t)!).push({ id, when: filed, item });
  }
  return out;
}

/** The dataset's version from GitHub's API (a few KB), or null when it did not answer. */
async function version(env: Env): Promise<string | null> {
  try {
    const v = await env.get(DATASET_VERSION, UA);
    if (v.status !== 200) return null;
    const sha = (JSON.parse(v.text) as { sha?: string }[])[0]?.sha;
    return typeof sha === "string" && /^[0-9a-f]{40}$/.test(sha) ? sha : null;
  } catch { return null; }
}
export const VERSION_EVERY = 2 * HOUR;             // the dataset changes about once a day: asked at most this often
async function officials(env: Env, s: State, cfg: Config, now: number, run: Officials, ask = false): Promise<Alert[]> {
  if (!ask && s.sha && s.verAt && now - s.verAt < VERSION_EVERY) { run.sha = s.sha; return []; }
  const sha = await version(env);
  run.sha = sha;
  if (sha) s.verAt = now;
  if (sha && sha === s.sha) return [];                                 // unchanged: nothing to download
  if (!sha && s.dlAt && now - s.dlAt < MAIN_EVERY) throw new Error("GitHub did not say if the dataset changed; it is read again within 12 hours");
  const r = await env.get(sha ? datasetAt(sha) : DATASET, UA);           // by commit: exactly the version just named
  if (r.status !== 200) throw httpErr("dataset", r.status);
  const rows = JSON.parse(r.text) as Raw[];
  if (!Array.isArray(rows)) throw new Error("dataset: not a list");
  run.rows = rows;                                                      // the whole-market part reads the same download
  s.dlAt = now;
  if (sha) s.sha = sha;                                                 // only once it was read
  const by = officialItems(rows, cfg.tickers, now);
  return cfg.tickers.flatMap((t) => diff(s, "official", t, by.get(t) ?? [], OFFICIAL_RECENT, now, false, OFFICIAL_GRACE));
}

// ---------------------------------------------------------------- company insiders (Form 4, read by the app)
export type YTx = { shares?: { raw?: number }; value?: { raw?: number }; transactionText?: string; filerName?: string; filerRelation?: string;
  startDate?: { raw?: number; fmt?: string } };
/** The app's insider rows (local/insiders) in the fields Yahoo sends, so the background's rules and memory apply unchanged. */
export function toYTx(rows: { kind: string; name: string; role?: string | null; text?: string | null; date: string; shares?: number | null; value?: number | null }[]): YTx[] {
  return rows.filter((x) => x.kind === "buy" || x.kind === "sell").map((x) => ({ filerName: x.name, filerRelation: x.role ?? undefined,
    transactionText: x.text ?? (x.kind === "buy" ? "Purchase" : "Sale"),     // SEC rows have no text: the kind says it
    startDate: { fmt: x.date }, shares: { raw: x.shares ?? 0 }, value: { raw: x.value ?? 0 } }));
}
export const titleCase = (x: string) => x.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
/** Open-market buys and sells only (awards, option exercises, gifts and tax withholding are pay or paperwork). */
export function sideOf(text: string): "bought" | "sold" | null {
  const t = text.toLowerCase();
  if (/\bsale\b|\bsold\b/.test(t)) return "sold";
  if (/\bpurchase\b|\bbought\b|\bbuy\b/.test(t)) return "bought";
  return null;
}
const role = (r: string) => (/beneficial owner|10%/i.test(r) ? "10% owner" : titleCase(r));
export function insiderItems(ticker: string, txs: YTx[]): Item[] {
  const out: Item[] = [];
  for (const x of txs) {
    const side = sideOf(x.transactionText ?? "");
    const date = x.startDate?.fmt ?? (x.startDate?.raw ? iso(x.startDate.raw * 1000) : "");
    const when = Date.parse(`${date}T00:00:00Z`);
    if (!side || !Number.isFinite(when)) continue;                      // pay or paperwork never alerts: not stored
    const name = titleCase(x.filerName ?? "?"), sh = x.shares?.raw ?? 0, v = x.value?.raw ?? 0;
    // one id whichever way the name was written (the app title-cases names, Yahoo sends capitals)
    const id = `i:${ticker}|${(x.filerName ?? "").toUpperCase()}|${date}|${sh}|${(x.transactionText ?? "").slice(0, 60)}`;
    out.push({ id, when, item: { id, at: 0, ticker, kind: "insider",
      title: `${ticker}: ${x.filerRelation ? `${role(x.filerRelation)} ` : ""}${name} ${side}${sh ? ` ${thousands(sh)} shares` : ""}`,
      body: `${v ? `${money(v)} · ` : ""}${date} · Form 4`,
      url: `https://finance.yahoo.com/quote/${ticker}/insider-transactions` } });
  }
  return out;
}

/** Insiders read by the app (the background engine cannot open Yahoo's session): same rules, same memory. */
export function ingestInsiders(env: Env, ticker: string, txs: YTx[]): number {
  const cfg = loadConfig(env), t = up(ticker);
  if (!cfg?.enabled || !cfg.insiders || !cfg.tickers.includes(t)) return 0;
  const s = loadState(env), now = env.now();
  tidy(s, cfg, now);
  const found = diff(s, "insider", t, insiderItems(t, txs), INSIDER_RECENT, now);
  s.status.ok.insiders = now;
  delete s.status.err.insiders;
  return commit(env, s, found, "ingest").length;    // queued: the app asks for one notification once it read all its stocks
}

/** The app could read none of its stocks' insiders this time: Settings says so instead of an old "last read". */
export function insidersFailed(env: Env, error: string): boolean {
  const cfg = loadConfig(env);
  if (!cfg?.enabled || !cfg.insiders) return false;
  const s = loadState(env);
  s.status.err.insiders = error.slice(0, 200) || "could not be read";
  commit(env, s, [], "ingest");
  return true;
}

// ---------------------------------------------------------------- major news
type YNews = { uuid?: string; title?: string; publisher?: string; link?: string; providerPublishTime?: number; relatedTickers?: string[] };
// What a holder must know: legal or regulatory action, a shock to the company, a change at the top, a deal, a cut
// forecast. Ordinary market chatter (price moves, ratings, "should you buy") does not alert.
const MAJOR: [RegExp, string][] = [
  [/\b(investigat\w*|probes?|probed|subpoena\w*|indict\w*|criminal|fraud|raid(ed)?|wiretap)\b/i, "investigation"],
  [/\b(sec|doj|ftc|fda|department of justice|justice department|european commission|eu regulators?|antitrust|regulators?)\b.{0,40}\b(charg\w*|sues?|sued|fine[sd]?|penalt\w*|block\w*|ban\w*|reject\w*|halt\w*|warn\w*|order\w*|approv\w*)\b/i, "regulator"],
  [/\b(fined|fines|faces? (a )?(record |big |huge )?fines?|antitrust (case|suit|lawsuit|trial)|loses? (\w+ ){0,3}(case|lawsuit|suit|appeal|trial)|verdict)\b/i, "legal"],
  [/\b(class[- ]action|sued by (the )?(sec|doj|ftc|justice department|department of justice|states?|\w+ attorneys? general)|(states?|attorneys? general)\b.{0,20}\bsue[sd]?)\b|\$\s?\d[\d.,]*\s?(million|billion|bn|[mb])\b.{0,30}\bsettle\w*|\bsettle\w*\b.{0,30}\$\s?\d[\d.,]*\s?(million|billion|bn|[mb])\b/i, "lawsuit"],
  [/\b(bankrupt\w*|chapter 11|insolven\w*|delist\w*|going concern|default(s|ed)? on)\b/i, "solvency"],
  [/\b(trading halt\w*|halts? trading|recalls?|recalled|data breach|cyber ?attack|hacked|outage)\b/i, "incident"],
  [/\b(restat\w*|accounting (irregular\w*|probe|issue\w*)|auditor (resign\w*|quits?)|short[- ]seller|short report)\b/i, "accounting"],
  // a change at the top, either way: leaving (resigns, ousted, dies) or coming (named, appointed, reinstated, back as)
  [/\b(ceo|cfo|chief executive|chief financial officer|chair(man|woman|person)?|founder)\b.{0,40}\b(resign\w*|steps? down|stepping down|ousted|fired|depart\w*|to leave|leaves|leaving|exits?|quits?|retir\w*|dies|died|arrested|placed on leave|suspended|reinstated|replaced|succession)\b|\b(names?|named|appoints?|appointed|picks?|picked|taps?|tapped|hires?|hired|reinstates?|reinstated|brings? back|brought back|promotes?|promoted|elects?|elected|ousts?|replaces?|fires?)\b.{0,40}\b(ceo|chief executive|cfo|chief financial officer|chair(man|woman|person)?)\b|\b(is back|comes? back|came back|returns?|returning) as\b.{0,30}\b(ceo|chief executive|cfo|chair(man|woman|person)?)\b|\bnew (ceo|chief executive|cfo)\b|\b(ceo|chief executive)\b.{0,12}\b(search|exit|departure|shake-?up|ouster)\b/i, "leadership"],
  [/\b(to acquire(?! (a |an )?(\w+ )?(stake|interest|shares))|acquisition of|agrees? to buy|merger (with|agreement)|merge with|to merge|takeover|buyout|tender offer|hostile bid|to be acquired|bid for)\b/i, "deal"],
  [/\b(cuts?|lowers?|slash\w*|withdraws?|suspends?)\b.{0,20}\b(guidance|forecast|outlook|dividend)\b|\bprofit warning\b|\bwarns?\b.{0,30}\b(sales|revenue|profits?|earnings)\b.{0,20}\b(declin\w*|drop\w*|fall\w*|slump\w*|plunge\w*)|\bwarns?\b.{0,30}\b(declin\w*|falling|lower|weak\w*)\b.{0,15}\b(sales|revenue|profits?|earnings)\b/i, "outlook"],
  // trade rules: something done (banned, blocked, tightened, imposed), not the daily talk about tariffs and China
  [/\b(bans?|banned|blocks?|blocked|restricts?|restricted|curbs?|curbed|tightens?|tightened|imposes?|imposed|slaps?|halts?|halted|revokes?|revoked|adds?|added)\b.{0,50}\b(exports?|chips? sales|sales to|sanctions?|tariffs?|entity list|licen[cs]es?)\b|\b(sanctions?|tariffs?|export (bans?|curbs?|restrictions?|controls?))\b.{0,15}\b(imposed|announced|tightened|expanded|hit|on)\b|\bentity list\b/i, "trade rules"],
];
const CHATTER = /\b(should you|is it time|top \d+|\d+ (\w+ ){0,2}(stocks|reasons)|buy now|better buy|price targets?|analysts?|ratings?|upgrades?|downgrades?|stocks? to (buy|watch)|motley|zacks|earnings preview|what to expect|here'?s why|watch list)\b/i;
// Law firms' "investor alert" press releases: ads looking for clients, dozens a day for any stock that fell
const LAW_ADS = /\b(shareholders?|investors?|stockholders?) (alert|notice|reminder)\b|\blaw (firm|offices?)\b|\b(llp|p\.?c\.?) (announces|reminds|investigates|files)\b|\breminds\b.{0,40}\b(investors|shareholders)\b|\blead plaintiff\b|\b(filing|class action) deadline\b|\bdeadline (alert|reminder|approaching)\b|\b(investors?|shareholders?)\b.{0,30}\b(who lost|lost money|with losses|encouraged|urged|opportunity to lead)\b|\blost money\b|\b(contact|secure) (the )?(firm|counsel)\b|\b(llp|p\.?c\.?|law|& associates)\b.{0,30}\b(encourages|urges|notifies|alerts)\b|\b(kuehn|robbins llp|rigrodsky|lowey dannenberg|scott\+scott|bernstein litowitz|zhang investor law)\b|\bon behalf of (investors|shareholders)\b|\b(rosen|pomerantz|levi & korsinsky|bronstein|glancy|faruqi|bragar|kessler topaz|robbins geller|schall|gross law|portnoy|frank r\. cruz|howard g\. smith|kirby mcinerney|bernstein liebhard|holzer|kahn swick|johnson fistel|block & leviton|hagens berman|edelson lechtzin|kaskela|halper sadeh|brodsky & smith|monteverde|ademi|wohl & fruchter|labaton|bleichmar)\b/i;
export const lawAd = (title: string) => LAW_ADS.test(title);
// Talk about the news, not news: questions, opinion, explainers, previews, the market's day, comparisons, retellings.
const NOISE = /\?\s*$|^\s*(is|are|can|could|should|will|would|does|do|did|why|how|what|which|who|where|when)\b|\b(opinion|commentary|column|cramer|explained|explainer|analysis|what (it|this|that) means|means for (investors|the stock|shareholders|you)|weighs? in|week ahead|stock market today|markets? (wrap|today)|morning (brief|bid)|premarket|pre-market|after-hours movers|stocks? (making|on the move|moving)|trending (stocks?|tickers?)|(dow|nasdaq|s&p( 500)?|wall street|stocks|futures)\b.{0,25}\b(falls?|fell|rises?|rose|slips?|slipped|gains?|gained|drops?|dropped|rall\w*|slides?|slid|jumps?|jumped|tumbles?|tumbled|climbs?|climbed|edges?|mixed)|\bvs\.?\s|may not|lessons|look back|recalling|a year after|anniversary|keynote|podcast|video|interview|bull (case|vs)|bear case|(could|might|would) (hurt|hit|help|weigh)|won'?t (hurt|matter|stop))\b/i;
// The company is only mentioned, not the one the news is about: "backed by Nvidia", "Nvidia-backed CoreWeave",
// "TSMC, a key Nvidia supplier", "a former Nvidia engineer"
const BEFORE_NAME = /\b(former|ex-|backed by|funded by|supplier to|partner of|rival|rivals|peer|peers|like|including|such as|vs\.?|versus|than|of|at|against|from|defraud\w*|victims?)\s*$/i;
const AFTER_NAME = /^(-backed|-funded|-linked|-owned|'s?\s+(supplier|partner|rival|customer|backer|investee|ex-|former)|\s+(supplier|partner|rival|customer|backer|investee|peer|engineer|employee|worker|contractor|alum)s?\b|\s+and\s|,\s*\w+(,|\s+and)\s)/i;
/** Is the name at title[start..end) the subject of the headline (not a backer, partner, supplier, rival, ex-employer,
 *  or one of a list of companies)? */
export function asSubject(title: string, start: number, end: number): boolean {
  return start < 70 && !BEFORE_NAME.test(title.slice(0, start)) && !AFTER_NAME.test(title.slice(end));
}
/** The company (`re`) is named in the title as its subject, and no other mention of it is as a backer, partner or the
 *  like ("Nvidia stock rises after Nvidia-backed CoreWeave agrees to buy…" is CoreWeave's news). */
export function subjectIn(title: string, re: RegExp, lower = false): boolean {
  const hay = lower ? title.toLowerCase() : title;
  const ms = [...hay.matchAll(new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`))];
  if (!ms.length) return false;
  const end = (m: RegExpMatchArray) => m.index! + m[0].length;
  return asSubject(title, ms[0].index!, end(ms[0])) && ms.every((m) => !AFTER_NAME.test(title.slice(end(m))));
}
export const GENERIC = new Set(["the", "inc", "corp", "corporation", "company", "co", "ltd", "limited", "plc", "group", "holdings", "holding", "class", "common", "stock",
  "shares", "trust", "fund", "etf", "international", "global", "industries", "technologies", "technology"]);
const AMBIGUOUS = new Set(["american", "general", "united", "first", "national", "new"]);
export const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Why a headline about this stock matters ("investigation", "deal", ...), or null when it is ordinary news. */
export function majorWhy(title: string): string | null {
  if (!title || CHATTER.test(title) || NOISE.test(title) || lawAd(title)) return null;
  return MAJOR.find(([re]) => re.test(title))?.[1] ?? null;
}
/** The words a headline names the company by ("nvidia", "general motors"), or null. */
export function nameWords(name: string): string | null {
  const ws = name.toLowerCase().replace(/[^a-z0-9&' ]+/g, " ").split(/\s+/).filter(Boolean);
  const i = ws.findIndex((w) => w.length >= 3 && !GENERIC.has(w));
  if (i < 0) return null;
  if (!AMBIGUOUS.has(ws[i])) return ws[i];
  return i + 1 < ws.length && !GENERIC.has(ws[i + 1]) ? `${ws[i]} ${ws[i + 1]}` : null;
}
/** Is the headline about this stock: naming the company or its ticker as its subject (Yahoo's tags are not enough). */
export function about(n: YNews, ticker: string, name: string): boolean {
  const title = n.title ?? "", tags = (n.relatedTickers ?? []).map((t) => t.toUpperCase());
  const words = nameWords(name), base = ticker.split(/[.\-=]/)[0].toUpperCase();
  // named as its subject (the name, or the ticker as written: "NOW", not "now"); a headline only tagged with the stock
  // by Yahoo (not naming it) is about something else
  return (!!words && subjectIn(title, new RegExp(`(?<![a-z0-9])${words.split(" ").map(esc).join("\\s+")}(?![a-z0-9])`), true))
    || (base.length >= 3 && subjectIn(title, new RegExp(`(?<![A-Za-z0-9])${esc(base)}(?![A-Za-z0-9])`)))
    || (tags.length === 1 && tags[0] === ticker.toUpperCase());   // Yahoo tagged it with this stock alone
}
/** Major headlines about this stock (the others can never alert and are not stored). */
export function newsItems(ticker: string, name: string, news: YNews[]): Item[] {
  const out: Item[] = [];
  for (const n of news) {
    if (!n.title || !n.link || !about(n, ticker, name)) continue;
    const why = majorWhy(n.title);
    if (!why) continue;
    const id = `n:${n.uuid ?? n.link}`;
    out.push({ id, when: (n.providerPublishTime ?? 0) * 1000,
      item: { id, at: 0, ticker, kind: "news", title: `${ticker}: ${n.title.slice(0, 120)}`, body: `${n.publisher ?? "News"} · ${why}`, url: n.link, topic: why,
        pub: (n.providerPublishTime ?? 0) * 1000 || undefined } });
  }
  return out;
}
/** One story reaches us from two feeds (with different ids): it is known by its headline too, and taken once. */
const storyKey = (ticker: string, title: string) => `nt:${ticker}:${title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 90)}`;
function newsDiff(s: State, ticker: string, items: Item[], now: number): Alert[] {
  const fresh = items.filter((x) => s.seen[storyKey(ticker, x.item.title)] == null);
  const out = diff(s, "news", ticker, fresh, NEWS_RECENT, now, true);
  for (const x of items) if (x.when >= now - NEWS_RECENT) s.seen[storyKey(ticker, x.item.title)] ??= now;
  return out;
}
async function newsOf(env: Env, s: State, ticker: string, name: string, now: number): Promise<Alert[]> {
  const r = await env.get(`${Q}/v1/finance/search?q=${encodeURIComponent(ticker)}&quotesCount=0&newsCount=10&listsCount=0`, UA);
  if (r.status !== 200) throw httpErr("news: Yahoo", r.status);
  const j = JSON.parse(r.text) as { news?: YNews[] };
  return newsDiff(s, ticker, newsItems(ticker, name, j.news ?? []), now);
}
export const YRSS = "https://feeds.finance.yahoo.com/rss/2.0/headline";
export const RSS_GROUP = 10, RSS_GROUPS_PER_RUN = 5;
/**
 * The latest headlines of up to 10 stocks in one small request (Yahoo's RSS feed), so every run looks at every one
 * of your stocks (up to 50; more in turn): big news reaches you within one check, not after the rotation below.
 */
function rssFound(s: State, tickers: string[], names: Record<string, string>, text: string, now: number): Alert[] {
  const items: YNews[] = parseRss(text).map((x) => ({ uuid: x.guid, title: x.title, link: x.link, providerPublishTime: Math.floor(x.pub / 1000) }));
  return tickers.flatMap((t) => newsDiff(s, t, newsItems(t, names[t] ?? t, items), now));
}

// ---------------------------------------------------------------- one run
/**
 * One check: the officials (downloaded only if the dataset changed) and the news of a few stocks in turn, then the
 * whole-market part (market.ts; not on "Check now", which must stay short). One source failing does not stop the
 * others; the memory is saved after each step, so a run cut short keeps what it did.
 */
// ---------------------------------------------------------------- price levels
export const LEVELS_PER_RUN = 10;                  // stocks whose price one run reads (one small request each), in turn
const CENTS: Record<string, string> = { ILA: "ILS", GBp: "GBP", GBX: "GBP", ZAc: "ZAR" };   // quoted in hundredths; the app shows whole units
type LevelMemory = { hit: string[]; at: number };  // levels already told; where the next run goes on
/** The levels the price has reached, each told once (like the PC): change or remove a level to be told again. */
async function levelsReached(env: Env, levels: Level[], now: number): Promise<{ found: Alert[]; read: number; failed?: string; memory: LevelMemory }> {
  let m: LevelMemory = { hit: [], at: 0 };
  try { m = { ...m, ...(JSON.parse(env.kv.get("levels") ?? "{}") as Partial<LevelMemory>) }; } catch { /* starts again */ }
  const all = levels.flatMap((l) => (["below", "above"] as const).flatMap((side) => {
    const v = l[side];
    return v == null ? [] : [{ t: l.t, side, v, key: `${l.t}:${side}:${v}` }];
  }));
  const hit = new Set(m.hit.filter((k) => all.some((x) => x.key === k)));       // a level taken away is forgotten
  const wait = [...new Set(all.filter((x) => !hit.has(x.key)).map((x) => x.t))];
  const first = wait.length > LEVELS_PER_RUN ? m.at % wait.length : 0;
  const now10 = Array.from({ length: Math.min(wait.length, LEVELS_PER_RUN) }, (_, i) => wait[(first + i) % wait.length]);
  const found: Alert[] = [];
  let read = 0, failed: string | undefined;
  const got = await Promise.all(now10.map((t) => env.get(`${Q}/v8/finance/chart/${encodeURIComponent(t)}?range=1d&interval=15m`, UA).catch((e: unknown) => e as Error)));
  got.forEach((r, i) => {
    try {
      if (r instanceof Error) throw r;
      if (r.status !== 200) throw httpErr("prices: Yahoo", r.status);
      const meta = (JSON.parse(r.text) as { chart?: { result?: { meta?: { regularMarketPrice?: number; currency?: string } }[] } }).chart?.result?.[0]?.meta;
      const raw = meta?.regularMarketPrice, cur = meta?.currency ?? "";
      if (typeof raw !== "number" || !(raw > 0)) throw new Error("prices: Yahoo sent no price");
      read++;
      const price = CENTS[cur] ? raw / 100 : raw, unit = CENTS[cur] ?? cur;
      for (const x of all) {
        if (x.t !== now10[i] || hit.has(x.key) || !(x.side === "below" ? price <= x.v : price >= x.v)) continue;
        hit.add(x.key);
        found.push({ id: `l:${x.key}:${now}`, at: now, ticker: x.t, kind: "level", title: `${x.t}: ${x.side === "below" ? "at or under" : "at or over"} your ${x.v} level`,
          body: `Now ${price.toFixed(price < 1 ? 4 : 2)}${unit ? ` ${unit}` : ""}`, url: `https://finance.yahoo.com/quote/${encodeURIComponent(x.t)}` });
      }
    } catch (e) { failed = msg(e); }
  });
  return { found, read, failed, memory: { hit: [...hit], at: wait.length > LEVELS_PER_RUN ? (first + LEVELS_PER_RUN) % wait.length : 0 } };
}

export async function check(env: Env, opts: { budgetMs?: number; perRun?: number; market?: boolean } = {}): Promise<CheckResult> {
  const cfg = loadConfig(env), mcfg = loadMarketConfig(env);
  const levels = cfg?.enabled ? cfg.levels ?? [] : [];
  const mine = !!cfg && cfg.enabled && ((cfg.tickers.length > 0 && (cfg.officials || cfg.news)) || levels.length > 0);
  const market = opts.market !== false && !!mcfg?.on && mcfg.markets.length > 0;
  if (!mine && !market) {                          // "Check now" with only the market on, or only insiders: nothing to read,
    flushNotes(env);                               // but what the app's insiders queued in quiet hours is told now
    return { ...loadState(env).status, alerts: 0 };
  }
  const start = env.now(), lease = Number(env.kv.get("lease") ?? 0), last = Number(env.kv.get("lastRun") ?? 0);
  if (lease > 0 && start >= lease && start - lease < LEASE_MS) return { ...loadState(env).status, alerts: 0, busy: true };
  // the alarm's check and the hourly backup: one check, not two in a row (and never two notifications minutes apart)
  if (opts.market !== false && last > 0 && start >= last && start - last < MIN_GAP_MS) return { ...loadState(env).status, alerts: 0, busy: true };
  env.kv.set("lease", String(start));
  if (lease > 0) flushNotes(env);                  // what a run cut short had queued (else this check's own flush tells it, once)
  try {
    const s = loadState(env), run: Officials = { sha: null, rows: null };
    let count = 0, asked = false;
    if (mine) {
      tidy(s, cfg, start);
      if (levels.length) {                         // first: a price reached is what cannot wait
        const r = await levelsReached(env, levels, start);
        if (r.read) s.status.ok.levels = env.now();
        if (r.failed) s.status.err.levels = r.failed; else delete s.status.err.levels;
        count += commit(env, s, r.found, "check").length;
        env.kv.set("levels", JSON.stringify(r.memory));
      }
      if (cfg.officials && cfg.tickers.length) {
        let found: Alert[] = [];
        asked = true;
        // "Check now" (market: false) always asks GitHub; scheduled runs at most every 2 hours
        try { found = await officials(env, s, cfg, env.now(), run, opts.market === false); s.status.ok.officials = env.now(); delete s.status.err.officials; }
        catch (e) { s.status.err.officials = msg(e); }
        count += commit(env, s, found, "check").length;
      }
      if (cfg.news && cfg.tickers.length) {
        const n = cfg.tickers.length, per = Math.min(n, opts.perRun ?? NEWS_PER_RUN);
        let read = 0, failed: string | undefined;
        // every stock's latest headlines, 10 to a request (all of them every run, up to 50), asked at once: the
        // radio is on for one round trip, not five
        const groups = Math.ceil(n / RSS_GROUP), first = s.rssCursor ?? 0;
        const parts = Array.from({ length: Math.min(groups, RSS_GROUPS_PER_RUN) }, (_, k) => (first + k) % groups)
          .map((g) => cfg.tickers.slice(g * RSS_GROUP, (g + 1) * RSS_GROUP));
        const feeds = await Promise.all(parts.map((part) => env.get(`${YRSS}?s=${part.map(encodeURIComponent).join(",")}&region=US&lang=en-US`,
          { ...UA, Accept: "application/rss+xml,application/xml" }).catch((e: unknown) => e as Error)));
        feeds.forEach((r, k) => {
          let found: Alert[] = [];
          try {
            if (r instanceof Error) throw r;
            if (r.status !== 200) throw httpErr("news: Yahoo", r.status);
            found = rssFound(s, parts[k], cfg.names, r.text, env.now()); read++;
          } catch (e) { failed = msg(e); }
          count += commit(env, s, found, "check").length;
        });
        s.rssCursor = (first + parts.length) % groups;
        for (let k = 0; k < per; k++) {
          if (env.now() - start > (opts.budgetMs ?? BUDGET_MS)) break;    // the next run continues from here
          const t = cfg.tickers[s.newsCursor % n];
          let found: Alert[] = [];
          try { found = await newsOf(env, s, t, cfg.names[t] ?? t, env.now()); read++; }
          catch (e) { failed = msg(e); }
          s.newsCursor = (s.newsCursor + 1) % n;
          count += commit(env, s, found, "check").length;
        }
        if (read) s.status.ok.news = env.now();
        if (failed) s.status.err.news = failed; else if (read) delete s.status.err.news;
      }
      s.status.at = env.now();
      commit(env, s, [], "check");
    }
    if (mcfg?.on) {
      // the market part: in full on a scheduled run; on "Check now" only the officials from a download made here (no requests)
      const us = mcfg.markets.some(isUs);
      if (market && !asked && mcfg.officials && us) {
        const m = loadMarket(env);
        run.sha = m.sha && m.verAt && start - m.verAt < VERSION_EVERY ? m.sha : await version(env);
        if (run.sha) { m.verAt = start; env.kv.set("market", JSON.stringify(m)); }
      }
      try {
        if (market) count += await checkMarket(env, run, { deadline: start + RUN_MS, flush: false });
        else if (run.rows) count += await checkMarket(env, run, { only: "officials", flush: false });
        if (s.status.err.market) { delete s.status.err.market; commit(env, s, [], "check"); }
      } catch (e) { s.status.err.market = msg(e); commit(env, s, [], "check"); }
    }
    return { ...loadState(env).status, alerts: count };
  } finally {
    flushNotes(env);                               // this check's one notification (also when a step threw)
    env.kv.set("lease", "0");
    if (opts.market !== false) env.kv.set("lastRun", String(start));
  }
}
export const alertsOf = (env: Env) => loadState(env).alerts;
