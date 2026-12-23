const fmtCache = new Map<string, Intl.NumberFormat>();

function nf(key: string, opts: Intl.NumberFormatOptions) {
  let f = fmtCache.get(key);
  if (!f) {
    f = new Intl.NumberFormat("en-US", opts);
    fmtCache.set(key, f);
  }
  return f;
}

// Date formats too: toLocale*String(opts) builds a new formatter on every call, and a chart axis formats every point.
const dtfCache = new Map<string, Intl.DateTimeFormat>();
function dtf(opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = JSON.stringify(opts);
  let f = dtfCache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", opts);
    dtfCache.set(key, f);
  }
  return f;
}

let hidden = false;
/** "Hide money amounts" (phone setting): amounts show as dots, percentages stay. */
export function setHideAmounts(h: boolean) { hidden = h; }


/** YOUR money (values, totals, P/L, cash), in cents: "−$0.33", not "−$0.3333". Hidden by "Hide money amounts". */
export function money(v: number | null | undefined, cur = "USD", compact = false): string {
  if (v == null || !isFinite(v)) return "—";
  if (hidden) return "••••";
  if (Math.abs(v) >= 1) return price(v, cur, compact);
  const r = Math.round(v * 100) / 100 || 0;          // never "-$0.00"
  try { return nf(`${cur}|cents`, { style: "currency", currency: cur, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(r); }
  catch { return `${r.toFixed(2)} ${cur}`; }
}

/** What you paid per share: every digit of a price under $1 ("$0.0123"), but hidden with your money. */
export function paidPrice(v: number | null | undefined, cur = "USD"): string {
  return hidden && v != null && isFinite(v) ? "••••" : price(v, cur);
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
  return (v >= 0.005 ? "+" : v <= -0.005 ? "−" : "") + money(Math.abs(v), cur);
}

/** A signed amount for a small chip: "+$1.2K", "−$300", "+$4.5M" (hidden with the amounts). */
export function signedShort(v: number | null | undefined, cur = "USD"): string {
  if (v == null || !isFinite(v)) return "—";
  if (hidden) return "••••";
  const a = Math.abs(v);
  const opts: Intl.NumberFormatOptions = a >= 1000 ? { style: "currency", currency: cur, notation: "compact", maximumFractionDigits: 1 }
    : { style: "currency", currency: cur, maximumFractionDigits: a >= 100 ? 0 : 2, minimumFractionDigits: a >= 100 ? 0 : 2 };
  let s: string;
  try { s = nf(`${cur}|short|${a >= 1000 ? "k" : a >= 100 ? "int" : "c"}`, opts).format(a); } catch { s = `${a.toFixed(0)} ${cur}`; }
  return (v >= 0.005 ? "+" : v <= -0.005 ? "−" : "") + s;
}

/** A share as a percent. `signed` adds "+" to a positive one; a negative one ALWAYS keeps its "−" (a −131.6% operating
 *  margin must never read 131.6%). A value that rounds to zero has no sign ("−0.00%" reads wrong). */
export function pct(v: number | null | undefined, signed = true, digits = 2): string {
  if (v == null || !isFinite(v)) return "—";
  const n = (Math.abs(v) * 100).toFixed(digits), s = n + "%";
  if (Number(n) === 0) return s;
  return v < 0 ? "−" + s : signed ? "+" + s : s;
}

/** A dollar amount in short form ("$1.2B", "$450K", "−$3.4M"): the minus goes before the "$". */
export function usdShort(v: number, digits = 1): string {
  const a = Math.abs(v), sign = v < 0 ? "−" : "";
  const body = a >= 1e9 ? `${(a / 1e9).toFixed(digits)}B` : a >= 1e6 ? `${(a / 1e6).toFixed(digits)}M` : a >= 1e3 ? `${Math.round(a / 1e3)}K` : `${Math.round(a)}`;
  return `${sign}$${body}`;
}

/** Share counts reveal position size: hidden with the amounts. */
export function shares(v: number | null | undefined): string {
  return hidden && v != null ? "••" : num(v);
}

/** Signed per-share price change, e.g. "+$6.04" (public, never hidden). A change of 10 cents or more reads in cents
 *  ("+$0.75", not "+$0.7494"); a smaller one keeps its digits ("+$0.0123"), or it would round to nothing. */
export function signedPrice(v: number | null | undefined, cur = "USD"): string {
  if (v == null || !isFinite(v)) return "—";
  const a = Math.abs(v);
  let body: string;
  if (a >= 0.1 && a < 1) {
    try { body = nf(`${cur}|cents`, { style: "currency", currency: cur, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(a); }
    catch { body = `${a.toFixed(2)} ${cur}`; }
  } else body = price(a, cur);
  return (v > 0 ? "+" : v < 0 ? "−" : "") + body;
}

export function num(v: number | null | undefined, max = 4): string {
  if (v == null || !isFinite(v)) return "—";
  return nf(`n${max}`, { maximumFractionDigits: max }).format(v);
}

export function tone(v: number | null | undefined): "up" | "down" | "flat" {
  if (v == null || !isFinite(v) || Math.abs(v) < 1e-12) return "flat";
  return v > 0 ? "up" : "down";
}

/** "23s ago", "5m ago", "3h ago", "2d ago" (`ts` in epoch seconds). The unit is picked after rounding, so 59.5 minutes
 *  reads "1h ago", never "60m ago". Built by hand: Intl.RelativeTimeFormat's narrow style differs between browser
 *  versions ("5 min. ago" on older Android WebViews). */
export function ago(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round(now / 1000 - ts));
  if (s < 60) return `${s}s ago`;
  if (Math.round(s / 60) < 60) return `${Math.round(s / 60)}m ago`;
  if (Math.round(s / 3600) < 48) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

// ---------------------------------------------------------------- calendar days and stored times
/** Today (or `d`) as YYYY-MM-DD on the user's own calendar. Not `toISOString()`, which is the UTC day: wrong in the
 *  evening west of UTC and in the morning east of it. */
export function localDay(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** A time the server stored with SQLite's datetime('now') ("YYYY-MM-DD HH:MM:SS", UTC) as a Date, or null.
 *  `s + "Z"` alone is not a valid ISO string ("2026-01-01 12:00:00Z"): Safari reads it as Invalid Date. */
export function sqlTime(s: string | null | undefined): Date | null {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})?$/.exec((s ?? "").trim());
  if (!m) return null;
  const d = new Date(`${m[1]}T${m[2]}${m[3] ?? "Z"}`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** The user's own calendar day of a stored time (UTC in the database): a stock added at 01:00 in Israel was added
 *  today, not yesterday. Text that is not a stored time keeps its first 10 characters. */
export function sqlDay(s: string | null | undefined): string {
  const d = sqlTime(s);
  return d ? localDay(d) : (s ?? "").slice(0, 10);
}

/** A calendar day ("YYYY-MM-DD") for a label: "Nov 5", or "Nov 5, 2026" with the year. Read as that day on any clock
 *  (a date-only string given to Date is UTC midnight: the day before, west of UTC). "" when it is not a date. */
export function shortDay(iso: string | null | undefined, withYear = false): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  if (!m) return "";
  return dtf({ timeZone: "UTC", month: "short", day: "numeric", ...(withYear ? { year: "numeric" } : {}) })
    .format(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])));
}

/** A date on a tile: with its year when that is not this year ("Nov 28, 2017"), so an old one never reads as recent. */
export const dayYear = (iso: string, today = localDay()): string => shortDay(iso, iso.slice(0, 4) !== today.slice(0, 4));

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
  if (span <= 1.5) return dtf({ hour: "numeric", minute: "2-digit" }).format(d);
  if (span <= 8) return dtf({ weekday: "short", hour: "numeric" }).format(d);
  if (span <= 150) return dtf({ month: "short", day: "numeric" }).format(d);
  return dtf({ month: "short", year: "numeric" }).format(d);
}

/** The full date (and time when the bars are intraday) for a chart tooltip. */
export function tipDate(t: number | string, intraday = false): string {
  return dtf({ dateStyle: "medium", ...(intraday ? { timeStyle: "short" } : {}) }).format(day(t));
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

/** Names of the US sessions outside regular hours (the night session: 21:00-04:00 New York, Nasdaq and NYSE Arca). */
export const SESSION_NAME = { pre: "Pre-market", post: "After hours", night: "Night session" } as const;
export const SESSION_SHORT = { pre: "pre", post: "after", night: "night" } as const;

/** A quote with a newer price: the day's change follows it (none without a previous close). */
export const withPrice = <Q extends { price: number | null; change_pct: number | null; prev_close?: number | null }>(q: Q, price: number | null | undefined): Q =>
  (price && price > 0 ? { ...q, price, change_pct: q.prev_close ? price / q.prev_close - 1 : null } : q);
