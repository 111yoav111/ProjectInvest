// Chart sessions: the advisor teaches and analyzes on the user's live chart.
// - The page sends the chart's state with each question, compactly (`chartContext`): each part (price summary and
//   swings, layers, the user's drawings, position) is sent again only when it changed since the last message.
// - The advisor answers in plain text plus one ```chart block of short commands (`parseAnswer`), which the page
//   checks (unknown or malformed lines are dropped) and draws on its own layer, one teaching step at a time.
import { rsi, type Bar } from "./indicators";

export type AiPt = { t: number; p: number };                  // t: chart time (exchange clock as UTC seconds)
export type AiDraw =
  | { k: "hline"; p: number; label: string }
  | { k: "band"; lo: number; hi: number; label: string }
  | { k: "invalid"; p: number; label: string }
  | { k: "line"; a: AiPt; b: AiPt; label: string; arrow?: boolean }
  | { k: "zone"; from: number; to: number; label: string; lo?: number; hi?: number; example?: boolean }
  | { k: "mark"; t: number; pos: "above" | "below"; label: string }
  | { k: "note"; t: number; p: number; label: string };
export type AiCmd =
  | AiDraw
  | { k: "ind"; id: string; params: number[] }
  | { k: "noind"; id: string }
  | { k: "view"; range: string; interval?: string }
  | { k: "focus"; from: number; to: number; example?: boolean }
  | { k: "compare"; ticker: string }
  | { k: "step"; title: string }
  | { k: "next"; questions: string[] }
  | { k: "clear" };

const DATE = /^\d{4}-\d{2}-\d{2}$/, TIME = /^\d{2}:\d{2}$/;
const INTERVALS = new Set(["1m", "5m", "15m", "30m", "1h", "1d", "1wk", "1mo"]);
const RANGE = /^(1D|5D|1M|3M|6M|YTD|1Y|2Y|5Y|10Y|MAX|[1-9]\d{0,2}D|[1-9]\d?W|[1-9]\d{0,2}M|[1-9]\d?Y)$/i;
const MAX_CMDS = 40, MAX_LABEL = 60, MAX_STEP = 120, MAX_LINE = 400;
// Limits on what the advisor can put on the chart (its answer can carry text from web pages: never trust its size)
const MAX_ABS = 1e9, MIN_YEAR = 1900, MAX_YEAR = 2100, MAX_PARAM = 1000;
const DRAW_KINDS = new Set(["hline", "band", "invalid", "line", "zone", "mark", "note"]);

/** "YYYY-MM-DD" (+ "HH:MM") on the exchange's clock -> chart time; null when not a real date. */
export function chartTime(date: string, time?: string): number | null {
  if (!DATE.test(date) || (time && !TIME.test(time))) return null;
  const t = Date.parse(`${date}T${time ?? "00:00"}:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === date ? t / 1000 : null;
}
/** A date with no time of day (chart time at midnight): on intraday bars it means "that day". */
export const dateOnly = (t: number) => t % 86400 === 0;
const num = (s: string | undefined): number | null => {
  if (s == null || !/^-?\d{1,12}(\.\d{1,10})?$/.test(s)) return null;
  const x = Number(s);
  return Number.isFinite(x) && Math.abs(x) <= MAX_ABS ? x : null;
};
const clip = (s: string | undefined, n = MAX_LABEL) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/** Words of one line; "quoted text" is one word. */
function words(line: string): string[] {
  const out: string[] = [];
  for (const m of line.matchAll(/"([^"]*)"|(\S+)/g)) out.push(m[1] ?? m[2]);
  return out;
}
/** Takes a date (and a following HH:MM, or a quoted "date time") from the front of `w`: chart time or null. */
function takeDate(w: string[]): number | null {
  const d = w.shift();
  if (!d) return null;
  const both = /^(\S+) (\d{2}:\d{2})$/.exec(d);
  const t = both ? chartTime(both[1], both[2]) : w[0] && TIME.test(w[0]) ? chartTime(d, w.shift()) : chartTime(d);
  const y = t == null ? 0 : new Date(t * 1000).getUTCFullYear();
  return t != null && y >= MIN_YEAR && y <= MAX_YEAR ? t : null;
}

/** One command line -> a command, or null (anything unknown or malformed is dropped). */
export function parseCommand(line: string): AiCmd | null {
  if (line.length > MAX_LINE) return null;
  const w = words(line.trim());
  const k = w.shift()?.toLowerCase();
  switch (k) {
    case "clear": return { k: "clear" };
    case "hline": case "invalid": { const p = num(w[0]); return p == null ? null : { k, p, label: clip(w[1]) }; }
    case "band": {
      const a = num(w[0]), b = num(w[1]);
      return a == null || b == null || a === b ? null : { k: "band", lo: Math.min(a, b), hi: Math.max(a, b), label: clip(w[2]) };
    }
    case "line": case "arrow": {
      const ta = takeDate(w), pa = num(w.shift()), tb = takeDate(w), pb = num(w.shift());
      return ta == null || pa == null || tb == null || pb == null || ta === tb ? null
        : { k: "line", a: { t: ta, p: pa }, b: { t: tb, p: pb }, label: clip(w[0]), ...(k === "arrow" ? { arrow: true } : {}) };
    }
    case "zone": case "example": {
      const a = takeDate(w), b = takeDate(w);
      if (a == null || b == null) return null;
      const label = w.length && num(w[0]) == null ? clip(w.shift()) : "";
      const lo = num(w[0]), hi = num(w[1]);
      return { k: "zone", from: Math.min(a, b), to: Math.max(a, b), label, ...(lo != null && hi != null ? { lo: Math.min(lo, hi), hi: Math.max(lo, hi) } : {}),
               ...(k === "example" ? { example: true } : {}) };
    }
    case "mark": {
      const t = takeDate(w), pos = w.shift()?.toLowerCase();
      return t == null || (pos !== "above" && pos !== "below") ? null : { k: "mark", t, pos, label: clip(w[0]) };
    }
    case "note": { const t = takeDate(w), p = num(w.shift()); return t == null || p == null ? null : { k: "note", t, p, label: clip(w[0]) }; }
    case "ind": {
      const id = w.shift()?.toLowerCase();
      const params = w.map(num).filter((x): x is number => x != null && x > 0 && x <= MAX_PARAM).slice(0, 4);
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
    case "step": return { k: "step", title: clip(w.join(" "), MAX_STEP) || "Next" };
    case "next": { const q = w.map((x) => clip(x, 80)).filter(Boolean).slice(0, 3); return q.length ? { k: "next", questions: q } : null; }
    default: return null;
  }
}

/**
 * An answer -> its text (without the drawing blocks) and its commands, in order. `example` also zooms to its span,
 * so it is followed by a `focus` of the same span.
 */
export function parseAnswer(answer: string): { text: string; cmds: AiCmd[] } {
  const cmds: AiCmd[] = [];
  const text = answer.replace(/```chart[^\n]*\n([\s\S]*?)(```|$)/g, (_, body: string) => {
    for (const line of body.split("\n")) {
      const c = line.trim() && !line.trim().startsWith("#") ? parseCommand(line) : null;
      if (!c || cmds.length >= MAX_CMDS) continue;
      cmds.push(c);
      if (c.k === "zone" && c.example) cmds.push({ k: "focus", from: c.from, to: c.to, example: true });
    }
    return "";
  }).replace(/\n{3,}/g, "\n\n").trim();
  return { text, cmds };
}
/** The follow-up questions an answer offers (its `next` command). */
export const followUps = (cmds: AiCmd[]) => cmds.flatMap((c) => (c.k === "next" ? c.questions : []));

/** The question as the user typed it (the <chart> state block is for the advisor only). */
export const questionOf = (message: string) => message.replace(/^<chart>[\s\S]*?<\/chart>\s*/, "");

// ---------------------------------------------------------------- the layer the advisor draws on
export type Layer = { draws: { d: AiDraw; n: number; step: number }[]; steps: string[]; step: number };
export const emptyLayer = (): Layer => ({ draws: [], steps: [], step: 0 });
/** The number the advisor's next drawing gets (told to it in <chart>). */
export const nextNumber = (l: Layer) => l.draws.reduce((m, d) => Math.max(m, d.n), 0) + 1;
/**
 * Applies one answer's commands to the layer. Drawings are numbered in order (the advisor refers to them as #n).
 * Each answer that has `step`s starts a new lesson: earlier drawings all stay shown, and the commands after its
 * n-th `step` show when the user reaches step n. Returns the new layer and the commands that act on the chart
 * itself (indicators, view, focus, compare), with their step.
 */
export function applyAnswer(layer: Layer, cmds: AiCmd[], revealAll = false): { layer: Layer; actions: { c: AiCmd; step: number }[]; cleared: boolean } {
  const lesson = cmds.some((c) => c.k === "step");
  let draws = lesson ? layer.draws.map((x) => ({ ...x, step: 0 })) : layer.draws;
  let steps = lesson ? [] : layer.steps, cleared = false;
  let step = lesson ? 0 : steps.length;    // commands before the first `step` show at once
  let actions: { c: AiCmd; step: number }[] = [];
  let n = nextNumber(layer) - 1;
  for (const c of cmds) {
    if (c.k === "clear") { draws = []; steps = []; step = 0; n = 0; actions = []; cleared = true; continue; }
    if (c.k === "step") { steps = [...steps, c.title]; step = steps.length; continue; }
    if (c.k === "next") continue;
    if (DRAW_KINDS.has(c.k)) draws = [...draws, { d: c as AiDraw, n: ++n, step }];
    else actions.push({ c, step });
  }
  return { layer: { draws, steps, step: revealAll || !lesson ? steps.length : Math.min(1, steps.length) }, actions, cleared };
}
export const visibleDraws = (l: Layer) => l.draws.filter((x) => x.step <= l.step);

// ---------------------------------------------------------------- what the advisor is told about the chart
const f2 = (x: number) => (Math.abs(x) >= 1 ? x.toFixed(2) : x.toPrecision(4));
const day = (t: number, intraday: boolean) => new Date(t * 1000).toISOString().slice(0, intraday ? 16 : 10).replace("T", " ");
const vol = (v: number) => (v >= 1e9 ? `${(v / 1e9).toFixed(1)}B` : v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(0)}K` : `${Math.round(v)}`);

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

/** Bars merged into at most `max` rows (first open, highest high, lowest low, last close, summed volume). */
export function summary(bars: Bar[], max: number, intraday: boolean): { rows: string; per: number } {
  const per = Math.max(1, Math.ceil(bars.length / max));
  const lines: string[] = [];
  for (let a = 0; a < bars.length; a += per) {
    const g = bars.slice(a, a + per);
    let h = -Infinity, l = Infinity, v = 0;
    for (const x of g) { if (x.h > h) h = x.h; if (x.l < l) l = x.l; v += x.v; }
    lines.push([day(g[0].t, intraday), f2(g[0].o), f2(h), f2(l), f2(g[g.length - 1].c), vol(v)].join(","));
  }
  return { rows: lines.join("\n"), per };
}

export type Span = { from: number; to: number };
export type ChartState = {
  now: string;                          // the time now (the system prompt is recorded once per session)
  ticker: string; interval: string; range: string; currency: string; tz: string | null;
  bars: Bar[];                          // the bars on screen (chart clock)
  indicators: { label: string; values: (number | null)[] }[];   // latest values
  layers: string[];                     // e.g. "look-alikes: no different from random periods"
  userDraws: string[];                  // the user's own drawings, in words
  pointer: { t: number; p: number; bar: Bar | null } | null;    // the bar the user pointed at (from all loaded bars)
  span: (Span & { bars: Bar[] }) | null;                       // a span the user selected
  aiDraws: string[];                    // what the advisor has drawn so far (numbered, all steps)
  nextNumber: number;
  position: string | null;              // e.g. "10 shares at 100.00"
};
/** What the advisor already has, part by part (each part is resent only when it changed). */
export type Sent = Record<string, string>;

/** The <chart> block sent with a question, and what the advisor has after it. */
export function chartContext(s: ChartState, sent: Sent): { text: string; sent: Sent } {
  const b = s.bars, n = b.length, intraday = !["1d", "1wk", "1mo"].includes(s.interval);
  const next: Sent = {};
  const L: string[] = [`${s.ticker} · ${s.interval} bars · range ${s.range} · ${s.currency}${s.tz ? ` · exchange time ${s.tz}` : ""} · now ${s.now}`];
  /** A part sent in full only when it differs from what the advisor has. */
  const part = (key: string, label: string, body: string) => {
    next[key] = body;
    L.push(sent[key] === body ? `${label}: unchanged` : `${label}: ${body}`);
  };
  if (n) {
    const last = b[n - 1], prev = n > 1 ? b[n - 2].c : null;
    let hi = 0, lo = 0, v20 = 0;
    for (let i = 1; i < n; i++) { if (b[i].h > b[hi].h) hi = i; if (b[i].l < b[lo].l) lo = i; }
    const w = b.slice(-21, -1);
    for (const x of w) v20 += x.v / w.length;
    L.push(`on screen ${day(b[0].t, intraday)} .. ${day(last.t, intraday)} (${n} bars) · last ${day(last.t, intraday)} O ${f2(last.o)} H ${f2(last.h)} L ${f2(last.l)} C ${f2(last.c)}`
      + `${prev ? ` (${((last.c / prev - 1) * 100).toFixed(2)}% vs prior bar)` : ""}${v20 && last.v ? ` vol ${vol(last.v)} (${(last.v / v20).toFixed(1)}x 20-bar avg)` : ""}`);
    L.push(`high ${f2(b[hi].h)} on ${day(b[hi].t, intraday)} · low ${f2(b[lo].l)} on ${day(b[lo].t, intraday)} · change ${((last.c / b[0].o - 1) * 100).toFixed(1)}%`);
  }
  if (s.indicators.length) L.push(`indicators (last): ${s.indicators.map((x) => `${x.label} ${x.values.map((v) => (v == null ? "-" : f2(v))).join("/")}`).join("; ")}`);
  if (s.layers.length) part("layers", "layers", s.layers.join("; "));
  if (s.position) part("position", "user's position", s.position);
  part("user", "user's drawings", s.userDraws.length ? s.userDraws.join("; ") : "none");
  if (s.pointer) {
    const x = s.pointer.bar;
    L.push(`user points at ${day(s.pointer.t, intraday)} price ${f2(s.pointer.p)}${x ? ` (bar O ${f2(x.o)} H ${f2(x.h)} L ${f2(x.l)} C ${f2(x.c)} vol ${vol(x.v)})` : ""}`);
  }
  if (s.span && s.span.bars.length) {
    const g = s.span.bars, a = g[0], z = g[g.length - 1];
    let h = -Infinity, l = Infinity, v = 0;
    for (const x of g) { if (x.h > h) h = x.h; if (x.l < l) l = x.l; v += x.v; }
    L.push(`user selected ${day(a.t, intraday)} .. ${day(z.t, intraday)} (${g.length} bars): O ${f2(a.o)} H ${f2(h)} L ${f2(l)} C ${f2(z.c)}, change ${((z.c / a.o - 1) * 100).toFixed(1)}%, volume ${vol(v / g.length)}/bar`);
  }
  L.push(`your drawings: ${s.aiDraws.length ? s.aiDraws.join("; ") : "none"} · your next drawing is #${s.nextNumber}`);
  if (n) {
    const sm = summary(b, 60, intraday);
    // swing size: a bit more than the typical bar range, so only real turns count (intraday bars move less)
    const typical = b.slice(-Math.min(n, 60)).reduce((a, x) => a + (x.h - x.l) / x.c, 0) / Math.min(n, 60);
    const sw = swings(b, Math.max(intraday ? 0.003 : 0.02, typical * 2.5));
    const r = rsi(b.map((x) => x.c), 14);
    const body = `(${sm.per === 1 ? "one row per bar" : `each row ${sm.per} bars`}) date,o,h,l,c,v:\n${sm.rows}`
      + (sw.length ? `\nswings: ${sw.map((x) => `${day(b[x.i].t, intraday)} ${x.kind} ${f2(x.p)}${r[x.i] != null ? ` RSI ${Math.round(r[x.i]!)}` : ""}`).join("; ")}` : "");
    part("series", "price summary", body);
  }
  // The text inside comes partly from the user and the web (drawing labels, layer notes, the advisor's own labels):
  // it can never close the <chart> block or open a tag of its own.
  const body = L.join("\n").replace(/</g, "\u2039").replace(/>/g, "\u203a");
  return { text: `<chart>\n${body}\n</chart>`, sent: next };
}
