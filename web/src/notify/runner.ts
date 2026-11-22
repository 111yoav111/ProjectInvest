// The background runner: a small JavaScript engine (no web page) that Android starts about every 30 minutes when
// the phone has a network (WorkManager, batched with other apps). Built on its own into dist/runners/background.js
// (vite.runner.config.ts); capacitor.config.ts points the BackgroundRunner plugin at it. Events:
//   check      a run (scheduled by Android, or sent by the app when it opens)
//   configure  the app sends what to watch (Settings > Notifications)
//   status     the app asks for the last run and the recent alerts
//   ingest     the app hands over insiders it read itself (when this engine cannot open Yahoo's session)
//   test       a test notification
import { alertsOf, check, ingestInsiders, loadConfig, loadState, saveConfig, type Config, type Env } from "./watch";

declare const CapacitorKV: { get(k: string): { value: string } | null; set(k: string, v: string): void };
declare const CapacitorNotifications: { schedule(n: { id: number; title: string; body: string; group?: string; autoCancel?: boolean }[]): void };
declare function addEventListener(event: string, fn: (resolve: (v?: unknown) => void, reject: (e?: unknown) => void, args: Record<string, unknown>) => void): void;

const env: Env = {
  async get(url, headers) {
    const r = await fetch(url, { method: "GET", headers: headers ?? {} });
    const text = await r.text();
    return { status: r.status, text, header: (name) => { try { return r.headers?.get?.(name) ?? null; } catch { return null; } } };
  },
  kv: {
    get: (k) => { try { return CapacitorKV.get(k)?.value ?? null; } catch { return null; } },
    set: (k, v) => CapacitorKV.set(k, v),
  },
  notify: (notes) => CapacitorNotifications.schedule(notes.map((n) => ({ ...n, autoCancel: true }))),
  now: () => Date.now(),
};

const handle = (fn: (args: Record<string, unknown>) => Promise<unknown> | unknown) =>
  (resolve: (v?: unknown) => void, reject: (e?: unknown) => void, args: Record<string, unknown>) => {
    Promise.resolve().then(() => fn(args ?? {})).then((v) => resolve(v ?? {}), (e) => reject(String((e as Error)?.message ?? e)));
  };

addEventListener("check", handle(() => check(env)));
addEventListener("configure", handle((a) => { saveConfig(env, a as unknown as Config); return { ok: true }; }));
addEventListener("status", handle(() => ({ status: loadState(env).status, alerts: alertsOf(env), config: loadConfig(env) })));
addEventListener("ingest", handle((a) => ({ alerts: ingestInsiders(env, String(a.ticker ?? ""), (a.transactions as never[]) ?? []) })));
addEventListener("test", handle(() => { env.notify([{ id: 1, title: "ProjectInvest", body: "Notifications work. You will get alerts for your stocks here." }]); return { ok: true }; }));
