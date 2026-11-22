// The app's side of the alerts (Settings > Notifications): what to watch, the permission, and a catch-up when the
// app opens. The checking itself is in the background runner (notify/runner.ts + watch.ts), which keeps its own
// memory, so the app and the background never alert twice for the same item.
import { BackgroundRunner } from "@capacitor/background-runner";
import { api } from "../api";
import { isNative } from "../device";
import { companyInsiders } from "../local/insiders/company";
import { store } from "../local/storage";
import type { Alert, Config, Status } from "./watch";

export const LABEL = "com.projectinvest.app.alerts";       // capacitor.config.ts BackgroundRunner.label
export type NotifyPrefs = { enabled: boolean; holdings: boolean; watchlist: boolean; officials: boolean; insiders: boolean; news: boolean };
export const DEFAULT_PREFS: NotifyPrefs = { enabled: false, holdings: true, watchlist: true, officials: true, insiders: true, news: true };
const KEY = "pi.notify";
const CATCH_UP_MS = 15 * 60000;                              // when the app opens, check now if the last run is older
const INGEST_MS = 2 * 3600000;                               // the app reads a stock's insiders at most this often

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

/** The stocks to watch, from the portfolio and the watchlist as chosen. */
async function watched(p: NotifyPrefs): Promise<{ tickers: string[]; names: Record<string, string> }> {
  const names: Record<string, string> = {};
  if (p.holdings) for (const h of (await api.portfolio(false)).holdings) names[h.ticker] = h.name || h.ticker;
  if (p.watchlist) for (const w of await api.watchlist()) names[w.ticker] ??= w.name || w.ticker;
  return { tickers: Object.keys(names), names };
}

/** Sends the current choices and stocks to the background runner (after a change, and when the app opens). */
export async function configure(p?: NotifyPrefs): Promise<void> {
  if (!isNative()) return;
  const prefs = p ?? await getPrefs();
  const w = prefs.enabled ? await watched(prefs) : { tickers: [], names: {} };
  const cfg: Config = { enabled: prefs.enabled, ...w, officials: prefs.officials, insiders: prefs.insiders, news: prefs.news };
  await send("configure", cfg as unknown as Record<string, unknown>);
}

export async function status(): Promise<{ status: Status; alerts: Alert[] } | null> {
  if (!isNative()) return null;
  try { return await send<{ status: Status; alerts: Alert[] }>("status"); } catch { return null; }
}
export const checkNow = () => send<Status & { alerts: number }>("check");
export const testNote = () => send("test");

let busy = false;
/**
 * When the app opens: send the choices, check now if the last run is old (Android may have held runs back), and,
 * if the background could not open Yahoo's session, read the watched stocks' insiders here and hand them over.
 */
export async function onAppOpen(): Promise<void> {
  if (!isNative() || busy) return;
  busy = true;
  try {
    const prefs = await getPrefs();
    await configure(prefs);
    if (!prefs.enabled) return;
    const st = await status();
    if (!st || Date.now() - st.status.at > CATCH_UP_MS) await checkNow().catch(() => undefined);
    const after = await status();
    if (prefs.insiders && after?.status.insidersInApp) await ingestHere(prefs);
  } catch { /* alerts never get in the way of opening the app */ }
  finally { busy = false; }
}

async function ingestHere(prefs: NotifyPrefs): Promise<void> {
  const last = await store.getJson<Record<string, number>>("pi.notify.ingested", {});
  const { tickers } = await watched(prefs);
  for (const t of tickers) {
    if (Date.now() - (last[t] ?? 0) < INGEST_MS) continue;
    try {
      const c = await companyInsiders(t);
      // the same fields Yahoo sends, so the background's rules and memory apply unchanged
      const transactions = c.insider_trades.map((x) => ({ filerName: x.name, filerRelation: x.role ?? undefined, transactionText: x.text ?? "",
        startDate: { fmt: x.date }, shares: { raw: x.shares ?? 0 }, value: { raw: x.value ?? 0 } }));
      await send("ingest", { ticker: t, transactions });
      last[t] = Date.now();
    } catch { /* this stock again next time */ }
  }
  await store.setJson("pi.notify.ingested", last);
}
