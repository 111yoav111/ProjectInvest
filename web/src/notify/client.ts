// The app's side of the alerts (Settings > Notifications): what to watch, the permission, and company insiders.
// The checking itself is in the background runner (notify/runner.ts + watch.ts), which keeps its own memory, so the
// app and the background never alert twice for the same item.
// Every call here goes through the plugin's one thread (a long call there stalls the app's other plugin calls), so
// the app never starts a background check by itself: only "Check now" (and turning alerts on) does.
import { BackgroundRunner } from "@capacitor/background-runner";
import { api } from "../api";
import { isNative } from "../device";
import { companyInsiders } from "../local/insiders/company";
import { store } from "../local/storage";
import type { Alert, CheckResult, Config, Status } from "./watch";

export const LABEL = "com.projectinvest.app.alerts";       // capacitor.config.ts BackgroundRunner.label
export type NotifyPrefs = { enabled: boolean; holdings: boolean; watchlist: boolean; officials: boolean; insiders: boolean; news: boolean };
export const DEFAULT_PREFS: NotifyPrefs = { enabled: false, holdings: true, watchlist: true, officials: true, insiders: true, news: true };
const KEY = "pi.notify", INGESTED = "pi.notify.ingested";
const INGEST_MS = 2 * 3600000;                               // the app reads a stock's insiders at most this often
const INGEST_PER_OPEN = 25;                                  // and at most this many stocks each time it opens
const OPEN_DELAY_MS = 5000;                                  // after the app opened, so it never slows the start

export async function getPrefs(): Promise<NotifyPrefs> { return { ...DEFAULT_PREFS, ...(await store.getJson<Partial<NotifyPrefs>>(KEY, {})) }; }
export async function setPrefs(p: Partial<NotifyPrefs>): Promise<NotifyPrefs> {
  const n = { ...(await getPrefs()), ...p };
  await store.setJson(KEY, n);
  return n;
}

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
let held: Held | null = null;                                // the portfolio's holdings as the app last showed them
/** The stocks to watch, from the portfolio and the watchlist as chosen. */
async function watched(p: NotifyPrefs): Promise<{ tickers: string[]; names: Record<string, string> }> {
  const names: Record<string, string> = {};
  if (p.holdings) for (const h of held ?? (await api.portfolio(false)).holdings) names[h.ticker.toUpperCase()] = h.name || h.ticker;
  if (p.watchlist) for (const w of await api.watchlist()) names[w.ticker.toUpperCase()] ??= w.name || w.ticker;
  return { tickers: Object.keys(names), names };
}

let sent = "";
/** Sends the current choices and stocks to the background runner (only when they changed). */
export async function configure(p?: NotifyPrefs): Promise<void> {
  if (!isNative()) return;
  const prefs = p ?? await getPrefs();
  const w = prefs.enabled ? await watched(prefs) : { tickers: [], names: {} };
  const cfg: Config = { enabled: prefs.enabled, ...w, officials: prefs.officials, insiders: prefs.insiders, news: prefs.news };
  const json = JSON.stringify(cfg);
  if (json === sent) return;
  await send("configure", cfg as unknown as Record<string, unknown>);
  sent = json;
}

let soon: ReturnType<typeof setTimeout> | undefined;
/** The holdings or the watchlist changed: tell the background (a moment later, once for a burst of changes). */
export function stocksChanged(holdings?: Held): void {
  if (holdings) held = holdings;
  if (!isNative()) return;
  clearTimeout(soon);
  soon = setTimeout(() => { configure().catch(() => undefined); }, 1500);
}

export async function status(): Promise<{ status: Status; alerts: Alert[] } | null> {
  if (!isNative()) return null;
  try { return await send<{ status: Status; alerts: Alert[] }>("status"); } catch { return null; }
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
    } catch { /* alerts never get in the way of the app */ }
    finally { busy = false; }
  }, OPEN_DELAY_MS);
}

/** Company insiders, read here (Yahoo's session needs the app) and handed to the background's memory and rules. */
async function ingestHere(prefs: NotifyPrefs): Promise<void> {
  const last = await store.getJson<Record<string, number>>(INGESTED, {});
  const { tickers } = await watched(prefs);
  const due = tickers.filter((t) => Date.now() - (last[t] ?? 0) >= INGEST_MS).sort((a, b) => (last[a] ?? 0) - (last[b] ?? 0)).slice(0, INGEST_PER_OPEN);
  for (const t of due) {
    try {
      const c = await companyInsiders(t);
      // the same fields Yahoo sends, so the background's rules and memory apply unchanged
      const transactions = c.insider_trades.filter((x) => x.kind === "buy" || x.kind === "sell").map((x) => ({ filerName: x.name,
        filerRelation: x.role ?? undefined, transactionText: x.text ?? "", startDate: { fmt: x.date }, shares: { raw: x.shares ?? 0 },
        value: { raw: x.value ?? 0 } }));
      await send("ingest", { ticker: t, transactions });
      last[t] = Date.now();
    } catch { /* this stock again next time */ }
  }
  for (const t of Object.keys(last)) if (!tickers.includes(t)) delete last[t];
  await store.setJson(INGESTED, last);
}
