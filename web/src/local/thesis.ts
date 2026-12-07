// Thesis tracker on the phone: a port of the PC's backend/invest/thesis.py (same metrics, rules, texts and review
// milestones; thesis.test.ts pins them). Why the user owns a stock and 2-4 conditions that must stay true, checked by
// code from the numbers shown. A number that cannot be read is "unknown", never "holds". The text stays on the phone.
import type { ThesisCheck, ThesisCondition } from "../api";

export const METRICS: Record<string, { label: string; unit: string }> = {
  price: { label: "Price", unit: "" },
  revenue_growth: { label: "Revenue growth y/y", unit: "%" },
  gross_margin: { label: "Gross margin", unit: "%" },
  op_margin: { label: "Operating margin", unit: "%" },
  pe: { label: "P/E (trailing)", unit: "" },
};
export const MAX_CONDITIONS = 4;
const REVIEWS: [number, string][] = [[3, "3-month"], [12, "12-month"]];
export const NOTE = "Checked by code from the numbers shown. A failed condition is the user's own rule, not advice.";

export type Thesis = { ticker: string; why: string; conditions: ThesisCondition[]; created_at: string; reviewed_at: string | null; updated_at: string };
export type Fact = { value: number; as_of: string; source: string };

export function validate(conditions: unknown): ThesisCondition[] {
  if (!Array.isArray(conditions) || conditions.length > MAX_CONDITIONS) throw new Error(`at most ${MAX_CONDITIONS} conditions`);
  return conditions.map((c) => {
    const x = c as Partial<ThesisCondition> | null;
    if (!x || typeof x !== "object" || !(String(x.metric) in METRICS) || (x.op !== ">" && x.op !== "<"))
      throw new Error(`a condition is a metric (${Object.keys(METRICS).join(", ")}), > or <, and a number`);
    const v = x.value;
    if (typeof v !== "number" || !Number.isFinite(v) || Math.abs(v) > 1e12) throw new Error("a condition's value must be a number");
    return { metric: x.metric!, op: x.op, value: v };
  });
}

/** Python's "{:g}": 6 significant digits, trailing zeros dropped, exponent form outside 1e-4 ... 1e6. */
export function fmtG(v: number): string {
  if (v === 0) return "0";
  const e = Math.floor(Math.log10(Math.abs(Number(v.toPrecision(6)))));
  if (e < -4 || e >= 6) {
    const [m, x] = v.toExponential(5).split("e");
    const n = Number(x);
    return `${m.replace(/\.?0+$/, "")}e${n < 0 ? "-" : "+"}${String(Math.abs(n)).padStart(2, "0")}`;
  }
  return String(Number(v.toPrecision(6)));
}

export const textOf = (c: ThesisCondition) => `${METRICS[c.metric].label} ${c.op} ${fmtG(c.value)}${METRICS[c.metric].unit}`;

/** A day `n` months after `d` (both "YYYY-MM-DD"); the 31st becomes the month's last day. */
export function monthsAfter(d: string, n: number): string {
  const [y, m, day] = d.slice(0, 10).split("-").map(Number);
  const k = m - 1 + n, yy = y + Math.floor(k / 12), mm = (k % 12) + 1;
  const last = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  return `${yy}-${String(mm).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
}

/** The newest review milestone that has passed and was not reviewed after, e.g. "3-month". */
export function reviewDue(t: Pick<Thesis, "created_at" | "reviewed_at">, today: string): string | null {
  const done = t.reviewed_at ? t.reviewed_at.slice(0, 10) : null;
  let due: string | null = null;
  for (const [n, name] of REVIEWS) {
    const at = monthsAfter(t.created_at, n);
    if (today >= at && (done == null || done < at)) due = name;
  }
  return due;
}

export function evaluate(conditions: ThesisCondition[], f: Record<string, Fact | undefined>): NonNullable<ThesisCheck["conditions"]> {
  return conditions.map((c) => {
    const got = f[c.metric];
    if (!got || got.value == null) return { text: textOf(c), status: "unknown" as const };
    const ok = c.op === ">" ? got.value > c.value : got.value < c.value;
    return { text: textOf(c), status: ok ? "holds" as const : "failed" as const, value: got.value, as_of: got.as_of, source: got.source };
  });
}

/** Saving: the text trimmed to 2,000 characters; created_at kept when the thesis is rewritten. */
export function saved(prev: Thesis | undefined, ticker: string, why: string, conditions: unknown, today: string): Thesis {
  return { ticker, why: String(why ?? "").trim().slice(0, 2000), conditions: validate(conditions), created_at: prev?.created_at ?? today,
           reviewed_at: prev?.reviewed_at ?? null, updated_at: today };
}

/** Yahoo's quoteSummary (financialData, summaryDetail, defaultKeyStatistics, price) -> the numbers a condition can test.
 *  Growth and margins in %, as on the PC; the P/E double-checked against price / EPS (the PC's confirm_pe). */
type Raw = { raw?: number } | undefined;
export type FactSummary = {
  financialData?: { revenueGrowth?: Raw; grossMargins?: Raw; operatingMargins?: Raw; financialCurrency?: string };
  summaryDetail?: { trailingPE?: Raw };
  defaultKeyStatistics?: { trailingEps?: Raw };
  price?: { currency?: string };
};
export function factsFrom(ticker: string, s: FactSummary, price: { value: number; currency: string; as_of: string } | null): Record<string, Fact> {
  const out: Record<string, Fact> = {};
  const fin = `https://finance.yahoo.com/quote/${ticker}/financials`;
  if (price) out.price = { value: price.value, as_of: price.as_of, source: `https://finance.yahoo.com/quote/${ticker}` };
  const fd = s.financialData ?? {};
  const pct = (r: Raw) => (r?.raw == null || !Number.isFinite(r.raw) ? null : Math.round(r.raw * 1000) / 10);
  const g = pct(fd.revenueGrowth), gm = pct(fd.grossMargins), om = pct(fd.operatingMargins);
  if (g != null) out.revenue_growth = { value: g, as_of: "latest quarter vs a year earlier", source: fin };
  if (gm != null) out.gross_margin = { value: gm, as_of: "trailing 12 months", source: fin };
  if (om != null) out.op_margin = { value: om, as_of: "trailing 12 months", source: fin };
  const pe = confirmPe(s.summaryDetail?.trailingPE?.raw, s.defaultKeyStatistics?.trailingEps?.raw, price?.value ?? 0,
    fd.financialCurrency ?? price?.currency ?? "", price?.currency ?? "");
  if (pe != null && pe > 0) out.pe = { value: Math.round(pe * 10) / 10, as_of: "trailing 12 months", source: `https://finance.yahoo.com/quote/${ticker}/key-statistics` };
  return out;
}

/** The PC's prices.confirm_pe: Yahoo's P/E kept when it agrees with price / EPS within 1.5x, else the confirmed one;
 *  a loss has no P/E; EPS in another currency cannot check it. */
export function confirmPe(pe: number | undefined, eps: number | undefined, price: number, finCur: string, cur: string): number | null {
  const p = pe != null && Number.isFinite(pe) && pe > 0 ? pe : null;
  if (eps == null || !Number.isFinite(eps) || !price || (finCur || cur) !== cur) return p;
  if (eps <= 0) return null;
  const implied = price / eps;
  return p && p / implied >= 1 / 1.5 && p / implied <= 1.5 ? p : implied;
}
