// The app's side of the home-screen widget (HomeWidget.java): what it shows, turning it on, and the holdings it
// needs to refresh its numbers on its own. Phone only; off until the user turns it on.
import { Capacitor, registerPlugin } from "@capacitor/core";
import type { Snapshot } from "../api";
import { getDevice } from "../device";
import { store } from "../local/storage";
import { cleanConfig, compute, extraSymbols, type WidgetConfig, type WidgetData, type WidgetSpec } from "./model";

type NativeState = { enabled: boolean; count: number; canPin: boolean; data: string; fetchedAt: number; ok?: boolean };
type Native = {
  status(): Promise<NativeState>;
  save(o: { config: string; spec?: string; data?: string; key?: string }): Promise<NativeState>;
  refresh(): Promise<NativeState>;
  enable(o: { on: boolean }): Promise<NativeState>;
  pin(): Promise<NativeState>;
};
const Plugin = registerPlugin<Native>("HomeWidget");
export const widgetHere = () => Capacitor.getPlatform() === "android";

const KEY = "widget.config";
export type WidgetState = { enabled: boolean; count: number; canPin: boolean; data: WidgetData | null; fetchedAt: number };
const parse = (s: NativeState): WidgetState => {
  let data: WidgetData | null = null;
  try { data = s.data ? (JSON.parse(s.data) as WidgetData) : null; } catch { /* none yet */ }
  return { enabled: !!s.enabled, count: s.count ?? 0, canPin: !!s.canPin, data, fetchedAt: s.fetchedAt ?? 0 };
};

/** Does the app hide money amounts (or lock itself)? Then the widget, which the lock does not cover, hides them too. */
export async function appHides(): Promise<boolean> {
  try { const d = await getDevice(); return !!(d.hide_amounts || d.lock); } catch { return false; }
}
export async function loadConfig(accent?: string): Promise<WidgetConfig> {
  return cleanConfig(await store.getJson<unknown>(KEY, null), accent, await appHides());
}
/** What the home screen gets: amounts hidden whenever the app hides them. */
const shown = async (c: WidgetConfig): Promise<WidgetConfig> => ((await appHides()) ? { ...c, hide: true } : c);
export async function widgetState(): Promise<WidgetState | null> {
  if (!widgetHere()) return null;
  try { return parse(await Plugin.status()); } catch { return null; }
}

/** Each holding's shares and its rate to the base currency (value / (shares x price)): Android redoes the math with new prices. */
export function specOf(snap: Snapshot, c: WidgetConfig, before: WidgetSpec["holdings"] = []): WidgetSpec {
  const gone = new Set(snap.missing_quotes ?? []);           // held, but no price this time: as it was last sent
  return {
    base: snap.base_currency, cash: snap.cash_value,
    holdings: [...snap.holdings.filter((h) => h.shares > 0 && h.price > 0).map((h) => {
      const fx = h.value / (h.shares * h.price);
      // the app's day starts from the buy price for shares bought today: the widget adds that difference to its start
      const adj = h.day_change == null ? 0 : h.value - h.day_change - h.shares * (h.prev_close ?? h.price) * fx;
      return { t: h.ticker, sh: h.shares, fx, cost: h.cost, p: h.price, pc: h.prev_close, ...(Math.abs(adj) > 1e-6 ? { adj } : {}) };
    }), ...before.filter((h) => gone.has(h.t))],
    extra: extraSymbols(c),
  };
}
/** What makes Android read Yahoo at once: new holdings, shares or symbols (not prices, rates or costs, which move all day). */
const keyOf = (s: WidgetSpec) => JSON.stringify([s.base, s.holdings.map((h) => [h.t, h.sh]), s.extra]);

/** The app's own prices for the stocks and markets the blocks show beyond the holdings (Android may read none). */
export async function extraQuotes(syms: string[]): Promise<WidgetSpec["xq"]> {
  if (!syms.length) return {};
  try {
    const { quotes } = await import("../local/yahoo");
    const r = await quotes(syms);
    return Object.fromEntries(Object.entries(r.quotes).map(([s, q]) => [s, { p: q.price, pc: q.prev_close }]));
  } catch { return {}; }
}

const SENT = "widget.sent";
const sentBefore = () => store.getJson<WidgetSpec["holdings"]>(SENT, []);
let last: Snapshot | null = null;
let synced = { key: "", at: 0 };

/** Called with every new snapshot (App.tsx): hands the widget its holdings when it is on. Cheap: no request here. */
export async function syncWidget(snap: Snapshot, accent?: string): Promise<void> {
  last = snap;
  if (!widgetHere()) return;
  try {
    const c = await loadConfig(accent), spec = specOf(snap, c, await sentBefore()), key = keyOf(spec);
    // the same holdings within 5 minutes: nothing to tell (prices alone do not need a redraw every refresh)
    if (key === synced.key && Date.now() - synced.at < 5 * 60_000) return;
    const st = await Plugin.status();
    if (!st.enabled) return;
    spec.xq = await extraQuotes(spec.extra);
    await Plugin.save({ config: JSON.stringify(await shown(c)), spec: JSON.stringify(spec), data: JSON.stringify(compute(spec, {}, Date.now())), key });
    synced = { key, at: Date.now() };
    await store.setJson(SENT, spec.holdings);
  } catch { /* the widget keeps its last picture */ }
}
/** "Hide money amounts" or the app lock was turned on or off: the home screen follows at once. */
export async function privacyChanged(): Promise<void> {
  if (!widgetHere()) return;
  try { if ((await Plugin.status()).enabled) await Plugin.save({ config: JSON.stringify(await shown(await loadConfig())) }); } catch { /* the next sync does it */ }
}
/** The editor saves: the config (and the spec, when the blocks need new symbols). */
export async function saveWidget(c: WidgetConfig, snap: Snapshot | null = last): Promise<WidgetState | null> {
  await store.setJson(KEY, c);
  if (!widgetHere()) return null;
  try {
    const on = (await Plugin.status()).enabled;
    // the holdings go to Android only while the widget is on
    const spec = on && snap ? specOf(snap, c, await sentBefore()) : null;
    if (spec) spec.xq = await extraQuotes(spec.extra);
    return parse(await Plugin.save({ config: JSON.stringify(await shown(c)), ...(spec && snap ? { spec: JSON.stringify(spec), data: JSON.stringify(compute(spec, {}, Date.now())), key: keyOf(spec) } : {}) }));
  } catch { return null; }
}
export async function enableWidget(on: boolean): Promise<WidgetState | null> {
  if (!widgetHere()) return null;
  if (!on) await store.remove(SENT);
  try { return parse(await Plugin.enable({ on })); } catch { return null; }
}
export async function pinWidget(): Promise<{ ok: boolean; state: WidgetState } | null> {
  if (!widgetHere()) return null;
  try { const s = await Plugin.pin(); return { ok: !!s.ok, state: parse(s) }; } catch { return null; }
}
export async function refreshWidget(): Promise<void> {
  if (!widgetHere()) return;
  try { await Plugin.refresh(); } catch { /* next time */ }
}
