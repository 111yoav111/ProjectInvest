// The home-screen widget (phone): what it shows (blocks), how it looks (theme), the numbers it draws, and where each
// block goes. Android draws the widget itself (WidgetDraw.java, WidgetModel.java) from the same config and the same
// rules, line by line: change both together. widget.fixture.json pins them to the same numbers and the same layout
// (regenerate with `npm run widget:fixture`; WidgetModelTest.java reads it).

export type BlockKind = "value" | "day" | "gain" | "line" | "movers" | "stock" | "markets" | "pie" | "label" | "time";
export type Block = {
  id: string; kind: BlockKind;
  half?: boolean;                 // shares its row with the next half block
  ticker?: string;                // "stock"
  text?: string;                  // "label"
  n?: number;                     // "movers": how many (2..4)
  symbols?: string[];             // "markets": up to 3
};
export type WidgetTheme = {
  bg: string;                     // background color
  bg2: string | null;             // second color: a diagonal gradient
  glow: string | null;            // a soft glow from the top-left corner (the app's look), or none
  alpha: number;                  // background opacity 0.35..1
  radius: number;                 // corner radius (dp)
  ink: "light" | "dark";          // text color
};
export type WidgetConfig = { v: 1; blocks: Block[]; theme: WidgetTheme; hide: boolean };

/** One stock's quote for the widget. */
export type WQuote = { p: number; pct: number | null; line: number[] };
/** What the widget draws: computed by the phone (app open) or by Android (WidgetModel.java, in the background). */
export type WidgetData = {
  at: number; base: string;
  value: number; day: number; dayPct: number | null; gain: number | null; gainPct: number | null;
  line: number[];                 // the portfolio's value through today, from yesterday's close
  quotes: Record<string, WQuote>;
  weights: { t: string; w: number }[];
};
/** What Android needs to redo the numbers on its own: each holding's shares and its rate to the base currency. */
export type WidgetSpec = {
  base: string; cash: number;
  // adj: what today's trades add to the day's starting value (base currency): shares bought today count from their buy price
  holdings: { t: string; sh: number; fx: number; cost: number | null; p: number; pc: number | null; adj?: number }[];
  extra: string[];                // the symbols the "stock" and "markets" blocks show
  xq?: Record<string, { p: number; pc: number | null }>;   // the app's own prices for those (used when Android reads none)
};
/** One symbol's day, as Yahoo's chart gives it (prices already in major units). */
export type WChart = { p: number; pc: number | null; t: number[]; c: (number | null)[] };

export const MARKETS: { s: string; name: string }[] = [
  { s: "^GSPC", name: "S&P 500" }, { s: "^IXIC", name: "Nasdaq" }, { s: "^DJI", name: "Dow" }, { s: "^RUT", name: "Russell" },
  { s: "^VIX", name: "VIX" }, { s: "BTC-USD", name: "Bitcoin" }, { s: "GC=F", name: "Gold" }, { s: "CL=F", name: "Oil" },
  { s: "EURUSD=X", name: "EUR/USD" },
];
export const marketName = (s: string) => MARKETS.find((m) => m.s === s)?.name ?? s;

export const BLOCKS: { kind: BlockKind; name: string; icon: string }[] = [
  { kind: "value", name: "Value", icon: "◉" }, { kind: "day", name: "Today", icon: "±" }, { kind: "gain", name: "All time", icon: "↗" },
  { kind: "line", name: "Today's line", icon: "〰" }, { kind: "movers", name: "Movers", icon: "⇅" }, { kind: "stock", name: "A stock", icon: "◎" },
  { kind: "markets", name: "Markets", icon: "▦" }, { kind: "pie", name: "Pie", icon: "◑" }, { kind: "label", name: "Your text", icon: "Aa" },
  { kind: "time", name: "Updated", icon: "◷" },
];

// ---------------------------------------------------------------- looks
export const ACCENTS: Record<string, string> = { blue: "#3987e5", emerald: "#1fae7a", violet: "#8f7cf0" };
/** The app's own look: its dark page with the accent's glow (the accent the user chose in Settings). */
export const appTheme = (accent = "blue"): WidgetTheme =>
  ({ bg: "#0a0a0c", bg2: null, glow: ACCENTS[accent] ?? ACCENTS.blue, alpha: 0.92, radius: 22, ink: "light" });
export const PRESETS: { name: string; theme: (accent: string) => WidgetTheme }[] = [
  { name: "App", theme: appTheme },
  { name: "Glass", theme: () => ({ bg: "#ffffff", bg2: null, glow: null, alpha: 0.16, radius: 26, ink: "light" }) },
  { name: "Sunset", theme: () => ({ bg: "#ff7a59", bg2: "#8f3fd1", glow: null, alpha: 1, radius: 24, ink: "light" }) },
  { name: "Ocean", theme: () => ({ bg: "#0b3d91", bg2: "#13b5c9", glow: null, alpha: 1, radius: 24, ink: "light" }) },
  { name: "Mint", theme: () => ({ bg: "#d9fbe8", bg2: "#a6e8ff", glow: null, alpha: 1, radius: 20, ink: "dark" }) },
  { name: "Paper", theme: () => ({ bg: "#f6f3ea", bg2: null, glow: null, alpha: 1, radius: 16, ink: "dark" }) },
  { name: "Night", theme: () => ({ bg: "#000000", bg2: null, glow: "#8f7cf0", alpha: 1, radius: 28, ink: "light" }) },
];
export const SWATCHES = ["#0a0a0c", "#1a1a19", "#ffffff", "#f6f3ea", "#3987e5", "#1fae7a", "#8f7cf0", "#d95926", "#ff7a59", "#d55181", "#0b3d91", "#13b5c9", "#c98500"];

let seq = 0;
export const newId = () => `b${Date.now().toString(36)}${(seq++).toString(36)}`;
export function defaultConfig(accent = "blue", hide = false): WidgetConfig {
  return { v: 1, hide, theme: appTheme(accent), blocks: [
    { id: "b1", kind: "value" }, { id: "b2", kind: "day" }, { id: "b3", kind: "line" }, { id: "b4", kind: "movers", n: 3 }, { id: "b5", kind: "time" },
  ] };
}
export const MAX_BLOCKS = 12;
/** A stored config, checked: unknown blocks and bad values are dropped (a widget never fails to draw). */
export function cleanConfig(x: unknown, accent = "blue", hide = false): WidgetConfig {
  const d = defaultConfig(accent, hide);
  if (!x || typeof x !== "object") return d;
  const o = x as Partial<WidgetConfig>, t = (o.theme ?? {}) as Partial<WidgetTheme>;
  const hex = (v: unknown, f: string | null) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : f);
  const kinds = new Set(BLOCKS.map((b) => b.kind));
  const blocks = (Array.isArray(o.blocks) ? o.blocks : []).filter((b): b is Block => !!b && kinds.has((b as Block).kind)).slice(0, MAX_BLOCKS)
    .map((b) => ({ id: String(b.id || newId()), kind: b.kind, ...(b.half ? { half: true } : {}),
      ...(b.kind === "stock" ? { ticker: String(b.ticker ?? "").toUpperCase().slice(0, 20) || "AAPL" } : {}),
      ...(b.kind === "label" ? { text: String(b.text ?? "").slice(0, 40) } : {}),
      ...(b.kind === "movers" ? { n: Math.min(4, Math.max(2, Math.round(Number(b.n) || 3))) } : {}),
      ...(b.kind === "markets" ? { symbols: (Array.isArray(b.symbols) ? b.symbols : ["^GSPC", "^IXIC"]).map(String).slice(0, 3) } : {}) }));
  return {
    v: 1, hide: !!o.hide, blocks,
    theme: { bg: hex(t.bg, d.theme.bg)!, bg2: hex(t.bg2, null), glow: hex(t.glow, null),
      alpha: Math.min(1, Math.max(0.15, Number(t.alpha ?? d.theme.alpha) || d.theme.alpha)),
      radius: Math.min(32, Math.max(0, Math.round(Number(t.radius ?? d.theme.radius)))), ink: t.ink === "dark" ? "dark" : "light" },
  };
}
/** The symbols the blocks need beyond the holdings. */
export function extraSymbols(c: WidgetConfig): string[] {
  const s = new Set<string>();
  for (const b of c.blocks) {
    if (b.kind === "stock" && b.ticker) s.add(b.ticker);
    if (b.kind === "markets") for (const m of b.symbols ?? []) s.add(m);
  }
  return [...s];
}

// ---------------------------------------------------------------- numbers (WidgetModel.compute)
const BUCKET = 900;                // seconds: the day's line in 15-minute steps
const MAX_LINE = 120, MAX_QLINE = 40;
/** Every n-th point, so a line has at most `max` points (the last point always kept). */
export function thin(xs: number[], max: number): number[] {
  if (xs.length <= max) return xs;
  const step = Math.ceil(xs.length / max), out: number[] = [];
  for (let i = 0; i < xs.length; i += step) out.push(xs[i]);
  if (out[out.length - 1] !== xs[xs.length - 1]) out.push(xs[xs.length - 1]);
  return out;
}
const r2 = (x: number) => Math.round(x * 100) / 100;
/** The widget's numbers from the holdings and each symbol's day (a symbol with no chart keeps the app's last price). */
export function compute(spec: WidgetSpec, charts: Record<string, WChart>, now: number): WidgetData {
  let value = spec.cash, prev = spec.cash, gain = 0, cost = 0, known = 0;
  const vals: { t: string; v: number }[] = [], buckets = new Set<number>();
  for (const h of spec.holdings) {
    const c = charts[h.t], p = c ? c.p : h.p, pc = c ? (c.pc ?? p) : (h.pc ?? h.p);
    const v = h.sh * p * h.fx;
    // adj belongs to the session the app saw: once Android reads a new previous close, those shares count from it too
    const newDay = c?.pc != null && (h.pc == null || Math.abs(c.pc - h.pc) > 5e-4 * h.pc);
    value += v; prev += h.sh * pc * h.fx + (newDay ? 0 : h.adj ?? 0); vals.push({ t: h.t, v });
    if (h.cost != null) { gain += v - h.cost; cost += h.cost; known++; }
    if (c) for (const t of c.t) buckets.add(Math.floor(t / BUCKET) * BUCKET);
  }
  const grid = [...buckets].sort((a, b) => a - b), line = [r2(prev)];
  for (const g of grid) {
    let v = spec.cash;
    for (const h of spec.holdings) {
      const c = charts[h.t];
      let last = c ? (c.pc ?? c.p) : (h.pc ?? h.p);
      if (c) for (let i = 0; i < c.t.length && Math.floor(c.t[i] / BUCKET) * BUCKET <= g; i++) { const x = c.c[i]; if (x != null) last = x; }
      v += h.sh * last * h.fx;
    }
    line.push(r2(v));
  }
  line.push(r2(value));
  const quotes: Record<string, WQuote> = {};
  for (const s of [...spec.holdings.map((h) => h.t), ...spec.extra]) {
    const c = charts[s], h = spec.holdings.find((x) => x.t === s), x = spec.xq?.[s];
    if (!c && !h && !x) continue;
    const p = c ? c.p : h ? h.p : x!.p, pc = c ? c.pc : h ? h.pc : x!.pc;
    const ql = c ? [pc ?? p, ...c.c.filter((x): x is number => x != null), p] : [pc ?? p, p];
    quotes[s] = { p, pct: pc ? r2(((p - pc) / pc) * 100) : null, line: thin(ql, MAX_QLINE) };
  }
  const invested = vals.reduce((a, x) => a + x.v, 0);
  return {
    at: now, base: spec.base, value: r2(value), day: r2(value - prev), dayPct: prev > 0 ? r2(((value - prev) / prev) * 100) : null,
    gain: known ? r2(gain) : null, gainPct: known && cost > 0 ? r2((gain / cost) * 100) : null,
    line: thin(line, MAX_LINE), quotes,
    weights: invested > 0 ? vals.filter((x) => x.v > 0).sort((a, b) => b.v - a.v || (a.t < b.t ? -1 : 1)).map((x) => ({ t: x.t, w: r2((x.v / invested) * 100) })) : [],
  };
}

// ---------------------------------------------------------------- money and percent (WidgetModel.money / pct)
const SYM: Record<string, string> = { USD: "$", EUR: "€", GBP: "£", ILS: "₪", JPY: "¥", INR: "₹", CNY: "¥", KRW: "₩", CAD: "C$", AUD: "A$", HKD: "HK$", CHF: "CHF " };
function group(n: number): string {
  const s = String(Math.round(Math.abs(n)));
  let out = "";
  for (let i = 0; i < s.length; i++) { if (i > 0 && (s.length - i) % 3 === 0) out += ","; out += s[i]; }
  return out;
}
/** "$124,532", or short ("$124.5K", "$1.25M") when `short`; `sign` adds + for gains. */
export function money(n: number, cur: string, short = false, sign = false): string {
  const a = Math.abs(n), sym = SYM[cur] ?? `${cur} `, pre = n < 0 ? "-" : sign ? "+" : "";
  let body: string;
  if (short && a >= 1e9) body = `${(a / 1e9).toFixed(2)}B`;
  else if (short && a >= 1e6) body = `${(a / 1e6).toFixed(2)}M`;
  else if (short && a >= 1e4) body = `${(a / 1e3).toFixed(1)}K`;
  else if (a < 100 && a !== Math.round(a)) body = a.toFixed(2);
  else body = group(a);
  return pre + sym + body;
}
export const pct = (n: number | null) => (n == null ? "—" : `${n > 0 ? "+" : n < 0 ? "-" : ""}${Math.abs(n).toFixed(2)}%`);
/** A stock's price: 2 decimals under 1,000, none above. */
export const priceText = (p: number) => (Math.abs(p) >= 1000 ? group(p) : p.toFixed(2));

// ---------------------------------------------------------------- layout (WidgetModel.layout)
/** Each block's height in units (a unit is about one line of text). */
export function units(b: Block): number {
  switch (b.kind) {
    case "value": return 2.2;
    case "day": case "gain": case "label": return 1.2;
    case "line": return 2.4;
    case "movers": return 0.95 * (b.n ?? 3) + 0.1;
    case "stock": return 1.6;
    case "markets": return 1.5;
    case "pie": return 3.2;
    case "time": return 0.8;
  }
}
export type Placed = { i: number; col: number; x: number; y: number; w: number; h: number };
export type Layout = { u: number; items: Placed[]; hidden: number; cols: number };
/**
 * Where each block goes in a w x h widget (px; s = px per dp). Blocks keep their order; two half blocks in a row share
 * it; a wide widget has two columns. The unit size fits the content, between a readable minimum and a maximum; what
 * does not fit at the minimum is left out (and counted: the editor shows it).
 */
export function layout(c: WidgetConfig, w: number, h: number, s: number): Layout {
  const pad = 14 * s, gap = 8 * s;
  const rows: { i: number[]; u: number }[] = [];
  for (let i = 0; i < c.blocks.length; i++) {
    const b = c.blocks[i], n = c.blocks[i + 1];
    if (b.half && n?.half) { rows.push({ i: [i, i + 1], u: Math.max(units(b), units(n)) }); i++; }
    else rows.push({ i: [i], u: units(b) });
  }
  const cols = w > 1.6 * h && rows.length > 1 ? 2 : 1;
  const colW = (w - 2 * pad - gap * (cols - 1)) / cols, ah = h - 2 * pad;
  const total = rows.reduce((a, r) => a + r.u, 0);
  const minU = 15 * s, maxU = 30 * s;
  // the unit that fills the columns: content plus the gaps between rows; smaller (to the minimum) before leaving any out
  let u = total > 0 ? (cols * ah - gap * Math.max(0, rows.length - cols)) / total : maxU;
  u = Math.min(maxU, Math.max(minU, u));
  let p = place(rows, u, cols, colW, ah, pad, gap);
  while (p.hidden > 0 && u > minU) { u = Math.max(minU, u * 0.95); p = place(rows, u, cols, colW, ah, pad, gap); }
  const { items, used, hidden } = p;
  // center each column's content vertically
  for (const it of items) it.y += Math.max(0, (ah - (used[it.col] ?? 0)) / 2);
  return { u, items: items.map((it) => ({ ...it, x: r2(it.x), y: r2(it.y), w: r2(it.w), h: r2(it.h) })), hidden, cols };
}
function place(rows: { i: number[]; u: number }[], u: number, cols: number, colW: number, ah: number, pad: number, gap: number) {
  const items: Placed[] = [], used: number[] = [];
  let col = 0, y = 0, hidden = 0, done = false;
  for (const r of rows) {
    const rh = r.u * u;
    if (!done && y > 0 && y + gap + rh > ah + 0.5) {
      used[col] = y;
      if (col + 1 < cols) { col++; y = 0; } else done = true;
    }
    if (done || rh > ah + 0.5) { hidden += r.i.length; done = true; continue; }
    const top = y > 0 ? y + gap : 0, x0 = pad + col * (colW + gap);
    if (r.i.length === 2) {
      const hw = (colW - gap) / 2;
      items.push({ i: r.i[0], col, x: x0, y: pad + top, w: hw, h: rh }, { i: r.i[1], col, x: x0 + hw + gap, y: pad + top, w: hw, h: rh });
    } else items.push({ i: r.i[0], col, x: x0, y: pad + top, w: colW, h: rh });
    y = top + rh;
  }
  used[col] = y;
  return { items, used, hidden };
}

/** The widget's size on the home screen (dp), for the editor's preview. */
export const SIZES = { small: { w: 170, h: 170, name: "2×2" }, wide: { w: 350, h: 170, name: "4×2" }, big: { w: 350, h: 350, name: "4×4" } } as const;
export type SizeKey = keyof typeof SIZES;
