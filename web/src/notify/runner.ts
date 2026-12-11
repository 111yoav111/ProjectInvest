// The background runner: a small JavaScript engine (no web page) that Android starts about every 30 minutes when
// the phone has a network (WorkManager, batched with other apps). Built on its own into dist/runners/background.js
// (vite.runner.config.ts); capacitor.config.ts points the BackgroundRunner plugin at it. Events:
//   check      a run (scheduled by Android; "Check now" in Settings sends { manual: true }: a shorter run)
//   configure  the app sends what to watch (Settings > Notifications, and when the holdings or watchlist change)
//   status     the app asks for the last run and the recent alerts
//   ingest     the app hands over company insiders it read (this engine cannot open Yahoo's session)
//   mconfigure the whole-market settings (market.ts); universe: a market's list of stocks, built by the app
//   test       a test notification
// The engine's fetch shows no response headers and answers HTTP >= 400 with status -1.
import { loadMarket, loadMarketConfig, loadUniverse, saveMarketConfig, saveUniverse, scopeOf, type Listed, type MarketConfig } from "./market";
import { alertsOf, channelFor, check, flushNotes, ingestInsiders, insidersFailed, loadConfig, loadState, saveConfig, type Config, type Env, type YTx } from "./watch";

declare const CapacitorKV: { get(k: string): { value: string } | null; set(k: string, v: string): void };
declare const CapacitorNotifications: { schedule(n: { id: number; title: string; body: string; autoCancel?: boolean; actionTypeId?: string; smallIcon?: string; channelId?: string }[]): void };
declare function addEventListener(event: string, fn: (resolve: (v?: unknown) => void, reject: (e?: unknown) => void, args: Record<string, unknown>) => void): void;

const TIMEOUT_MS = 15000;                          // one request never holds a run longer than this
const MANUAL = { budgetMs: 8000, perRun: 4, market: false };   // "Check now" waits on the app's plugin thread: keep it short

const env: Env = {
  async get(url, headers) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${url.replace(/^https:\/\/([^/]+).*$/, "$1")}: no answer in ${TIMEOUT_MS / 1000} s`)), TIMEOUT_MS);
    });
    const read = (async () => {
      const r = await fetch(url, { method: "GET", headers: headers ?? {} });
      let text = "";
      try { text = await r.text(); } catch { /* an error answer has no body */ }
      return { status: typeof r.status === "number" ? r.status : -1, text };
    })();
    try { return await Promise.race([late, read]); }
    finally { clearTimeout(timer); }               // a pending timer would keep the engine (and the phone) awake
  },
  kv: {
    get: (k) => { try { return CapacitorKV.get(k)?.value ?? null; } catch { return null; } },
    // Android rewrites the whole store file on each write (the stock lists included): an unchanged value is not written
    set: (k, v) => { try { if (CapacitorKV.get(k)?.value === v) return; } catch { /* write it */ } CapacitorKV.set(k, v); },
  },
  // actionTypeId: the plugin tells the app about a tap only when it is set (App.tsx opens the alerts list)
  // channelId: the alerts' own channel (AlertClock.java: shown at once, the normal notification sound)
  notify: (notes) => {
    const channelId = channelFor(loadConfig(env));
    CapacitorNotifications.schedule(notes.map((n) => ({ ...n, autoCancel: true, actionTypeId: "alert", smallIcon: "ic_stat_alert", channelId })));
  },
  now: () => Date.now(),
};

// The plugin reads a rejection's name and message.
const handle = (fn: (args: Record<string, unknown>) => Promise<unknown> | unknown) =>
  (resolve: (v?: unknown) => void, reject: (e?: unknown) => void, args: Record<string, unknown>) => {
    Promise.resolve().then(() => fn(args ?? {})).then((v) => resolve(v ?? {}),
      (e) => reject({ name: (e as Error)?.name || "Error", message: String((e as Error)?.message ?? e) }));
  };

addEventListener("check", handle((a) => check(env, a.manual ? MANUAL : {})));
addEventListener("configure", handle((a) => { saveConfig(env, a as unknown as Config); return { ok: true }; }));
addEventListener("mconfigure", handle((a) => { saveMarketConfig(env, a as unknown as MarketConfig); return { ok: true }; }));
addEventListener("universe", handle((a) => { saveUniverse(env, String(a.part ?? "us"), (a.list as Listed[]) ?? []); return { ok: true }; }));
addEventListener("status", handle(() => {
  const m = loadMarket(env), mc = loadMarketConfig(env);
  return { status: loadState(env).status, alerts: alertsOf(env), config: loadConfig(env),
    market: { status: m.status, alerts: m.alerts, queue: m.queue.length, dropped: m.dropped, pending: m.pending.length, stocks: mc ? scopeOf(mc, loadUniverse(env)).byTicker.size : 0 } };
}));
addEventListener("ingest", handle((a) => ({ alerts: ingestInsiders(env, String(a.ticker ?? ""), (a.transactions as YTx[]) ?? []) })));
// after the app read its stocks' insiders: what they found, as one notification
addEventListener("flush", handle(() => ({ note: flushNotes(env) })));
addEventListener("insidersFailed", handle((a) => ({ ok: insidersFailed(env, String(a.error ?? "")) })));
addEventListener("test", handle(() => { env.notify([{ id: 1, title: "ProjectInvest", body: "Notifications work. You will get alerts for your stocks here." }]); return { ok: true }; }));
