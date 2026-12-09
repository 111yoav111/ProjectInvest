// The phone's own choices that live outside the portfolio document: theses, saved planets, alert choices, price alerts
// and the weekly recap. A phone backup carries them so a new phone gets everything back; a PC import ignores them.
import { store } from "./storage";
import { cleanSaved } from "./planets";
import { cleanPrefs } from "../weekly/model";

export const EXTRA_KEYS = ["pi.theses.v1", "pi.planets", "pi.notify", "pi.notify.market", "weekly.prefs", "pi.price-alerts"] as const;
export type Extras = Partial<Record<(typeof EXTRA_KEYS)[number], unknown>>;

const plain = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export async function readExtras(): Promise<Extras> {
  const out: Extras = {};
  for (const k of EXTRA_KEYS) {
    const got = await store.readJson<unknown>(k);
    if (got.state === "ok") out[k] = got.value;
  }
  return out;
}

/**
 * Puts a backup's extras back, each checked for its shape (anything else in the file is ignored). Alerts come back
 * switched off (this phone has to grant the notification permission first); the weekly recap counts from now.
 */
export async function writeExtras(x: unknown): Promise<string[]> {
  if (!plain(x)) return [];
  const done: string[] = [];
  const th = x["pi.theses.v1"];
  if (plain(th)) { await store.setJson("pi.theses.v1", Object.fromEntries(Object.entries(th).filter(([, t]) => plain(t)))); done.push("theses"); }
  if (Array.isArray(x["pi.planets"])) { await store.setJson("pi.planets", cleanSaved(x["pi.planets"])); done.push("planets"); }
  const n = x["pi.notify"], m = x["pi.notify.market"];
  if (plain(n)) { await store.setJson("pi.notify", { ...n, enabled: false }); done.push("alert choices"); }
  if (plain(m)) await store.setJson("pi.notify.market", { ...m, on: false });
  const pa = x["pi.price-alerts"];
  if (plain(pa)) {
    const pos = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
    const ok = Object.fromEntries(Object.entries(pa).flatMap(([t, a]) => {
      if (!plain(a) || !/^[A-Z0-9.\-=^]{1,24}$/.test(t)) return [];
      const below = pos(a.below), above = pos(a.above);
      return below == null && above == null ? [] : [[t, { ticker: t, below, above, below_hit: null, above_hit: null }]];
    }));
    await store.setJson("pi.price-alerts", ok); done.push("price alerts");
  }
  const w = x["weekly.prefs"];
  if (plain(w)) { const c = cleanPrefs(w), now = Date.now(); await store.setJson("weekly.prefs", { ...c, seen: now, since: c.on ? now : 0 }); done.push("weekly recap"); }
  return done;
}
