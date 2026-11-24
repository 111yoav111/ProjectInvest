// The weekly recap's data and its moment (phone). Gathered only when a recap is due or the studio shows its preview:
// the week's values, each holding's week, the S&P 500, the coming earnings and the week's alerts.
import { Capacitor, registerPlugin } from "@capacitor/core";
import { api, type Snapshot } from "../api";
import { store } from "../local/storage";
import { cleanPrefs, due, lastDue, summarize, weekMove, weekOf, type Recap, type WeeklyPrefs } from "./model";

const KEY = "weekly.prefs";
const accentHex = () => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#3987e5";
export async function getWeekly(): Promise<WeeklyPrefs> { return cleanPrefs(await store.getJson<unknown>(KEY, null), accentHex()); }

type Bell = { set(o: { on: boolean; day: number; hour: number }): Promise<void> };
const WeeklyBell = registerPlugin<Bell>("WeeklyBell");
/** Android's notification for the next recap (set again on every app open: it follows clock changes). */
export async function armBell(p?: WeeklyPrefs): Promise<void> {
  if (Capacitor.getPlatform() !== "android") return;
  const w = p ?? await getWeekly();
  try { await WeeklyBell.set({ on: w.on && w.notify, day: w.day, hour: w.hour }); } catch { /* the pop-up still comes */ }
}
/**
 * Saves the studio's choices. What the studio did not change is taken from storage (a card closed meanwhile stays
 * seen), and a new day or hour that has already passed this week does not bring a second card.
 */
export async function setWeekly(p: WeeklyPrefs): Promise<WeeklyPrefs> {
  const was = await getWeekly(), now = Date.now();
  let seen = Math.max(was.seen, p.seen);
  if (p.on && was.on && (p.day !== was.day || p.hour !== was.hour)) seen = Math.max(seen, lastDue(now, p.day, p.hour));
  const next = { ...p, seen, since: p.on && !was.on ? now : p.on ? was.since : 0 };
  await store.setJson(KEY, next);
  await armBell(next);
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
  const top = [...snap.holdings].sort((a, b) => b.value - a.value).slice(0, 15).map((h) => h.ticker);
  const [hist, moves, market, ahead, alerts] = await Promise.all([
    api.history("1M", "current").catch(() => ({ base_currency: snap.base_currency, mode: "current", points: [] })),
    // daily closes over the same days as the headline (the close before the week to its last day)
    on.has("best") ? each(top, 4, async (t) => [t, weekMove((await api.stockSeries(t, "1M")).points, week)] as const) : Promise.resolve([]),
    on.has("market") ? api.stockSeries("^GSPC", "1M").then((s) => weekMove(s.points, week)).catch(() => null) : Promise.resolve(null),
    on.has("ahead") ? each(top.slice(0, 12), 3, async (t) => { const c = await api.stockCalendar(t); return c.earnings.next ? { t, date: c.earnings.next } : null; }) : Promise.resolve([]),
    on.has("alerts") ? weekAlerts(at).catch(() => ({ n: 0, top: null })) : Promise.resolve({ n: 0, top: null }),
  ]);
  const mv: Record<string, number> = {};
  for (const m of moves) if (m && m[1] != null) mv[m[0]] = m[1];
  return summarize(hist, week, mv, market, ahead.filter((a): a is { t: string; date: string } => !!a), alerts);
}
async function weekAlerts(at: number): Promise<{ n: number; top: string | null }> {
  const [{ status }, { feedOf }] = await Promise.all([import("../notify/client"), import("../notify/feed")]);
  const s = await status();
  if (!s) return { n: 0, top: null };
  // your own stocks' alerts (holdings, watchlist, followed); the whole-market list is in the Alerts tab
  const items = feedOf(s.alerts, s.market?.alerts ?? []).filter((x) => x.mine && x.at > at - 7 * 86400000 && x.at <= at + 3600000);
  const pick = items[0];
  return { n: items.length, top: pick ? `${pick.ticker} ${pick.title}` : null };
}
