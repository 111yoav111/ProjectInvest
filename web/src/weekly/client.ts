// The weekly recap's data and its moment (phone). Gathered only when a recap is due or the studio shows its preview:
// the week's values, each holding's week, the S&P 500, the coming earnings and the week's alerts.
import { Capacitor, registerPlugin } from "@capacitor/core";
import { api, type Snapshot } from "../api";
import { store } from "../local/storage";
import { cleanPrefs, due, nextDue, seriesPct, summarize, weekOf, type Recap, type WeeklyPrefs } from "./model";

const KEY = "weekly.prefs";
const accentHex = () => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#3987e5";
export async function getWeekly(): Promise<WeeklyPrefs> { return cleanPrefs(await store.getJson<unknown>(KEY, null), accentHex()); }

type Bell = { set(o: { on: boolean; at: number }): Promise<void> };
const WeeklyBell = registerPlugin<Bell>("WeeklyBell");
/** Saves the choices and sets (or clears) Android's notification for the next recap. */
export async function setWeekly(p: WeeklyPrefs): Promise<WeeklyPrefs> {
  const was = await getWeekly();
  const next = { ...p, since: p.on && !was.on ? Date.now() : p.on ? p.since : 0 };
  await store.setJson(KEY, next);
  if (Capacitor.getPlatform() === "android") {
    try { await WeeklyBell.set({ on: next.on && next.notify, at: nextDue(Date.now(), next.day, next.hour) }); } catch { /* the pop-up still comes */ }
  }
  window.dispatchEvent(new Event("pi:weekly"));
  return next;
}
export async function markSeen(at: number): Promise<void> {
  const p = await getWeekly();
  await store.setJson(KEY, { ...p, seen: Math.max(p.seen, at) });
}
/** The due moment of a recap waiting to be shown, or null. */
export async function dueNow(): Promise<number | null> { return due(await getWeekly(), Date.now()); }

/** At most a few requests at a time (and the whole thing is one card a week). */
async function each<T, R>(xs: T[], n: number, f: (x: T) => Promise<R>): Promise<(R | null)[]> {
  const out: (R | null)[] = new Array(xs.length).fill(null);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => {
    while (i < xs.length) { const k = i++; try { out[k] = await f(xs[k]); } catch { out[k] = null; } }
  }));
  return out;
}
/** The recap for the week that ended at `at`, with only the parts the user turned on. */
export async function gather(snap: Snapshot, p: WeeklyPrefs, at: number): Promise<Recap> {
  const on = new Set(p.sections.filter((s) => s.on).map((s) => s.k)), week = weekOf(at);
  const top = [...snap.holdings].sort((a, b) => b.value - a.value).slice(0, 25).map((h) => h.ticker);
  const [hist, moves, market, ahead, alerts] = await Promise.all([
    api.history("1M", "current").catch(() => ({ base_currency: snap.base_currency, mode: "current", points: [] })),
    on.has("best") ? each(top, 4, async (t) => [t, seriesPct((await api.stockSeries(t, "5D")).points)] as const) : Promise.resolve([]),
    on.has("market") ? api.stockSeries("^GSPC", "5D").then((s) => seriesPct(s.points)).catch(() => null) : Promise.resolve(null),
    on.has("ahead") ? each(top.slice(0, 12), 3, async (t) => { const c = await api.stockCalendar(t); return c.earnings.next ? { t, date: c.earnings.next } : null; }) : Promise.resolve([]),
    on.has("alerts") ? weekAlerts(at) : Promise.resolve({ n: 0, top: null }),
  ]);
  const mv: Record<string, number> = {};
  for (const m of moves) if (m && m[1] != null) mv[m[0]] = m[1];
  return summarize(hist, week, mv, market, ahead.filter((a): a is { t: string; date: string } => !!a), alerts);
}
async function weekAlerts(at: number): Promise<{ n: number; top: string | null }> {
  const [{ status }, { feedOf }] = await Promise.all([import("../notify/client"), import("../notify/feed")]);
  const s = await status();
  if (!s) return { n: 0, top: null };
  const items = feedOf(s.alerts, s.market?.alerts ?? []).filter((x) => x.at > at - 7 * 86400000 && x.at <= at + 3600000);
  const pick = items.find((x) => x.urgent && x.mine) ?? items.find((x) => x.mine) ?? items[0];
  return { n: items.length, top: pick ? `${pick.ticker} ${pick.title}` : null };
}
