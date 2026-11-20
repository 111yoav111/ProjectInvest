// What the chart page remembers in this browser: its settings (one set for all symbols) and the
// drawings of each symbol. Only chart settings and the user's own lines: no market data is stored.
import type { Instance } from "./registry";

export type Pt = { t: number; p: number };            // t: the chart's time (exchange clock as UTC seconds), p: price
export type Drawing = { id: string; kind: "hline" | "trend" | "fib"; a: Pt; b?: Pt };
export type Prefs = {
  interval: string; range: string;
  type: "candles" | "hollow" | "heikin" | "bars" | "line" | "area" | "baseline";
  scale: "normal" | "log" | "pct" | "index";
  volume: boolean; mine: boolean; events: boolean; officials: boolean; insiders: boolean; magnet: boolean;
  // ProjectInvest's own layers: past look-alikes (pattern_engine), the usual time of the day's low (intraday_timing),
  // news, average crosses.
  lookalikes: boolean; usualLow: boolean; news: boolean; crosses: boolean; reports: boolean;
  indicators: Instance[];
};
export const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];

const PREFS = "pi_pro_chart";
const DRAW = "pi_pro_draw_";
export const DEFAULT_PREFS: Prefs = {
  interval: "auto", range: "1Y", type: "candles", scale: "normal", volume: true, mine: true, events: true,
  officials: false, insiders: false, magnet: false, lookalikes: false, usualLow: false, news: true, crosses: false, reports: true,
  indicators: [{ uid: "d1", id: "sma", params: { n: 50 } }, { uid: "d2", id: "sma", params: { n: 200 } }],
};
const TYPES = new Set(["candles", "hollow", "heikin", "bars", "line", "area", "baseline"]);
const SCALES = new Set(["normal", "log", "pct", "index"]);

const num = (x: unknown) => typeof x === "number" && Number.isFinite(x);
const pt = (x: unknown): x is Pt => !!x && num((x as Pt).t) && num((x as Pt).p);

/** Saved settings, with anything missing or malformed replaced by the default. */
export function parsePrefs(raw: string | null): Prefs {
  let v: Partial<Prefs> = {};
  try { v = JSON.parse(raw ?? "{}") ?? {}; } catch { v = {}; }
  const d = DEFAULT_PREFS;
  const bool = (k: keyof Prefs) => (typeof v[k] === "boolean" ? (v[k] as boolean) : (d[k] as boolean));
  return {
    interval: typeof v.interval === "string" ? v.interval : d.interval,
    range: typeof v.range === "string" ? v.range : d.range,
    type: TYPES.has(v.type as string) ? (v.type as Prefs["type"]) : d.type,
    scale: SCALES.has(v.scale as string) ? (v.scale as Prefs["scale"]) : d.scale,
    volume: bool("volume"), mine: bool("mine"), events: bool("events"), officials: bool("officials"), insiders: bool("insiders"), magnet: bool("magnet"),
    lookalikes: bool("lookalikes"), usualLow: bool("usualLow"), news: bool("news"), crosses: bool("crosses"), reports: bool("reports"),
    indicators: Array.isArray(v.indicators)
      ? v.indicators.filter((x) => x && typeof x.uid === "string" && typeof x.id === "string" && x.params && typeof x.params === "object").slice(0, 12)
      : d.indicators,
  };
}
export function parseDrawings(raw: string | null): Drawing[] {
  try {
    const v = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.filter((d) => d && typeof d.id === "string" && ["hline", "trend", "fib"].includes(d.kind) && pt(d.a) && (d.kind === "hline" || pt(d.b))).slice(0, 200) : [];
  } catch { return []; }
}

export function loadPrefs(): Prefs {
  try { return parsePrefs(localStorage.getItem(PREFS)); } catch { return parsePrefs(null); }
}
export function savePrefs(p: Prefs): void {
  try { localStorage.setItem(PREFS, JSON.stringify(p)); } catch { /* private mode: settings last for this visit */ }
}
export function loadDrawings(ticker: string): Drawing[] {
  try { return parseDrawings(localStorage.getItem(DRAW + ticker)); } catch { return []; }
}
export function saveDrawings(ticker: string, list: Drawing[]): void {
  try {
    if (list.length) localStorage.setItem(DRAW + ticker, JSON.stringify(list));
    else localStorage.removeItem(DRAW + ticker);
  } catch { /* private mode */ }
}
