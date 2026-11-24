const fmtCache = new Map<string, Intl.NumberFormat>();

function nf(key: string, opts: Intl.NumberFormatOptions) {
  let f = fmtCache.get(key);
  if (!f) {
    f = new Intl.NumberFormat("en-US", opts);
    fmtCache.set(key, f);
  }
  return f;
}

let hidden = false;
/** "Hide money amounts" (phone setting): amounts show as dots, percentages stay. */
export function setHideAmounts(h: boolean) { hidden = h; }


/** YOUR money (values, totals, P/L, cash, buy prices): hidden by "Hide money amounts". */
export function money(v: number | null | undefined, cur = "USD", compact = false): string {
  if (v == null || !isFinite(v)) return "—";
  if (hidden) return "••••";
  return price(v, cur, compact);
}

/** Public market prices (per share/unit): always shown. */
export function price(v: number | null | undefined, cur = "USD", compact = false): string {
  if (v == null || !isFinite(v)) return "—";
  const opts: Intl.NumberFormatOptions = { style: "currency", currency: cur };
  const a = Math.abs(v);
  // The cache key names every option that changes: notation, and which size bucket picked the digits.
  const kind = compact && a >= 100_000 ? "compact" : a > 0 && a < 0.01 ? "tiny" : a < 1 ? "small" : "std";
  if (kind === "compact") Object.assign(opts, { notation: "compact", maximumFractionDigits: 1 });
  else if (kind === "tiny") Object.assign(opts, { maximumSignificantDigits: 3 });     // 0.0000123, not 0.00
  else Object.assign(opts, { maximumFractionDigits: kind === "small" ? 4 : 2, minimumFractionDigits: 2 });
  try {
    return nf(`${cur}|${kind}`, opts).format(v);
  } catch {
    return `${v.toFixed(2)} ${cur}`;
  }
}

export function signedMoney(v: number | null | undefined, cur = "USD"): string {
  if (v == null || !isFinite(v)) return "—";
  if (hidden) return "••••";
  return (v > 0 ? "+" : v < 0 ? "−" : "") + money(Math.abs(v), cur);
}

export function pct(v: number | null | undefined, signed = true, digits = 2): string {
  if (v == null || !isFinite(v)) return "—";
  const s = (Math.abs(v) * 100).toFixed(digits) + "%";
  if (!signed) return s;
  return (v > 0 ? "+" : v < 0 ? "−" : "") + s;
}

/** Share counts reveal position size: hidden with the amounts. */
export function shares(v: number | null | undefined): string {
  return hidden && v != null ? "••" : num(v);
}

/** Signed per-share price change, e.g. "+$6.04" (public, never hidden). */
export function signedPrice(v: number | null | undefined, cur = "USD"): string {
  if (v == null || !isFinite(v)) return "—";
  return (v > 0 ? "+" : v < 0 ? "−" : "") + price(Math.abs(v), cur);
}

export function num(v: number | null | undefined, max = 4): string {
  if (v == null || !isFinite(v)) return "—";
  return nf(`n${max}`, { maximumFractionDigits: max }).format(v);
}

export function tone(v: number | null | undefined): "up" | "down" | "flat" {
  if (v == null || !isFinite(v) || Math.abs(v) < 1e-12) return "flat";
  return v > 0 ? "up" : "down";
}

export function ago(ts: number): string {
  const s = Math.max(0, Math.round(Date.now() / 1000 - ts));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 48 * 3600) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

// Categorical palette, dark-surface steps (validated order; see docs/ui.md).
export const SERIES = ["#3987e5", "#d95926", "#199e70", "#c98500", "#d55181", "#008300", "#9085e9", "#e66767"];

function mix(hex: string, to: number, amt: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => Math.round(c + (to - c) * amt));
  return "#" + ch.map((c) => c.toString(16).padStart(2, "0")).join("");
}
/** Color for the i-th entity: the 8 validated hues, then lighter and darker
 *  versions of them (9-16 lighter, 17-24 darker, ...), so every holding gets
 *  its own slice. Identity is also carried by the legend labels. */
export function seriesColor(i: number): string {
  const base = SERIES[i % SERIES.length];
  const round = Math.floor(i / SERIES.length);
  if (round === 0) return base;
  const steps = [[255, 0.38], [0, 0.32], [255, 0.6], [0, 0.5]] as const;
  const [to, amt] = steps[(round - 1) % steps.length];
  return mix(base, to, amt);
}
export const CASH = "#a8a79f";

// ---------------------------------------------------------------- chart time ranges and date labels
// Same rules as backend/invest/ranges.py: the fixed buttons, or any span the user types ("90D", "6W", "18M", "2Y").
const UNIT_DAYS: Record<string, number> = { D: 1, W: 7, M: 30.44, Y: 365.25 };

/** Days in a typed range ("18M" -> 548), or null when it is not one. Up to 50 years. */
export function spanDays(r: string): number | null {
  const m = /^\s*(\d{1,3})\s*([DWMY])\s*$/i.exec(r ?? "");
  if (!m || Number(m[1]) <= 0) return null;
  const days = Math.round(Number(m[1]) * UNIT_DAYS[m[2].toUpperCase()]);
  return days <= 50 * 366 ? days : null;
}

/** "18m", "18 M" -> "18M"; "1 year" / "2 years" / "6 months" / "3 weeks" / "45 days" too. null when it can't be read. */
export function normalizeRange(input: string): string | null {
  const s = (input ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (s === "ytd") return "YTD";
  if (s === "max" || s === "all") return "MAX";
  const m = /^(\d{1,3}) ?(d|day|days|w|wk|week|weeks|m|mo|mon|month|months|y|yr|year|years)$/.exec(s);
  if (!m) return null;
  const unit = m[2][0] === "m" ? "M" : m[2][0].toUpperCase();
  const r = `${Number(m[1])}${unit}`;
  return spanDays(r) ? r : null;
}

const day = (t: number | string) => (typeof t === "number" ? new Date(t) : new Date(`${t}T12:00:00`));

/** An axis label that says what it means: times for a day, weekday and time for a week, "Nov 5" for a few
 *  months, "Nov 2025" beyond that (never "Nov 25", which reads like a day). `t` is ms or "YYYY-MM-DD". */
export function axisDate(t: number | string, span: number): string {
  const d = day(t);
  if (span <= 1.5) return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (span <= 8) return d.toLocaleString("en-US", { weekday: "short", hour: "numeric" });
  if (span <= 150) return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return d.toLocaleDateString("en-US", { month: "short", year: "numeric" });
}

/** The full date (and time when the bars are intraday) for a chart tooltip. */
export function tipDate(t: number | string, intraday = false): string {
  return day(t).toLocaleString("en-US", { dateStyle: "medium", ...(intraday ? { timeStyle: "short" } : {}) });
}

/**
 * A price chart's change over its range: from the close before it (1D: the previous close) or the first price, to the
 * newest regular-session price (pre/after-hours bars are left out, as the chart's main line). Fraction, or null.
 */
export function seriesChange(s: { range: string; prev_close: number | null; points: { p: number; ext?: boolean }[] } | null): number | null {
  const reg = (s?.points ?? []).filter((x) => !x.ext && Number.isFinite(x.p));
  if (!s || !reg.length) return null;
  const base = s.range === "1D" && s.prev_close ? s.prev_close : reg[0].p, end = reg[reg.length - 1].p;
  return base > 0 && reg.length + (s.range === "1D" && s.prev_close ? 1 : 0) > 1 ? end / base - 1 : null;
}
