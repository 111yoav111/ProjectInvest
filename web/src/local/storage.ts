// On-phone storage. The whole portfolio is one small JSON document (a few KB):
// transactions, cash, watchlist, settings, saved reports. It lives in the app's
// private storage (Android SharedPreferences via @capacitor/preferences), which
// other apps cannot read. Nothing is uploaded anywhere.
import { Capacitor } from "@capacitor/core";
import { Preferences } from "@capacitor/preferences";

export interface KV {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

const prefs: KV = {
  get: async (key) => (await Preferences.get({ key })).value,
  set: (key, value) => Preferences.set({ key, value }),
  remove: (key) => Preferences.remove({ key }),
};

const local: KV = {
  get: async (key) => { try { return localStorage.getItem(key); } catch { return null; } },
  set: async (key, value) => { try { localStorage.setItem(key, value); } catch { /* private mode */ } },
  remove: async (key) => { try { localStorage.removeItem(key); } catch { /* ignore */ } },
};

export function memoryKV(): KV {
  const m = new Map<string, string>();
  return {
    get: async (k) => m.get(k) ?? null,
    set: async (k, v) => { m.set(k, v); },
    remove: async (k) => { m.delete(k); },
  };
}

let kv: KV = Capacitor.isNativePlatform() ? prefs : local;
export function setKV(k: KV) { kv = k; }
export const store = {
  get: (k: string) => kv.get(k),
  set: (k: string, v: string) => kv.set(k, v),
  remove: (k: string) => kv.remove(k),
  async getJson<T>(k: string, dflt: T): Promise<T> {
    const v = await kv.get(k);
    if (!v) return dflt;
    try { return JSON.parse(v) as T; } catch { return dflt; }
  },
  /** Like getJson, but says whether the value was missing or could not be read (so it is never overwritten by mistake). */
  async readJson<T>(k: string): Promise<{ state: "missing" } | { state: "ok"; value: T } | { state: "bad"; raw: string }> {
    const v = await kv.get(k);
    if (!v) return { state: "missing" };
    try { return { state: "ok", value: JSON.parse(v) as T }; } catch { return { state: "bad", raw: v }; }
  },
  setJson: (k: string, v: unknown) => kv.set(k, JSON.stringify(v)),
};
