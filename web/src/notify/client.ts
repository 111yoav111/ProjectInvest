// The app's side of the alerts (Settings > Notifications): what to watch, the permission, and company insiders.
// The checking itself is in the background runner (notify/runner.ts + watch.ts), which keeps its own memory, so the
// app and the background never alert twice for the same item.
// Every call here goes through the plugin's one thread (a long call there stalls the app's other plugin calls), so
// the app never starts a background check by itself: only "Check now" (and turning alerts on) does.
import { BackgroundRunner } from "@capacitor/background-runner";
import { registerPlugin } from "@capacitor/core";
import { api, getBackend, type Snapshot } from "../api";
import { isNative } from "../device";
import { companyInsiders } from "../local/insiders/company";
import { store } from "../local/storage";
import { DEFAULT_MARKET, isUs, marketsOf, type Listed, type MAlert, type MarketConfig, type MState } from "./market";
import { contactOf } from "../local/insiders/sec";
import { REFRESH_MS, buildExchange, buildUs } from "./universe";
import { toYTx, type Alert, type CheckResult, type Config, type Level, type Status } from "./watch";

export const LABEL = "com.projectinvest.app.alerts";       // capacitor.config.ts BackgroundRunner.label
export type NotifyPrefs = { enabled: boolean; holdings: boolean; watchlist: boolean; officials: boolean; insiders: boolean; news: boolean; follow: string[];
  fast?: boolean;                                            // breaking-news mode: every 10 minutes during US market hours
  quiet?: [number, number] | null;                           // quiet hours for every notification (local hours), null = off
  levels?: boolean;                                          // the price levels set in the app (default on)
  hideOnLock?: boolean;                                      // the alert's text hidden on the lock screen (default on)
  followNames?: Record<string, string> };
export const DEFAULT_PREFS: NotifyPrefs = { enabled: false, holdings: true, watchlist: true, officials: true, insiders: true, news: true, follow: [] };
const KEY = "pi.notify", INGESTED = "pi.notify.ingested";
const INGEST_MS = 2 * 3600000;                               // the app reads a stock's insiders at most this often
const INGEST_PER_OPEN = 25;                                  // and at most this many stocks each time it opens
const OPEN_DELAY_MS = 5000;                                  // after the app opened, so it never slows the start

export async function getPrefs(): Promise<NotifyPrefs> {
  const p = { ...DEFAULT_PREFS, ...(await store.getJson<Partial<NotifyPrefs>>(KEY, {})) };
  if (p.quiet === undefined) {
    // before quiet hours covered every alert they were the market alerts' own (on only when those were on): kept, once
    const m = await store.getJson<Partial<MarketPrefs>>(MKEY, {});
    p.quiet = !m.on ? null : m.preset === "custom" && m.quiet !== undefined ? m.quiet : DEFAULT_MARKET.quiet;
    await store.setJson(KEY, p);
  }
  return p;
}
export async function setPrefs(p: Partial<NotifyPrefs>): Promise<NotifyPrefs> {
  const n = { ...(await getPrefs()), ...p };
  await store.setJson(KEY, n);
  window.dispatchEvent(new Event("pi:alerts-prefs"));
  return n;
}
/** Is any notification on (your stocks or the whole market)? The Alerts tab shows only then. */
export async function alertsOn(): Promise<boolean> { return (await getPrefs()).enabled || (await getMarketPrefs()).on; }

// ---------------------------------------------------------------- on time, also while the phone sleeps (AlertClock.java)
export type ClockStatus = { on: boolean; fast: boolean; exempt: boolean; lastWake: number; minutes: number;
  allowed?: boolean };                                       // Android shows this app's notifications (missing: an older build)
const AlertClock = registerPlugin<{ configure(o: { on: boolean; fast: boolean }): Promise<ClockStatus>; status(): Promise<ClockStatus>; askExemption(): Promise<void>; openNotificationSettings(): Promise<void> }>("AlertClock");
/** The check alarm follows the choices: on while any alert is on (every 15 minutes; 10 in market hours in breaking-news mode). */
async function syncClock(): Promise<void> {
  if (!isNative()) return;
  const p = await getPrefs();
  try { await AlertClock.configure({ on: p.enabled || (await getMarketPrefs()).on, fast: !!p.fast }); } catch { /* an older build has no clock */ }
}
export async function clockStatus(): Promise<ClockStatus | null> {
  if (!isNative()) return null;
  try { return await AlertClock.status(); } catch { return null; }
}
/** Android's page with this app's notification switch. */
export async function openNotificationSettings(): Promise<void> { if (isNative()) await AlertClock.openNotificationSettings(); }
/** Android's own question: may ProjectInvest check while the phone sleeps? (About 1-2% battery a day.) */
export async function askExemption(): Promise<void> { if (isNative()) await AlertClock.askExemption(); }

const send = <T,>(event: string, details: Record<string, unknown> = {}) =>
  BackgroundRunner.dispatchEvent({ label: LABEL, event, details }) as Promise<T>;

/** Asks Android for permission to show notifications; true when granted. */
export async function allow(): Promise<boolean> {
  if (!isNative()) return false;
  const now = await BackgroundRunner.checkPermissions();
  if (now.notifications === "granted") return true;
  const r = await BackgroundRunner.requestPermissions({ apis: ["notifications"] });
  return r.notifications === "granted";
}

type Held = { ticker: string; name?: string | null }[];
/** Everything held, also a stock whose price did not load this time (it must stay watched). */
export const heldOf = (s: Pick<Snapshot, "holdings" | "missing_quotes">): Held =>
  [...s.holdings.map((h) => ({ ticker: h.ticker, name: h.name })), ...(s.missing_quotes ?? []).map((ticker) => ({ ticker }))];
const known: Record<string, string> = {};                    // names seen since the app opened, for a stock with no price now
let held: Held | null = null;                                // the portfolio's holdings as the app last showed them
/** The stocks to watch, from the portfolio and the watchlist as chosen. */
async function watched(p: NotifyPrefs): Promise<{ tickers: string[]; names: Record<string, string> }> {
  const names: Record<string, string> = {};
  if (p.holdings) for (const h of held ?? heldOf(await api.portfolio(false))) {
    const t = h.ticker.toUpperCase();
    if (h.name) known[t] = h.name;
    names[t] = h.name || known[t] || h.ticker;
  }
  if (p.watchlist) for (const w of await api.watchlist()) names[w.ticker.toUpperCase()] ??= w.name || w.ticker;
  for (const t of p.follow ?? []) names[t.toUpperCase()] ??= p.followNames?.[t.toUpperCase()] ?? t;
  return { tickers: Object.keys(names), names };
}

let sent = "";
/** Sends the current choices and stocks to the background runner (only when they changed). */
export async function configure(p?: NotifyPrefs): Promise<void> {
  if (!isNative()) return;
  await syncClock().catch(() => undefined);                  // first: nothing below may keep the check alarm from being set
  const prefs = p ?? await getPrefs();
  const w = prefs.enabled ? await watched(prefs) : { tickers: [], names: {} };
  const levels: Level[] = !prefs.enabled || prefs.levels === false || !getBackend().priceAlerts ? []
    : (await api.priceAlerts!()).map((a) => ({ t: a.ticker, below: a.below, above: a.above }));
  const cfg: Config = { enabled: prefs.enabled, ...w, levels, officials: prefs.officials, insiders: prefs.insiders, news: prefs.news,
    quiet: prefs.quiet ?? null, tz: -new Date().getTimezoneOffset(), tzNext: nextZoneChange(Date.now()), hide: prefs.hideOnLock !== false };
  const json = JSON.stringify(cfg);
  if (json !== sent) {
    await send("configure", cfg as unknown as Record<string, unknown>);
    sent = json;
  }
  await configureMarket(prefs, w.tickers);
}

// ---------------------------------------------------------------- whole market
/** "calm": the recommended filters (market.ts DEFAULT_MARKET), only the markets are the user's; "custom": all theirs. */
export type MarketPrefs = Omit<MarketConfig, "tz" | "sec" | "since" | "skip"> & { preset: "calm" | "custom" };
export const DEFAULT_MARKET_PREFS: MarketPrefs = { ...DEFAULT_MARKET, preset: "calm" };
const MKEY = "pi.notify.market", SINCE = "pi.notify.market.since", UNI = "pi.notify.universe";
export async function getMarketPrefs(): Promise<MarketPrefs> {
  const p = { ...DEFAULT_MARKET_PREFS, ...(await store.getJson<Partial<MarketPrefs>>(MKEY, {})) };
  return { ...p, markets: marketsOf(p.markets) };                  // an old "NYSE American" choice is NYSE now
}
export async function setMarketPrefs(p: Partial<MarketPrefs>): Promise<MarketPrefs> {
  const n = { ...(await getMarketPrefs()), ...p };
  await store.setJson(MKEY, n);
  window.dispatchEvent(new Event("pi:alerts-prefs"));
  return n;
}
/** The filters in force (the preset's or the user's own). */
export function effective(p: MarketPrefs): Omit<MarketConfig, "tz" | "sec" | "since" | "skip"> {
  const { preset, ...own } = p;
  return preset === "calm" ? { ...DEFAULT_MARKET, on: p.on, markets: p.markets } : own;
}
/** The user's own SEC contact from Settings > Data sources ("name email"), as on the PC; "" when not set. */
async function secContact(): Promise<string> {
  try { return contactOf((await api.settings()).sources); } catch { return ""; }
}
/** The phone's next daylight-saving change (the background has no time zone data): found by the hour, a year ahead. */
export function nextZoneChange(now: number): { at: number; tz: number } | undefined {
  const off = (t: number) => -new Date(t).getTimezoneOffset(), H = 3600000, here = off(now);
  now = Math.floor(now / H) * H;                             // on the hour: the change is found at its hour, not up to 59 min late
  for (let d = 1; d <= 366; d++) {
    const t = now + d * 24 * H;
    if (off(t) === here) continue;
    let lo = t - 24 * H, hi = t;
    while (hi - lo > H) { const mid = lo + Math.floor((hi - lo) / 2 / H) * H || lo + H; if (off(mid) === here) lo = mid; else hi = mid; }
    return { at: hi, tz: off(t) };
  }
  return undefined;
}
let msent = "";
async function configureMarket(prefs: NotifyPrefs, mine: string[]): Promise<void> {
  const m = await getMarketPrefs(), f = effective(m);
  // the baseline: changing what alerts (not how it is told) starts again from now, so a looser filter never floods
  const key = JSON.stringify({ on: f.on, markets: f.markets, minCap: f.minCap, o: [f.officials, f.officialNames, f.officialMin, f.officialBuys, f.officialSells],
    i: [f.insiders, f.insiderBuyMin, f.insiderSellMin, f.cluster], t: f.topics, h: f.headlines });
  const was = await store.getJson<{ key: string; at: number } | null>(SINCE, null);
  const since = was?.key === key ? was.at : Date.now();
  if (was?.key !== key) await store.setJson(SINCE, { key, at: since });
  const cfg: MarketConfig = { ...f, quiet: prefs.quiet ?? null, tz: -new Date().getTimezoneOffset(), tzNext: nextZoneChange(Date.now()), sec: await secContact(), since, skip: prefs.enabled ? mine : [] };
  const json = JSON.stringify(cfg);
  if (json === msent) return;
  await send("mconfigure", cfg as unknown as Record<string, unknown>);
  msent = json;
}
export type UniverseInfo = { us?: { at: number; key: string; n: number }; added?: Record<string, { at: number; n: number; key: string }>;
  err?: Record<string, string> };
export const universeInfo = () => store.getJson<UniverseInfo>(UNI, {});
/** The markets' lists of stocks, rebuilt when 14 days old or when the markets changed (a failed part keeps its old list). */
export async function refreshUniverse(force = false): Promise<UniverseInfo> {
  const m = await getMarketPrefs(), info = await universeInfo(), now = Date.now();
  info.err = {};
  if (!m.on) return info;
  // only the part in scope is handed to the background (a smaller memory to rewrite): the size floor is part of the key
  const f = effective(m), keep = (x: Listed) => !x[3] || x[3] >= f.minCap;
  const us = m.markets.filter(isUs), usKey = `${us.slice().sort().join(",")}|${f.minCap}`;
  if (us.length && (force || !info.us || info.us.key !== usKey || now - info.us.at > REFRESH_MS)) {
    const contact = await secContact();
    if (!contact) info.err.us = "The SEC asks apps to name a contact: add your name and email in Settings > Data sources (Insiders tab), then press Reload the lists, for US insiders, company events, headlines and the size filter.";
    else try {
      const list = (await buildUs(contact, us, now)).filter(keep);
      await send("universe", { part: "us", list });
      info.us = { at: now, key: usKey, n: list.length };
    } catch (e) { info.err.us = (e as Error).message; }
  }
  const added = { ...(info.added ?? {}) };
  for (const id of m.markets.filter((x) => !isUs(x))) {
    const had = added[id], key = "all";              // an added market's list is all of it whatever the size floor: a new
                                                     // floor must not download it again
    if (!force && had && had.key === key && now - had.at <= REFRESH_MS) continue;
    try {
      const list = await buildExchange(id);                    // all of them: sizes are known for few
      await send("universe", { part: id, list });
      added[id] = { at: now, n: list.length, key };
    } catch (e) { info.err[id] = (e as Error).message; }
  }
  for (const id of Object.keys(added)) if (!m.markets.includes(id)) delete added[id];
  info.added = added;
  await store.setJson(UNI, info);
  return info;
}
/** Follow a stock from the market list: it joins "my stocks" alerts (turned on if they were off). */
export async function follow(ticker: string, name?: string, on = true): Promise<NotifyPrefs> {
  const p = await getPrefs(), t = ticker.toUpperCase();
  const list = on ? [...new Set([...(p.follow ?? []), t])] : (p.follow ?? []).filter((x) => x !== t);
  // turned on only for the followed stocks: holdings and the watchlist stay off unless the user had them on
  const n = await setPrefs({ follow: list, ...(on && !p.enabled ? { enabled: true, holdings: false, watchlist: false } : {}),
    followNames: { ...(p.followNames ?? {}), ...(name ? { [t]: name } : {}) } });
  await configure(n);
  return n;
}

let soon: ReturnType<typeof setTimeout> | undefined;
/** The holdings or the watchlist changed: tell the background (a moment later, once for a burst of changes). */
export function stocksChanged(holdings?: Held): void {
  if (holdings) held = holdings;
  if (!isNative()) return;
  clearTimeout(soon);
  soon = setTimeout(() => { configure().catch(() => undefined); }, 1500);
}

export type MarketStatus = { status: MState["status"]; alerts: MAlert[]; queue: number; dropped: number; stocks: number; pending?: number };
export async function status(): Promise<{ status: Status; alerts: Alert[]; market?: MarketStatus } | null> {
  if (!isNative()) return null;
  try { return await send<{ status: Status; alerts: Alert[]; market?: MarketStatus }>("status"); } catch { return null; }
}
/** A short check now (the user asked; a background check already running answers `busy`). */
export const checkNow = () => send<CheckResult>("check", { manual: true });
export const testNote = () => send("test");

let opening: ReturnType<typeof setTimeout> | undefined, busy = false;
/** When the app opens or comes back: a few seconds later, send the choices and read the insiders that are due. */
export function onAppOpen(): void {
  if (!isNative()) return;
  clearTimeout(opening);
  opening = setTimeout(async () => {
    if (busy) return;
    busy = true;
    try {
      const prefs = await getPrefs();
      await configure(prefs);
      if (prefs.enabled && prefs.insiders) await ingestHere(prefs);
      await refreshUniverse();
    } catch { /* alerts never get in the way of the app */ }
    finally { busy = false; }
  }, OPEN_DELAY_MS);
}

/** Company insiders, read here (Yahoo's session needs the app) and handed to the background's memory and rules. */
async function ingestHere(prefs: NotifyPrefs): Promise<void> {
  const last = await store.getJson<Record<string, number>>(INGESTED, {});
  const { tickers } = await watched(prefs);
  const contact = await secContact();
  const due = tickers.filter((t) => Date.now() - (last[t] ?? 0) >= INGEST_MS).sort((a, b) => (last[a] ?? 0) - (last[b] ?? 0)).slice(0, INGEST_PER_OPEN);
  let read = 0, error = "";
  for (const t of due) {
    try {
      const c = await companyInsiders(t, contact);
      await send("ingest", { ticker: t, transactions: toYTx(c.insider_trades) });
      last[t] = Date.now();
      read++;
    } catch (e) { error = (e as Error).message; /* this stock again next time */ }
  }
  if (due.length && !read) await send("insidersFailed", { error }).catch(() => undefined);   // none could be read: say so
  for (const t of Object.keys(last)) if (!tickers.includes(t)) delete last[t];
  await store.setJson(INGESTED, last);
  if (due.length) await send("flush").catch(() => undefined);   // what all these stocks found: one notification, not one each
}

/** The story behind a tapped notification (it was one alert, shown on its own), or null. */
export async function storyOf(notificationId: number): Promise<string | null> {
  const { noteId } = await import("./watch");
  const st = await status();
  const all = [...(st?.alerts ?? []), ...(st?.market?.alerts ?? [])];
  return all.find((a) => noteId(a.id) === notificationId)?.url ?? null;
}
