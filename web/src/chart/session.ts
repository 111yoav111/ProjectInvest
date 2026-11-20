// Chart sessions: the advisor teaches and analyzes on the user's live chart.
// - The page sends the chart's state with each question, compactly (`chartContext`): the price summary and swings
//   only when they changed since the last message of the session.
// - The advisor answers in plain text plus one ```chart block of short commands (`parseAnswer`), which the page
//   checks (unknown or malformed lines are dropped) and draws on its own layer, step by step.
import type { Bar } from "./indicators";

export type AiPt = { t: number; p: number };                  // t: chart time (exchange clock as UTC seconds)
export type AiDraw =
  | { k: "hline"; p: number; label: string }
  | { k: "line"; a: AiPt; b: AiPt; label: string }
  | { k: "zone"; from: number; to: number; label: string; lo?: number; hi?: number }
  | { k: "mark"; t: number; pos: "above" | "below"; label: string };
export type AiCmd =
  | AiDraw
  | { k: "ind"; id: string; params: number[] }
  | { k: "noind"; id: string }
  | { k: "view"; range: string; interval?: string }
  | { k: "focus"; from: number; to: number }
  | { k: "compare"; ticker: string }
  | { k: "step"; title: string }
  | { k: "clear" };

const DATE = /^\d{4}-\d{2}-\d{2}$/, TIME = /^\d{2}:\d{2}$/;
const INTERVALS = new Set(["1m", "5m", "15m", "30m", "1h", "1d", "1wk", "1mo"]);
const RANGE = /^(1D|5D|1M|3M|6M|YTD|1Y|2Y|5Y|10Y|MAX|\d{1,3}[DWMY])$/i;
const MAX_CMDS = 40, MAX_LABEL = 60;

/** "YYYY-MM-DD" (+ "HH:MM") on the exchange's clock -> chart time; null when not a real date. */
export function chartTime(date: string, time?: string): number | null {
  if (!DATE.test(date) || (time && !TIME.test(time))) return null;
  const t = Date.parse(`${date}T${time ?? "00:00"}:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === date ? t / 1000 : null;
}
const num = (s: string | undefined): number | null => (s != null && /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null);
const clip = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_LABEL);

/** Words of one line; "quoted text" is one word. */
function words(line: string): string[] {
  const out: string[] = [];
  for (const m of line.matchAll(/"([^"]*)"|(\S+)/g)) out.push(m[1] ?? m[2]);
  return out;
}
/** Takes a date (and a following HH:MM) from the front of `w`: chart time or null. */
function takeDate(w: string[]): number | null {
  const d = w.shift();
  if (!d) return null;
  if (w[0] && TIME.test(w[0])) return chartTime(d, w.shift());
  return chartTime(d);
}

/** One command line -> a command, or null (anything unknown or malformed is dropped). */
export function parseCommand(line: string): AiCmd | null {
  const w = words(line.trim());
  const k = w.shift()?.toLowerCase();
  switch (k) {
    case "clear": return { k: "clear" };
    case "hline": { const p = num(w[0]); return p == null ? null : { k: "hline", p, label: clip(w[1]) }; }
    case "line": {
      const ta = takeDate(w), pa = num(w.shift()), tb = takeDate(w), pb = num(w.shift());
      return ta == null || pa == null || tb == null || pb == null || ta === tb ? null
        : { k: "line", a: { t: ta, p: pa }, b: { t: tb, p: pb }, label: clip(w[0]) };
    }
    case "zone": {
      const a = takeDate(w), b = takeDate(w);
      if (a == null || b == null) return null;
      const label = w.length && num(w[0]) == null ? clip(w.shift()) : "";
      const lo = num(w[0]), hi = num(w[1]);
      return { k: "zone", from: Math.min(a, b), to: Math.max(a, b), label, ...(lo != null && hi != null ? { lo: Math.min(lo, hi), hi: Math.max(lo, hi) } : {}) };
    }
    case "mark": {
      const t = takeDate(w), pos = w.shift()?.toLowerCase();
      return t == null || (pos !== "above" && pos !== "below") ? null : { k: "mark", t, pos, label: clip(w[0]) };
    }
    case "ind": {
      const id = w.shift()?.toLowerCase();
      const params = w.map(num).filter((x): x is number => x != null).slice(0, 4);
      return id && /^[a-z]{2,12}$/.test(id) ? { k: "ind", id, params } : null;
    }
    case "noind": { const id = w[0]?.toLowerCase(); return id && /^[a-z]{2,12}$/.test(id) ? { k: "noind", id } : null; }
    case "view": {
      const range = w[0]?.toUpperCase(), iv = w[1]?.toLowerCase();
      if (!range || !RANGE.test(range)) return null;
      return { k: "view", range, ...(iv && INTERVALS.has(iv) ? { interval: iv } : {}) };
    }
    case "focus": { const a = takeDate(w), b = takeDate(w); return a == null || b == null ? null : { k: "focus", from: Math.min(a, b), to: Math.max(a, b) }; }
    case "compare": { const t = w[0]?.toUpperCase(); return t && /^[A-Z0-9.^=-]{1,15}$/.test(t) ? { k: "compare", ticker: t } : null; }
    case "step": return { k: "step", title: clip(w.join(" ")) || "Next" };
    default: return null;
  }
}

/** An answer -> its text (without the drawing blocks) and its commands, in order. */
export function parseAnswer(answer: string): { text: string; cmds: AiCmd[] } {
  const cmds: AiCmd[] = [];
  const text = answer.replace(/```chart[^\n]*\n([\s\S]*?)(```|$)/g, (_, body: string) => {
    for (const line of body.split("\n")) {
      const c = line.trim() && !line.trim().startsWith("#") ? parseCommand(line) : null;
      if (c && cmds.length < MAX_CMDS) cmds.push(c);
    }
    return "";
  }).replace(/\n{3,}/g, "\n\n").trim();
  return { text, cmds };
}

/** The question as the user typed it (the <chart> state block is for the advisor only). */
export const questionOf = (message: string) => message.replace(/^<chart>[\s\S]*?<\/chart>\s*/, "");

// ---------------------------------------------------------------- the layer the advisor draws on
export type Layer = { draws: { d: AiDraw; n: number; step: number }[]; steps: string[]; step: number };
export const emptyLayer = (): Layer => ({ draws: [], steps: [], step: 0 });
/**
 * Applies one answer's commands to the layer. Drawings are numbered in order (the advisor refers to them by number);
 * commands after the n-th `step` belong to step n and show when the user reaches it. Returns the new layer and
 * the commands that act on the chart itself (indicators, view, focus, compare), with their step.
 */
export function applyAnswer(layer: Layer, cmds: AiCmd[], revealAll = false): { layer: Layer; actions: { c: AiCmd; step: number }[]; cleared: boolean } {
  let draws = layer.draws, steps = layer.steps, base = steps.length, cleared = false;
  let step = base;                        // commands before this answer's first `step` show at once
  let actions: { c: AiCmd; step: number }[] = [];
  let n = draws.reduce((m, d) => Math.max(m, d.n), 0);
  for (const c of cmds) {
    if (c.k === "clear") { draws = []; steps = []; base = 0; step = 0; n = 0; actions = []; cleared = true; continue; }
    if (c.k === "step") { steps = [...steps, c.title]; step = steps.length; continue; }
    if (c.k === "hline" || c.k === "line" || c.k === "zone" || c.k === "mark") draws = [...draws, { d: c, n: ++n, step }];
    else actions.push({ c, step });
  }
  // A new answer shows every earlier step, then opens at its own first step (if it has steps); a replayed
  // session shows everything.
  const added = steps.length - base;
  return { layer: { draws, steps, step: revealAll || !added ? steps.length : base + 1 }, actions, cleared };
}
export const visibleDraws = (l: Layer) => l.draws.filter((x) => x.step <= l.step);

// ---------------------------------------------------------------- what the advisor is told about the chart
const f2 = (x: number) => (Math.abs(x) >= 1 ? x.toFixed(2) : x.toPrecision(4));
const day = (t: number, intraday: boolean) => new Date(t * 1000).toISOString().slice(0, intraday ? 16 : 10).replace("T", " ");

/** Swing highs and lows: a turn counts once price moved `pct` against it (zigzag). Oldest first, at most `max`. */
export function swings(bars: Bar[], pct: number, max = 24): { i: number; kind: "H" | "L"; p: number }[] {
  const out: { i: number; kind: "H" | "L"; p: number }[] = [];
  if (bars.length < 3) return out;
  let dir = 0, ext = 0;                  // dir 1 = looking for a high, -1 = a low; ext = index of the extreme so far
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i];
    if (dir >= 0 && b.h >= bars[ext].h) { if (dir === 0) dir = 1; ext = i; }
    else if (dir <= 0 && b.l <= bars[ext].l) { if (dir === 0) dir = -1; ext = i; }
    if (dir === 1 && b.l <= bars[ext].h * (1 - pct)) { out.push({ i: ext, kind: "H", p: bars[ext].h }); dir = -1; ext = i; }
    else if (dir === -1 && b.h >= bars[ext].l * (1 + pct)) { out.push({ i: ext, kind: "L", p: bars[ext].l }); dir = 1; ext = i; }
  }
  return out.slice(-max);
}

/** Bars merged into at most `max` rows (first open, highest high, lowest low, last close), as "date,o,h,l,c" lines. */
export function summary(bars: Bar[], max: number, intraday: boolean): { rows: string; per: number } {
  const per = Math.max(1, Math.ceil(bars.length / max));
  const lines: string[] = [];
  for (let a = 0; a < bars.length; a += per) {
    const g = bars.slice(a, a + per);
    lines.push([day(g[0].t, intraday), f2(g[0].o), f2(Math.max(...g.map((x) => x.h))), f2(Math.min(...g.map((x) => x.l))), f2(g[g.length - 1].c)].join(","));
  }
  return { rows: lines.join("\n"), per };
}

export type ChartState = {
  ticker: string; interval: string; range: string; currency: string; tz: string | null;
  bars: Bar[];                          // the bars on screen (chart clock)
  indicators: { label: string; values: (number | null)[] }[];   // latest values
  layers: string[];                     // e.g. "look-alikes: no different from random periods"
  userDraws: string[];                  // the user's own drawings, in words
  pointer: AiPt | null;                 // the bar the user pointed at
  aiDraws: string[];                    // what the advisor has drawn so far (numbered)
  position: string | null;              // e.g. "10 shares at 100.00"
};
/** The <chart> block sent with a question. `seriesKey` is what the advisor already has: the summary is resent only when it differs. */
export function chartContext(s: ChartState, lastSeriesKey: string | null): { text: string; seriesKey: string } {
  const b = s.bars, n = b.length, intraday = !["1d", "1wk", "1mo"].includes(s.interval);
  const seriesKey = n ? `${s.ticker}|${s.interval}|${b[0].t}|${b[n - 1].t}|${b[n - 1].c}` : "";
  const L: string[] = [`${s.ticker} · ${s.interval} bars · range ${s.range} · ${s.currency}${s.tz ? ` · exchange time ${s.tz}` : ""}`];
  if (n) {
    const last = b[n - 1], prev = n > 1 ? b[n - 2].c : null;
    let hi = 0, lo = 0;
    for (let i = 1; i < n; i++) { if (b[i].h > b[hi].h) hi = i; if (b[i].l < b[lo].l) lo = i; }
    L.push(`on screen ${day(b[0].t, intraday)} .. ${day(last.t, intraday)} (${n} bars) · last ${day(last.t, intraday)} O ${f2(last.o)} H ${f2(last.h)} L ${f2(last.l)} C ${f2(last.c)}${prev ? ` (${((last.c / prev - 1) * 100).toFixed(2)}% vs prior bar)` : ""}`);
    L.push(`high ${f2(b[hi].h)} on ${day(b[hi].t, intraday)} · low ${f2(b[lo].l)} on ${day(b[lo].t, intraday)} · change ${((last.c / b[0].o - 1) * 100).toFixed(1)}%`);
  }
  if (s.indicators.length) L.push(`indicators (last): ${s.indicators.map((x) => `${x.label} ${x.values.map((v) => (v == null ? "-" : f2(v))).join("/")}`).join("; ")}`);
  if (s.layers.length) L.push(`layers: ${s.layers.join("; ")}`);
  if (s.position) L.push(`user's position: ${s.position}`);
  L.push(`user's drawings: ${s.userDraws.length ? s.userDraws.join("; ") : "none"}`);
  if (s.pointer) {
    const i = n ? b.findIndex((x) => x.t >= s.pointer!.t) : -1;
    L.push(`user points at ${day(s.pointer.t, intraday)} price ${f2(s.pointer.p)}${i >= 0 ? ` (bar O ${f2(b[i].o)} H ${f2(b[i].h)} L ${f2(b[i].l)} C ${f2(b[i].c)})` : ""}`);
  }
  if (s.aiDraws.length) L.push(`your drawings on screen: ${s.aiDraws.join("; ")}`);
  if (n && seriesKey !== lastSeriesKey) {
    const sm = summary(b, 60, intraday);
    // swing size: a bit more than the typical bar range, so only real turns count
    const typical = b.slice(-Math.min(n, 60)).reduce((a, x) => a + (x.h - x.l) / x.c, 0) / Math.min(n, 60);
    const sw = swings(b, Math.max(0.02, typical * 2.5));
    L.push(`price summary (${sm.per === 1 ? "one row per bar" : `each row ${sm.per} bars`}) date,o,h,l,c:\n${sm.rows}`);
    if (sw.length) L.push(`swings: ${sw.map((x) => `${day(b[x.i].t, intraday)} ${x.kind} ${f2(x.p)}`).join("; ")}`);
  } else if (n) L.push("price summary: unchanged since your last message");
  return { text: `<chart>\n${L.join("\n")}\n</chart>`, seriesKey };
}
