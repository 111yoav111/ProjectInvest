// The weekly recap (phone): a short card that pops up once a week, at the day and hour the user picked, and is not
// in the app the rest of the time. Off until turned on. Pure rules here (tested); gathering is in client.ts.
import type { History } from "../api";

export type SectionKind = "headline" | "chart" | "streak" | "market" | "best" | "ahead" | "alerts";
export const SECTIONS: { k: SectionKind; name: string; icon: string }[] = [
  { k: "headline", name: "The week", icon: "◉" }, { k: "chart", name: "Graph", icon: "〰" }, { k: "streak", name: "Up / down days", icon: "●○" },
  { k: "market", name: "vs S&P 500", icon: "⚖" }, { k: "best", name: "Best & worst", icon: "🏆" }, { k: "ahead", name: "Earnings ahead", icon: "📅" },
  { k: "alerts", name: "Alerts", icon: "🔔" },
];
export type Look = { bg: string; bg2: string | null; ink: "light" | "dark"; chart: "area" | "line" | "bars" };
export const LOOKS: { name: string; look: (accent: string) => Look }[] = [
  { name: "App", look: (a) => ({ bg: "#0a0a0c", bg2: a, ink: "light", chart: "area" }) },
  { name: "Aurora", look: () => ({ bg: "#1d2b64", bg2: "#1fae7a", ink: "light", chart: "area" }) },
  { name: "Sunset", look: () => ({ bg: "#ff7a59", bg2: "#8f3fd1", ink: "light", chart: "line" }) },
  { name: "Ocean", look: () => ({ bg: "#0b3d91", bg2: "#13b5c9", ink: "light", chart: "bars" }) },
  { name: "Paper", look: () => ({ bg: "#f6f3ea", bg2: null, ink: "dark", chart: "line" }) },
  { name: "Mono", look: () => ({ bg: "#111111", bg2: null, ink: "light", chart: "bars" }) },
];
export type WeeklyPrefs = {
  on: boolean; day: number; hour: number;           // local time; day 0 = Sunday
  notify: boolean;                                   // an Android notification when it is ready
  sections: { k: SectionKind; on: boolean }[];
  look: Look;
  since: number;                                     // when it was turned on (ms): no recap for weeks before that
  seen: number;                                      // the due moment last shown (ms)
};
export function defaultPrefs(accent = "#3987e5"): WeeklyPrefs {
  const on = new Set<SectionKind>(["headline", "chart", "best", "ahead"]);
  return { on: false, day: 5, hour: 17, notify: true, since: 0, seen: 0, look: LOOKS[0].look(accent),
    sections: SECTIONS.map((s) => ({ k: s.k, on: on.has(s.k) })) };
}
export function cleanPrefs(x: unknown, accent?: string): WeeklyPrefs {
  const d = defaultPrefs(accent);
  if (!x || typeof x !== "object") return d;
  const o = x as Partial<WeeklyPrefs>, l = (o.look ?? {}) as Partial<Look>;
  const hex = (v: unknown, f: string | null) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : f);
  const known = new Set(SECTIONS.map((s) => s.k)), got = (Array.isArray(o.sections) ? o.sections : []).filter((s) => s && known.has(s.k));
  const seen = new Set(got.map((s) => s.k));
  return {
    on: !!o.on, notify: o.notify !== false,
    day: Number.isInteger(o.day) && o.day! >= 0 && o.day! <= 6 ? o.day! : d.day,
    hour: Number.isInteger(o.hour) && o.hour! >= 0 && o.hour! <= 23 ? o.hour! : d.hour,
    since: Number(o.since) || 0, seen: Number(o.seen) || 0,
    sections: [...got.map((s) => ({ k: s.k, on: !!s.on })), ...d.sections.filter((s) => !seen.has(s.k))],
    look: { bg: hex(l.bg, d.look.bg)!, bg2: hex(l.bg2, null), ink: l.ink === "dark" ? "dark" : "light",
      chart: l.chart === "line" || l.chart === "bars" ? l.chart : "area" },
  };
}

/** The latest due moment at or before `now`: the chosen weekday and hour, local time. */
export function lastDue(now: number, day: number, hour: number): number {
  const d = new Date(now);
  d.setHours(hour, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() - day + 7) % 7));
  if (d.getTime() > now) d.setDate(d.getDate() - 7);
  return d.getTime();
}
export const nextDue = (now: number, day: number, hour: number) => {
  const d = new Date(lastDue(now, day, hour));
  d.setDate(d.getDate() + 7);
  return d.getTime();
};
/** Is a recap waiting? (on, its moment has come, not shown yet, and the moment is after it was turned on) */
export function due(p: WeeklyPrefs, now: number): number | null {
  if (!p.on) return null;
  const at = lastDue(now, p.day, p.hour);
  // once a week: never a second card within 5 days of the last one (also after the day or hour is changed)
  return at > p.seen && at - p.seen > 5 * 86400000 && at >= p.since ? at : null;
}

// ---------------------------------------------------------------- the summary
export type Recap = {
  from: string; to: string; base: string;
  start: number | null; end: number | null; change: number | null; pct: number | null;
  points: { date: string; value: number }[];        // the week's daily values, starting with the close before it
  days: (1 | -1 | 0)[];                              // each day of the week: up, down, flat
  best: { t: string; pct: number } | null; worst: { t: string; pct: number } | null;
  market: number | null;                             // the S&P 500 over the same days (%)
  ahead: { t: string; date: string }[];              // earnings in the next 7 days
  alerts: { n: number; top: string | null };
};
const iso = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const r2 = (x: number) => Math.round(x * 100) / 100;
const dayShift = (ms: number, days: number) => { const d = new Date(ms); d.setDate(d.getDate() + days); return d.getTime(); };
/**
 * The week that ends at `at`: seven calendar days up to that day, or up to the day before when the moment is before
 * the afternoon (that day's close is not in yet, and the card would change with the time it is opened).
 */
export function weekOf(at: number): { from: string; to: string } {
  const end = new Date(at).getHours() < 16 ? dayShift(at, -1) : at;
  return { from: iso(dayShift(end, -6)), to: iso(end) };
}
/** A stock's move over the week from its daily points: the last close before `from` to the last close up to `to`. */
export function weekMove(points: { t: number; p: number; ext?: boolean }[], week: { from: string; to: string }): number | null {
  const ps = points.filter((x) => !x.ext && Number.isFinite(x.p)).map((x) => ({ d: iso(x.t * 1000), p: x.p }));
  const before = ps.filter((x) => x.d < week.from), upto = ps.filter((x) => x.d <= week.to);
  const a = before.length ? before[before.length - 1].p : null, b = upto.length ? upto[upto.length - 1].p : null;
  return a && b != null && upto[upto.length - 1].d >= week.from ? ((b - a) / a) * 100 : null;
}
export function summarize(h: History, week: { from: string; to: string }, moves: Record<string, number>, market: number | null,
                          ahead: { t: string; date: string }[], alerts: { n: number; top: string | null }): Recap {
  const pts = h.points.filter((p) => p.date <= week.to);
  const before = pts.filter((p) => p.date < week.from), inside = pts.filter((p) => p.date >= week.from);
  const first = before.length ? before[before.length - 1] : inside[0];
  const points = first ? [first, ...inside.filter((p) => p !== first)] : [];
  const start = points.length ? points[0].value : null, end = points.length ? points[points.length - 1].value : null;
  const days = points.slice(1).map((p, i) => (p.value > points[i].value ? 1 : p.value < points[i].value ? -1 : 0) as 1 | -1 | 0);
  const ranked = Object.entries(moves).filter(([, v]) => Number.isFinite(v)).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const best = ranked.length ? { t: ranked[0][0], pct: r2(ranked[0][1]) } : null;
  const worst = ranked.length > 1 ? { t: ranked[ranked.length - 1][0], pct: r2(ranked[ranked.length - 1][1]) } : null;
  return {
    ...week, base: h.base_currency, start, end,
    change: start != null && end != null ? r2(end - start) : null,
    pct: start && end != null ? r2(((end - start) / start) * 100) : null,
    points, days, best, worst, market: market == null ? null : r2(market),
    ahead: ahead.filter((a) => a.date > week.to && a.date <= iso(dayShift(Date.parse(`${week.to}T12:00:00`), 7))).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.t < b.t ? -1 : 1)).slice(0, 4),
    alerts,
  };
}
/** One look at the week, as an emoji. */
export const mood = (pct: number | null) => (pct == null ? "🗓" : pct >= 3 ? "🚀" : pct > 0.25 ? "📈" : pct > -0.25 ? "😐" : pct > -3 ? "📉" : "🧊");
/** A series' change from its first to its last point (%). */
export function seriesPct(points: { p: number; ext?: boolean }[]): number | null {
  const ps = points.filter((x) => !x.ext && Number.isFinite(x.p));
  if (ps.length < 2 || ps[0].p === 0) return null;
  return ((ps[ps.length - 1].p - ps[0].p) / ps[0].p) * 100;
}
