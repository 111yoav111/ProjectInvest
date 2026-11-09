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

export function money(v: number | null | undefined, cur = "USD", compact = false): string {
  if (v == null || !isFinite(v)) return "—";
  if (hidden) return "••••";
  const opts: Intl.NumberFormatOptions = { style: "currency", currency: cur };
  if (compact && Math.abs(v) >= 100_000) Object.assign(opts, { notation: "compact", maximumFractionDigits: 1 });
  else Object.assign(opts, { maximumFractionDigits: Math.abs(v) < 1 ? 4 : 2, minimumFractionDigits: 2 });
  try {
    return nf(`${cur}${compact}${Math.abs(v) < 1}`, opts).format(v);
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
  return `${Math.round(s / 3600)}h ago`;
}

// Categorical palette, dark-surface steps (validated order; see docs/ui.md).
export const SERIES = ["#3987e5", "#d95926", "#199e70", "#c98500", "#d55181", "#008300", "#9085e9", "#e66767"];
export const OTHER = "#5f5e5a";
export const CASH = "#a8a79f";
